use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

use super::Machine;
use super::devd::{Devd, integer};

fn join_remote(parent: &str, name: &str) -> String {
    format!("{}/{name}", parent.trim_end_matches('/'))
}

fn frame_file(devd: &mut Devd, source: &Path, remote: &str, buffer: &mut [u8]) -> io::Result<()> {
    let metadata = source.symlink_metadata()?;
    if metadata.is_dir() {
        let mut entries = fs::read_dir(source)?.collect::<io::Result<Vec<_>>>()?;
        entries.sort_by_key(fs::DirEntry::file_name);
        for entry in entries {
            let remote = join_remote(remote, &entry.file_name().to_string_lossy());
            frame_file(devd, &entry.path(), &remote, buffer)?;
        }
        return Ok(());
    }
    if metadata.is_symlink() {
        send_file_header(devd, 0o120777, remote)?;
        devd.send(b'D', fs::read_link(source)?.to_string_lossy().as_bytes())?;
        return devd.send(b'E', &[]);
    }
    if !metadata.is_file() {
        return Err(io::Error::other(format!("not a regular file: {}", source.display())));
    }
    let mut file = File::open(source)?;
    #[cfg(unix)]
    let executable = {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    };
    #[cfg(windows)]
    let executable = {
        use std::io::{Seek, SeekFrom};
        let mut magic = [0; 4];
        let count = file.read(&mut magic)?;
        file.seek(SeekFrom::Start(0))?;
        (count >= 2 && &magic[..2] == b"#!") || magic == *b"\x7fELF"
    };
    send_file_header(devd, if executable { 0o755 } else { 0o644 }, remote)?;
    loop {
        let count = file.read(buffer)?;
        if count == 0 {
            break;
        }
        devd.send(b'D', &buffer[..count])?;
    }
    devd.send(b'E', &[])
}

fn send_file_header(devd: &mut Devd, mode: u32, remote: &str) -> io::Result<()> {
    let mut body = mode.to_le_bytes().to_vec();
    body.extend_from_slice(remote.as_bytes());
    devd.send(b'P', &body)
}

pub(super) fn push(machine: &Machine, local: &str, remote: Option<&str>) -> io::Result<i32> {
    machine.running()?;
    let local = std::path::absolute(local)?;
    let name = local.file_name().ok_or_else(|| io::Error::other("local source needs a file name"))?.to_string_lossy();
    let to = match remote {
        None => join_remote("/opt/acdev", &name),
        Some(remote)
            if !local.is_dir() && (remote.ends_with('/') || Devd::connect(machine)?.run(&format!("test -d {}", super::shell_quote(remote)), false)? == 0) =>
        {
            join_remote(remote, &name)
        }
        Some(remote) => remote.to_owned(),
    };
    upload(machine, [(local.as_path(), to.as_str())])?;
    eprintln!("acdev vm: {} -> guest:{to}", local.display());
    Ok(0)
}

pub(super) fn upload<'a>(machine: &Machine, files: impl IntoIterator<Item = (&'a Path, &'a str)>) -> io::Result<()> {
    let mut devd = Devd::connect(machine)?;
    let mut buffer = vec![0; 1 << 20];
    for (local, remote) in files {
        frame_file(&mut devd, local, remote, &mut buffer)?;
    }
    devd.send(b'Z', &[])?;
    if devd.receive()?.0 != b'O' {
        return Err(io::Error::other("unexpected acdevd response to push"));
    }
    Ok(())
}

fn landing(target: &Path, name: &str) -> io::Result<PathBuf> {
    if name.is_empty() {
        return Ok(target.to_owned());
    }
    let path = Path::new(name);
    if !path.components().all(|component| matches!(component, Component::Normal(_))) {
        return Err(io::Error::other(format!("acdevd: invalid pulled file name {name:?}")));
    }
    let mut base = target.to_owned();
    for part in path.components() {
        if let Ok(metadata) = fs::symlink_metadata(&base)
            && metadata.is_symlink()
        {
            return Err(io::Error::other(format!("pull destination traverses a symbolic link: {}", base.display())));
        }
        base.push(part);
    }
    Ok(base)
}

fn receive_file(devd: &mut Devd, target: &Path, header: &[u8]) -> io::Result<()> {
    let (permissions, name) = header.split_at_checked(4).ok_or_else(|| io::Error::other("invalid acdevd file header"))?;
    let target = landing(target, std::str::from_utf8(name).map_err(io::Error::other)?)?;
    let parent = target.parent().ok_or_else(|| io::Error::other("invalid pull destination"))?;
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    loop {
        let (kind, body) = devd.receive()?;
        match kind {
            b'D' => file.write_all(&body)?,
            b'E' => break,
            _ => return Err(io::Error::other("unexpected acdevd response inside a pulled file")),
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = u32::from_le_bytes(integer(permissions)?) & 0o777;
        file.as_file().set_permissions(fs::Permissions::from_mode(mode))?;
    }
    #[cfg(windows)]
    let _ = permissions;
    file.persist(target)?;
    Ok(())
}

pub(super) fn pull(machine: &Machine, remote: &str, local: Option<&str>) -> io::Result<i32> {
    machine.running()?;
    let name =
        remote.trim_end_matches('/').rsplit('/').next().filter(|name| !name.is_empty()).ok_or_else(|| io::Error::other("remote source needs a file name"))?;
    let mut target = std::path::absolute(local.unwrap_or(name))?;
    if local.is_some() && target.is_dir() {
        target.push(name);
    }
    let mut devd = Devd::connect(machine)?;
    devd.send(b'G', remote.as_bytes())?;
    loop {
        let (kind, body) = devd.receive()?;
        match kind {
            b'P' => receive_file(&mut devd, &target, &body)?,
            b'O' => {
                let files = u32::from_le_bytes(integer(&body)?);
                eprintln!("acdev vm: guest:{remote} -> {} ({files} file{})", target.display(), if files == 1 { "" } else { "s" });
                return Ok(0);
            }
            _ => return Err(io::Error::other("unexpected acdevd response to pull")),
        }
    }
}
