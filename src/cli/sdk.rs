use serde_json::Value;
use std::env;
use std::error::Error;
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};

const NAME: &str = "@acde/api";
const LOCAL: &str = "file:./.acde-sdk";

fn json(file: &Path) -> Result<Value, String> {
    fs::read(file)
        .map_err(|e| e.to_string())
        .and_then(|bytes| serde_json::from_slice(&bytes).map_err(|e| e.to_string()))
        .map_err(|e| format!("{}: {e}", file.display()))
}

fn setting(key: &str) -> Option<PathBuf> {
    env::var_os(key).filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn normalized(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        if part == Component::ParentDir {
            out.pop();
        } else {
            out.push(part.as_os_str());
        }
    }
    out
}

fn resolved(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| normalized(path))
}

fn shown(path: &Path) -> String {
    let text = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        if let Some(local) = text.strip_prefix(r"\\?\") {
            return local.into();
        }
    }
    text.into_owned()
}

pub(crate) fn paired(root: &Path) -> Result<PathBuf, String> {
    if let Some(dir) = setting("ACDEV_SDK") {
        return fs::canonicalize(&dir).map_err(|e| format!("{}: {e}", dir.display()));
    }
    let lib = root.parent().ok_or("cannot locate the acdev package")?;
    if lib.ends_with("lib") && lib.join("acde-api/package.json").exists() {
        let base = setting("ACDEV_INSTALL").or_else(|| env::home_dir().map(|p| p.join(".acdev")));
        if let Some(current) = base.map(|p| p.join("current/lib"))
            && current.canonicalize().is_ok_and(|p| p == resolved(lib))
        {
            return Ok(current.join("acde-api"));
        }
        return Ok(lib.join("acde-api"));
    }
    let pkg = json(&root.join("package.json"))?;
    let spec = pkg["dependencies"][NAME].as_str().unwrap_or("");
    let path = spec.strip_prefix("file:").ok_or_else(|| format!("acdev's package.json: {NAME} is not a file: dependency ({spec})"))?;
    Ok(resolved(&root.join(path)))
}

fn tar_version(spec: &str) -> Option<&str> {
    let (_, tail) = spec.rsplit_once("/acde-api-")?;
    let version = tail.strip_suffix(".tar.gz")?;
    let core = if let Some((core, pre)) = version.split_once('-') {
        if pre.is_empty() || !pre.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')) {
            return None;
        }
        core
    } else {
        version
    };
    let mut parts = core.split('.');
    for _ in 0..3 {
        let number = parts.next()?;
        if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
    }
    parts.next().is_none().then_some(version)
}

fn version(file: &Path) -> Result<Option<String>, String> {
    Ok(json(file)?["version"].as_str().map(str::to_owned))
}

fn show(assets: &crate::assets::Assets, dir: &Path) -> Result<String, String> {
    let file = dir.join("package.json");
    if !file.exists() {
        return Err(format!("sdk: no package.json in {}: run it in a project directory, or pass one (acdev new <name> creates a project)", dir.display()));
    }
    let pkg = json(&file)?;
    let sdk = paired(&assets.root)?;
    let paired = version(&sdk.join("package.json"))?.unwrap_or_else(|| "undefined".into());
    let source = if assets.is_embedded() && setting("ACDEV_SDK").is_none() { "embedded SDK".into() } else { shown(&sdk) };
    let here = format!("this acdev: {paired} ({source}, copied into the project as {LOCAL})");
    let spec = ["devDependencies", "dependencies"].iter().find_map(|key| pkg[*key][NAME].as_str());
    let Some(spec) = spec else {
        return Ok(format!("project: none\n{here}\nrun acdev sdk update to add it"));
    };
    let path = spec.strip_prefix("file:").map(|p| resolved(&dir.join(p)));
    let installed = Path::new("node_modules/@acde/api/package.json");
    let file = path.as_ref().map_or_else(|| dir.join(installed), |p| p.join("package.json"));
    let ver = if let Some(ver) = tar_version(spec) {
        Some(ver.into())
    } else if file.exists() {
        version(&file)?
    } else {
        None
    };
    let own = path.as_ref() == Some(&resolved(&sdk));
    let status = if !own && path.as_ref() != Some(&resolved(&dir.join(".acde-sdk"))) {
        format!("package.json: {NAME} is {spec}, but this acdev keeps the SDK in the project ({LOCAL}): run acdev sdk update")
    } else if own && Path::new(&spec["file:".len()..]).is_absolute() {
        format!(
            "package.json: {NAME} is {spec}, a path on this machine only, so the project does not install elsewhere: run acdev sdk update to keep the SDK in the project ({LOCAL})"
        )
    } else if ver.as_ref() != Some(&paired) {
        let has = ver.as_ref().map_or_else(|| spec.to_owned(), |v| format!("{v} ({spec})"));
        format!("package.json: {NAME} is {has}, but this acdev pairs with {paired}: run acdev sdk update")
    } else if let Some(found) = dir
        .ancestors()
        .map(|at| at.join(installed))
        .find(|file| file.exists())
        .and_then(|file| version(&file).ok().flatten())
        .filter(|v| Some(v) != ver.as_ref())
    {
        format!("package.json names {NAME} {paired}, but {found} is installed: run acdev pm install")
    } else {
        "up to date".into()
    };
    Ok(format!("project: {} ({spec})\n{here}\n{status}", ver.as_deref().unwrap_or("unknown version")))
}

