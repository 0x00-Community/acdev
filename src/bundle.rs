//! A runtime inside a macOS app bundle serves the config the bundle carries.
//!
//! dopame's `scripts/release/macos.ts` builds such a bundle: this binary is `Contents/MacOS/<name>`,
//! `Contents/Resources/acdev-win.json` is the serve config (the desktop, `packageDirs` relative to it,
//! `backendRuntime`), Bun lies in `Contents/Helpers` (where code signing expects helper programs).
//! Finder starts the bundle with no arguments and a bare environment, so such a start becomes
//! `acdev-win serve <that config> --places ~/<name>`, with the Bun beside it on PATH, the places
//! folders as the system's XDG user folders, and a log file in place of the terminal. Nothing in here
//! runs for a binary outside a bundle or a bundle without that config.

use objc2_foundation::{NSBundle, NSString};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};

pub const CONFIG: &str = "acdev-win.json";

/// The commands that keep their meaning inside a bundle.
const OWN_COMMANDS: [&str; 5] = ["serve", "--version", "-V", "--help", "-h"];

struct Bundle {
    /// The bundle's `Contents` folder.
    contents: PathBuf,
    /// `CFBundleName`, else the bundle's file name: names the places and log folders.
    name: String,
}

impl Bundle {
    fn current() -> Option<Bundle> {
        let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
        let macos = exe.parent()?;
        let contents = macos.parent()?;
        let app = contents.parent()?;
        let in_bundle =
            macos.file_name()? == "MacOS" && contents.file_name()? == "Contents" && app.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("app"));
        if !in_bundle || !contents.join("Resources").join(CONFIG).is_file() {
            return None;
        }
        let main = NSBundle::mainBundle();
        let named = main.objectForInfoDictionaryKey(&NSString::from_str("CFBundleName")).and_then(|value| value.downcast::<NSString>().ok());
        let name = named.map(|name| name.to_string()).filter(|name| !name.is_empty()).or_else(|| Some(app.file_stem()?.to_string_lossy().into_owned()))?;
        Some(Bundle { contents: contents.to_path_buf(), name })
    }

    fn config(&self) -> PathBuf {
        self.contents.join("Resources").join(CONFIG)
    }

    fn helpers(&self) -> PathBuf {
        self.contents.join("Helpers")
    }
}

/// The arguments to run with: `serve <config> --places <folder>` plus the given flags when this binary
/// is a bundle's and was not given a command of its own (`serve`, `--version`, …), else `None`. Must run
/// first in `main`, before any thread starts: it sets PATH and the XDG user folders and points stdout and
/// stderr at the bundle's log file.
pub fn arguments(args: &[String]) -> Option<Vec<String>> {
    let given = args.get(1).map(String::as_str);
    if given.is_some_and(|first| OWN_COMMANDS.contains(&first) || !first.starts_with('-')) {
        return None;
    }
    let bundle = Bundle::current()?;
    let home = std::env::var_os("HOME").filter(|home| !home.is_empty()).map(PathBuf::from)?;
    // Finder used to pass -psn_<process serial number>; serve would refuse it as a setting.
    let flags = args.iter().skip(1).filter(|arg| !arg.starts_with("-psn_")).cloned();
    let log = log_file(&home, &bundle.name);
    let places = set_up(&bundle, &home);
    if let Some(log) = log {
        redirect(&log);
    }
    let program = String::from(args.first().map_or("acdev-win", String::as_str));
    let mut served = vec![program, "serve".into(), bundle.config().to_string_lossy().into_owned()];
    if let Some(places) = places {
        served.extend(["--places".to_owned(), places.to_string_lossy().into_owned()]);
    }
    Some(served.into_iter().chain(flags).collect())
}

fn set_up(bundle: &Bundle, home: &Path) -> Option<PathBuf> {
    let mut dirs = vec![bundle.helpers()];
    if let Some(current) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&current));
    }
    let path = std::env::join_paths(dirs).ok();
    let places = places(home, &bundle.name);
    // SAFETY: called from `main` before the log and before the host window, so no other thread exists
    // yet that could read the environment while it changes.
    unsafe {
        // The desktop backend and app backends run under the bundled Bun (the launcher looks it up on PATH).
        if let Some(path) = path {
            std::env::set_var("PATH", path);
        }
        if let Some(places) = &places {
            for place in acde_dirs::Place::ALL {
                std::env::set_var(place.variable(), places.join(place.fallback()));
            }
        }
    }
    places
}

/// `~/<name>` with Desktop, Documents, Downloads, Music, Pictures and Videos in it: the bundle's
/// pages keep their files there, as `acde dev`'s pages keep theirs in its places folder, and see
/// none of the user's own folders.
fn places(home: &Path, name: &str) -> Option<PathBuf> {
    let dir = home.join(name);
    let made = DirBuilder::new().recursive(true).mode(0o700).create(&dir);
    if let Err(error) = made {
        eprintln!("acdev-win: no places folder {}: {error}", dir.display());
        return None;
    }
    for place in acde_dirs::Place::ALL {
        let _ = DirBuilder::new().recursive(true).mode(0o700).create(dir.join(place.fallback()));
    }
    Some(dir)
}

/// `~/Library/Logs/<name>/<name>.log`, the previous run's kept as `<name>.previous.log`.
fn log_file(home: &Path, name: &str) -> Option<PathBuf> {
    let dir = home.join("Library").join("Logs").join(name);
    DirBuilder::new().recursive(true).create(&dir).ok()?;
    let log = dir.join(format!("{name}.log"));
    if log.exists() {
        let _ = fs::rename(&log, dir.join(format!("{name}.previous.log")));
    }
    Some(log)
}

/// Finder drops what a bundle writes to stdout and stderr: the runtime's log, the launcher's and
/// what the desktop backend prints all go to the log file instead, children included.
fn redirect(log: &Path) {
    let file: std::io::Result<File> = OpenOptions::new().create(true).append(true).open(log);
    let Ok(file) = file else { return };
    let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
    let fd = file.as_raw_fd();
    // SAFETY: dup2 onto the standard descriptors of this process; `file` stays open until both are made.
    unsafe {
        libc::dup2(fd, libc::STDOUT_FILENO);
        libc::dup2(fd, libc::STDERR_FILENO);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_binary_outside_a_bundle_keeps_its_arguments() {
        assert_eq!(arguments(&["acdev-win".into()]), None);
        assert_eq!(arguments(&["acdev-win".into(), "--seconds".into(), "3".into()]), None);
    }

    #[test]
    fn commands_of_its_own_are_never_taken_over() {
        for command in OWN_COMMANDS {
            assert_eq!(arguments(&["Dopame".into(), command.into()]), None, "{command}");
        }
        assert_eq!(arguments(&["Dopame".into(), "open".into(), "/tmp/x".into()]), None);
    }

    #[test]
    fn places_are_made_private_with_every_public_folder() {
        let home = std::env::temp_dir().join(format!("acdev-bundle-test-{}", std::process::id()));
        let dir = places(&home, "Dopame").unwrap();
        assert_eq!(dir, home.join("Dopame"));
        assert_eq!(fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        for place in acde_dirs::Place::ALL {
            assert!(dir.join(place.fallback()).is_dir(), "{}", place.fallback());
        }
        let log = log_file(&home, "Dopame").unwrap();
        fs::write(&log, "first run").unwrap();
        let again = log_file(&home, "Dopame").unwrap();
        assert_eq!(again, log);
        assert_eq!(fs::read_to_string(home.join("Library/Logs/Dopame/Dopame.previous.log")).unwrap(), "first run");
        fs::remove_dir_all(&home).unwrap();
    }
}
