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

fn download(directory: &Path, distribution: &str, name: &str, image: &Path) -> io::Result<()> {
    let url = format!("{distribution}/{name}");
    let expected = curl(&format!("{url}.sha256"), None)?;
    let expected = expected.split_whitespace().next().unwrap_or("");
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(io::Error::other(format!("{url}.sha256 has no valid SHA-256")));
    }
    if !image.is_file() || !checksum(image)?.eq_ignore_ascii_case(expected) {
        eprintln!("acdev vm: downloading {url}");
        let part = tempfile::NamedTempFile::new_in(directory)?;
        curl(&url, Some(part.path()))?;
        let actual = checksum(part.path())?;
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(io::Error::other(format!("{name}: SHA-256 is {actual}, not {expected}")));
        }
        part.persist(image)?;
    }
    Ok(())
}

fn valid(name: &str, arch: &str, suffix: &str) -> bool {
    name.ends_with(suffix)
        && name.contains(arch)
        && name.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn timestamp(name: &str) -> Option<&str> {
    name.as_bytes()
        .windows(16)
        .position(|window| {
            window[..8].iter().all(u8::is_ascii_digit) && window[8] == b'T' && window[9..15].iter().all(u8::is_ascii_digit) && window[15] == b'Z'
        })
        .and_then(|offset| name.get(offset..offset + 16))
}

pub(super) fn run(machine: &Machine, args: &[String]) -> io::Result<i32> {
    let mode = match args {
        [] => "newest",
        [flag] if flag == "--qcow2" => "qcow2",
        [flag] if flag == "--from-iso" => "iso",
        _ => return Err(io::Error::other("usage: acdev vm fetch [--qcow2 | --from-iso]")),
    };
    let distribution = env::var("ACDEV_VM_DIST").unwrap_or_else(|_| DIST.into());
    let distribution = distribution.trim_end_matches('/');
    let native = machine.arch == "x86_64";
    let pointer = if native { "latest-qcow2".into() } else { format!("latest-qcow2-{}", machine.arch) };
    let iso_pointer = if native { "latest".into() } else { format!("latest-{}", machine.arch) };
    let qcow = (mode != "iso").then(|| curl(&format!("{distribution}/{pointer}"), None).ok()).flatten().unwrap_or_default();
    let qcow = qcow.trim();
    let qcow = valid(qcow, &machine.arch, ".qcow2").then_some(qcow);
    let iso = (mode != "qcow2")
        .then(|| {
            let current = curl(&format!("{distribution}/{iso_pointer}"), None);
            if !native && current.is_err() { curl(&format!("{distribution}/latest"), None) } else { current }
        })
        .and_then(Result::ok)
        .unwrap_or_default();
    let iso = iso.trim();
    let iso = valid(iso, &machine.arch, ".iso").then_some(iso);
    let use_iso = mode == "iso" || iso.is_some_and(|name| qcow.is_none() || timestamp(name) > qcow.and_then(timestamp));
    let images = machine.dir.join("images");
    fs::create_dir_all(&images)?;
    let lock = fs::OpenOptions::new().create(true).truncate(false).write(true).open(images.join("fetch.lock"))?;
    lock.lock()?;
    let name = if use_iso {
        let iso = iso.ok_or_else(|| io::Error::other(format!("{distribution}/{iso_pointer} names no {} ISO", machine.arch)))?;
        let filename = format!("{}.from-iso.qcow2", iso.trim_end_matches(".iso"));
        let image = images.join(&filename);
        if !image.is_file() {
            let file = images.join(iso);
            download(&images, distribution, iso, &file)?;
            super::install::run(machine, &file, &image)?;
        }
        filename
    } else {
        let name = qcow.ok_or_else(|| io::Error::other(format!("{distribution}/{pointer} names no {} qcow2 image", machine.arch)))?;
        download(&images, distribution, name, &images.join(name))?;
        name.to_owned()
    };
    let latest = if native { "latest".into() } else { format!("latest-{}", machine.arch) };
    let mut marker = tempfile::NamedTempFile::new_in(&images)?;
    writeln!(marker, "{name}")?;
    marker.persist(images.join(latest))?;
    #[cfg(unix)]
    if native {
        let link = tempfile::tempdir_in(&images)?;
        let staged = link.path().join("latest.qcow2");
        std::os::unix::fs::symlink(&name, &staged)?;
        fs::rename(staged, images.join("latest.qcow2"))?;
    }
    println!("{}", images.join(name).display());
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_flat_and_architecture_specific() {
        assert!(valid("dopameos-20261203T000000Z-aarch64.iso", "aarch64", ".iso"));
        assert!(!valid("../dopameos-aarch64.iso", "aarch64", ".iso"));
        assert!(!valid("dopameos-x86_64.iso", "aarch64", ".iso"));
    }

    #[test]
    fn iso_priority_uses_the_utc_build_timestamp() {
        let iso = "dopameos-20261203T000000Z-x86_64.iso";
        let qcow = "dopameos-20261202T235959Z-x86_64.qcow2";
        assert!(timestamp(iso) > timestamp(qcow));
        assert_eq!(timestamp("old.qcow2"), None);
    }
}
