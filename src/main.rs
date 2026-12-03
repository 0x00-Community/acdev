#[cfg(target_os = "macos")]
mod bundle;
mod chooser;
mod control;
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
        Some(other) => {
            eprintln!("acdev-win: unknown command {other}");
            eprint!("{}", serve::USAGE);
            2
        }
    };
    acde::exit(code);
}
