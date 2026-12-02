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
usage: acde app <id> | desktop <id|dir> [options]
       acde desktops [--desktop <id>] [--package <dir>]
       acde sessions <dir> [--package <dir>]
       acde applications <dir> [--package <dir>] [--exec <program>]
       acde open [--app <id>] <path|uri>...
       acde run <file> [args...]
       acde pm <install|fetch> [directory] [options]
       acde pm lock [directory] | acde pm cache
       acde doctor [--json]
       acde --version | --help

app <id> opens one app and desktop <id|dir> a desktop, each in a host window (what acdev dev runs).
doctor checks what that needs here (host files, GPU, display) and exits 1 when something is missing.

Options:
  --desktop <id|dir>   the desktop to start (else ACDE_DESKTOP, else the last one, else the first installed)
  --size <W>x<H>       the size of the desktop's host window (default 1440x900)
  --scale <n>          the scale (default 1)
  --seconds <n>        end after n seconds
  -V, --version        print the version and contract level
  -h, --help           print this help
";

#[cfg(target_os = "linux")]
fn outer() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some() || std::env::var_os("DISPLAY").is_some() || acde_hostwin::headless()
}

#[cfg(target_os = "linux")]
fn is_app_id(id: &str) -> bool {
    id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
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
    let args: Vec<String> = std::env::args().collect();
    // First, before any thread: inside an app bundle this sets up the environment and the log file.
    #[cfg(target_os = "macos")]
    let args = bundle::arguments(&args).unwrap_or(args);
    acde::log::init();
    let platform: acde::Shared = std::sync::Arc::new(platform::Host);
    let code = if args.get(1).is_some_and(|arg| arg == "cli") { dispatch::run(&args[2..], platform) } else { runtime(&args, platform) };
    acde::exit(code);
}

fn runtime(args: &[String], platform: acde::Shared) -> i32 {
    match args.get(1).map(String::as_str) {
        Some("--version" | "-V") => {
            println!("{}", acde::program_version("acde", env!("CARGO_PKG_VERSION")));
            0
        }
        Some("--help" | "-h") | None => {
            print!("{USAGE}");
            0
        }
        Some("pm") => pm::run(&args[2..], platform),
        Some("doctor") => doctor::run(&args[2..]),
        _ => acde::common(args, &platform).unwrap_or_else(|| hosted(&args[1..], platform)),
    }
}
