use std::env;
use std::process::{Command, ExitCode};

fn launch() -> std::io::Result<ExitCode> {
    let runtime = match env::var_os("ACDEV_RUNTIME") {
        Some(path) => path.into(),
        None => env::current_exe()?.with_file_name(format!("acde{}", env::consts::EXE_SUFFIX)),
    };
    let mut command = Command::new(runtime);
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
    launch().unwrap_or_else(|error| {
        eprintln!("acdev: could not start acde: {error}");
        ExitCode::FAILURE
    })
}
