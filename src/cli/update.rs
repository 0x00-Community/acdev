use std::env;
use std::fs;
use std::io::{self, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use deno_semver::Version;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

const DIST: &str = "https://dl.0x00.community/agentcomputer/acdev";
const INDEX: &str = "https://index.crates.io/ac/de/acdev";
const USAGE: &str = "Usage: acdev update [version] [--check] [--yes]";
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
const NOTICE_TIMEOUT: Duration = Duration::from_millis(1500);

pub(crate) const DONE: i32 = 0;
pub(crate) const ERROR: i32 = 1;
pub(crate) const USAGE_ERROR: i32 = 2;
pub(crate) const DECLINED: i32 = 3;
pub(crate) const OUTDATED: i32 = 4;

#[derive(Debug, PartialEq)]
pub(crate) enum Source {
    Installer(PathBuf),
    Cargo(PathBuf),
    Checkout,
    Unknown,
}

pub(crate) fn source(exe: &Path) -> Source {
    let exe = exe.canonicalize().unwrap_or_else(|_| exe.to_path_buf());
    let Some(dir) = exe.parent() else { return Source::Unknown };
    if matches!(dir.file_name().and_then(|name| name.to_str()), Some("bin" | "libexec"))
        && let Some(version) = dir.parent()
        && version.join("lib/acdev").is_dir()
        && let Some(versions) = version.parent()
        && versions.file_name().is_some_and(|name| name == "versions")
        && let Some(root) = versions.parent()
    {
        return Source::Installer(root.to_path_buf());
    }
    if dir.file_name().is_some_and(|name| name == "bin")
        && let Some(root) = dir.parent()
        && [".crates.toml", ".crates2.json"].iter().any(|file| fs::read_to_string(root.join(file)).is_ok_and(|text| text.contains("\"acdev ")))
    {
        return Source::Cargo(root.to_path_buf());
    }
    if exe.ancestors().any(|dir| dir.file_name().is_some_and(|name| name == "target") && dir.parent().is_some_and(|up| up.join("Cargo.toml").is_file())) {
        return Source::Checkout;
    }
    Source::Unknown
}

fn curl(url: &str, timeout: Option<Duration>) -> io::Result<Option<Vec<u8>>> {
    let mut command = Command::new("curl");
    command.args(["--disable", "--fail", "--silent", "--show-error", "--location", "--proto", "=http,https,file"]);
    match timeout {
        Some(limit) => command.arg("--max-time").arg(format!("{:.1}", limit.as_secs_f64())),
        None => command.args(["--retry", "2", "--connect-timeout", "20"]),
    };
    let output = command.arg("--").arg(url).output().map_err(|error| io::Error::other(format!("curl: {error} (acdev update downloads with curl)")))?;
    if output.status.success() {
        return Ok(Some(output.stdout));
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    if (output.status.code() == Some(22) && stderr.contains("404")) || output.status.code() == Some(37) {
        return Ok(None);
    }
    Err(io::Error::other(format!("{url}: {}", stderr.trim())))
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn newer(candidate: &str, current: &str) -> bool {
    match (Version::parse_standard(candidate), Version::parse_standard(current)) {
        (Ok(candidate), Ok(current)) => candidate > current,
        _ => false,
    }
}

struct Release {
    version: String,
    installers: Option<Map<String, Value>>,
}

#[derive(Debug, PartialEq)]
pub(crate) struct Plan {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub script: Option<(String, Vec<u8>)>,
}

impl Plan {
    fn shown(&self) -> String {
        std::iter::once(self.program.as_str()).chain(self.args.iter().map(String::as_str)).collect::<Vec<_>>().join(" ")
    }
}

pub(crate) struct Update {
    pub current: String,
    pub source: Source,
    pub dist: String,
    pub index: String,
    pub windows: bool,
    pub timeout: Option<Duration>,
}

impl Update {
    pub(crate) fn detect() -> Self {
        let setting = |name: &str| env::var(name).ok().filter(|value| !value.is_empty());
        Self {
            current: env!("CARGO_PKG_VERSION").into(),
            source: env::current_exe().map_or(Source::Unknown, |exe| source(&exe)),
            dist: setting("ACDEV_DIST").unwrap_or_else(|| DIST.into()).trim_end_matches('/').into(),
            index: setting("ACDEV_CRATES_INDEX").unwrap_or_else(|| INDEX.into()),
            windows: cfg!(windows),
            timeout: None,
        }
    }

    fn release(&self) -> io::Result<Release> {
        let url = format!("{}/latest.json", self.dist);
        let bytes = curl(&url, self.timeout)?.ok_or_else(|| io::Error::other(format!("{url}: not found")))?;
        let value: Value = serde_json::from_slice(&bytes).map_err(|error| io::Error::other(format!("{url}: {error}")))?;
        let version = value["version"].as_str().filter(|version| Version::parse_standard(version).is_ok());
        let version = version.ok_or_else(|| io::Error::other(format!("{url}: no version in it")))?;
        Ok(Release { version: version.into(), installers: value["installers"].as_object().cloned() })
    }

    fn published(&self) -> io::Result<Vec<String>> {
        let bytes = curl(&self.index, self.timeout)?.ok_or_else(|| io::Error::other(format!("{}: not found", self.index)))?;
        let mut versions: Vec<(Version, String)> = String::from_utf8_lossy(&bytes)
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .filter(|entry| entry["yanked"] != Value::Bool(true))
            .filter_map(|entry| entry["vers"].as_str().map(str::to_owned))
            .filter_map(|text| Version::parse_standard(&text).ok().filter(|version| version.pre.is_empty()).map(|version| (version, text)))
            .collect();
        versions.sort_by(|a, b| a.0.cmp(&b.0));
        Ok(versions.into_iter().map(|(_, text)| text).collect())
    }

    pub(crate) fn newest(&self) -> io::Result<String> {
        match self.source {
            Source::Cargo(_) => self.published()?.pop().ok_or_else(|| io::Error::other(format!("{}: no acdev release in it", self.index))),
            _ => Ok(self.release()?.version),
        }
    }

    fn by_hand(&self, version: &str) -> String {
        if self.windows {
            format!("& ([scriptblock]::Create((irm {}/install.ps1))) -Version {version}", self.dist)
        } else {
            format!("curl -fsSL {}/install.sh | sh -s -- --version {version}", self.dist)
        }
    }

    pub(crate) fn plan(&self, version: &str) -> Result<Plan, String> {
        match &self.source {
            Source::Checkout => Err("this acdev runs from a checkout: update it with git pull and cargo build".into()),
            Source::Unknown => Err(format!(
                "this acdev is not in an install made by the installer or by cargo install, so acdev update cannot replace it; install acdev with: {}",
                self.by_hand(version)
            )),
            Source::Cargo(root) => {
                if !self.published().map_err(|error| error.to_string())?.iter().any(|published| published == version) {
                    return Err(format!("{}: no acdev {version} on crates.io", self.index));
                }
                let cargo = env::var("CARGO").ok().filter(|value| !value.is_empty()).unwrap_or_else(|| "cargo".into());
                let root = root.to_string_lossy().into_owned();
                let args = vec!["install".into(), "--locked".into(), "--root".into(), root, "--version".into(), format!("={version}"), "acdev".into()];
                Ok(Plan { program: cargo, args, env: Vec::new(), script: None })
            }
            Source::Installer(root) => self.installer(root, version),
        }
    }

    fn installer(&self, root: &Path, version: &str) -> Result<Plan, String> {
        let release = self.release().map_err(|error| error.to_string())?;
        if version != release.version {
            let sums = format!("{}/{version}/SHA256SUMS", self.dist);
            if curl(&sums, self.timeout).map_err(|error| error.to_string())?.is_none() {
                return Err(format!("no acdev {version} at {}: {sums} is not there", self.dist));
            }
        }
        let name = if self.windows { "install.ps1" } else { "install.sh" };
        let expected = release.installers.as_ref().and_then(|installers| installers.get(name)).and_then(Value::as_str);
        let Some(expected) = expected.filter(|sum| sum.len() == 64 && sum.bytes().all(|byte| byte.is_ascii_hexdigit())) else {
            return Err(format!(
                "{}/latest.json gives no SHA-256 for {name} (releases made before acdev update have none), so acdev update cannot check the installer; install acdev {version} by hand once: {}",
                self.dist,
                self.by_hand(version)
            ));
        };
        let url = format!("{}/{name}", self.dist);
        let script = curl(&url, self.timeout).map_err(|error| error.to_string())?.ok_or_else(|| format!("{url}: not found"))?;
        let actual = sha256(&script);
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(format!("{url}: SHA-256 is {actual}, but latest.json says {expected}; not running it"));
        }
        let (program, args) = if self.windows {
            ("powershell", vec!["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", name, "-Version", version, "-NoModifyPath"])
        } else {
            ("sh", vec![name, "--version", version, "--no-modify-path"])
        };
        Ok(Plan {
            program: program.into(),
            args: args.into_iter().map(String::from).collect(),
            env: vec![("ACDEV_DIST".into(), self.dist.clone()), ("ACDEV_INSTALL".into(), root.to_string_lossy().into_owned())],
            script: Some((name.into(), script)),
        })
    }

    pub(crate) fn command(&self, wanted: Option<&str>, check: bool, yes: bool, confirm: &mut dyn FnMut(&str) -> Option<bool>) -> i32 {
        let current = &self.current;
        let newest = match self.newest() {
            Ok(newest) => newest,
            Err(error) => {
                eprintln!("acdev update: {error}");
                return ERROR;
            }
        };
        if check {
            if newer(&newest, current) {
                println!("acdev {newest} is out; this is {current}. run acdev update");
                return OUTDATED;
            }
            println!("acdev {current} is the newest");
            return DONE;
        }
        let target = wanted.unwrap_or(&newest);
        if target == current {
            println!("acdev {current} is already {}", if wanted.is_some() { "installed" } else { "the newest" });
            return DONE;
        }
        let plan = match self.plan(target) {
            Ok(plan) => plan,
            Err(error) => {
                eprintln!("acdev update: {error}");
                return ERROR;
            }
        };
        eprintln!("acdev update: acdev {current} -> {target}: {}", plan.shown());
        if !yes {
            match confirm(&format!("Update acdev {current} to {target}? [y/N] ")) {
                Some(true) => {}
                Some(false) => {
                    eprintln!("acdev update: not updated");
                    return DECLINED;
                }
                None => {
                    eprintln!("acdev update: no terminal to ask on; run acdev update --yes to update without asking");
                    return DECLINED;
                }
            }
        }
        match execute(&plan) {
            Ok(()) => {
                eprintln!("acdev update: acdev {target} is installed");
                DONE
            }
            Err(error) => {
                eprintln!("acdev update: {error}");
                ERROR
            }
        }
    }
}

pub(crate) fn execute(plan: &Plan) -> io::Result<()> {
    let scratch = tempfile::Builder::new().prefix("acdev-update-").tempdir()?;
    if let Some((name, bytes)) = &plan.script {
        fs::write(scratch.path().join(name), bytes)?;
    }
    let status = Command::new(&plan.program)
        .args(&plan.args)
        .envs(plan.env.iter().map(|(key, value)| (key, value)))
        .current_dir(scratch.path())
        .status()
        .map_err(|error| io::Error::other(format!("{}: {error}", plan.program)))?;
    if status.success() { Ok(()) } else { Err(io::Error::other(format!("{} exited with {status}", plan.shown()))) }
}

fn ask(question: &str) -> Option<bool> {
    if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return None;
    }
    eprint!("{question}");
    io::stderr().flush().ok()?;
    let mut answer = String::new();
    io::stdin().read_line(&mut answer).ok()?;
    Some(matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes"))
}

pub(crate) fn run(args: &[String]) -> i32 {
    let mut wanted = None;
    let mut check = false;
    let mut yes = false;
    for arg in args {
        match arg.as_str() {
            "-h" | "--help" => {
                println!("{USAGE}");
                return DONE;
            }
            "--check" => check = true,
            "--yes" | "-y" => yes = true,
            version if !version.starts_with('-') && wanted.is_none() && Version::parse_standard(version.trim_start_matches('v')).is_ok() => {
                wanted = Some(version.trim_start_matches('v').to_owned())
            }
            _ => {
                eprintln!("{USAGE}");
                return USAGE_ERROR;
            }
        }
    }
    if check && wanted.is_some() {
        eprintln!("{USAGE}");
        return USAGE_ERROR;
    }
    Update::detect().command(wanted.as_deref(), check, yes, &mut ask)
}

pub(crate) fn state_file() -> Option<PathBuf> {
    let absolute = |name: &str| env::var_os(name).map(PathBuf::from).filter(|path| path.is_absolute());
    let base =
        if cfg!(windows) { absolute("LOCALAPPDATA") } else { absolute("XDG_DATA_HOME").or_else(|| env::home_dir().map(|home| home.join(".local/share"))) };
    base.map(|base| base.join("acdev").join("update-check.json"))
}

pub(crate) fn due(file: &Path, now: u64) -> bool {
    let checked = fs::read(file).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).and_then(|value| value["checked"].as_u64());
    checked.is_none_or(|checked| checked > now || now - checked >= DAY_MS)
}

pub(crate) fn notice() {
    let setting = |name: &str| env::var(name).ok().filter(|value| !value.is_empty());
    if setting("CI").is_some() || setting("ACDEV_NO_UPDATE_CHECK").as_deref() == Some("1") || !io::stderr().is_terminal() {
        return;
    }
    let update = Update { timeout: Some(NOTICE_TIMEOUT), ..Update::detect() };
    if !matches!(update.source, Source::Installer(_) | Source::Cargo(_)) {
        return;
    }
    let Some(file) = state_file() else { return };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64);
    if !due(&file, now) {
        return;
    }
    if let Some(dir) = file.parent()
        && fs::create_dir_all(dir).is_ok()
    {
        let _ = fs::write(&file, json!({ "checked": now }).to_string());
    }
    if let Ok(newest) = update.newest()
        && newer(&newest, &update.current)
    {
        eprintln!("acdev: acdev {newest} is out; this is {}. run acdev update", update.current);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(path: &Path) -> String {
        url::Url::from_file_path(path).unwrap().to_string()
    }

    fn dist(dir: &Path, version: &str, script: &[u8], installers: Option<Value>) -> String {
        let dist = dir.join("dist");
        fs::create_dir_all(dist.join(version)).unwrap();
        fs::write(dist.join(version).join("SHA256SUMS"), "").unwrap();
        fs::write(dist.join("install.sh"), script).unwrap();
        fs::write(dist.join("install.ps1"), script).unwrap();
        let mut latest = json!({ "version": version, "tag": format!("v{version}") });
        if let Some(installers) = installers {
            latest["installers"] = installers;
        }
        fs::write(dist.join("latest.json"), latest.to_string()).unwrap();
        url(&dist)
    }

    fn update(source: Source, dist: String) -> Update {
        Update { current: "2.1.2".into(), source, dist, index: String::new(), windows: false, timeout: None }
    }

    fn installed(root: &Path, version: &str) -> PathBuf {
        let at = root.join("versions").join(version);
        fs::create_dir_all(at.join("lib/acdev")).unwrap();
        fs::create_dir_all(at.join("libexec")).unwrap();
        fs::create_dir_all(at.join("bin")).unwrap();
        fs::write(at.join("libexec/acde"), "").unwrap();
        fs::write(at.join("bin/acde"), "").unwrap();
        at
    }

    #[test]
    fn source_follows_the_layout_the_program_sits_in() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join(".acdev");
        let at = installed(&root, "2.1.2");
        let root = root.canonicalize().unwrap();
        assert_eq!(source(&at.join("libexec/acde")), Source::Installer(root.clone()));
        assert_eq!(source(&at.join("bin/acde")), Source::Installer(root));
        let cargo = temp.path().join("cargo");
        fs::create_dir_all(cargo.join("bin")).unwrap();
        fs::write(cargo.join("bin/acde"), "").unwrap();
        assert_eq!(source(&cargo.join("bin/acde")), Source::Unknown);
        fs::write(cargo.join(".crates.toml"), "[v1]\n\"acdev 2.1.1 (registry+https://github.com/rust-lang/crates.io-index)\" = [\"acde\", \"acdev\"]\n")
            .unwrap();
        assert_eq!(source(&cargo.join("bin/acde")), Source::Cargo(cargo.canonicalize().unwrap()));
        let checkout = temp.path().join("acdev");
        fs::create_dir_all(checkout.join("target/debug")).unwrap();
        fs::write(checkout.join("Cargo.toml"), "").unwrap();
        fs::write(checkout.join("target/debug/acde"), "").unwrap();
        assert_eq!(source(&checkout.join("target/debug/acde")), Source::Checkout);
        let lone = temp.path().join("elsewhere/acde");
        fs::create_dir_all(lone.parent().unwrap()).unwrap();
        fs::write(&lone, "").unwrap();
        assert_eq!(source(&lone), Source::Unknown);
    }

    #[test]
    fn versions_compare_as_semver() {
        assert!(newer("2.1.10", "2.1.9"));
        assert!(newer("2.2.0", "2.2.0-rc.1"));
        assert!(!newer("2.1.2", "2.1.2"));
        assert!(!newer("2.1.1", "2.1.2"));
        assert!(!newer("nonsense", "2.1.2"));
    }

    #[test]
    fn crates_io_gives_the_newest_release_that_is_not_yanked() {
        let temp = tempfile::tempdir().unwrap();
        let index = temp.path().join("acdev");
        let lines = [
            json!({ "name": "acdev", "vers": "2.1.0", "yanked": false }),
            json!({ "name": "acdev", "vers": "2.1.10", "yanked": false }),
            json!({ "name": "acdev", "vers": "2.1.9", "yanked": false }),
            json!({ "name": "acdev", "vers": "2.2.0", "yanked": true }),
            json!({ "name": "acdev", "vers": "2.3.0-rc.1", "yanked": false }),
        ];
        fs::write(&index, lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")).unwrap();
        let cargo = temp.path().join("cargo");
        let update = Update { index: url(&index), ..update(Source::Cargo(cargo.clone()), String::new()) };
        assert_eq!(update.newest().unwrap(), "2.1.10");
        let plan = update.plan("2.1.9").unwrap();
        let root = cargo.to_string_lossy().into_owned();
        assert_eq!(plan.args, ["install", "--locked", "--root", root.as_str(), "--version", "=2.1.9", "acdev"]);
        assert!(update.plan("2.2.0").unwrap_err().contains("no acdev 2.2.0 on crates.io"));
    }

    #[test]
    fn the_installer_runs_only_when_latest_json_vouches_for_it() {
        let temp = tempfile::tempdir().unwrap();
        let script = b"echo installing\n";
        let root = temp.path().join(".acdev");
        let dist = dist(temp.path(), "2.1.3", script, Some(json!({ "install.sh": sha256(script), "install.ps1": sha256(script) })));
        let update = update(Source::Installer(root.clone()), dist.clone());
        assert_eq!(update.newest().unwrap(), "2.1.3");
        let plan = update.plan("2.1.3").unwrap();
        assert_eq!(plan.program, "sh");
        assert_eq!(plan.args, ["install.sh", "--version", "2.1.3", "--no-modify-path"]);
        assert_eq!(plan.env, [(String::from("ACDEV_DIST"), dist.clone()), (String::from("ACDEV_INSTALL"), root.to_string_lossy().into_owned())]);
        assert_eq!(plan.script, Some(("install.sh".into(), script.to_vec())));
        let windows = Update { windows: true, ..update };
        assert_eq!(
            windows.plan("2.1.3").unwrap().args,
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "install.ps1", "-Version", "2.1.3", "-NoModifyPath"]
        );
        let update = Update { windows: false, ..windows };
        assert!(update.plan("2.1.7").unwrap_err().contains("no acdev 2.1.7 at"));
        fs::write(temp.path().join("dist/install.sh"), b"echo something else\n").unwrap();
        let refused = update.plan("2.1.3").unwrap_err();
        assert!(refused.contains("SHA-256 is") && refused.contains("not running it"), "{refused}");
    }

    #[test]
    fn a_release_without_installer_sums_is_installed_by_hand() {
        let temp = tempfile::tempdir().unwrap();
        let dist = dist(temp.path(), "2.1.1", b"echo old\n", None);
        let refused = update(Source::Installer(temp.path().join(".acdev")), dist.clone()).plan("2.1.1").unwrap_err();
        assert!(refused.contains("by hand once"), "{refused}");
        assert!(refused.contains(&format!("curl -fsSL {dist}/install.sh | sh -s -- --version 2.1.1")), "{refused}");
    }

    #[test]
    fn checkouts_and_unknown_layouts_are_not_replaced() {
        let temp = tempfile::tempdir().unwrap();
        let dist = dist(temp.path(), "2.1.3", b"", None);
        assert!(update(Source::Checkout, dist.clone()).plan("2.1.3").unwrap_err().contains("git pull"));
        assert!(update(Source::Unknown, dist).plan("2.1.3").unwrap_err().contains("install acdev with: curl -fsSL"));
    }

    #[test]
    fn check_says_whether_a_newer_release_is_out() {
        let temp = tempfile::tempdir().unwrap();
        let dist = dist(temp.path(), "2.1.3", b"", None);
        let mut never = |_: &str| -> Option<bool> { panic!("--check asks nothing") };
        assert_eq!(update(Source::Unknown, dist.clone()).command(None, true, false, &mut never), OUTDATED);
        let current = Update { current: "2.1.3".into(), ..update(Source::Unknown, dist) };
        assert_eq!(current.command(None, true, false, &mut never), DONE);
        assert_eq!(current.command(None, false, false, &mut never), DONE);
    }

    #[cfg(unix)]
    #[test]
    fn the_installer_runs_after_a_yes_and_never_without_one() {
        let temp = tempfile::tempdir().unwrap();
        let marker = temp.path().join("ran");
        let script = format!("printf '%s|%s|%s' \"$*\" \"$ACDEV_DIST\" \"$ACDEV_INSTALL\" > '{}'\n", marker.display());
        let dist = dist(temp.path(), "2.1.3", script.as_bytes(), Some(json!({ "install.sh": sha256(script.as_bytes()) })));
        let root = temp.path().join(".acdev");
        let update = update(Source::Installer(root.clone()), dist.clone());
        assert_eq!(update.command(None, false, false, &mut |_| None), DECLINED);
        assert_eq!(update.command(None, false, false, &mut |_| Some(false)), DECLINED);
        assert!(!marker.exists());
        let mut asked = String::new();
        assert_eq!(
            update.command(None, false, false, &mut |question| {
                asked = question.into();
                Some(true)
            }),
            DONE
        );
        assert_eq!(asked, "Update acdev 2.1.2 to 2.1.3? [y/N] ");
        assert_eq!(fs::read_to_string(&marker).unwrap(), format!("--version 2.1.3 --no-modify-path|{dist}|{}", root.display()));
        fs::remove_file(&marker).unwrap();
        assert_eq!(update.command(None, false, true, &mut |_| panic!("--yes asks nothing")), DONE);
        assert!(marker.exists());
        fs::write(temp.path().join("dist/install.sh"), b"exit 9\n").unwrap();
        let failing = format!("{{\"version\":\"2.1.3\",\"installers\":{{\"install.sh\":\"{}\"}}}}", sha256(b"exit 9\n"));
        fs::write(temp.path().join("dist/latest.json"), failing).unwrap();
        assert_eq!(update.command(None, false, true, &mut |_| None), ERROR);
    }

    #[test]
    fn the_notice_checks_at_most_once_a_day() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("update-check.json");
        let now = 10 * DAY_MS;
        assert!(due(&file, now));
        fs::write(&file, json!({ "checked": now - DAY_MS + 1 }).to_string()).unwrap();
        assert!(!due(&file, now));
        fs::write(&file, json!({ "checked": now - DAY_MS }).to_string()).unwrap();
        assert!(due(&file, now));
        fs::write(&file, json!({ "checked": now + 5 }).to_string()).unwrap();
        assert!(due(&file, now));
        fs::write(&file, "not json").unwrap();
        assert!(due(&file, now));
    }
}
