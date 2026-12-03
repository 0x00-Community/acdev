#[cfg(target_os = "macos")]
mod bundle;
mod chooser;
mod control;
mod doctor;
mod hostinput;
mod hostnative;
mod platform;
mod serve;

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

#[cfg(target_os = "linux")]
fn outer() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some() || std::env::var_os("DISPLAY").is_some() || acde_hostwin::headless()
}

fn serve(args: &[String]) -> i32 {
    let serve = match serve::Serve::parse(args, serve::read_stdin) {
        Ok(serve) => serve,
        Err(e) => {
            eprintln!("acdev-win serve: {e}");
            eprint!("{}", serve::USAGE);
            return 2;
        }
    };
    let launcher = serve.launcher();
    let control = match serve.control_fd.map(control::Control::take).transpose() {
        Ok(control) => control,
        Err(e) => {
            eprintln!("acdev-win serve: {e}");
            return 2;
        }
    };
    if let Err(e) = acde::settings::give(serve.settings) {
        eprintln!("acdev-win serve: {e}");
        return 1;
    }
    if acde_hostwin::configure(serve.host).is_err() {
        eprintln!("acdev-win serve: the host window read its settings before serve gave them");
        return 1;
    }
    match serve.log.as_deref() {
        Some(filters) => acde::log::init_with(Some(filters)),
        None => acde::log::init(),
    }
    let platform: acde::Shared = std::sync::Arc::new(platform::Host);
    let report: acde_hostwin::Report = Box::new(move |result| {
        let line = serve::ready_line(&result);
        match control {
            Some(control) => control.say(&line),
            None => log::info!("serve: {line}"),
        }
    });
    acde_hostwin::run(
        move || {
            if launcher.is_empty() {
                loop {
                    std::thread::park();
                }
            }
            acde::start(acde::Entry::Broker, &launcher, platform)
        },
        report,
    )
}

fn legacy_host() -> acde_hostwin::Settings {
    let var = |name: &str| std::env::var(name).ok();
    let on = |name: &str| var(name).is_some_and(|v| !v.is_empty() && v != "0");
    acde_hostwin::Settings {
        headless: on("ACDE_HEADLESS"),
        size: var("ACDE_SIZE").and_then(|text| {
            let (w, h) = text.split_once('x')?;
            Some([w.trim().parse().ok()?, h.trim().parse().ok()?])
        }),
        scale: var("ACDE_SCALE").and_then(|s| s.trim().parse().ok()),
        hud: on("ACDE_HUD"),
        no_vsync: var("ACDE_NO_VSYNC").is_some(),
        dump: std::env::var_os("ACDE_HOST_DUMP").map(std::path::PathBuf::from),
        fault: var("ACDE_HOST_FAULT"),
    }
}

fn legacy(args: &[String]) -> i32 {
    acde::log::init();
    _ = acde_hostwin::configure(legacy_host());
    let platform: acde::Shared = std::sync::Arc::new(platform::Host);
    if args.get(1).is_some_and(|command| command == "doctor") {
        return doctor::run(&args[2..]);
    }
    if let Some(code) = acde::common(args, &platform) {
        return code;
    }
    let args = args[1..].to_vec();
    acde_hostwin::run(move || acde::start(acde::Entry::Broker, &args, platform), Box::new(|_| {}))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    // First, before any thread: inside an app bundle this sets up the environment and the log file.
    #[cfg(target_os = "macos")]
    let args = bundle::arguments(&args).unwrap_or(args);
    let code = match args.get(1).map(String::as_str) {
        Some("--version" | "-V") => {
            println!("{}", serve::version_line());
            0
        }
        Some("--help" | "-h") | None => {
            print!("{}", serve::USAGE);
            0
        }
        Some("serve") => serve(&args[2..]),
        _ => legacy(&args),
    };
    acde::exit(code);
}
