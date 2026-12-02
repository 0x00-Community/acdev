use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, SystemTime};

use serde_json::Value;

use super::{Machine, devd::Devd, files, shell_quote};

const BIN: &str = "/opt/acdev/bin";

#[derive(PartialEq, Eq)]
struct Input {
    path: PathBuf,
    modified: SystemTime,
    len: u64,
}

fn snapshot(dir: &Path, out: &mut Vec<Input>) -> io::Result<()> {
    let mut entries = fs::read_dir(dir)?.collect::<io::Result<Vec<_>>>()?;
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        if matches!(entry.file_name().to_str(), Some(".git" | "target" | "node_modules")) {
            continue;
        }
        if entry.file_type()?.is_dir() {
            snapshot(&entry.path(), out)?;
        } else if entry.file_type()?.is_file() {
            let metadata = entry.metadata()?;
            out.push(Input { path: entry.path(), modified: metadata.modified()?, len: metadata.len() });
        }
    }
    Ok(())
}

fn cargo(dir: &Path, bins: &[&str], profile: &str, stopped: &AtomicBool) -> io::Result<BTreeMap<String, PathBuf>> {
    let mut command = Command::new("cargo");
    command.current_dir(dir).args(["build", "--profile", profile, "--message-format", "json-render-diagnostics"]);
    for name in bins {
        command.args(["--bin", name]);
    }
    let mut child = command.stdout(Stdio::piped()).spawn()?;
    let stdout = child.stdout.take().expect("piped cargo output");
    let reader = thread::spawn(move || {
        let mut built = BTreeMap::new();
        for line in BufReader::new(stdout).lines() {
            let line = line?;
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if message["reason"] == "compiler-artifact"
                && message["target"]["kind"].as_array().is_some_and(|kinds| kinds.iter().any(|kind| kind == "bin"))
                && let (Some(name), Some(exe)) = (message["target"]["name"].as_str(), message["executable"].as_str())
            {
                built.insert(name.to_owned(), PathBuf::from(exe));
            } else if let Some(rendered) = message["message"]["rendered"].as_str() {
                eprint!("{rendered}");
            }
        }
        Ok::<_, io::Error>(built)
    });
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if stopped.load(Ordering::Relaxed) {
            let _ = child.kill();
            return Err(io::Error::new(io::ErrorKind::Interrupted, "Cargo build interrupted"));
        }
        thread::sleep(Duration::from_millis(150));
    };
    let mut built = reader.join().map_err(|_| io::Error::other("Cargo output reader stopped"))??;
    if !status.success() {
        return Err(io::Error::other(format!("cargo build exited with {status}")));
    }
    if !bins.is_empty() {
        built.retain(|name, _| bins.contains(&name.as_str()));
    }
    if built.is_empty() || !bins.iter().all(|name| built.contains_key(*name)) {
        return Err(io::Error::other("cargo built no requested binary"));
    }
    Ok(built)
}

pub(super) fn run(machine: &Machine, args: &[String]) -> io::Result<i32> {
    let mut dir = None;
    let mut bins = Vec::new();
    let mut run = None;
    let mut profile = None;
    let mut args = args.iter().map(String::as_str);
    while let Some(arg) = args.next() {
        match arg {
            "--bin" => bins
                .extend(args.next().ok_or_else(|| io::Error::other("--bin expects a binary name"))?.split(',').map(str::trim).filter(|name| !name.is_empty())),
            "--run" => run = Some(args.next().ok_or_else(|| io::Error::other("--run expects a command"))?),
            "--profile" => profile = Some(args.next().ok_or_else(|| io::Error::other("--profile expects a Cargo profile"))?),
            value if !value.starts_with('-') && dir.is_none() => dir = Some(value),
            _ => return Err(io::Error::other(format!("vm dev: invalid argument {arg}"))),
        }
    }
    let dir = fs::canonicalize(dir.unwrap_or("."))?;
    let manifest = fs::read_to_string(dir.join("Cargo.toml"))?;
    let profile = profile.unwrap_or_else(|| if manifest.lines().any(|line| line.trim() == "[profile.guest]") { "guest" } else { "release" });
    machine.running()?;
    let stopped = Arc::new(AtomicBool::new(false));
    let signal = stopped.clone();
    ctrlc::set_handler(move || signal.store(true, Ordering::Relaxed)).map_err(io::Error::other)?;
    let mut pid = None;
    eprintln!("acdev vm: watching {}; Ctrl+C stops the program", dir.display());
    let result = (|| {
        let mut before = None;
        while !stopped.load(Ordering::Relaxed) {
            let mut current = Vec::new();
            snapshot(&dir, &mut current)?;
            if before.as_ref() != Some(&current) {
                before = Some(current);
                match cargo(&dir, &bins, profile, &stopped) {
                    Ok(binaries) if !stopped.load(Ordering::Relaxed) => {
                        if let Some(old) = pid.take() {
                            let _ = Devd::connect(machine).and_then(|client| client.kill(old, false));
                        }
                        let mapped: Vec<_> = binaries.iter().map(|(name, local)| (local.as_path(), format!("{BIN}/{name}"))).collect();
                        files::upload(machine, mapped.iter().map(|(path, remote)| (*path, remote.as_str())))?;
                        let first = shell_quote(binaries.first_key_value().expect("nonempty binaries").0);
                        let command = format!("export PATH={BIN}:$PATH; {}", run.unwrap_or(&first));
                        let (new, log) = Devd::connect(machine)?.detach(&command)?;
                        pid = Some(new);
                        eprintln!("acdev vm: running as process group {new} (guest:{log})");
                        let guest = machine.clone();
                        let log = shell_quote(&log);
                        thread::spawn(move || {
                            let _ = Devd::connect(&guest).and_then(|client| client.run(&format!("exec tail -n +1 -F --pid={new} -- {log} 2>/dev/null"), false));
                        });
                    }
                    Ok(_) => break,
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => break,
                    Err(error) => eprintln!("acdev vm: {error}; the previous guest process keeps running if one was started"),
                }
            }
            thread::sleep(Duration::from_secs(1));
        }
        Ok(0)
    })();
    if let Some(pid) = pid {
        let _ = Devd::connect(machine).and_then(|client| client.kill(pid, false));
    }
    result
}
