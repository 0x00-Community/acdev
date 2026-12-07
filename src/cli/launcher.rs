use std::env;
use std::path::PathBuf;
use std::process::{Command, ExitCode};

fn launcher_path() -> std::io::Result<PathBuf> {
    env::current_exe().map(|path| path.canonicalize().unwrap_or(path))
}

fn launch() -> std::io::Result<ExitCode> {
    let runtime = match env::var_os("ACDEV_RUNTIME") {
        Some(path) if path.is_empty() => return Err(std::io::Error::other("ACDEV_RUNTIME is empty")),
        Some(path) => std::path::absolute(path)?,
        None => launcher_path()?.with_file_name(format!("acde{}", env::consts::EXE_SUFFIX)),
    };
    let mut command = Command::new(runtime);
    if let Ok(path) = launcher_path() {
        command.env("ACDEV_CLI_BIN", path);
    }
    command.arg("cli").args(env::args_os().skip(1));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(command.exec())
    }
    #[cfg(not(unix))]
    {
        std::process::exit(command.status()?.code().unwrap_or(1))
    }
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let builtin = match args.as_slice() {
        [help, name] if help == "help" => name.to_str().and_then(|name| acdev_cli::builtin(name, &["--help".into()])),
        [name, rest @ ..] => name.to_str().and_then(|name| acdev_cli::builtin(name, rest)),
        [] => None,
    };
    if let Some(code) = builtin {
        return code.into();
    }
    launch().unwrap_or_else(|error| {
        eprintln!("acdev: could not start acde: {error}");
        ExitCode::FAILURE
    })
}
