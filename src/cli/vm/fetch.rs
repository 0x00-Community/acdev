use std::env;
use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::Command;

use sha2::{Digest, Sha256};

use super::Machine;

const DIST: &str = "https://dl.0x00.community/iso";

fn curl(url: &str, file: Option<&Path>) -> io::Result<String> {
    let mut command = Command::new("curl");
    command.args(["--disable", "--fail", "--silent", "--show-error", "--location", "--retry", "3", "--proto", "=http,https,file"]);
    if let Some(file) = file {
        command.arg("--output").arg(file);
    }
    let result = command.arg("--").arg(url).output()?;
    if !result.status.success() {
        return Err(io::Error::other(format!("{url}: {}", String::from_utf8_lossy(&result.stderr).trim())));
    }
    String::from_utf8(result.stdout).map_err(io::Error::other)
}

fn checksum(path: &Path) -> io::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(super) fn run(machine: &Machine, args: &[String]) -> io::Result<i32> {
    match args {
        [] => {}
        [flag] if flag == "--qcow2" => {}
        [flag] if flag == "--from-iso" => return Err(io::Error::other("fetch --from-iso requires the automated OS installer")),
        _ => return Err(io::Error::other("usage: acdev vm fetch [--qcow2]")),
    }
    let distribution = env::var("ACDEV_VM_DIST").unwrap_or_else(|_| DIST.into());
    let distribution = distribution.trim_end_matches('/');
    let native = machine.arch == "x86_64";
    let pointer = if native { "latest-qcow2".into() } else { format!("latest-qcow2-{}", machine.arch) };
    let name = curl(&format!("{distribution}/{pointer}"), None)?;
    let name = name.trim();
    if !name.ends_with(".qcow2")
        || !name.contains(&machine.arch)
        || !name.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err(io::Error::other(format!("{distribution}/{pointer} names no {} qcow2 image", machine.arch)));
    }
    let images = machine.dir.join("images");
    fs::create_dir_all(&images)?;
    let image = images.join(name);
    let url = format!("{distribution}/{name}");
    let expected = curl(&format!("{url}.sha256"), None)?;
    let expected = expected.split_whitespace().next().unwrap_or("");
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(io::Error::other(format!("{url}.sha256 has no valid SHA-256")));
    }
    if !image.is_file() || !checksum(&image)?.eq_ignore_ascii_case(expected) {
        eprintln!("acdev vm: downloading {url}");
        let part = tempfile::NamedTempFile::new_in(&images)?;
        curl(&url, Some(part.path()))?;
        let actual = checksum(part.path())?;
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(io::Error::other(format!("{name}: SHA-256 is {actual}, not {expected}")));
        }
        part.persist(&image)?;
    }
    let latest = if native { "latest".into() } else { format!("latest-{}", machine.arch) };
    let mut marker = tempfile::NamedTempFile::new_in(&images)?;
    writeln!(marker, "{name}")?;
    marker.persist(images.join(latest))?;
    println!("{}", image.display());
    Ok(0)
}
