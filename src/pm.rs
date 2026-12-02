mod lock;

const USAGE: &str =
    "usage: acdev pm <install|fetch> [directory] [--target <platform-arch>] [--offline] [--frozen-lockfile] | acdev pm lock [directory] | acdev pm cache";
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
    if let [command, rest @ ..] = args
        && command == "lock"
    {
        if rest.len() > 1 || rest.first().is_some_and(|s| s.starts_with('-')) {
            println!("{USAGE}");
            return if rest.len() == 1 && matches!(rest[0].as_str(), "-h" | "--help") { 0 } else { 2 };
        }
        return match lock::write(std::path::Path::new(rest.first().map_or(".", String::as_str))) {
            Ok(()) => 0,
            Err(error) => {
                eprintln!("acdev pm lock: {error}");
                1
            }
        };
    }
    let Some((args, frozen)) = installer_args(args) else {
        eprintln!("{USAGE}");
        return 2;
    };
    if let [_, directory, _, offline] = args.as_slice() {
        let directory = std::path::Path::new(directory);
        if let Err(error) = lock::prepare(directory, frozen || !offline.is_empty()) {
            eprintln!("acdev pm: {error}");
            return 1;
        }
    }
    run_script("pm", INSTALLER, &args, platform)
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
            "--target" if target.is_none() => target = Some(args.next()?),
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
