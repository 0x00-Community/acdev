use std::ffi::OsString;
use std::process::ExitCode;

const HELP: &str = "Usage: acdev <daemon|agent> [options]";

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let help = [OsString::from("--help")];
    match args.split_first().and_then(|(name, rest)| name.to_str().map(|name| (name, rest))) {
        Some(("--version" | "-V" | "-v" | "version", [])) => println!("acdev {}", env!("CARGO_PKG_VERSION")),
        None | Some(("--help" | "-h" | "help", [])) => println!("{HELP}"),
        Some(("help", [name])) if let Some(code) = name.to_str().and_then(|name| acdev_cli::builtin(name, &help)) => return code.into(),
        Some((name, rest)) if let Some(code) = acdev_cli::builtin(name, rest) => return code.into(),
        _ => {
            eprintln!("{HELP}");
            return 2.into();
        }
    }
    ExitCode::SUCCESS
}
