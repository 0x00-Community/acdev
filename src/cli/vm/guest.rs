use std::io::{self, Write};
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::json;

use super::{Machine, qemu::Channel, read_trim};

pub(super) struct Output {
    pub code: i64,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl Output {
    fn check(self, action: &str) -> io::Result<i32> {
        io::stdout().write_all(&self.stdout)?;
        if self.code != 0 {
            return Err(io::Error::other(format!("{action} exited {}: {}", self.code, String::from_utf8_lossy(&self.stderr).trim())));
        }
        Ok(0)
    }
}

pub(super) fn execute(machine: &Machine, script: &str, timeout: Duration) -> io::Result<Output> {
    let mut guest = Channel::guest(&machine.socket("qga.sock"), timeout)?;
    let started = guest.request("guest-exec", json!({"path":"/bin/sh","arg":["-c",script],"capture-output":true}), 1)?;
    let pid = started["pid"].as_u64().ok_or_else(|| io::Error::other("guest agent did not return a process ID"))?;
    let end = Instant::now() + timeout;
    for id in 2.. {
        let status = guest.request("guest-exec-status", json!({"pid":pid}), id)?;
        if status["exited"].as_bool() == Some(true) {
            let decode = |key: &str| STANDARD.decode(status[key].as_str().unwrap_or("")).map_err(io::Error::other);
            return Ok(Output {
                code: status["exitcode"].as_i64().unwrap_or_else(|| 128 + status["signal"].as_i64().unwrap_or(0)),
                stdout: decode("out-data")?,
                stderr: decode("err-data")?,
            });
        }
        if Instant::now() >= end {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "guest process is still running"));
        }
        thread::sleep(Duration::from_millis(200));
    }
    unreachable!()
}

pub(super) fn mount(machine: &Machine) -> io::Result<i32> {
    machine.running()?;
    let source = read_trim(&machine.state("share")).ok_or_else(|| io::Error::other("the guest was started without --share"))?;
    let command = "modprobe 9pnet_virtio 9p 2>/dev/null; mkdir -p /mnt/acdev && { mountpoint -q /mnt/acdev || mount -t 9p -o trans=virtio,version=9p2000.L,msize=1048576 acdev /mnt/acdev; }";
    let code = execute(machine, command, Duration::from_secs(60))?.check("mount")?;
    eprintln!("acdev vm: guest:/mnt/acdev is {source}");
    Ok(code)
}

pub(super) fn console(machine: &Machine) -> io::Result<i32> {
    machine.running()?;
    let serial = if machine.arch == "aarch64" { "ttyAMA0" } else { "ttyS0" };
    let command = format!(
        r#"for f in /boot/loader/entries/*.conf /efi/loader/entries/*.conf /boot/efi/loader/entries/*.conf; do
            [ -f "$f" ] || continue
            sed -i -e "/^options /s/ console=[^ ]*//g" -e "/^options /s/ loglevel=6//g" \
                -e "s/^options .*/& console=tty0 console={serial},115200 loglevel=6/" "$f" || exit $?
            echo "$f"
        done"#
    );
    let code = execute(machine, &command, Duration::from_secs(60))?.check("console")?;
    eprintln!("acdev vm: from the next boot the guest kernel logs to the serial port too");
    Ok(code)
}

