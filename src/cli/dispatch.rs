use crate::{build, check, new, pm, runtime, sdk, vm};

const USAGE: &str = "\
Usage: acdev <command> [options]

  new [dir] [options]            Create a project
  check [dir] [options]          Validate a project
  build [dir] [options]          Build a static app or desktop
  sdk [show] [dir]               Show the project's SDK
  pm <lock|install|fetch|cache>  Manage project dependencies
  run <file> [args...]           Run a script in acde
  vm <command>                   Manage a Dopame OS guest
  runtime [args...]              Call the acde runtime directly
  help [command]                 Print help
  --version                      Print the acdev version";

fn unsupported(command: &str) -> i32 {
    eprintln!("acdev: {command:?} is not implemented in the native CLI (acdev help lists supported commands)");
    1
}

fn sdk_show(args: &[String]) -> i32 {
    let usage = "Usage: acdev sdk [show] [directory]";
    if args.first().is_some_and(|a| a == "update") {
        return unsupported("sdk update");
    }
    let args = match args {
        [show, rest @ ..] if show == "show" => rest,
        _ => args,
    };
    if matches!(args, [flag] if flag == "-h" || flag == "--help") {
        println!("{usage}");
        return 0;
    }
    let positional = args.first().is_some_and(|arg| arg == "--");
    let args = if positional { &args[1..] } else { args };
    if args.len() > 1 || (!positional && args.first().is_some_and(|arg| arg.starts_with("--"))) {
        eprintln!("{usage}");
        return 1;
    }
    sdk::run(args)
}

pub(crate) fn run(args: &[String], platform: acde::Shared) -> i32 {
    let Some((command, rest)) = args.split_first() else {
        println!("{USAGE}");
        return 0;
    };
    match command.as_str() {
        "help" if !rest.is_empty() => {
            let topic = &rest[0];
            if rest.len() > 1 || topic == "help" {
                eprintln!("Usage: acdev help [command]");
                return 1;
            }
            run(&[topic.clone(), "--help".into()], platform)
        }
        "help" | "--help" | "-h" => {
            println!("{USAGE}");
            0
        }
        "version" | "--version" | "-v" | "-V" => {
            println!("{}", acde::program_version("acdev", env!("CARGO_PKG_VERSION")));
            0
        }
        "new" => new::run(rest),
        "check" => check::run(rest, platform),
        "build" => build::run(rest, platform),
        "sdk" => sdk_show(rest),
        "vm" => vm::run(rest),
        "pm" => pm::run(rest, platform),
        "run" if rest.is_empty() || matches!(rest, [flag] if flag == "--help" || flag == "-h") => {
            println!("Usage: acdev run <file> [args...]");
            if rest.is_empty() { 1 } else { 0 }
        }
        "run" => acde::start(acde::Entry::Script(rest[0].clone()), &rest[1..], platform),
        "runtime" => runtime(args, platform),
        _ => unsupported(command),
    }
}
