//! A runtime inside a macOS app bundle runs the desktop that the bundle's Info.plist names.
//!
//! dopame's `scripts/release/macos.ts` builds such a bundle: this binary is `Contents/MacOS/<name>`,
//! the desktop package lies in `Contents/Resources/packages`, Bun in `Contents/Helpers` (where code
//! signing expects helper programs) and `AcdeDesktop` in Info.plist is the desktop's id. Finder starts the bundle with no arguments and a
//! bare environment, so the bundle sets up here what `acdev dev` sets up for a development session:
//! where packages are, the Bun the desktop backend runs under, the places folder, and a log file in
//! place of the terminal. Nothing in here runs for a binary outside a bundle or a bundle without
//! `AcdeDesktop`.

use objc2_foundation::{NSBundle, NSString};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};

/// The launcher commands and runtime flags that keep their meaning inside a bundle.
const OWN_COMMANDS: [&str; 10] = ["app", "desktop", "lock", "service", "run", "doctor", "--version", "-V", "--help", "-h"];

struct Bundle {
    /// The bundle's `Contents` folder.
    contents: PathBuf,
    /// `CFBundleName`: names the places and log folders.
    name: String,
    /// `AcdeDesktop`: the id of the desktop to run.
    desktop: String,
}

impl Bundle {
    fn current() -> Option<Bundle> {
        let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
        let macos = exe.parent()?;
        let contents = macos.parent()?;
        let app = contents.parent()?;
        let in_bundle =
            macos.file_name()? == "MacOS" && contents.file_name()? == "Contents" && app.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("app"));
        if !in_bundle {
            return None;
        }
        let main = NSBundle::mainBundle();
        let text = |key: &str| {
            let value = main.objectForInfoDictionaryKey(&NSString::from_str(key))?;
            let value = value.downcast::<NSString>().ok()?.to_string();
            (!value.is_empty()).then_some(value)
        };
        let desktop = text("AcdeDesktop")?;
        let name = text("CFBundleName").unwrap_or_else(|| desktop.clone());
        Some(Bundle { contents: contents.to_path_buf(), name, desktop })
    }

    fn resources(&self) -> PathBuf {
        self.contents.join("Resources")
    }

    fn helpers(&self) -> PathBuf {
        self.contents.join("Helpers")
    }
}

/// The arguments to run with: `desktop <AcdeDesktop>` plus the given flags when this binary is a
/// bundle's and was not given a command of its own (`--version`, `doctor`, `app <id>`, …), else
/// `None`. Must run first in `main`, before any thread starts: it sets environment variables and
/// points stdout and stderr at the bundle's log file.
pub fn arguments(args: &[String]) -> Option<Vec<String>> {
    let given = args.get(1).map(String::as_str);
    if given.is_some_and(|first| OWN_COMMANDS.contains(&first) || !first.starts_with('-')) {
        return None;
    }
    let bundle = Bundle::current()?;
    let home = std::env::var_os("HOME").filter(|home| !home.is_empty()).map(PathBuf::from)?;
    // Finder used to pass -psn_<process serial number>; the launcher would refuse it as a flag.
    let flags = args.iter().skip(1).filter(|arg| !arg.starts_with("-psn_")).cloned();
    let log = log_file(&home, &bundle.name);
    set_up(&bundle, &home);
    if let Some(log) = log {
        redirect(&log);
    }
    Some([String::from(args.first().map_or("acdev", String::as_str)), "desktop".into(), bundle.desktop.clone()].into_iter().chain(flags).collect())
}

fn set_up(bundle: &Bundle, home: &Path) {
    let prepend = |var: &str, dir: PathBuf| {
        let mut dirs = vec![dir];
        if let Some(current) = std::env::var_os(var) {
            dirs.extend(std::env::split_paths(&current));
        }
        std::env::join_paths(dirs).ok()
    };
    let packages = prepend("ACDE_PATH", bundle.resources().join("packages"));
    let path = prepend("PATH", bundle.helpers());
    let places = places(home, &bundle.name);
    // SAFETY: called from `main` before acde::log::init and before the host window, so no other
    // thread exists yet that could read the environment while it changes.
    unsafe {
        if let Some(packages) = packages {
            std::env::set_var("ACDE_PATH", packages);
        }
        // The desktop backend and app backends run under the bundled Bun (the launcher looks it up on PATH).
        if let Some(path) = path {
            std::env::set_var("PATH", path);
        }
        std::env::set_var("ACDE_RUNTIME", "bun");
        if let Some(places) = places {
            std::env::set_var("ACDE_PLACES", &places);
            for place in acde_dirs::Place::ALL {
                std::env::set_var(place.variable(), places.join(place.fallback()));
            }
        }
    }
}

/// `~/<name>` with Desktop, Documents, Downloads, Music, Pictures and Videos in it: the bundle's
/// pages keep their files there, as `acdev dev`'s pages keep theirs in its places folder, and see
/// none of the user's own folders.
fn places(home: &Path, name: &str) -> Option<PathBuf> {
    let dir = home.join(name);
    let made = DirBuilder::new().recursive(true).mode(0o700).create(&dir);
    if let Err(error) = made {
        eprintln!("acdev: no places folder {}: {error}", dir.display());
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
        assert_eq!(arguments(&["acdev".into()]), None);
        assert_eq!(arguments(&["acdev".into(), "--seconds".into(), "3".into()]), None);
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