pub(super) fn login(machine: &Machine, user: &str) -> io::Result<i32> {
    machine.running()?;
    let mut random = [0; 12];
    getrandom::fill(&mut random).map_err(io::Error::other)?;
    let suffix: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let remote = format!("/run/acdev-login-{suffix}");
    let mut client = super::devd::Devd::connect(machine)?;
    let mut header = 0o600_u32.to_le_bytes().to_vec();
    header.extend_from_slice(remote.as_bytes());
    let password = std::env::var("ACDEV_VM_PASSWORD").ok().filter(|value| !value.is_empty()).unwrap_or_else(|| "dopame-dev".into());
    client.send(b'P', &header)?;
    client.send(b'D', format!("{password}\n").as_bytes())?;
    client.send(b'E', &[])?;
    client.send(b'Z', &[])?;
    if client.receive()?.0 != b'O' {
        return Err(io::Error::other("login: guest refused the password file"));
    }
    drop(client);
    let filename = super::shell_quote(&remote);
    let script = login_script(user, &remote, LOGIN_PAGE_WAIT);
    let result = super::devd::Devd::connect(machine).and_then(|client| {
        let mut output = Vec::new();
        let status = client.run_with(&script, false, &mut output)?;
        Ok((status, output))
    });
    match result {
        Ok((0, output)) if output.is_empty() => println!("logged in: {user}"),
        Ok((0, output)) => io::stdout().write_all(&output)?,
        Ok((code, _)) => {
            let reason = match code {
                1 => "the login page turned the password down, or no session came up within 30 s",
                2 => "acdes refused: this is not a development guest or acdes does not support greeter login",
                3 => {
                    return Err(io::Error::other(format!(
                        "login: no login page came up within {LOGIN_PAGE_WAIT} s (the guest is still starting, or another user is logged in)"
                    )));
                }
                127 => "this acdes has no greeter login command",
                124 | 137 => "acdes did not finish the greeter request within 35 s",
                _ => return Err(io::Error::other(format!("login: acdes returned {code}"))),
            };
            return Err(io::Error::other(format!("login: {reason}")));
        }
        Err(error) => {
            if let Ok(client) = super::devd::Devd::connect(machine) {
                let _ = client.run(&format!("rm -f -- {filename} {filename}.err"), false);
            }
            return Err(error);
        }
    }
    Ok(0)
}

const LOGIN_PAGE_WAIT: u64 = 30;

fn login_script(user: &str, remote: &str, wait: u64) -> String {
    let filename = super::shell_quote(remote);
    let errors = super::shell_quote(&format!("{remote}.err"));
    let user_arg = super::shell_quote(user);
    format!(
        "faillock --user {user_arg} --reset 2>/dev/null || true\n\
         end=$(($(date +%s) + {wait}))\n\
         while :; do\n\
             code=0\n\
             timeout --kill-after=5s 35s acdes greeter login {user_arg} < {filename} 2> {errors} || code=$?\n\
             [ \"$code\" = 3 ] && [ \"$(date +%s)\" -lt \"$end\" ] || break\n\
             [ -n \"$waiting\" ] || echo 'acdev vm: waiting up to {wait} s for the login page' >&2\n\
             waiting=1\n\
             sleep 1\n\
         done\n\
         cat -- {errors} >&2 2>/dev/null\n\
         rm -f -- {filename} {errors}\n\
         [ \"$code\" = 0 ] || faillock --user {user_arg} --reset 2>/dev/null || true\n\
         exit \"$code\""
    )
}

const DEVD_UNIT: &str = "[Unit]\nDescription=acdev device daemon\nAfter=local-fs.target network.target\n\n[Service]\nExecStartPre=-/usr/bin/modprobe qemu_fw_cfg\nExecStart=/usr/local/bin/acdev daemon serve\nRestart=always\n\n[Install]\nWantedBy=multi-user.target\n";

pub(super) fn write_guest(machine: &Machine, name: &str, data: &[u8]) -> io::Result<()> {
    let mut agent = Channel::guest(&machine.socket("qga.sock"), Duration::from_secs(120))?;
    let handle = agent.request("guest-file-open", json!({"path":name, "mode":"w"}), 1)?;
    let transfer = (|| {
        for (id, chunk) in (2..).zip(data.chunks(48 << 10)) {
            let result = agent.request("guest-file-write", json!({"handle":handle, "buf-b64":STANDARD.encode(chunk)}), id)?;
            if result["count"].as_u64() != Some(chunk.len() as u64) {
                return Err(io::Error::other(format!("short write to guest file {name}")));
            }
        }
        agent.request("guest-file-flush", json!({"handle":handle}), u32::MAX - 1)?;
        Ok(())
    })();
    let close = agent.request("guest-file-close", json!({"handle":handle}), u32::MAX);
    transfer.and(close.map(|_| ()))
}

