mod lock;
mod registry;

const USAGE: &str = "usage: acdev pm <install|fetch> [directory] [--target <platform-arch>] [--registry URL] [--offline] [--frozen-lockfile] | acdev pm lock [directory] [--registry URL] | acdev pm cache";
const INSTALLER: &str = include_str!("../scripts/pm/install.mjs");

pub(crate) fn refresh_lock(directory: &std::path::Path) -> Result<(), Box<dyn std::error::Error>> {
    let selected = match registry::RegistryUrl::configured(directory, None)? {
        Some(registry) => registry,
        None => match std::fs::File::open(directory.join("acde.lock")) {
            Ok(file) => {
                let lock: serde_json::Value = serde_json::from_reader(file)?;
                registry::RegistryUrl::parse(lock["registry"].as_str().ok_or("acde.lock does not name a registry")?)?
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => registry::RegistryUrl::default(),
            Err(error) => return Err(error.into()),
        },
    };
    lock::write(directory, &selected)
}

pub(crate) fn run(args: &[String], platform: acde::Shared) -> i32 {
    match args {
        [] => {
            println!("{USAGE}");
            return 0;
        }
        [arg] if matches!(arg.as_str(), "--help" | "-h") => {
            println!("{USAGE}");
            return 0;
        }
        [command, ..] if matches!(command.as_str(), "install" | "fetch") && args.iter().skip(1).any(|arg| matches!(arg.as_str(), "--help" | "-h")) => {
            println!("{USAGE}");
            return 0;
        }
        _ => {}
    }
    let (args, registry) = match registry_args(args) {
        Ok(parsed) => parsed,
        Err(message) => {
            eprintln!("acdev pm: {message}");
            return 2;
        }
    };
    let registry = registry.as_deref();
    let args = args.as_slice();
    if let [command, rest @ ..] = args
        && command == "lock"
    {
        if rest.len() > 1 || rest.first().is_some_and(|s| s.starts_with('-')) {
            println!("{USAGE}");
            return if rest.len() == 1 && matches!(rest[0].as_str(), "-h" | "--help") { 0 } else { 2 };
        }
        let dir = std::path::Path::new(rest.first().map_or(".", String::as_str));
        let result = registry::RegistryUrl::configured(dir, registry).and_then(|selected| lock::write(dir, &selected.unwrap_or_default()));
        return match result {
            Ok(()) => 0,
            Err(error) => {
                eprintln!("acdev pm lock: {error}");
                1
            }
        };
    }
    let Some((mut args, frozen)) = installer_args(args) else {
        eprintln!("{USAGE}");
        return 2;
    };
    if let [_, directory, _, offline] = args.as_slice() {
        let directory = std::path::Path::new(directory);
        match lock::prepare(directory, frozen || !offline.is_empty(), registry) {
            Ok(registry) => args.push(registry.as_str().into()),
            Err(error) => {
                eprintln!("acdev pm: {error}");
                return 1;
            }
        }
    } else if registry.is_some() {
        eprintln!("{USAGE}");
        return 2;
    }
    run_script("pm", INSTALLER, &args, platform)
}

fn registry_args(args: &[String]) -> Result<(Vec<String>, Option<String>), &'static str> {
    let mut remaining = Vec::with_capacity(args.len());
    let mut registry = None;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let value = match arg.as_str() {
            "--registry" => args.next().map(String::as_str).ok_or("--registry needs a URL")?,
            arg if arg.starts_with("--registry=") => &arg["--registry=".len()..],
            _ => {
                remaining.push(arg.clone());
                continue;
            }
        };
        if value.is_empty() || value.starts_with('-') {
            return Err("--registry needs a URL");
        }
        if registry.replace(value.to_owned()).is_some() {
            return Err("--registry may only be specified once");
        }
    }
    Ok((remaining, registry))
}

pub(crate) fn run_script(name: &str, source: &str, args: &[String], platform: acde::Shared) -> i32 {
    let script = match tempfile::tempdir().and_then(|temp| {
        let path = temp.path().join(format!("{name}.mjs"));
        std::fs::write(&path, source)?;
        Ok((temp, path))
    }) {
        Ok(script) => script,
        Err(error) => {
            eprintln!("acdev {name}: cannot start the embedded script: {error}");
            return 1;
        }
    };
    acde::start(acde::Entry::Script(script.1.to_string_lossy().into_owned()), args, platform)
}

fn installer_args(args: &[String]) -> Option<(Vec<String>, bool)> {
    let [command, args @ ..] = args else { return None };
    if command == "cache" && args.is_empty() {
        return Some((vec![command.clone()], false));
    }
    if !matches!(command.as_str(), "install" | "fetch") {
        return None;
    }
    let mut dir = None;
    let mut target = None;
    let mut offline = false;
    let mut frozen = false;
    let mut args = args.iter().map(String::as_str);
    while let Some(arg) = args.next() {
        match arg {
            "--target" if target.is_none() => {
                let value = args.next()?;
                match value.split_once('-') {
                    Some(("darwin" | "linux" | "win32", "x64" | "arm64")) => target = Some(value),
                    _ => return None,
                }
            }
            "--frozen-lockfile" if !frozen => frozen = true,
            "--offline" if !offline => offline = true,
            dir_arg if !dir_arg.starts_with('-') && dir.is_none() => dir = Some(dir_arg),
            _ => return None,
        }
    }
    Some((
        vec![command.clone(), dir.unwrap_or(".").into(), target.unwrap_or_default().into(), if offline { "--offline".into() } else { String::new() }],
        frozen,
    ))
}
