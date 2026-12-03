use clap::{Arg, ArgAction, ArgMatches, Command as CliCommand, value_parser};
use serde_json::{Value, json};
use std::env;
use std::error::Error;
use std::fs;
use std::io::{self, IsTerminal, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const TEMPLATES: &[&str] = &["html", "desktop"];
const MANAGERS: &[&str] = &["acdev", "npm", "pnpm", "yarn"];
const HELP: &str = "Usage: acdev new [dir] [options]

Create a project and install its dependencies with acdev pm lock and acdev pm install.

Options:
  --template T    html (default), desktop
  --id ID         The app id (default: from the directory name)
  --label NAME    The name shown on the window (default: the id)
  --backend       Add server.ts to an HTML app
  --pm PM         Project metadata: acdev (default), npm, pnpm, yarn
  --install       Install project dependencies (default)
  --no-install    Skip dependency installation
  --git           Start a git repository
  --yes           Use defaults without asking

Examples:
  acdev new my-app
  acdev new desk --template desktop --yes";

struct Options {
    dir: Option<PathBuf>,
    template: Option<String>,
    id: Option<String>,
    label: Option<String>,
    pm: Option<String>,
    backend: bool,
    install: bool,
    no_install: bool,
    git: bool,
    yes: bool,
}

pub(crate) fn command() -> CliCommand {
    CliCommand::new("new")
        .override_help(format!("{HELP}\n"))
        .args_override_self(true)
        .arg(Arg::new("directory").value_parser(value_parser!(PathBuf)))
        .arg(Arg::new("template").long("template").allow_hyphen_values(true))
        .arg(Arg::new("id").long("id").allow_hyphen_values(true))
        .arg(Arg::new("label").long("label").allow_hyphen_values(true))
        .arg(Arg::new("pm").long("pm").allow_hyphen_values(true))
        .arg(Arg::new("backend").long("backend").action(ArgAction::SetTrue))
        .arg(Arg::new("install").long("install").action(ArgAction::SetTrue))
        .arg(Arg::new("no-install").long("no-install").action(ArgAction::SetTrue))
        .arg(Arg::new("git").long("git").action(ArgAction::SetTrue))
        .arg(Arg::new("yes").long("yes").action(ArgAction::SetTrue))
}

fn prompt(question: &str, default: &str) -> Result<String> {
    print!("{question} [{default}] ");
    io::stdout().flush()?;
    let mut line = String::new();
    if io::stdin().read_line(&mut line)? == 0 {
        return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "Cancelled").into());
    }
    let answer = line.trim();
    Ok(if answer.is_empty() { default } else { answer }.into())
}

fn confirm(question: &str, default: bool) -> Result<bool> {
    loop {
        match prompt(question, if default { "yes" } else { "no" })?.to_lowercase().as_str() {
            "yes" | "y" => return Ok(true),
            "no" | "n" => return Ok(false),
            _ => println!("Answer yes or no."),
        }
    }
}

fn default_id(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    name.split(|c: char| !c.is_ascii_alphanumeric()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-")
}

fn valid_id(id: &str) -> Result<()> {
    if !id.starts_with(|c: char| c.is_ascii_alphanumeric()) || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
        return Err(format!("id {id:?}: lowercase letters, digits and -").into());
    }
    if id.len() > 48 {
        return Err(format!("id {id:?}: the id is {} bytes, over the limit of 48: the app's Unix sockets live under ACDE_APP_SOCKETS, a path that ends in the id, and a socket path holds at most 107 bytes", id.len()).into());
    }
    Ok(())
}

fn in_repo(path: &Path) -> bool {
    path.ancestors().any(|at| at.join(".git").exists())
}

fn check_vacant(dir: &Path) -> Result<()> {
    if !dir.try_exists()? {
        return Ok(());
    }
    for item in fs::read_dir(dir)? {
        if item?.file_name() != ".git" {
            let name = dir.file_name().unwrap_or_default().to_string_lossy();
            for n in 2.. {
                let next = dir.with_file_name(format!("{name}-{n}"));
                if !next.try_exists()? {
                    return Err(format!("{} is not empty: pick another name, such as {}", dir.display(), next.display()).into());
                }
            }
        }
    }
    Ok(())
}

