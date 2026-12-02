use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs;
use std::io;
use std::path::Path;

use regex::Regex;

use super::{Machine, devd::Devd, files, shell_quote};

const REMOTE: &str = "/opt/acdev/provision";
const PATH_FLAGS: &[&str] =
    &["acdes", "acdes-bin", "acdes-bins", "libacde", "harness", "kernel-pkgs", "pkgs", "system-agent-bin", "manager-node", "proxy-bin", "btvirt"];
const SWITCHES: &[&str] = &["no-wifi", "no-bluetooth", "no-battery", "no-restart"];

fn copy(source: &Path, target: &Path) -> io::Result<()> {
    let metadata = source.symlink_metadata()?;
    if metadata.is_dir() {
        fs::create_dir_all(target)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy(&entry.path(), &target.join(entry.file_name()))?;
        }
    } else if metadata.is_file() {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(source, target)?;
    } else if metadata.is_symlink() {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let link = fs::read_link(source)?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(link, target)?;
        #[cfg(windows)]
        if source.is_dir() {
            std::os::windows::fs::symlink_dir(link, target)?;
        } else {
            std::os::windows::fs::symlink_file(link, target)?;
        }
    } else {
        return Err(io::Error::other(format!("unsupported provision file {}", source.display())));
    }
    Ok(())
}

fn packages(from: &Path, stage: &Path, kernel: bool) -> io::Result<()> {
    let mut versions = BTreeSet::new();
    let mut count = 0;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(archive) = name.to_str().and_then(|name| name.strip_suffix(".pkg.tar.zst")) else {
            continue;
        };
        if kernel {
            let mut fields = archive.rsplitn(4, '-');
            let (Some(_arch), Some(release), Some(version), Some(package)) = (fields.next(), fields.next(), fields.next(), fields.next()) else {
                continue;
            };
            if !package.starts_with("linux-ackernel-") || matches!(package, "linux-ackernel-headers" | "linux-ackernel-drivers") {
                continue;
            }
            versions.insert(format!("{version}-{release}"));
        }
        copy(&entry.path(), &stage.join(&name))?;
        count += 1;
    }
    if count == 0 || kernel && versions.len() != 1 {
        return Err(io::Error::other(format!(
            "{} needs {}",
            from.display(),
            if kernel { "one matching kernel-module package version" } else { "at least one .pkg.tar.zst package" }
        )));
    }
    if let Some(version) = versions.first() {
        fs::write(stage.join("version"), format!("{version}\n"))?;
    }
    Ok(())
}

fn stage_acdes(stage: &Path, flags: &BTreeMap<&str, &str>) -> io::Result<()> {
    let binaries = ["acdes-bin", "acdes-bins", "system-agent-bin", "manager-node", "proxy-bin"];
    let Some(repo) = flags.get("acdes").map(Path::new) else {
        if binaries.iter().any(|flag| flags.contains_key(flag)) {
            return Err(io::Error::other("acdes binaries need --acdes with the repository PKGBUILD"));
        }
        return Ok(());
    };
    if !flags.contains_key("acdes-bin") && !flags.contains_key("acdes-bins") {
        return Err(io::Error::other("--acdes needs --acdes-bins DIR or --acdes-bin FILE"));
    }
    let pkgbuild = repo.join("packaging/arch/PKGBUILD");
    let manifest = fs::read_to_string(&pkgbuild)?;
    copy(&pkgbuild, &stage.join("acdes/PKGBUILD"))?;
    let sources = stage.join("acdes/src/acdes");
    copy(&repo.join("packaging"), &sources.join("packaging"))?;
    let references = Regex::new(r"\$\{?srcdir\}?/acdes/([A-Za-z0-9._@/*-]+)").map_err(io::Error::other)?;
    let mut paths = BTreeSet::new();
    for item in references.captures_iter(&manifest) {
        let name = item.get(1).expect("PKGBUILD path capture").as_str();
        let name = name.split_once('*').map_or(name, |(prefix, _)| prefix.rsplit_once('/').map_or("", |(dir, _)| dir));
        let name = name.trim_end_matches('/');
        if !name.is_empty() && !name.split('/').any(|part| part == "..") {
            paths.insert(name);
        }
    }
    for name in paths {
        if name != "packaging" && !name.starts_with("packaging/") {
            copy(&repo.join(name), &sources.join(name))?;
        }
    }
    let release = stage.join("acdes/src/target/release");
    fs::create_dir_all(&release)?;
    if let Some(dir) = flags.get("acdes-bins") {
        copy(Path::new(dir), &release)?;
    }
    for (flag, name) in [("acdes-bin", "acdes"), ("system-agent-bin", "system-agent"), ("manager-node", "libacde_manager_node.so"), ("proxy-bin", "proxy")] {
        if let Some(source) = flags.get(flag) {
            copy(Path::new(source), &release.join(name))?;
        }
    }
    let pattern = Regex::new(r"\$\(_target\)/release/([A-Za-z0-9._-]+)").map_err(io::Error::other)?;
    for found in pattern.captures_iter(&manifest) {
        if !release.join(&found[1]).is_file() {
            return Err(io::Error::other(format!("acdes PKGBUILD needs {}; supply --acdes-bins DIR", &found[1])));
        }
    }
    let license = stage.join("acdes/src/libacde/LICENSE");
    fs::create_dir_all(license.parent().expect("license parent"))?;
    if let Some(source) = flags.get("libacde") {
        copy(&Path::new(source).join("LICENSE"), &license)?;
    } else {
        fs::write(license, "")?;
    }
    Ok(())
}

