use std::ffi::OsString;

use clap::builder::OsStringValueParser;
use clap::{Arg, Command, Error};

pub(crate) fn command(name: &'static str, help: &'static str) -> Command {
    Command::new(name).disable_help_subcommand(true).allow_external_subcommands(true).override_help(help).version(format!(
        "{} (contract level {})",
        env!("CARGO_PKG_VERSION"),
        acde::API_LEVEL
    ))
}

pub(crate) fn forward(name: &'static str) -> Command {
    Command::new(name)
        .disable_help_flag(true)
        .arg(Arg::new("arguments").num_args(0..).allow_hyphen_values(true).trailing_var_arg(true).value_parser(OsStringValueParser::new()))
}

pub(crate) fn report(error: Error, status: i32) -> i32 {
    let code = if error.use_stderr() { status } else { 0 };
    let _ = error.print();
    code
}

pub(crate) fn with_text(name: &str, args: &[OsString], run: impl FnOnce(&[String]) -> i32) -> i32 {
    match args.iter().map(|arg| arg.clone().into_string()).collect::<Result<Vec<_>, _>>() {
        Ok(args) => run(&args),
        Err(arg) => {
            eprintln!("{name}: argument is not valid UTF-8: {arg:?}");
            2
        }
    }
}

pub(crate) fn script(program: &str, args: &[OsString], usage_error: i32, platform: acde::Shared) -> i32 {
    let usage = format!("Usage: {program} run <file> [args...]");
    let args = match args {
        [help] if help == "--help" || help == "-h" => {
            println!("{usage}");
            return 0;
        }
        [end, rest @ ..] if end == "--" => rest,
        _ => args,
    };
    if args.is_empty() {
        println!("{usage}");
        return usage_error;
    }
    with_text(&format!("{program} run"), args, |args| acde::start(acde::Entry::Script(args[0].clone()), &args[1..], platform))
}