fn render(src: &Path, dest: &Path, id: &str, label: &str) -> Result<()> {
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        let target = if name == "gitignore" { dest.join(".gitignore") } else { dest.join(name) };
        if entry.file_type()?.is_dir() {
            render(&entry.path(), &target, id, label)?;
            continue;
        }
        let mut text = fs::read_to_string(entry.path())?.replace("{{id}}", id);
        let quoted = serde_json::to_string(label)?;
        text = match target.extension().and_then(|e| e.to_str()) {
            Some("jsonc" | "json") => text.replace("\"{{label}}\"", &quoted),
            Some("ts") => text.replace("'{{label}}'", &quoted),
            Some("html") => text.replace("{{label}}", &label.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")),
            _ => text.replace("{{label}}", label),
        };
        fs::write(target, text)?;
    }
    Ok(())
}

fn copy_new(src: &Path, dest: &Path, created: &mut Vec<PathBuf>) -> Result<()> {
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

fn vendor(root: &Path, dir: &Path) -> Result<()> {
    let sdk = crate::sdk::paired(root)?;
    let manifest = sdk.join("package.json");
    let pkg: Value = serde_json::from_reader(fs::File::open(&manifest)?)?;
    let dest = dir.join(".acde-sdk");
    fs::create_dir(&dest)?;
    fs::copy(manifest, dest.join("package.json"))?;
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
            copy_new(&from, &to, &mut Vec::new())?;
        }
    }
    if let Some(license) = [sdk.join("LICENSE"), sdk.join("../LICENSE")].into_iter().find(|p| p.is_file()) {
        fs::copy(license, dest.join("LICENSE"))?;
    }
    Ok(())
}

fn builtin(root: &Path, dir: &Path, template: &str, id: &str, label: &str, pm: &str, backend: bool) -> Result<()> {
    let templates = root.join("templates");
    render(&templates.join(if template == "html" { "app" } else { "desktop" }), dir, id, label)?;
    if backend {
        render(&templates.join("backend"), dir, id, label)?;
    }
    fs::copy(templates.join("config.schema.json"), dir.join("acde.config.schema.json"))?;
    let file = dir.join("package.json");
    let mut pkg: Value = serde_json::from_reader(fs::File::open(&file)?)?;
    for cmd in ["dev", "build", "check"] {
        pkg["scripts"][cmd] = json!(format!("acdev {cmd}"));
    }
    pkg["devDependencies"]["@acde/api"] = json!("file:./.acde-sdk");
    if pm != "acdev" {
        pkg["devDependencies"]["vite"] = json!("^8");
    }
    if pm == "yarn" {
        fs::write(dir.join(".yarnrc.yml"), "nodeLinker: node-modules\n")?;
    }
    if let Ok(agent) = env::var("npm_config_user_agent")
        && let Some((name, version)) = agent.split_whitespace().next().and_then(|field| field.split_once('/'))
        && name == pm
        && version.starts_with(|ch: char| ch.is_ascii_digit())
        && version.bytes().all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b))
    {
        pkg["packageManager"] = json!(format!("{pm}@{version}"));
    }
    fs::write(file, format!("{}\n", serde_json::to_string_pretty(&pkg)?))?;
    vendor(root, dir)
}

fn publish(stage: &Path, dir: &Path) -> Result<()> {
    fs::create_dir_all(dir.parent().ok_or("no parent directory")?)?;
    let mut created = Vec::new();
    let result = (|| -> Result<()> {
        match fs::create_dir(dir) {
            Ok(()) => created.push(dir.into()),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => check_vacant(dir)?,
            Err(e) => return Err(e.into()),
        }
        for entry in fs::read_dir(stage)? {
            let entry = entry?;
            if entry.file_name() == ".git" && dir.join(".git").exists() {
                continue;
            }
            copy_new(&entry.path(), &dir.join(entry.file_name()), &mut created)?;
        }
        Ok(())
    })();
    if result.is_err() {
        for path in created.iter().rev() {
            if path.is_dir() {
                let _ = fs::remove_dir(path);
            } else {
                let _ = fs::remove_file(path);
            }
        }
    }
    result
}

