use std::io;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::json;

use super::{Machine, devd::Devd, qemu::Channel};

fn exited(machine: &Machine, pid: u32, seconds: u64) -> bool {
    let end = Instant::now() + Duration::from_secs(seconds);
    while machine.pid() == Some(pid) && Instant::now() < end {
        thread::sleep(Duration::from_millis(250));
    }
    machine.pid() != Some(pid)
}

pub(super) fn run(machine: &Machine) -> io::Result<i32> {
    if let Some(keeper) = machine.saved_pid("keeper.pid") {
        terminate(keeper, false)?;
    }
    let Some(pid) = machine.pid() else {
        eprintln!("acdev vm: not running");
        return Ok(0);
    };

    let (sent, status) = mpsc::sync_channel(1);
    let guest = machine.clone();
    thread::spawn(move || {
        let result = Devd::connect(&guest).and_then(|client| client.run("systemctl poweroff --check-inhibitors=no", false));
        let _ = sent.send(result);
    });
    let requested = match status.recv_timeout(Duration::from_secs(15)) {
        Ok(Ok(0)) => true,
        Ok(Err(error)) => error.kind() == io::ErrorKind::UnexpectedEof,
        _ => false,
    };
    if requested && exited(machine, pid, 30) {
        eprintln!("acdev vm: stopped via acdevd");
        return Ok(0);
    }
    if requested {
        diagnostics(machine);
    }
    if Channel::powerdown(&machine.socket("qga.sock")).is_ok() && exited(machine, pid, 30) {
        eprintln!("acdev vm: stopped via guest agent");
        return Ok(0);
    }
    if Channel::monitor(&machine.socket("qmp.sock"), "system_powerdown", json!({})).is_ok() && exited(machine, pid, 10) {
        eprintln!("acdev vm: stopped via ACPI");
        return Ok(0);
    }
    if machine.pid() == Some(pid) {
        terminate(pid, false)?;
        if !exited(machine, pid, 5) {
            terminate(pid, true)?;
            if !exited(machine, pid, 5) {
                return Err(io::Error::other(format!("qemu (pid {pid}) did not exit after being killed")));
            }
        }
        eprintln!("acdev vm: stopped (killed)");
    } else {
        eprintln!("acdev vm: stopped");
    }
    Ok(0)
}

fn diagnostics(machine: &Machine) {
    let script = "printf '%s\\n' '$ systemctl list-jobs --no-pager'; systemctl list-jobs --no-pager; printf '%s\\n' '$ journalctl -b -n 80 --no-pager -o short-monotonic'; journalctl -b -n 80 --no-pager -o short-monotonic";
    match super::guest::execute(machine, script, Duration::from_secs(15)) {
        Ok(result) => {
            let log = machine.dir.join("logs");
            let timestamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
            let path = log.join(format!("stop-{timestamp}.log"));
            let data = [result.stdout, result.stderr].concat();
            eprint!("{}", String::from_utf8_lossy(&data));
            match std::fs::create_dir_all(log).and_then(|()| std::fs::write(&path, &data)) {
                Ok(()) => eprintln!("acdev vm: the guest did not power off after 30 s; diagnostics: {}", path.display()),
                Err(error) => eprintln!("acdev vm: could not save stop diagnostics: {error}"),
            }
        }
        Err(error) => eprintln!("acdev vm: the guest agent did not answer for stop diagnostics: {error}"),
    }
}

#[cfg(unix)]
fn terminate(pid: u32, force: bool) -> io::Result<()> {
    use rustix::process::{Pid, Signal, kill_process};
    let pid = i32::try_from(pid).ok().and_then(Pid::from_raw).ok_or_else(|| io::Error::other("invalid QEMU PID"))?;
    let signal = if force { Signal::KILL } else { Signal::TERM };
    match kill_process(pid, signal) {
        Ok(()) | Err(rustix::io::Errno::SRCH) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(windows)]
fn terminate(pid: u32, _force: bool) -> io::Result<()> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if handle.is_null() {
            return if super::process_exists(pid) { Err(io::Error::last_os_error()) } else { Ok(()) };
        }
        let result = if TerminateProcess(handle, 1) != 0 { Ok(()) } else { Err(io::Error::last_os_error()) };
        CloseHandle(handle);
        result
    }
}
