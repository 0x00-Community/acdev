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
