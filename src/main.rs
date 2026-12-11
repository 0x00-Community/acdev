use std::ffi::{OsStr, OsString};

use clap::{Arg, ArgAction, Command};

#[path = "cli/arguments.rs"]
mod arguments;
#[path = "cli/assets.rs"]
mod assets;
#[path = "cli/build.rs"]
mod build;
#[cfg(target_os = "macos")]
mod bundle;
#[path = "cli/check.rs"]
mod check;
mod chooser;
#[path = "cli/dispatch.rs"]
mod dispatch;
mod doctor;
mod hostinput;
mod hostnative;
#[path = "cli/new.rs"]
mod new;
mod platform;
mod pm;
#[path = "cli/sdk.rs"]
mod sdk;
#[path = "cli/update.rs"]
mod update;
#[path = "cli/vm/mod.rs"]
mod vm;

#[cfg(target_os = "linux")]
#[global_allocator]
static ALLOCATOR: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

#[cfg(target_os = "macos")]
#[global_allocator]
static ALLOCATOR: acde::memory::Alloc = acde::memory::Alloc;

#[cfg(target_os = "macos")]
#[used]
#[unsafe(link_section = "__TEXT,__info_plist")]
static INFO_PLIST: [u8; include_bytes!("Info.plist").len()] = *include_bytes!("Info.plist");

const USAGE: &str = "\
usage: acde app <id|dir> | desktop [id|dir] [options]
       acde lock <desktop id|dir> [options]
       acde run <file> [args...]
       acde pm <install|fetch> [directory] [options]
       acde pm lock [directory] | acde pm cache
       acde doctor [--json]
       acde --version | --help

app opens one app and desktop opens a desktop in a host window.
doctor checks what that needs here (host files, GPU, display, keyboard) and exits 1 when something is missing.

Options:
  --size <W>x<H>       the size of the host window
  --scale <n>          the scale (default 1)
  --seconds <n>        end after n seconds
  --shot <file>        write a PNG screenshot
  --shot-after <ms>    delay before a screenshot
  -V, --version        print the version and contract level
  -h, --help           print this help
";

#[cfg(target_os = "linux")]
fn outer() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some() || std::env::var_os("DISPLAY").is_some() || acde_hostwin::headless()
}

#[cfg(target_os = "linux")]
fn is_app_id(id: &str) -> bool {
    id.starts_with(|c: char| c.is_ascii_alphanumeric()) && id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

#[cfg(target_os = "linux")]
fn hosted_app_id(args: &[String]) -> Option<String> {
    let [command, target, ..] = args else { return None };
    let entries = match command.as_str() {
        "app" => "apps",
        "desktop" | "lock" => "desktops",
        _ => return None,
    };
    let path = std::path::Path::new(target);
    if path.is_absolute() || target.starts_with('.') {
        let manifest: serde_json::Value = serde_json::from_slice(&std::fs::read(path.join("package.json")).ok()?).ok()?;
        let id = manifest["acde"][entries].as_array()?.first()?["id"].as_str()?;
        return is_app_id(id).then(|| id.to_owned());
    }
    is_app_id(target).then(|| target.clone())
}

fn hosted(args: &[String], platform: acde::Shared) -> i32 {
    #[cfg(target_os = "linux")]
    let app_id = hosted_app_id(args).unwrap_or_else(|| "acdev".into());
    #[cfg(not(target_os = "linux"))]
    let app_id = String::new();
    let args = args.to_vec();
    acde_hostwin::run(app_id, move || acde::start(acde::Entry::Broker, &args, platform))
}

fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    // First, before any thread: inside an app bundle this sets up the environment and the log file.
    #[cfg(target_os = "macos")]
    let args = bundle::arguments(&args).unwrap_or(args);
    acde::log::init();
    let platform: acde::Shared = std::sync::Arc::new(platform::Host);
    acde::exit(runtime(&args, platform, true));
}

fn runtime(args: &[OsString], platform: acde::Shared, launcher: bool) -> i32 {
    let mut command = arguments::command("acde", USAGE)
        .allow_external_subcommands(false)
        .subcommand(
            Command::new("doctor")
                .disable_help_flag(true)
                .arg(Arg::new("help").short('h').long("help").action(ArgAction::SetTrue).conflicts_with("json"))
                .arg(Arg::new("json").long("json").action(ArgAction::SetTrue)),
        )
        .subcommand(arguments::forward("pm"));
    for name in ["run", "app", "desktop", "lock", "service"] {
        command = command.subcommand(arguments::forward(name));
    }
    if launcher {
        command = command.subcommand(arguments::forward("cli").hide(true));
    }
    let matches = match command.try_get_matches_from(std::iter::once(OsStr::new("acde")).chain(args.iter().map(OsString::as_os_str))) {
        Ok(matches) => matches,
        Err(_error) if args.first().is_some_and(|arg| arg == "doctor") && args.len() > 1 => {
            return doctor::invalid(&args[1]);
        }
        Err(error) => return arguments::report(error, 2),
    };
    match matches.subcommand() {
        None => {
            print!("{USAGE}");
            0
        }
        Some(("cli", _)) if launcher => dispatch::run(&args[1..], platform),
        Some(("doctor", _)) if args.iter().skip(1).any(|arg| arg == "--") => doctor::invalid(&args[1]),
        Some(("doctor", flags)) if flags.get_flag("help") => {
            print!("{}", doctor::HELP);
            0
        }
        Some(("doctor", flags)) => doctor::run(flags.get_flag("json")),
        Some(("pm", _)) => arguments::with_text("acde pm", &args[1..], |args| pm::run(args, platform)),
        Some(("run", _)) => arguments::script("acde", &args[1..], 2, platform),
        Some(_) if matches!(&args[1..], [flag] if flag == "--help" || flag == "-h") => {
            print!("{USAGE}");
            0
        }
        Some(_) => arguments::with_text("acde", args, |args| hosted(args, platform)),
    }
}