fn stage_hardware(stage: &Path, flags: &BTreeMap<&str, &str>) -> io::Result<()> {
    let target = stage.join("hw");
    fs::create_dir_all(&target)?;
    let mut on = String::new();
    let mut off = String::new();
    let mut packages = String::new();
    for (flag, unit, needs) in [
        ("no-wifi", "acdev-wifi.service", "hostapd\ndnsmasq\niw\n"),
        ("no-bluetooth", "acdev-bt.service", "bluez\nbluez-utils\n"),
        ("no-battery", "acdev-battery.service", "upower\n"),
    ] {
        let target = if flags.contains_key(flag) {
            &mut off
        } else {
            packages.push_str(needs);
            &mut on
        };
        target.push_str(unit);
        target.push('\n');
    }
    for (name, data) in [("on", on), ("off", off), ("packages", packages)] {
        fs::write(target.join(name), data)?;
    }
    if let Some(path) = flags.get("btvirt") {
        copy(Path::new(path), &target.join("btvirt"))?;
    }
    Ok(())
}

const TOOL_FILES: &[(&str, &str, u32)] = &[
    ("usr/lib/acdev/acdev-battery", include_str!("guest-assets/acdev-battery"), 0o755),
    ("usr/lib/acdev/acdev-bt", include_str!("guest-assets/acdev-bt"), 0o755),
    ("usr/lib/acdev/acdev-btvirt-build", include_str!("guest-assets/acdev-btvirt-build"), 0o755),
    ("usr/lib/acdev/acdev-dev-sudo", include_str!("guest-assets/acdev-dev-sudo"), 0o755),
    ("usr/lib/acdev/acdev-wifi", include_str!("guest-assets/acdev-wifi"), 0o755),
    ("usr/lib/systemd/system/acdevd.service", include_str!("guest-assets/acdevd.service"), 0o644),
    ("usr/lib/systemd/system/acdev-agent.service", include_str!("guest-assets/acdev-agent.service"), 0o644),
    ("usr/lib/systemd/system/acdev-battery.service", include_str!("guest-assets/acdev-battery.service"), 0o644),
    ("usr/lib/systemd/system/acdev-bt.service", include_str!("guest-assets/acdev-bt.service"), 0o644),
    ("usr/lib/systemd/system/acdev-wifi.service", include_str!("guest-assets/acdev-wifi.service"), 0o644),
];

fn guest_binary(machine: &Machine, name: &str, variable: &str) -> Option<std::path::PathBuf> {
    if let Some(explicit) = env::var_os(variable) {
        return Some(explicit.into());
    }
    let candidate = env::current_exe().ok()?.with_file_name(format!("{name}-{}", machine.arch));
    candidate.is_file().then_some(candidate)
}