const ENSURE_AGENT: &str = r#"set -e
export PATH=/run/current-system/sw/bin:$PATH
unit=acdev-agent.service
case "$(systemctl show --property=LoadState --value "$unit")" in
    not-found|masked) exit 0 ;;
    loaded) ;;
    *) printf '%s\n' "could not inspect $unit" >&2; exit 1 ;;
esac
case "$(systemctl show --property=UnitFileState --value "$unit")" in
    disabled|masked|masked-runtime) exit 0 ;;
esac
if systemctl is-active -q "$unit"; then exit 0; fi
systemctl start "$unit"
if systemctl is-active -q "$unit"; then exit 0; fi
firmware=/sys/firmware/qemu_fw_cfg/by_name/opt/acdev/key/raw
provided=/run/acdev/host-key
if [ -r "$firmware" ] || [ ! -s "$provided" ]; then
    printf '%s\n' "$unit did not become active" >&2
    exit 1
fi
config=$(systemctl cat --no-pager "$unit")
conditions=$(printf '%s\n' "$config" | sed -n 's/^[[:space:]]*//; /^Condition[^=]*=/ { s/[[:space:]]//g; p; }')
if [ "$conditions" != "ConditionPathExists=$firmware" ]; then
    printf '%s\n' "$unit has additional or different conditions" >&2
    exit 1
fi
dropin=/run/systemd/system/acdev-agent.service.d
mkdir -p "$dropin"
pending=$(mktemp "$dropin/.acdev-host-key.XXXXXX")
trap 'rm -f "$pending"' EXIT
printf '[Unit]\nConditionPathExists=\nConditionPathExists=%s\n' "$provided" > "$pending"
mv -f "$pending" "$dropin/10-acdev-host-key.conf"
systemctl daemon-reload
systemctl start "$unit"
systemctl is-active -q "$unit""#;

const KEEP_RESTARTING: &str = r#"set -e
export PATH=/run/current-system/sw/bin:$PATH
changed=
for unit in acdevd.service acdev-agent.service; do
    [ "$(systemctl show --property=LoadState --value "$unit")" = loaded ] || continue
    [ "$(systemctl show --property=Restart --value "$unit")" != always ] || continue
    dropin=/run/systemd/system/$unit.d
    mkdir -p "$dropin"
    pending=$(mktemp "$dropin/.acdev-restart.XXXXXX")
    printf '[Service]\nRestart=always\n' > "$pending"
    mv -f "$pending" "$dropin/10-acdev-restart.conf"
    changed=1
done
[ -z "$changed" ] || systemctl daemon-reload"#;

const NIX_DEVD: &str = r#"set -e
export PATH=/run/current-system/sw/bin:$PATH
chmod 755 /var/lib/acdev/acdev.new
mv /var/lib/acdev/acdev.new /var/lib/acdev/acdev
modprobe qemu_fw_cfg || true
for unit in acdev-dynamic-daemon.service acdevd.service; do
    if systemctl is-active -q "$unit"; then systemctl stop "$unit"; fi
done
systemctl reset-failed acdev-dynamic-daemon.service 2>/dev/null || true
systemd-run --quiet --unit=acdev-dynamic-daemon.service --property=Restart=always --setenv=PATH=/run/current-system/sw/bin:/run/wrappers/bin:/usr/bin:/bin /var/lib/acdev/acdev daemon serve"#;

const RESTART_DEVD: &str = r#"export PATH=/run/current-system/sw/bin:$PATH
if systemctl is-active -q acdev-dynamic-daemon.service; then
    systemctl restart acdev-dynamic-daemon.service
