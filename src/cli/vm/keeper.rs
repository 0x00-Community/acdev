use std::fs;
use std::io;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::{Machine, qemu::Channel};

#[derive(Serialize, Deserialize)]
struct Launch {
    executable: PathBuf,
    args: Vec<String>,
}

pub(super) fn spawn(machine: &Machine, qemu: &mut Command) -> io::Result<Child> {
    let socket = machine.socket("keeper.sock");
    qemu.args(["-qmp", &format!("unix:{},server=on,wait=off", socket.display())]);
    let program = Launch { executable: qemu.get_program().into(), args: qemu.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect() };
    fs::write(machine.state("qemu.json"), serde_json::to_vec(&program)?)?;
    let log = fs::OpenOptions::new().create(true).append(true).open(machine.dir.join("logs/keeper.log"))?;
    let child = Command::new(std::env::current_exe()?)
        .args(["cli", "vm", "keep"])
        .env("ACDEV_VM_DIR", &machine.dir)
        .env("ACDEV_VM_ARCH", &machine.arch)
        .creation_flags(8)
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .spawn()?;
    fs::write(machine.state("keeper.pid"), child.id().to_string())?;
    Ok(child)
}

pub(super) fn run(machine: &Machine) -> io::Result<i32> {
    let launch: Launch = serde_json::from_slice(&fs::read(machine.state("qemu.json"))?)?;
    let socket = machine.socket("keeper.sock");
    loop {
        for name in ["keeper.sock", "qmp.sock", "qga.sock"] {
            let _ = fs::remove_file(machine.socket(name));
        }
        let _ = fs::remove_file(machine.state("qemu.pid"));
        let log = fs::OpenOptions::new().create(true).append(true).open(machine.dir.join("logs/qemu.log"))?;
        let mut child =
            Command::new(&launch.executable).args(&launch.args).creation_flags(8).stdin(Stdio::null()).stdout(log.try_clone()?).stderr(log).spawn()?;
        eprintln!("acdev vm keeper: started QEMU {}", child.id());
        let until = Instant::now() + Duration::from_secs(10);
        let reset = loop {
            if child.try_wait()?.is_some() {
                break false;
            }
            match Channel::shutdown_reason(&socket) {
                Ok(reason) => break reason == "guest-reset",
                Err(_) if Instant::now() < until => std::thread::sleep(Duration::from_millis(100)),
                Err(error) => {
                    eprintln!("acdev vm keeper: {error}");
                    break false;
                }
            }
        };
        child.wait()?;
        if !reset {
            return Ok(0);
        }
        eprintln!("acdev vm keeper: restarting the guest after guest-reset");
    }
}
