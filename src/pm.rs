const USAGE: &str = "usage: acdev pm <install|fetch> [directory] [--target <platform-arch>] [--offline] | acdev pm cache";
const INSTALLER: &str = include_str!("../scripts/pm/install.mjs");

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
    let Some(args) = installer_args(args) else {
        eprintln!("{USAGE}");
        return 2;
    };
    let script = match tempfile::tempdir().and_then(|temp| {
        let path = temp.path().join("install.mjs");
        std::fs::write(&path, INSTALLER)?;
        Ok((temp, path))
    }) {
        Ok(script) => script,
        Err(error) => {
            eprintln!("acdev pm: cannot start the installer: {error}");
            return 1;
        }
    };
    acde::start(acde::Entry::Script(script.1.to_string_lossy().into_owned()), &args, platform)
}

fn installer_args(args: &[String]) -> Option<Vec<String>> {
    let [command, args @ ..] = args else { return None };
    if command == "cache" && args.is_empty() {
        return Some(vec![command.clone()]);
    }
    if !matches!(command.as_str(), "install" | "fetch") {
        return None;
    }
    let mut dir = None;
    let mut target = None;
    let mut offline = false;
    let mut args = args.iter().map(String::as_str);
    while let Some(arg) = args.next() {
        match arg {
            "--target" if target.is_none() => target = Some(args.next()?),
            "--offline" if !offline => offline = true,
            dir_arg if !dir_arg.starts_with('-') && dir.is_none() => dir = Some(dir_arg),
            _ => return None,
        }
    }
    Some(vec![command.clone(), dir.unwrap_or(".").into(), target.unwrap_or_default().into(), if offline { "--offline".into() } else { String::new() }])
}