else
    systemctl restart acdevd.service
fi"#;

fn answering(machine: &Machine, within: Duration) -> io::Result<String> {
    let end = Instant::now() + within;
    loop {
        match super::devd::probe(machine, within.min(Duration::from_secs(5))) {
            Ok(version) => return Ok(version),
            Err(error) if Instant::now() >= end => return Err(error),
            Err(_) => thread::sleep(Duration::from_millis(500)),
        }
    }
}

pub(super) enum Revived {
    Answering(String),
    Restarted(String),
}

pub(super) fn revive_devd(machine: &Machine) -> io::Result<Revived> {
    if let Ok(version) = answering(machine, Duration::from_secs(3)) {
        return Ok(Revived::Answering(version));
    }
    start_devd(machine).map(Revived::Restarted)
}

pub(super) fn ensure_devd(machine: &Machine) -> io::Result<String> {
    let Ok(version) = answering(machine, Duration::from_secs(2)) else { return start_devd(machine) };
    let timeout = Duration::from_secs(30);
    execute(machine, KEEP_RESTARTING, timeout)?.check("keep acdevd and acdev-agent restarting")?;
    execute(machine, ENSURE_AGENT, timeout)?.check("start the installed guest agent")?;
    eprintln!("acdev vm: the guest is ready; acdevd {version} answers");
    Ok(version)
}

pub(super) fn start_devd(machine: &Machine) -> io::Result<String> {
    let binary = machine.guest_cli()?;
    let timeout = Duration::from_secs(30);
    let nix = execute(machine, "test -d /nix/store", timeout)?.code == 0;
    let needs_key = execute(machine, "test -r /sys/firmware/qemu_fw_cfg/by_name/opt/acdev/key/raw", timeout)?.code != 0;
    if needs_key {
        let key = read_trim(&machine.state("key")).ok_or_else(|| io::Error::other("VM is missing its host key"))?;
        execute(machine, "umask 077; mkdir -p /run/acdev; : > /run/acdev/host-key; chmod 600 /run/acdev/host-key", timeout)?.check("prepare guest host key")?;
        write_guest(machine, "/run/acdev/host-key", key.as_bytes())?;
    }
    let command = if let Some(binary) = binary {
        use sha2::{Digest, Sha256};
        let data = std::fs::read(binary)?;
        let sum: String = Sha256::digest(&data).iter().map(|byte| format!("{byte:02x}")).collect();
        let old = execute(machine, "sha256sum /usr/local/bin/acdev /usr/bin/acdev /run/current-system/sw/bin/acdev /var/lib/acdev/acdev 2>/dev/null", timeout)?;
        let old = String::from_utf8_lossy(&old.stdout);
        let matches = |path: &str| old.lines().any(|line| line.starts_with(&sum) && line.ends_with(path));
        if matches("/run/current-system/sw/bin/acdev") {
            "systemctl is-active -q acdevd || systemctl restart acdevd"
        } else if nix {
            let staged = "/var/lib/acdev/acdev.new";
            execute(machine, "mkdir -p /var/lib/acdev", timeout)?.check("prepare acdevd directory")?;
            write_guest(machine, staged, &data)?;
            NIX_DEVD
        } else if matches("/usr/bin/acdev") {
            "if [ -f /etc/systemd/system/acdevd.service ]; then rm -f /usr/local/bin/acdev /usr/local/bin/acdevd /etc/systemd/system/acdevd.service && systemctl daemon-reload && systemctl restart acdevd; else systemctl is-active -q acdevd || systemctl restart acdevd; fi"
        } else if matches("/usr/local/bin/acdev") {
            "systemctl is-active -q acdevd || systemctl restart acdevd"
        } else {
            eprintln!("acdev vm: installing acdevd in the guest");
            execute(machine, "mkdir -p /usr/local/bin", timeout)?.check("prepare acdevd directory")?;
            write_guest(machine, "/usr/local/bin/acdev.new", &data)?;
            write_guest(machine, "/etc/systemd/system/acdevd.service", DEVD_UNIT.as_bytes())?;
            "chmod 755 /usr/local/bin/acdev.new && mv /usr/local/bin/acdev.new /usr/local/bin/acdev && rm -f /usr/local/bin/acdevd && systemctl daemon-reload && systemctl enable acdevd && systemctl restart acdevd"
        }
    } else {
        "systemctl is-active -q acdevd || systemctl start acdevd"
    };
    execute(machine, command, timeout)?
        .check("start acdevd")
        .map_err(|error| io::Error::other(format!("{error}; install the guest tools or set ACDEV_GUEST_BIN to an acdev binary for Linux {}", machine.arch)))?;
    if nix {
        let rule = r#"export PATH=/run/current-system/sw/bin:$PATH
            if systemctl is-active -q firewall && iptables -S nixos-fw >/dev/null 2>&1 &&
               ip -o -4 addr show | grep -q ' 10\.0\.2\.15/'; then
                iptables -C nixos-fw -s 10.0.2.2/32 -d 10.0.2.15/32 -p tcp --dport 5252 -j ACCEPT 2>/dev/null ||
                iptables -I nixos-fw 1 -s 10.0.2.2/32 -d 10.0.2.15/32 -p tcp --dport 5252 -j ACCEPT
            fi"#;
        execute(machine, rule, timeout)?.check("allow the development host to reach acdevd")?;
    }
    execute(machine, KEEP_RESTARTING, timeout)?.check("keep acdevd and acdev-agent restarting")?;
    let version = match answering(machine, Duration::from_secs(5)) {
        Ok(version) => version,
        Err(error) => {
            eprintln!("acdev vm: acdevd does not answer ({error}); restarting it");
            execute(machine, RESTART_DEVD, timeout)?.check("restart acdevd")?;
            answering(machine, timeout)?
        }
    };
    execute(machine, ENSURE_AGENT, timeout)?.check("start the installed guest agent")?;
    eprintln!("acdev vm: the guest is ready; acdevd {version} answers");
    Ok(version)
}

