use std::env;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{Machine, qemu::Channel};

#[derive(Deserialize, Serialize)]
struct Stick {
    id: String,
    image: PathBuf,
}

fn size(given: Option<&str>) -> io::Result<u64> {
    let Some(text) = given else {
        return Ok(256 << 20);
    };
    let text = text.trim();
    let (digits, unit) = match text.as_bytes().last().map(u8::to_ascii_lowercase) {
        Some(b'k') => (&text[..text.len() - 1], 1 << 10),
        Some(b'm') => (&text[..text.len() - 1], 1 << 20),
        Some(b'g') => (&text[..text.len() - 1], 1 << 30),
        _ => (text, 1),
    };
    digits
        .parse::<u64>()
        .ok()
        .and_then(|number| number.checked_mul(unit))
        .filter(|&bytes| bytes >= 1 << 20)
        .ok_or_else(|| io::Error::other("--size needs a size such as 256M or 2G, at least 1M"))
}

fn create(path: &Path, bytes: u64) -> io::Result<()> {
    let search = env::var_os("PATH").unwrap_or_default();
    let formatter = ["mkfs.vfat", "mkfs.exfat"]
        .into_iter()
        .find_map(|name| {
            env::split_paths(&search).chain([PathBuf::from("/usr/sbin"), PathBuf::from("/sbin")]).map(|dir| dir.join(name)).find(|tool| tool.is_file())
        })
        .ok_or_else(|| io::Error::other("install mkfs.vfat or mkfs.exfat, or specify an existing disk image"))?;
    let parent = path.parent().ok_or_else(|| io::Error::other("invalid USB image path"))?;
    let staged = tempfile::NamedTempFile::new_in(parent)?;
    staged.as_file().set_len(bytes)?;
    let output = Command::new(formatter).args(["-n", "ACDEV"]).arg(staged.path()).output()?;
    if !output.status.success() {
        return Err(io::Error::other(format!("format USB image: {}", String::from_utf8_lossy(&output.stderr).trim())));
    }
    staged.persist_noclobber(path)?;
    Ok(())
}

fn save(file: &Path, plugs: &[Stick]) -> io::Result<()> {
    let parent = file.parent().ok_or_else(|| io::Error::other("missing USB state directory"))?;
    let mut staged = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(&mut staged, plugs)?;
    writeln!(staged)?;
    staged.persist(file)?;
    Ok(())
}

pub(super) fn run(machine: &Machine, args: &[String]) -> io::Result<i32> {
    machine.running()?;
    let state = machine.state("usb.json");
    let lock_file = OpenOptions::new().create(true).truncate(false).read(true).write(true).open(machine.state("usb.lock"))?;
    lock_file.lock()?;
    let mut sticks: Vec<Stick> = match fs::read(&state) {
        Ok(data) => serde_json::from_slice(&data)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error),
    };
    let qmp = machine.socket("qmp.sock");
    let monitor = |cmd: &str, args: Value| Channel::monitor(&qmp, cmd, args);
    let [command, args @ ..] = args else {
        for stick in sticks {
            println!("{}\t{}", stick.id, stick.image.display());
        }
        return Ok(0);
    };
    match (command.as_str(), args) {
        ("list", []) => {
            for stick in sticks {
                println!("{}\t{}", stick.id, stick.image.display());
            }
        }
        ("add", [path] | [path, _, _]) if args.len() == 1 || args[1] == "--size" => {
            let bytes = size(args.get(2).map(String::as_str))?;
            let image = std::path::absolute(path)?;
            if sticks.iter().any(|stick| stick.image == image) {
                return Err(io::Error::other(format!("{} is already plugged in", image.display())));
            }
            if !image.is_file() {
                create(&image, bytes)?;
            }
            let id = (0..).map(|n| format!("usb{n}")).find(|id| sticks.iter().all(|stick| stick.id != *id)).expect("available USB ID");
            let node = format!("{id}-disk");
            monitor("blockdev-add", json!({"node-name": node, "driver":"raw","file":{"driver":"file","filename":image}}))?;
            if let Err(error) = monitor("device_add", json!({"driver":"usb-storage","bus":"xhci.0","drive":node,"id":id,"removable":true})) {
                let _ = monitor("blockdev-del", json!({"node-name":node}));
                return Err(error);
            }
            eprintln!("acdev vm: {} is plugged in as {id}", image.display());
            sticks.push(Stick { id, image });
            save(&state, &sticks)?;
        }
        ("remove", [] | [_]) => {
            let selected = if let Some(which) = args.first() {
                let path = std::path::absolute(which)?;
                sticks.iter().position(|stick| stick.id == *which || stick.image == path)
            } else {
                sticks.len().checked_sub(1)
            };
            let at = selected.ok_or_else(|| io::Error::other("no matching USB stick is plugged in"))?;
            let stick = &sticks[at];
            monitor("device_del", json!({"id":stick.id}))?;
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                match monitor("blockdev-del", json!({"node-name":format!("{}-disk", stick.id)})) {
                    Ok(_) => break,
                    Err(error) if Instant::now() >= deadline => return Err(io::Error::other(format!("the guest did not let go of {}: {error}", stick.id))),
                    Err(_) => thread::sleep(Duration::from_millis(200)),
                }
            }
            eprintln!("acdev vm: {} ({}) is unplugged", stick.id, stick.image.display());
            sticks.remove(at);
            save(&state, &sticks)?;
        }
        _ => return Err(io::Error::other("usage: acdev vm usb add IMAGE [--size SIZE] | remove [IMAGE or ID] | list")),
    }
    Ok(0)
}