fn report(result: Result<String, String>) -> i32 {
    match result {
        Ok(text) => {
            println!("{text}");
            0
        }
        Err(error) => {
            eprintln!("acdev: {error}");
            1
        }
    }
}

pub(crate) fn run(path: Option<&Path>) -> i32 {
    report((|| {
        let dir = env::current_dir().map_err(|e| e.to_string())?;
        let dir = resolved(&path.map_or(dir.clone(), |arg| dir.join(arg)));
        if let Some(arg) = path
            && !dir.exists()
        {
            return Err(format!("sdk: {} is not a subcommand or a directory: use acdev sdk show [directory]", arg.display()));
        }
        let assets = crate::assets::Assets::load().map_err(|e| e.to_string())?;
        show(&assets, &dir)
    })())
}

fn snapshot(path: &Path) -> io::Result<Option<(Vec<u8>, fs::Permissions)>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(Some((fs::read(path)?, meta.permissions()))),
        Ok(_) => Err(io::Error::other(format!("expected an ordinary file at {}", path.display()))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn write_file(path: &Path, bytes: &[u8], permissions: fs::Permissions) -> io::Result<()> {
    let mut pending = tempfile::NamedTempFile::new_in(path.parent().expect("project file has a parent"))?;
    pending.write_all(bytes)?;
    pending.as_file().set_permissions(permissions)?;
    pending.persist(path)?;
    Ok(())
}

fn update_manifest(before: &[u8]) -> Result<Vec<u8>, Box<dyn Error>> {
    let mut value: Value = serde_json::from_slice(before)?;
    let package = value.as_object_mut().ok_or("package.json must contain an object")?;
    let sections = ["devDependencies", "dependencies", "optionalDependencies"];
    let selected = sections.iter().take(2).find(|&&key| package.get(key).and_then(|deps| deps.get(NAME)).is_some()).copied().unwrap_or(sections[0]);
    for section in sections {
        if section == selected {
            package.entry(section).or_insert_with(|| Value::Object(Default::default()));
        }
        if let Some(deps) = package.get_mut(section) {
            let deps = deps.as_object_mut().ok_or_else(|| format!("{section} must be an object"))?;
            if section == selected {
                deps.insert(NAME.into(), LOCAL.into());
            } else {
                deps.remove(NAME);
            }
        }
    }
    let mut output = serde_json::to_vec_pretty(&value)?;
    output.push(b'\n');
    Ok(output)
}

fn apply_update(dir: &Path, no_install: bool, platform: acde::Shared) -> Result<String, Box<dyn Error>> {
    let manifest = dir.join("package.json");
    let (before, permissions) = snapshot(&manifest)?.ok_or_else(|| format!("no package.json in {}", dir.display()))?;
    let after = update_manifest(&before)?;
    let directory = if no_install { "" } else { dir.to_str().ok_or("the project directory is not valid UTF-8")? };
    let assets = crate::assets::Assets::load()?;
    let sdk = paired(&assets.root)?;
    let source = json(&sdk.join("package.json"))?;
    if source["name"].as_str() != Some(NAME) {
        return Err("the paired SDK is not @acde/api".into());
    }
    let version = source["version"].as_str().ok_or("the paired SDK does not name a version")?;
    let state = dir.join(".acde-pm");
    match fs::create_dir(&state) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists && fs::symlink_metadata(&state)?.is_dir() => {}
        Err(error) => return Err(error.into()),
    }
    let lock = fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(state.join("sdk-update.lock"))?;
    lock.try_lock().map_err(|error| format!("cannot lock the SDK update in {}: {error}", dir.display()))?;
    if snapshot(&manifest)?.as_ref().map(|(bytes, _)| bytes) != Some(&before) {
        return Err("package.json changed before the SDK update started".into());
    }
    let local = dir.join(".acde-sdk");
    let has_old = match fs::symlink_metadata(&local) {
        Ok(meta) if meta.is_dir() => true,
        Ok(_) => return Err(format!("expected an ordinary SDK directory at {}", local.display()).into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => return Err(error.into()),
    };
    let old_lock = dir.join("acde.lock");
    let locked = if no_install { None } else { snapshot(&old_lock)? };
    let stage = tempfile::Builder::new().prefix("sdk-update-").tempdir_in(state)?;
    let fresh = stage.path().join("fresh");
    let backup = stage.path().join("previous");
    vendor(&sdk, &fresh)?;
    if has_old {
        fs::rename(&local, &backup)?;
    }
    let mut installed = false;
    let mut wrote_manifest = false;
    let mut resolved_lock = false;
    let result = (|| -> Result<(), Box<dyn Error>> {
        fs::rename(&fresh, &local)?;
        installed = true;
        if before != after {
            write_file(&manifest, &after, permissions.clone())?;
            wrote_manifest = true;
        }
        if !no_install {
            crate::pm::refresh_lock(dir)?;
            resolved_lock = true;
            if crate::pm::run(&["install".into(), directory.into(), "--frozen-lockfile".into()], platform) != 0 {
                return Err("dependency installation failed".into());
            }
        }
        Ok(())
    })();
    if let Err(error) = result {
        let rollback = (|| -> io::Result<()> {
            if installed {
                fs::rename(&local, &fresh)?;
            }
            if has_old {
                fs::rename(&backup, &local)?;
            }
            if wrote_manifest {
                write_file(&manifest, &before, permissions)?;
            }
            if resolved_lock {
                match locked {
                    Some((bytes, mode)) => write_file(&old_lock, &bytes, mode)?,
                    None => fs::remove_file(&old_lock)?,
                }
            }
            Ok(())
        })();
        return match rollback {
            Ok(()) => Err(format!("{error}; restored the previous project files").into()),
            Err(restore) => Err(format!("{error}; rollback failed ({restore}); saved state: {}", stage.keep().display()).into()),
        };
    }
    let next = if no_install { "; run acdev pm lock and acdev pm install to update the dependency graph" } else { "" };
    Ok(format!("acdev: {NAME} is {version} ({LOCAL}){next}"))
}

pub(crate) fn update(path: Option<&Path>, no_install: bool, platform: acde::Shared) -> i32 {
    let path = path.unwrap_or_else(|| Path::new("."));
    report(
        fs::canonicalize(path)
            .map_err(|error| format!("sdk update: {}: {error}", path.display()))
            .and_then(|dir| apply_update(&dir, no_install, platform).map_err(|error| format!("sdk update: {error}"))),
    )
}

pub(crate) fn vendor(sdk: &Path, dest: &Path) -> Result<(), Box<dyn Error>> {
    let manifest = sdk.join("package.json");
    let pkg: Value = serde_json::from_reader(fs::File::open(&manifest)?)?;
    fs::create_dir(dest)?;
    crate::assets::copy_new(&manifest, &dest.join("package.json"), &mut Vec::new())?;
    for name in pkg["files"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if !Path::new(name).components().all(|c| matches!(c, Component::Normal(_))) {
            return Err(format!("invalid SDK file: {name}").into());
        }
        let from = sdk.join(name);
        if from.exists() {
            let to = dest.join(name);
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent)?;
            }
            crate::assets::copy_new(&from, &to, &mut Vec::new())?;
        }
    }
    if let Some(license) = [sdk.join("LICENSE"), sdk.join("../LICENSE")].into_iter().find(|p| p.is_file()) {
        crate::assets::copy_new(&license, &dest.join("LICENSE"), &mut Vec::new())?;
    }
    Ok(())
}