#[cfg(all(test, unix))]
mod tests {
    use super::{ENSURE_AGENT, KEEP_RESTARTING, NIX_DEVD, login_script};
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    #[test]
    fn login_waits_a_bounded_time_for_the_login_page() {
        for (mode, wait, code, attempts) in [("late", 30, 0, 3), ("never", 3, 3, 3), ("never", 0, 3, 1), ("refused", 30, 1, 1)] {
            let root = tempfile::tempdir().unwrap();
            let dir = root.path();
            for (name, body) in [
                ("faillock", "exit 0"),
                ("timeout", "shift 2; exec \"$@\""),
                ("sleep", "exit 0"),
                ("date", "tick=$(cat \"$FIXTURE/tick\" 2>/dev/null || echo 0); echo $((tick + 1)) > \"$FIXTURE/tick\"; echo \"$tick\""),
                (
                    "acdes",
                    r#"read -r password; [ "$password" = secret ] || exit 9
count=$(($(cat "$FIXTURE/calls" 2>/dev/null || echo 0) + 1)); echo "$count" > "$FIXTURE/calls"
case "$MODE:$count" in
  late:3) echo "logged in: $3" ;;
  late:*|never:*) echo "acdes greeter: no login screen is waiting in a session here" >&2; exit 3 ;;
  refused:*) echo "acdes greeter: the password for $3 was refused" >&2; exit 1 ;;
esac"#,
                ),
            ] {
                let file = dir.join(name);
                fs::write(&file, format!("#!/bin/sh\n{body}\n")).unwrap();
                fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
            }
            let remote = dir.join("login");
            fs::write(&remote, "secret\n").unwrap();
            let script = login_script("tester", remote.to_str().unwrap(), wait);
            let env_path = std::env::join_paths([dir.to_path_buf(), "/usr/bin".into(), "/bin".into()]).unwrap();
            let output = Command::new("sh").arg("-c").arg(script).env("FIXTURE", dir).env("MODE", mode).env("PATH", env_path).output().unwrap();
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert_eq!(output.status.code(), Some(code), "{mode} {wait}: {output:?}");
            assert_eq!(fs::read_to_string(dir.join("calls")).unwrap().trim(), attempts.to_string(), "{mode} {wait}");
            assert_eq!(stderr.matches("waiting up to").count(), usize::from(attempts > 1), "{mode} {wait}: {stderr}");
            assert_eq!(stderr.matches("acdes greeter").count(), usize::from(code != 0), "{mode} {wait}: {stderr}");
            assert!(!remote.exists() && !dir.join("login.err").exists());
        }
    }

    #[test]
    fn late_key_retries_only_the_installed_agent_with_the_matching_condition() {
        for mode in ["missing", "disabled", "late", "other"] {
            let root = tempfile::tempdir().unwrap();
            let dir = root.path();
            let firmware = dir.join("firmware");
            let provided = dir.join("host-key");
            let dropin = dir.join("dropin");
            fs::write(&provided, "fixture-key").unwrap();
            let systemctl = dir.join("systemctl");
            fs::write(
                &systemctl,
                r#"#!/bin/sh
printf '%s\n' "$*" >> "$FIXTURE/calls"
case "$1:$2" in
  show:--property=LoadState)
    if [ "$MODE" = missing ]; then printf '%s\n' not-found; exit 1; fi
    printf '%s\n' loaded ;;
  show:--property=UnitFileState)
    if [ "$MODE" = disabled ]; then printf '%s\n' disabled; else printf '%s\n' enabled; fi ;;
  is-active:-q) test -f "$FIXTURE/active" ;;
  start:acdev-agent.service)
    if [ -f "$FIXTURE/dropin/10-acdev-host-key.conf" ]; then : > "$FIXTURE/active"; fi ;;
  cat:--no-pager)
    printf 'ConditionPathExists=%s/firmware\n' "$FIXTURE"
    if [ "$MODE" = other ]; then printf '%s\n' 'ConditionArchitecture=arm64'; fi ;;
  daemon-reload:) ;;
  *) exit 1 ;;
