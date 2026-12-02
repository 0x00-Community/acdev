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
    let user_arg = super::shell_quote(user);
    let script = format!(
        "faillock --user {user_arg} --reset 2>/dev/null || true\n\
         code=0\n\
         acdes greeter login {user_arg} < {filename} || code=$?\n\
         rm -f -- {filename}\n\
         [ \"$code\" = 0 ] || faillock --user {user_arg} --reset 2>/dev/null || true\n\
         exit \"$code\""
    );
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
                3 => "no login page is waiting",
                127 => "this acdes has no greeter login command",
                _ => return Err(io::Error::other(format!("login: acdes returned {code}"))),
            };
            return Err(io::Error::other(format!("login: {reason}")));
        }
        Err(error) => {
            if let Ok(client) = super::devd::Devd::connect(machine) {
                let _ = client.run(&format!("rm -f -- {filename}"), false);
            }
            return Err(error);
        }
    }
    Ok(0)
}

const DEVD_UNIT: &str = "[Unit]\nDescription=acdev device daemon\nAfter=local-fs.target network.target\n\n[Service]\nExecStartPre=-/usr/bin/modprobe qemu_fw_cfg\nExecStart=/usr/local/bin/acdevd serve\nRestart=always\n\n[Install]\nWantedBy=multi-user.target\n";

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

pub(super) fn start_devd(machine: &Machine) -> io::Result<()> {
    let exe = std::env::current_exe()?;
    let shipped = exe.with_file_name(format!("acdevd-{}", machine.arch));
    let binary = std::env::var_os("ACDEV_DEVD").map(std::path::PathBuf::from).or_else(|| shipped.is_file().then_some(shipped));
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
        let old = execute(machine, "sha256sum /usr/local/bin/acdevd /usr/bin/acdevd 2>/dev/null", timeout)?;
        let old = String::from_utf8_lossy(&old.stdout);
        let matches = |path: &str| old.lines().any(|line| line.starts_with(&sum) && line.ends_with(path));
        if nix {
            let staged = "/var/lib/acdev/acdevd.new";
            execute(machine, "mkdir -p /var/lib/acdev", timeout)?.check("prepare acdevd directory")?;
            write_guest(machine, staged, &data)?;
            "chmod 755 /var/lib/acdev/acdevd.new && mv /var/lib/acdev/acdevd.new /var/lib/acdev/acdevd && (modprobe qemu_fw_cfg || true) && (systemctl stop acdevd.service || true) && systemd-run --quiet --unit=acdevd.service --property=Restart=always --setenv=PATH=/run/current-system/sw/bin:/run/wrappers/bin:/usr/bin:/bin /var/lib/acdev/acdevd serve"
        } else if matches("/usr/bin/acdevd") {
            "if [ -f /usr/local/bin/acdevd ]; then rm -f /usr/local/bin/acdevd /etc/systemd/system/acdevd.service && systemctl daemon-reload && systemctl restart acdevd; else systemctl is-active -q acdevd || systemctl restart acdevd; fi"
        } else if matches("/usr/local/bin/acdevd") {
            "systemctl is-active -q acdevd || systemctl restart acdevd"
        } else {
            eprintln!("acdev vm: installing acdevd in the guest");
            execute(machine, "mkdir -p /usr/local/bin", timeout)?.check("prepare acdevd directory")?;
            write_guest(machine, "/usr/local/bin/acdevd.new", &data)?;
            write_guest(machine, "/etc/systemd/system/acdevd.service", DEVD_UNIT.as_bytes())?;
            "chmod 755 /usr/local/bin/acdevd.new && mv /usr/local/bin/acdevd.new /usr/local/bin/acdevd && systemctl daemon-reload && systemctl enable acdevd && systemctl restart acdevd"
        }
    } else {
        "systemctl is-active -q acdevd || systemctl start acdevd"
    };
    execute(machine, command, timeout)?
        .check("start acdevd")
        .map_err(|error| io::Error::other(format!("{error}; install the guest tools or set ACDEV_DEVD to an acdevd binary for Linux {}", machine.arch)))?;
    if nix {
        let rule = r#"export PATH=/run/current-system/sw/bin:$PATH
            if systemctl is-active -q firewall && iptables -S nixos-fw >/dev/null 2>&1 &&
               ip -o -4 addr show | grep -q ' 10\.0\.2\.15/'; then
                iptables -C nixos-fw -s 10.0.2.2/32 -d 10.0.2.15/32 -p tcp --dport 5252 -j ACCEPT 2>/dev/null ||
                iptables -I nixos-fw 1 -s 10.0.2.2/32 -d 10.0.2.15/32 -p tcp --dport 5252 -j ACCEPT
            fi"#;
        execute(machine, rule, timeout)?.check("allow the development host to reach acdevd")?;
    }
    let guest = machine.clone();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let _ = sender.send(super::devd::Devd::connect(&guest).and_then(super::devd::Devd::version));
    });
    let version = receiver.recv_timeout(timeout).map_err(io::Error::other)??;
    eprintln!("acdev vm: the guest is ready; acdevd {version} answers");
    Ok(())
}