fn create(mut opts: Options) -> Result<()> {
    let started = Instant::now();
    let ask = !opts.yes && io::stdin().is_terminal() && io::stdout().is_terminal();
    if ask && opts.dir.is_none() {
        opts.dir = Some(prompt("Project directory", "my-app")?.into());
    }
    let given = opts
        .dir
        .as_deref()
        .filter(|path| !path.as_os_str().is_empty() && !path.to_str().is_some_and(|path| path.trim().is_empty()))
        .ok_or("new: a directory (or run it in a terminal to be asked) (acdev new --help)")?;
    let dir = std::path::absolute(given)?;
    let dir = if dir.exists() { dir.canonicalize()? } else { dir };
    check_vacant(&dir)?;
    let suggested = default_id(&dir);
    valid_id(&suggested)?;
    let id = opts.id.as_deref().unwrap_or(&suggested);
    valid_id(id)?;
    if ask && opts.template.is_none() {
        opts.template = Some(prompt(&format!("Template ({})", TEMPLATES.join(", ")), "html")?);
    }
    let template = opts.template.as_deref().unwrap_or("html");
    if !TEMPLATES.contains(&template) {
        return Err(format!("template {template:?} is not implemented in the native CLI: choose {}", TEMPLATES.join(" or ")).into());
    }
    if ask && opts.label.is_none() {
        opts.label = Some(prompt("Name people see", id)?);
    }
    let label = opts.label.as_deref().filter(|s| !s.is_empty()).unwrap_or(id);
    if template == "desktop" {
        if opts.backend {
            return Err("--backend: Desktop has no backend: desktop services run in the runtime".into());
        }
    } else if ask && !opts.backend {
        opts.backend = confirm("Add a backend (server.ts)?", false)?;
    }
    let pm = opts.pm.as_deref().unwrap_or("acdev");
    if !MANAGERS.contains(&pm) {
        return Err(format!("package manager {pm:?}: one of {}", MANAGERS.join(", ")).into());
    }
    let install = if ask && !opts.install && !opts.no_install { confirm("Install dependencies with acdev pm?", true)? } else { !opts.no_install };
    if ask && !opts.git && !in_repo(&dir) && Command::new("git").arg("--version").output().is_ok() {
        opts.git = confirm("Start a git repository?", true)?;
    }
    let assets = crate::assets::Assets::load()?;
    let staging = tempfile::tempdir()?;
    let stage = staging.path().join(dir.file_name().ok_or("a project directory needs a name")?);
    builtin(&assets.root, &stage, template, id, label, pm, opts.backend)?;
    publish(&stage, &dir)?;
    if install {
        for action in ["lock", "install"] {
            let status = Command::new(env::current_exe()?).args(["pm", action]).current_dir(&dir).status()?;
            if !status.success() {
                return Err(format!("the project is in {}, but dependencies are not installed: acdev pm {action} failed ({status}); run acdev pm lock and acdev pm install there after fixing the cause",dir.display()).into());
            }
        }
    }
    if opts.git && !in_repo(&dir) {
        for args in [&["init", "--quiet"][..], &["add", "--all"]] {
            if !Command::new("git").args(args).current_dir(&dir).status()?.success() {
                return Err(format!("the project is in {} but git {} failed", dir.display(), args[0]).into());
            }
        }
        let _ = Command::new("git").args(["commit", "--quiet", "--message", "Initial commit (acdev new)"]).current_dir(&dir).stderr(Stdio::null()).status();
    }
    let name = match template {
        "html" => "HTML",
        "desktop" => "Desktop",
        other => other,
    };
    let given = given.to_string_lossy();
    let mut steps = Vec::new();
    if dir != env::current_dir()? {
        #[cfg(unix)]
        let path = if given.bytes().all(|b| b.is_ascii_alphanumeric() || b"./_-".contains(&b)) {
            given.to_string()
        } else {
            format!("'{}'", given.replace("'", "'\\''"))
        };
        #[cfg(windows)]
        let path = format!("\"{given}\"");
        steps.push(format!("cd {path}"));
    }
    if !install {
        steps.extend(["acdev pm lock".into(), "acdev pm install".into()]);
    }
    steps.push("acdev build".into());
    println!("acdev: {name} in {given} ({} ms). next: {}", started.elapsed().as_millis(), steps.join(" && "));
    Ok(())
}

pub(crate) fn run(args: &ArgMatches) -> i32 {
    let options = Options {
        dir: args.get_one::<PathBuf>("directory").cloned(),
        template: args.get_one::<String>("template").cloned(),
        id: args.get_one::<String>("id").cloned(),
        label: args.get_one::<String>("label").cloned(),
        pm: args.get_one::<String>("pm").cloned(),
        backend: args.get_flag("backend"),
        install: args.get_flag("install"),
        no_install: args.get_flag("no-install"),
        git: args.get_flag("git"),
        yes: args.get_flag("yes"),
    };
    match create(options) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("acdev: {e}");
            if e.downcast_ref::<io::Error>().is_some_and(|e| e.kind() == io::ErrorKind::UnexpectedEof && e.to_string() == "Cancelled") { 3 } else { 1 }
        }
    }
}