esac
"#,
            )
            .unwrap();
            fs::set_permissions(&systemctl, fs::Permissions::from_mode(0o755)).unwrap();
            let script = ENSURE_AGENT
                .replace("/sys/firmware/qemu_fw_cfg/by_name/opt/acdev/key/raw", firmware.to_str().unwrap())
                .replace("/run/acdev/host-key", provided.to_str().unwrap())
                .replace("/run/systemd/system/acdev-agent.service.d", dropin.to_str().unwrap());
            let env_path = std::env::join_paths([dir.to_path_buf(), "/usr/bin".into(), "/bin".into()]).unwrap();
            let output = Command::new("sh").arg("-c").arg(script).env("FIXTURE", dir).env("MODE", mode).env("PATH", env_path).output().unwrap();
            assert_eq!(output.status.success(), mode != "other", "{mode}: {output:?}");
            let calls = fs::read_to_string(dir.join("calls")).unwrap();
            let starts = calls.lines().filter(|line| *line == "start acdev-agent.service").count();
            assert_eq!(
                starts,
                if mode == "late" {
                    2
                } else if mode == "other" {
                    1
                } else {
                    0
                }
            );
            if mode == "late" {
                let expected = format!("[Unit]\nConditionPathExists=\nConditionPathExists={}\n", provided.display());
                assert_eq!(fs::read_to_string(dropin.join("10-acdev-host-key.conf")).unwrap(), expected);
                assert!(dir.join("active").exists());
            } else {
                assert!(!dropin.exists());
            }
        }
    }

    #[test]
    fn units_that_stop_for_good_on_sigterm_restart_always_for_this_boot() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let systemctl = dir.join("systemctl");
        fs::write(
            &systemctl,
            r#"#!/bin/sh
printf '%s\n' "$*" >> "$FIXTURE/calls"
case "$1:$2:$4" in
  show:--property=LoadState:acdevd.service) echo loaded ;;
  show:--property=LoadState:acdev-agent.service) echo loaded ;;
  show:--property=LoadState:*) echo not-found ;;
  show:--property=Restart:acdevd.service) echo on-failure ;;
  show:--property=Restart:acdev-agent.service) echo always ;;
  daemon-reload::) ;;
  *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&systemctl, fs::Permissions::from_mode(0o755)).unwrap();
        let units = dir.join("units");
        let script = KEEP_RESTARTING.replace("/run/systemd/system", units.to_str().unwrap());
        let env_path = std::env::join_paths([dir.to_path_buf(), "/usr/bin".into(), "/bin".into()]).unwrap();
        let run = || Command::new("sh").arg("-c").arg(&script).env("FIXTURE", dir).env("PATH", &env_path).output().unwrap();
        let output = run();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(fs::read_to_string(units.join("acdevd.service.d/10-acdev-restart.conf")).unwrap(), "[Service]\nRestart=always\n");
        assert!(!units.join("acdev-agent.service.d").exists());
        assert_eq!(fs::read_dir(units.join("acdevd.service.d")).unwrap().count(), 1);
        let calls = fs::read_to_string(dir.join("calls")).unwrap();
        assert_eq!(calls.lines().filter(|line| *line == "daemon-reload").count(), 1);
    }

    #[test]
    fn the_staged_daemon_replaces_the_image_acdevd_on_a_first_start() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        for (name, body) in [
            (
                "systemctl",
                r#"printf '%s\n' "$*" >> "$FIXTURE/calls"
known() { case "$1" in acdevd.service) return 0 ;; acdev-dynamic-daemon.service) [ -f "$FIXTURE/dynamic" ] ;; *) return 1 ;; esac; }
case "$1" in
  is-active) [ "$3" = acdevd.service ] && [ ! -f "$FIXTURE/stopped" ] ;;
  stop) shift; for unit; do known "$unit" || { echo "Unit $unit not loaded." >&2; exit 5; }; done
        for unit; do [ "$unit" != acdevd.service ] || : > "$FIXTURE/stopped"; done ;;
  reset-failed) known "$2" || exit 5 ;;
  *) exit 1 ;;
