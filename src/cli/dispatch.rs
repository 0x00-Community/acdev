use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

use clap::{Arg, ArgAction, ArgMatches, Command, value_parser};

use crate::{arguments, build, check, new, pm, runtime, sdk, update, vm};

const USAGE: &str = "\
Usage: acdev <command> [options]

  new [dir] [options]            Create a project
  check [dir] [options]          Validate a project
  build [dir] [options]          Build an application package
  sdk [show|update] [dir]        Inspect or update the project's SDK
  pm <lock|install|fetch|cache>  Manage project dependencies
  update [version] [--check]     Update acdev to the newest release
  run <file> [args...]           Run a script in acde
  vm <command>                   Manage a Dopame OS guest
  daemon <command>               Serve the guest transport or connect by vsock
  agent <command>                Serve guest desktop development requests
  tool <command>                 Run a host VM display or socket tool
  runtime [args...]              Call the acde runtime directly
  help [command]                 Print help
  --version                      Print the acdev version
";

fn unsupported(command: &str) -> i32 {
    eprintln!("acdev: {command:?} is not implemented in the native CLI (acdev help lists supported commands)");
    1
}

const SDK_HELP: &str = "Usage: acdev sdk [show] [directory]\n       acdev sdk update [directory] [--no-install]";
const SDK_UPDATE_HELP: &str = "Usage: acdev sdk update [directory] [--no-install]";

fn sdk_options(name: &'static str) -> Command {
    Command::new(name)
        .disable_help_flag(true)
        .arg(Arg::new("help").short('h').long("help").action(ArgAction::SetTrue).conflicts_with("directory"))
        .arg(Arg::new("directory").value_parser(value_parser!(PathBuf)))
}

fn sdk_command() -> Command {
    sdk_options("sdk")
        .disable_help_subcommand(true)
        .args_conflicts_with_subcommands(true)
        .subcommand(sdk_options("show"))
        .subcommand(sdk_options("update").arg(Arg::new("no-install").long("no-install").action(ArgAction::SetTrue).conflicts_with("help")))
}

fn show_sdk(flags: &ArgMatches) -> i32 {
    if flags.get_flag("help") {
        println!("{SDK_HELP}");
        return 0;
    }
    sdk::run(flags.get_one::<PathBuf>("directory").map(PathBuf::as_path))
}

fn sdk_path_argument(args: &[OsString]) -> Option<Vec<OsString>> {
    let last = match args {
        [sdk, path] if sdk == "sdk" => path,
        [sdk, subcommand, path] if sdk == "sdk" && (subcommand == "show" || subcommand == "update") => path,
        _ => return None,
    };
    let bytes = last.as_encoded_bytes();
    if !bytes.starts_with(b"-") || bytes.starts_with(b"--") || last == "-h" {
        return None;
    }
    let mut args = args.to_vec();
    args.insert(args.len() - 1, "--".into());
    Some(args)
}

pub(crate) fn run(args: &[OsString], platform: acde::Shared) -> i32 {
    if let [name, rest @ ..] = args
        && let Some(code) = name.to_str().and_then(|name| acdev_cli::builtin(name, rest))
    {
        return code.into();
    }
    let mut command = arguments::command("acdev", USAGE)
        .disable_version_flag(true)
        .arg(Arg::new("version").short('V').short_alias('v').long("version").action(ArgAction::Version))
        .subcommand(Command::new("help").disable_help_flag(true).arg(Arg::new("topic").allow_hyphen_values(true)))
        .subcommand(arguments::forward("version").hide(true))
        .subcommand(new::command())
        .subcommand(sdk_command());
    for name in ["check", "build", "vm", "pm", "run", "runtime", "update"] {
        command = command.subcommand(arguments::forward(name));
    }
    let normalized = sdk_path_argument(args);
    let parsed = normalized.as_deref().unwrap_or(args);
    let matches = match command.try_get_matches_from(std::iter::once(OsStr::new("acdev")).chain(parsed.iter().map(OsString::as_os_str))) {
        Ok(matches) => matches,
        Err(error)
            if error.use_stderr()
                && args.first().is_some_and(|arg| arg == "new")
                && args[1..].iter().take_while(|arg| *arg != "--").any(|arg| arg == "-h" || arg == "--help") =>
        {
            return run(&["new".into(), "--help".into()], platform);
        }
        Err(_error) if args.first().is_some_and(|arg| arg == "sdk") => {
            eprintln!("{SDK_HELP}");
            return 1;
        }
        Err(error) if args.first().is_some_and(|arg| arg == "help") && error.use_stderr() => {
            eprintln!("Usage: acdev help [command]");
            return 1;
        }
        Err(error) => return arguments::report(error, 1),
    };
    let Some((name, flags)) = matches.subcommand() else {
        print!("{USAGE}");
        return 0;
    };
    let rest = &args[1..];
    match name {
        "help" => match flags.get_one::<String>("topic") {
            None => {
                print!("{USAGE}");
                0
            }
            Some(topic) if topic == "help" => {
                eprintln!("Usage: acdev help [command]");
                1
            }
            Some(topic) => run(&[topic.into(), "--help".into()], platform),
        },
        "version" => {
            println!("{}", acde::program_version("acdev", env!("CARGO_PKG_VERSION")));
            0
        }
        "new" => {
            update::notice();
            new::run(flags)
        }
        "check" => arguments::with_text("acdev check", rest, |args| {
            update::notice();
            check::run(args, platform)
        }),
        "build" => arguments::with_text("acdev build", rest, |args| {
            update::notice();
            build::run(args, platform)
        }),
        "update" => arguments::with_text("acdev update", rest, update::run),
        "sdk" => match flags.subcommand() {
            Some(("update", flags)) if flags.get_flag("help") => {
                println!("{SDK_UPDATE_HELP}");
                0
            }
            Some(("update", flags)) => sdk::update(flags.get_one::<PathBuf>("directory").map(PathBuf::as_path), flags.get_flag("no-install"), platform),
            Some(("show", flags)) => show_sdk(flags),
            _ => show_sdk(flags),
        },
        "vm" => arguments::with_text("acdev vm", rest, vm::run),
        "pm" => arguments::with_text("acdev pm", rest, |args| pm::run(args, platform)),
        "run" => arguments::script("acdev", rest, 1, platform),
        "runtime" => runtime(rest, platform, false),
        _ => unsupported(name),
    }
}
