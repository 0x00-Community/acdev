use serde_json::Value;
use std::env;
use std::fs;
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
    let path = normalized(path);
    fs::canonicalize(&path).unwrap_or(path)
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

fn manager(dir: &Path) -> Result<String, String> {
    let managers = ["bun", "npm", "pnpm", "yarn"];
    for at in dir.ancestors() {
        for (file, pm) in [("bun.lock", "bun"), ("bun.lockb", "bun"), ("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("package-lock.json", "npm")] {
            if at.join(file).exists() {
                return Ok(pm.into());
            }
        }
        let file = at.join("package.json");
        if file.exists() {
            let pkg = json(&file)?;
            if let Some(name) = pkg["packageManager"].as_str().and_then(|s| s.split('@').next()).filter(|s| managers.contains(s)) {
                return Ok(name.into());
            }
        }
    }
    let agent = env::var("npm_config_user_agent").unwrap_or_default();
    let name = agent.split(['/', ' ']).next().unwrap_or("");
    Ok(if managers.contains(&name) {
        name
    } else if env::var("ACDEV_HOST_RUNTIME").as_deref() == Ok("bun") {
        "bun"
    } else {
        "npm"
    }
    .into())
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
        format!("package.json names {NAME} {paired}, but {found} is installed: run {} install", manager(dir)?)
    } else {
        "up to date".into()
    };
    Ok(format!("project: {} ({spec})\n{here}\n{status}", ver.as_deref().unwrap_or("unknown version")))
}

pub(crate) fn run(args: &[String]) -> i32 {
    let result = (|| {
        let cwd = env::current_dir().map_err(|e| e.to_string())?;
        let dir = normalized(&args.first().map_or(cwd.clone(), |arg| cwd.join(arg)));
        if let Some(arg) = args.first()
            && !dir.exists()
        {
            return Err(format!("sdk: {arg} is not a subcommand or a directory: use acdev sdk show [directory]"));
        }
        let assets = crate::assets::Assets::load().map_err(|e| e.to_string())?;
        show(&assets, &dir)
    })();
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