esac"#,
            ),
            ("systemd-run", r#"printf 'systemd-run %s\n' "$*" >> "$FIXTURE/calls"; : > "$FIXTURE/dynamic""#),
            ("modprobe", "exit 0"),
        ] {
            let file = dir.join(name);
            fs::write(&file, format!("#!/bin/sh\n{body}\n")).unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let staged = dir.join("lib");
        fs::create_dir_all(&staged).unwrap();
        fs::write(staged.join("acdev.new"), "binary").unwrap();
        let script = NIX_DEVD.replace("/var/lib/acdev", staged.to_str().unwrap());
        let env_path = std::env::join_paths([dir.to_path_buf(), "/usr/bin".into(), "/bin".into()]).unwrap();
        let output = Command::new("sh").arg("-c").arg(&script).env("FIXTURE", dir).env("PATH", env_path).output().unwrap();
        assert!(output.status.success(), "{output:?}");
        assert!(dir.join("stopped").exists(), "the image's acdevd still holds port 5252: {}", fs::read_to_string(dir.join("calls")).unwrap());
        assert!(fs::read_to_string(dir.join("calls")).unwrap().contains("systemd-run --quiet --unit=acdev-dynamic-daemon.service"));
        assert!(staged.join("acdev").exists() && !staged.join("acdev.new").exists());
    }
}