fn stage_tools(machine: &Machine, stage: &Path) -> io::Result<()> {
    let devd = guest_binary(machine, "acdevd", "ACDEV_DEVD")
        .ok_or_else(|| io::Error::other(format!("provide ACDEV_DEVD with an acdevd binary for Linux {}", machine.arch)))?;
    let agent = guest_binary(machine, "acdev-agent", "ACDEV_AGENT");
    let root = stage.join("tools/root");
    let mut size = 0;
    for (name, text, mode) in TOOL_FILES {
        if name.ends_with("/acdev-agent.service") && agent.is_none() {
            continue;
        }
        let dest = root.join(name);
        fs::create_dir_all(dest.parent().expect("tool parent"))?;
        fs::write(&dest, text)?;
        size += text.len() as u64;
        permissions(&dest, *mode)?;
    }
    for (name, path) in [("acdevd", Some(devd)), ("acdev-agent", agent)] {
        if let Some(path) = path {
            let dest = root.join("usr/bin").join(name);
            copy(&path, &dest)?;
            size += dest.metadata()?.len();
            permissions(&dest, 0o755)?;
        }
    }
    let version = env!("CARGO_PKG_VERSION");
    let date = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    let info = format!(
        "pkgname = acdev-guest-tools\npkgbase = acdev-guest-tools\npkgver = {version}-1\npkgdesc = Development tools for Dopame OS guests\nurl = https://github.com/0x00-Community/acdev\nbuilddate = {date}\npackager = acdev\nsize = {size}\narch = {}\nlicense = AGPL-3.0-only\noptdepend = gdb: user stacks for guest diagnostics\n",
        machine.arch
    );
    fs::write(root.join(".PKGINFO"), info)?;
    fs::write(stage.join("tools/version"), format!("{version}\n"))?;
    Ok(())
}

fn permissions(path: &Path, mode: u32) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    }
    #[cfg(windows)]
    let _ = (path, mode);
    Ok(())
}

pub(super) fn run(machine: &Machine, args: &[String]) -> io::Result<i32> {
    let mut flags = BTreeMap::new();
    let mut args = args.iter().map(String::as_str);
    while let Some(arg) = args.next() {
        let name = arg.strip_prefix("--").unwrap_or(arg);
        if name == "dopame" {
            return Err(io::Error::other("--dopame was removed; use --pkgs DIR with the Dopame package"));
        }
        let value = if SWITCHES.contains(&name) {
            ""
        } else if name == "user" || PATH_FLAGS.contains(&name) {
            args.next().ok_or_else(|| io::Error::other(format!("--{name} expects a value")))?
        } else {
            return Err(io::Error::other(format!("unknown provision option {arg}")));
        };
        flags.insert(name, value);
    }
    let user = flags.get("user").copied().unwrap_or("tester");
    if user.is_empty() || user.starts_with('-') || user.contains([':', '\n', '\r']) {
        return Err(io::Error::other("--user expects a valid login name"));
    }
    machine.running()?;
    if Devd::connect(machine)?.run("command -v pacman >/dev/null", false)? != 0 {
        return Err(io::Error::other("vm provision is for Arch guests with pacman"));
    }
    let lock = fs::OpenOptions::new().write(true).create(true).truncate(false).open(machine.state("provision.lock"))?;
    lock.lock()?;
    let stage = tempfile::tempdir()?;
    stage_acdes(stage.path(), &flags)?;
    stage_hardware(stage.path(), &flags)?;
    stage_tools(machine, stage.path())?;
    for (flag, dest) in [("pkgs", "pkgs"), ("kernel-pkgs", "kernel")] {
        if let Some(source) = flags.get(flag) {
            packages(Path::new(source), &stage.path().join(dest), dest == "kernel")?;
        }
    }
    if let Some(harness) = flags.get("harness") {
        copy(Path::new(harness), &stage.path().join("harness/dopame-harness"))?;
    }
    fs::write(stage.path().join("provision.sh"), include_str!("provision.sh"))?;
    let password = env::var("ACDEV_VM_PASSWORD").ok().filter(|value| !value.is_empty()).unwrap_or_else(|| "dopame-dev".into());

    let code = Devd::connect(machine)?.run(&format!("rm -rf -- {REMOTE}"), false)?;
    if code != 0 {
        return Err(io::Error::other(format!("could not prepare {REMOTE}")));
    }
    files::upload(machine, [(stage.path(), REMOTE)])?;
    let remote_password = format!("{REMOTE}/password");
    let mut client = Devd::connect(machine)?;
    let mut header = 0o600_u32.to_le_bytes().to_vec();
    header.extend_from_slice(remote_password.as_bytes());
    client.send(b'P', &header)?;
    client.send(b'D', format!("{password}\n").as_bytes())?;
    client.send(b'E', &[])?;
    client.send(b'Z', &[])?;
    if client.receive()?.0 != b'O' {
        return Err(io::Error::other("could not stage provision credentials"));
    }
    drop(client);
    let restart = u8::from(!flags.contains_key("no-restart"));
    let result = Devd::connect(machine).and_then(|client| client.run(&format!("/bin/bash {REMOTE}/provision.sh {} {restart}", shell_quote(user)), false));
    if result.is_err()
        && let Ok(client) = Devd::connect(machine)
    {
        let _ = client.run(&format!("rm -f -- {remote_password}"), false);
    }
    result
}
