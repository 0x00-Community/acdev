use flate2::read::GzDecoder;
use std::io;
use std::path::{Path, PathBuf};
use std::{env, fs};
use tempfile::TempDir;

pub(crate) struct Assets {
    pub root: PathBuf,
    embedded: Option<TempDir>,
}

impl Assets {
    pub fn load() -> io::Result<Self> {
        let external = env::var_os("ACDEV_CLI_ROOT").map(PathBuf::from).or_else(|| {
            let exe = env::current_exe().ok()?;
            let root = exe.parent()?.parent()?.join("lib/acdev");
            root.is_dir().then_some(root)
        });
        if let Some(root) = external {
            return Ok(Self { root, embedded: None });
        }
        let temp = tempfile::tempdir()?;
        let data = include_bytes!("../../scripts/cli/assets.tar.gz");
        tar::Archive::new(GzDecoder::new(&data[..])).unpack(temp.path())?;
        Ok(Self { root: temp.path().join("lib/acdev"), embedded: Some(temp) })
    }

    pub fn is_embedded(&self) -> bool {
        self.embedded.is_some()
    }
}

pub(crate) fn copy_new(src: &Path, dest: &Path, created: &mut Vec<PathBuf>) -> Result<(), Box<dyn std::error::Error>> {
    let kind = src.symlink_metadata()?.file_type();
    if !kind.is_dir() && !kind.is_file() {
        return Err(format!("expected a regular project file or directory: {}", src.display()).into());
    }
    if kind.is_dir() {
        fs::create_dir(dest)?;
        created.push(dest.into());
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_new(&entry.path(), &dest.join(entry.file_name()), created)?;
        }
    } else {
        let mut input = fs::File::open(src)?;
        let mut output = fs::File::create_new(dest)?;
        created.push(dest.into());
        io::copy(&mut input, &mut output)?;
        let mut permissions = input.metadata()?.permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            permissions.set_mode((permissions.mode() & 0o777) | 0o200);
        }
        #[cfg(windows)]
        permissions.set_readonly(false);
        output.set_permissions(permissions)?;
    }
    Ok(())
}
