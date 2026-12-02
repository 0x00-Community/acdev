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
