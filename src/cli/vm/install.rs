use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};

use super::{Machine, guest, shell_quote, start, stop};

const PLAN: &str = "/run/acinstaller-plan.json";
const INSTALL_EXIT: &str = "/run/acinstaller-exit";
const INSTALL_LOG: &str = "cat /run/acinstaller/install.log /run/acinstaller-install.out 2>/dev/null || true";
const GUEST_PATH: &str = "PATH=/run/current-system/sw/bin:/run/wrappers/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; export PATH";

#[derive(Debug, PartialEq, Eq)]
enum LiveOs {
    NixOs,
    Arch,
}

fn live_os(machine: &Machine) -> io::Result<(LiveOs, String)> {
    let result = execute(
        machine,
        r#"set -e
        . /etc/os-release
        if [ -d /run/current-system ] || [ "$ID" = nixos ]; then
            printf '%s\n' nixos
        elif [ -f /etc/arch-release ] || [ "$ID" = arch ]; then
            printf '%s\n' arch
        else
            case " ${ID_LIKE:-} " in
                *" nixos "*) printf '%s\n' nixos ;;
                *" arch "*) printf '%s\n' arch ;;
                *) printf '%s\n' "unsupported live system: $ID" >&2; exit 1 ;;
            esac
        fi
        command -v acinstall || { printf '%s\n' 'acinstall is missing from the live system' >&2; exit 1; }"#,
        30,
    )?;
    parse_live_os(&result)
}

fn parse_live_os(result: &str) -> io::Result<(LiveOs, String)> {
    let lines: Vec<_> = result.lines().collect();
    match lines.as_slice() {
        ["nixos" | "arch", installer] if installer.starts_with('/') => {
            let platform = if lines[0] == "nixos" { LiveOs::NixOs } else { LiveOs::Arch };
            Ok((platform, (*installer).to_owned()))
        }
        _ => Err(io::Error::other("could not identify the live OS and its acinstall executable")),
    }
}

