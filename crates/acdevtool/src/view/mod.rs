mod display;
mod keys;
mod qmp;
mod window;

use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::{Arc, Mutex};

use winit::event_loop::EventLoop;

struct Stderr;

impl log::Log for Stderr {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        let ours = metadata.target().starts_with("acdevtool");
        metadata.level() <= if ours { log::max_level() } else { log::LevelFilter::Warn }
    }

    fn log(&self, record: &log::Record<'_>) {
        if self.enabled(record.metadata()) {
            eprintln!("acdevtool view: [{}] {}", record.target(), record.args());
        }
    }

    fn flush(&self) {}
}

static LOGGER: Stderr = Stderr;

fn start_logging() {
    let debug = std::env::var_os("ACDEV_VIEWER_DEBUG").is_some();
    let _ = log::set_logger(&LOGGER);
    log::set_max_level(if debug { log::LevelFilter::Debug } else { log::LevelFilter::Info });
}

struct Args {
    qmp: PathBuf,
    title: String,
    outputs: Option<u32>,
    pid_file: Option<PathBuf>,
}

struct PidFile(PathBuf);

impl PidFile {
    fn write(file: PathBuf) -> Result<PidFile, String> {
        std::fs::write(&file, format!("{}\n", std::process::id())).map_err(|e| format!("acdevtool view: {}: {e}", file.display()))?;
        Ok(PidFile(file))
    }
}

impl Drop for PidFile {
    fn drop(&mut self) {
        let ours = std::fs::read_to_string(&self.0).is_ok_and(|text| text.trim() == std::process::id().to_string());
        if ours {
            let _ = std::fs::remove_file(&self.0);
        }
    }
}

fn parse(args: &[String]) -> Result<Args, String> {
    let mut qmp = None;
    let mut title = String::from("acdev");
    let mut outputs = None;
    let mut pid_file = None;
    let mut given = args.iter().cloned();
    while let Some(flag) = given.next() {
        match (flag.as_str(), given.next()) {
            ("--qmp", Some(path)) => qmp = Some(PathBuf::from(path)),
            ("--title", Some(text)) => title = text,
            ("--pid-file", Some(path)) => pid_file = Some(PathBuf::from(path)),
            ("--outputs", Some(count)) => outputs = Some(count.parse().map_err(|_| format!("acdevtool view: --outputs {count}: a count"))?),
            _ => return Err(crate::USAGE.into()),
        }
    }
    Ok(Args { qmp: qmp.ok_or(crate::USAGE)?, title, outputs, pid_file })
}

#[cfg(target_os = "linux")]
fn on_wslg() -> bool {
    let asked = std::env::var_os("ACDEV_VIEWER_WAYLAND").is_some();
    !asked && std::env::var_os("DISPLAY").is_some() && std::path::Path::new("/mnt/wslg").is_dir()
}

fn switch_on(args: &Args, outputs: u32) -> Result<(), String> {
    let stream = qmp::open_display(&args.qmp).map_err(|e| format!("acdevtool view: {}: {e}", args.qmp.display()))?;
    display::switch_on(stream, outputs).map_err(|e| format!("acdevtool view: D-Bus display: {e}"))
}

fn run(args: &[String]) -> Result<(), String> {
    let args = parse(args)?;
    if let Some(outputs) = args.outputs {
        return switch_on(&args, outputs);
    }
    let mut builder = EventLoop::<display::Event>::with_user_event();
    #[cfg(target_os = "linux")]
    if on_wslg() {
        log::info!("WSLg: using X11 (its Wayland compositor crashes on this window; ACDEV_VIEWER_WAYLAND=1 to try Wayland)");
        winit::platform::x11::EventLoopBuilderExtX11::with_x11(&mut builder);
    }
    let event_loop = builder.build().map_err(|e| format!("acdevtool view: event loop: {e}"))?;
    let stream = qmp::open_display(&args.qmp).map_err(|e| format!("acdevtool view: {}: {e}", args.qmp.display()))?;
    let frame = Arc::new(Mutex::new(display::Frame::default()));
    let display = display::connect(stream, frame.clone(), event_loop.create_proxy()).map_err(|e| format!("acdevtool view: D-Bus display: {e}"))?;
    let _pid = args.pid_file.map(PidFile::write).transpose()?;
    let mut viewer = window::Viewer::new(args.title, frame, display.inputs.clone());
    event_loop.run_app(&mut viewer).map_err(|e| format!("acdevtool view: {e}"))?;
    drop(display);
    Ok(())
}

pub fn main(args: &[String]) -> ExitCode {
    start_logging();
    match run(args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::from(2)
        }
    }
}