fn execute(machine: &Machine, script: &str, seconds: u64) -> io::Result<String> {
    let output = guest::execute(machine, &format!("{GUEST_PATH}\n{script}"), Duration::from_secs(seconds))?;
    if output.code != 0 {
        return Err(io::Error::other(format!(
            "{} exited {}: {}",
            script.lines().next().unwrap_or("installer command"),
            output.code,
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    String::from_utf8(output.stdout).map_err(io::Error::other)
}

fn empty_disk(probe: &str) -> io::Result<String> {
    let probe: Value = serde_json::from_str(probe).map_err(|error| io::Error::other(format!("acinstall probe returned invalid JSON: {error}")))?;
    let disks = probe["disks"].as_array().ok_or_else(|| io::Error::other("acinstall probe omitted the disks list"))?;
    let mut empty = Vec::new();
    for disk in disks {
        let (Some(path), Some(busy), Some(partitions)) = (disk["path"].as_str(), disk["busy"].as_bool(), disk["partitions"].as_array()) else {
            return Err(io::Error::other("acinstall probe returned incomplete disk information"));
        };
        if !busy && partitions.is_empty() && matches!(path, "/dev/vda" | "/dev/sda") {
            empty.push(path);
        }
    }
    match empty.as_slice() {
        [path] => Ok((*path).into()),
        _ => Err(io::Error::other("installer did not report exactly one empty VM disk")),
    }
}

fn install(machine: &Machine, installer: &str, log: &mut impl Write) -> io::Result<String> {
    let installer = shell_quote(installer);
    let disk = empty_disk(&execute(machine, &format!("{installer} probe"), 120)?)?;
    let mut secret = [0; 18];
    getrandom::fill(&mut secret).map_err(io::Error::other)?;
    let plan = json!({
        "where":{"mode":"disk","disk":disk}, "user":"dopame", "fullName":"dopame",
        "password":URL_SAFE_NO_PAD.encode(secret), "host":"dopame", "timezone":"Asia/Shanghai",
        "locale":"zh_CN.UTF-8", "sudoNoPassword":false, "portable":true
    });
    execute(machine, &format!("umask 077; rm -f {INSTALL_EXIT}; : > {PLAN}"), 30)?;
    guest::write_guest(machine, PLAN, &serde_json::to_vec(&plan)?)?;
    let work = format!("{installer} install < {PLAN} > /run/acinstaller-install.out 2>&1; rc=$?; rm -f {PLAN}; printf '%s\\n' \"$rc\" > {INSTALL_EXIT}");
    let command = format!("setsid sh -c {} >/dev/null 2>&1 < /dev/null &", shell_quote(&work));
    execute(machine, &command, 30)?;
    let deadline = Instant::now() + Duration::from_secs(3600);
    loop {
        thread::sleep(Duration::from_secs(10));
        let status = execute(machine, "cat /run/acinstaller/status.json 2>/dev/null || true", 30)?;
        if let Ok(status) = serde_json::from_str::<Value>(&status) {
            let state = status["state"].as_str().ok_or_else(|| io::Error::other("acinstall status has no state"))?;
            if state != "running" {
                let output = execute(machine, INSTALL_LOG, 60)?;
                writeln!(log, "{output}")?;
                return if state == "done" { Ok(disk) } else { Err(io::Error::other(format!("ISO installer ended in state {state}"))) };
            }
            let step = status["step"].as_u64().unwrap_or(0) + 1;
            eprintln!("acdev vm: installing: step {step}");
        }
        let finished = execute(machine, &format!("cat {INSTALL_EXIT} 2>/dev/null || true"), 30)?;
        if let Ok(code) = finished.trim().parse::<i32>() {
            let output = execute(machine, INSTALL_LOG, 60)?;
            writeln!(log, "{output}")?;
            return Err(io::Error::other(format!("ISO installer exited {code} before a final status; see the installer log")));
        }
        if Instant::now() >= deadline {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "ISO installer still running after 3600 s"));
        }
    }
}

fn fix_boot(machine: &Machine, disk: &str) -> io::Result<String> {
    let disk = shell_quote(disk);
    let serial = if machine.arch == "aarch64" { "ttyAMA0" } else { "ttyS0" };
    let fix = format!(
        r#"set -e
        esp=$(lsblk -lnpo NAME,PARTTYPE {disk} | awk '$2 == "c12a7328-f81f-11d2-ba4b-00a0c93ec93b" {{print $1}}')
        root=$(lsblk -lnpo NAME,TYPE {disk} | awk '$2 == "part" {{print $1}}' | grep -vx "$esp")
        mount -t acfs "$root" /mnt
        mount "$esp" /mnt/boot
        sed -i 's/ autodetect//' /mnt/etc/mkinitcpio.conf
        sed -i '/^LINUX_OPTIONS=/s/"$/ console=tty0 console={serial},115200n8"/' /mnt/etc/sdboot-manage.conf
        arch-chroot /mnt sh -c 'mkinitcpio -P && sdboot-manage gen'
        sync
        umount -R /mnt"#
    );
    execute(machine, &fix, 900)
}

fn checked(command: &mut Command, action: &str) -> io::Result<()> {
    let output = command.output()?;
    if output.status.success() { Ok(()) } else { Err(io::Error::other(format!("{action}: {}", String::from_utf8_lossy(&output.stderr).trim()))) }
}

pub(super) fn run(machine: &Machine, iso: &Path, image: &Path) -> io::Result<()> {
    let (_qemu, qemu_img) = start::qemu_binaries(&machine.arch)?;
    let destination = image.parent().ok_or_else(|| io::Error::other("no destination for ISO image"))?;
    let temp = tempfile::tempdir_in(destination)?;
    let clean = temp.path().join("blank.qcow2");
    checked(Command::new(&qemu_img).args(["create", "-q", "-f", "qcow2"]).arg(&clean).arg("32G"), "create installer disk")?;
    let installer = Machine { dir: temp.path().join("installer"), arch: machine.arch.clone() };
    let args = |base: &Path| {
        vec!["--headless".into(), "--audio".into(), "none".into(), "--wait".into(), "0".into(), "--image".into(), base.to_string_lossy().into_owned()]
    };
    let logs = machine.dir.join("logs");
    fs::create_dir_all(&logs)?;
    let mut log =
        OpenOptions::new().create(true).append(true).open(logs.join(format!("install-{}.log", image.file_name().unwrap_or_default().to_string_lossy())))?;
    eprintln!("acdev vm: booting ISO installer {}", iso.display());
    start::boot(&installer, &args(&clean), Some(iso))?;
    let installed = (|| {
        installer.wait(600)?;
        let (platform, executable) = live_os(&installer)?;
        writeln!(log, "live system: {platform:?}, installer: {executable}")?;
        let disk = install(&installer, &executable, &mut log)?;
        if platform == LiveOs::Arch {
            writeln!(log, "{}", fix_boot(&installer, &disk)?)?;
        }
        Ok::<_, io::Error>(())
    })();
    let stopped = stop::run(&installer);
    installed.and(stopped.map(|_| ()))?;
    let disk = installer.dir.join("disk.qcow2");
    let check = Machine { dir: temp.path().join("verify"), arch: machine.arch.clone() };
    start::boot(&check, &args(&disk), None)?;
    let verified = (|| {
        check.wait(600)?;
        let output = execute(&check, "findmnt -no SOURCE,FSTYPE / && uname -r", 60)?;
        writeln!(log, "first boot: {output}")?;
        if !output.split_whitespace().any(|word| word == "acfs") {
            return Err(io::Error::other(format!("installed system did not boot from acfs ({})", output.trim())));
        }
        Ok(())
    })();
    let stopped = stop::run(&check);
    verified.and(stopped.map(|_| ()))?;
    let converted = temp.path().join("compressed.qcow2");
    checked(
        Command::new(&qemu_img).args(["convert", "-c", "-O", "qcow2", "-o", "compression_type=zstd"]).arg(&disk).arg(&converted),
        "convert installer disk",
    )?;
    fs::rename(converted, image)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_uses_the_detected_platform_and_absolute_executable() {
        for (output, expected) in [("nixos\n/run/current-system/sw/bin/acinstall\n", LiveOs::NixOs), ("arch\n/usr/bin/acinstall\n", LiveOs::Arch)] {
            let (platform, path) = parse_live_os(output).unwrap();
            assert_eq!(platform, expected);
            assert!(path.starts_with('/'));
        }
        for output in ["nixos\n", "arch\nacinstall\n", "other\n/bin/acinstall\n"] {
            assert!(parse_live_os(output).is_err());
        }
    }

    #[test]
    fn installer_selects_only_an_unpartitioned_virtual_disk() {
        let probe = json!({"disks":[
            {"path":"/dev/vda","busy":false,"partitions":[]},
            {"path":"/dev/sr0","busy":false,"partitions":[]},
            {"path":"/dev/sda","busy":false,"partitions":[{"path":"/dev/sda1"}]}
        ]});
        assert_eq!(empty_disk(&probe.to_string()).unwrap(), "/dev/vda");
    }

    #[test]
    fn installer_refuses_an_ambiguous_or_busy_target() {
        for probe in [
            json!({"disks":[{"path":"/dev/vda","busy":true,"partitions":[]}]}),
            json!({"disks":[
                {"path":"/dev/vda","busy":false,"partitions":[]},
                {"path":"/dev/sda","busy":false,"partitions":[]}
            ]}),
        ] {
            assert!(empty_disk(&probe.to_string()).is_err());
        }
    }
}
