use std::sync::mpsc;
use std::time::{Duration, Instant};

use acde::gpu::kurbo::{Affine, Rect};
use acde::gpu::peniko::{Color, Fill};
use acde::gpu::{Gpu, PaintRef, PaintScene, Scene, wgpu};
use acde::vello::Offscreen;

pub const HELP: &str = "\
usage: acde doctor [--json]
  checks what acdev needs to run apps on this machine: the GPU (it draws a test frame),
  and on Linux the display and the keyboard layout data; --json: one JSON object on stdout. Exit code 1 when a check fails.
";
const GPU_WAIT: Duration = Duration::from_secs(30);
const FRAME: (u32, u32) = (16, 16);
const PROBE: [u8; 4] = [0x33, 0x99, 0xcc, 0xff];
const TOLERANCE: u8 = 2;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Status {
    Ok,
    Warn,
    Error,
}

impl Status {
    fn name(self) -> &'static str {
        match self {
            Status::Ok => "ok",
            Status::Warn => "warn",
            Status::Error => "error",
        }
    }
}

struct Check {
    id: &'static str,
    title: &'static str,
    status: Status,
    summary: String,
    fix: Option<String>,
}

impl Check {
    fn new(id: &'static str, title: &'static str, status: Status, summary: impl Into<String>, fix: Option<&str>) -> Self {
        Self { id, title, status, summary: summary.into(), fix: fix.map(str::to_owned) }
    }
}

pub fn invalid(arg: &std::ffi::OsStr) -> i32 {
    eprintln!("acde doctor: unknown argument {}", arg.to_string_lossy());
    eprintln!("usage: acde doctor [--json]");
    2
}

pub fn run(json: bool) -> i32 {
    let mut checks: Vec<Check> = display().into_iter().chain(keyboard()).collect();
    checks.push(gpu());
    let version = env!("CARGO_PKG_VERSION");
    let exe = std::env::current_exe().map(|path| path.display().to_string()).unwrap_or_default();
    if json {
        let list: Vec<_> =
            checks.iter().map(|c| serde_json::json!({"id": c.id, "title": c.title, "status": c.status.name(), "summary": c.summary, "fix": c.fix})).collect();
        let report = serde_json::json!({
            "acde": version,
            "level": acde::API_LEVEL,
            "platform": std::env::consts::OS,
            "exe": exe,
            "checks": list,
        });
        println!("{report}");
    } else {
        println!("acde {version} (contract level {}): {exe}", acde::API_LEVEL);
        for check in &checks {
            println!("{:<6} {}: {}", check.status.name(), check.title, check.summary);
            if let Some(fix) = &check.fix {
                println!("{:<6} fix: {fix}", "");
            }
        }
    }
    i32::from(checks.iter().any(|c| c.status == Status::Error))
}

#[cfg(target_os = "linux")]
fn display() -> Option<Check> {
    let named = |name: &str| std::env::var(name).ok().map(|value| format!("{name}={value}"));
    let check = if crate::outer() {
        let place = named("WAYLAND_DISPLAY").or_else(|| named("DISPLAY")).unwrap_or_else(|| "ACDE_HEADLESS".into());
        Check::new("display", "display", Status::Ok, format!("host windows can open here ({place})"), None)
    } else {
        Check::new(
            "display",
            "display",
            Status::Warn,
            "neither WAYLAND_DISPLAY nor DISPLAY is set, so acde app and acde desktop cannot open a host window here: \
             they would try to start a session on the screen (DRM) instead",
            Some("run acdev dev --headless, or run it inside a graphical session"),
        )
    };
    Some(check)
}

#[cfg(not(target_os = "linux"))]
fn display() -> Option<Check> {
    None
}

#[cfg(target_os = "linux")]
fn keyboard() -> Option<Check> {
    if acde_hostwin::headless() {
        return Some(Check::new("keyboard", "keyboard", Status::Ok, "ACDE_HEADLESS is set, so no host window reads the keyboard", None));
    }
    let found = acde_hostwin::keyboard();
    let status = match found {
        acde_hostwin::Keyboard::Ready(_) => Status::Ok,
        _ => Status::Error,
    };
    let summary = match status {
        Status::Ok => found.summary(),
        _ => format!("{}, so opening a host window fails", found.summary()),
    };
    Some(Check { id: "keyboard", title: "keyboard", status, summary, fix: found.fix() })
}

#[cfg(not(target_os = "linux"))]
fn keyboard() -> Option<Check> {
    None
}

fn gpu() -> Check {
    let (tx, rx) = mpsc::channel();
    let spawned = std::thread::Builder::new().name("acde-doctor".into()).spawn(move || _ = tx.send(draw()));
    if let Err(e) = spawned {
        return Check::new("gpu", "gpu", Status::Error, format!("cannot start a thread for the test frame: {e}"), None);
    }
    match rx.recv_timeout(GPU_WAIT) {
        Ok(Ok((summary, false))) => Check::new("gpu", "gpu", Status::Ok, summary, None),
        Ok(Ok((summary, true))) => Check::new(
            "gpu",
            "gpu",
            Status::Warn,
            format!("{summary}; this is a software adapter, so pages render on the CPU and animate slowly"),
            Some(software_fix()),
        ),
        Ok(Err(summary)) => Check { id: "gpu", title: "gpu", status: Status::Error, summary, fix: vulkan_loader_fix() },
        Err(_) => Check::new(
            "gpu",
            "gpu",
            Status::Error,
            format!("the GPU did not finish a {}x{} test frame within {} s", FRAME.0, FRAME.1, GPU_WAIT.as_secs()),
            Some("update the GPU driver, or restart the machine if the GPU hangs"),
        ),
    }
}

#[cfg(target_os = "linux")]
const VULKAN_LOADER: &str = "libvulkan.so.1";

#[cfg(target_os = "linux")]
fn vulkan_loader_fix() -> Option<String> {
    let error = unsafe { libloading::Library::new(VULKAN_LOADER) }.err()?;
    let detail = std::error::Error::source(&error).map_or_else(|| error.to_string(), ToString::to_string);
    Some(loader_fix(&detail))
}

#[cfg(target_os = "linux")]
fn loader_fix(error: &str) -> String {
    format!(
        "the Vulkan loader {VULKAN_LOADER} does not load ({error}): install it (vulkan-icd-loader on Arch, libvulkan1 on Debian and Ubuntu) \
         or add the directory that has it to LD_LIBRARY_PATH; when the GPU's driver is outside the system paths as well, \
         set VK_DRIVER_FILES to its ICD file"
    )
}

#[cfg(not(target_os = "linux"))]
fn vulkan_loader_fix() -> Option<String> {
    None
}

fn software_fix() -> &'static str {
    let release = std::fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    if release.to_lowercase().contains("microsoft") {
        "on WSL, WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1 uses the GPU through Dozen \
         (Vulkan on Direct3D 12, not a conformant driver)"
    } else {
        "install or update the GPU's driver (on Linux its Vulkan driver), or run on a machine with a GPU"
    }
}

fn draw() -> Result<(String, bool), String> {
    let started = Instant::now();
    let (_, _, gpu) = Gpu::open("acde doctor")?;
    let info = gpu.info.clone();
    let driver = [info.driver.as_str(), info.driver_info.as_str()].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ");
    let kind = match info.device_type {
        wgpu::DeviceType::IntegratedGpu => "integrated GPU",
        wgpu::DeviceType::DiscreteGpu => "discrete GPU",
        wgpu::DeviceType::VirtualGpu => "virtual GPU",
        wgpu::DeviceType::Cpu => "CPU",
        wgpu::DeviceType::Other => "GPU",
    };
    let api = match info.backend {
        wgpu::Backend::Dx12 => "Direct3D 12",
        wgpu::Backend::Metal => "Metal",
        wgpu::Backend::Vulkan => "Vulkan",
        other => other.to_str(),
    };
    let mut name = format!("{} ({api}, {kind}", info.name);
    if !driver.is_empty() {
        name.push_str(&format!(", driver {driver}"));
    }
    name.push(')');
    let mut offscreen = Offscreen::new(gpu.clone()).map_err(|e| format!("{name}: {e}"))?;
    let mut scene = Scene::new();
    let [r, g, b, a] = PROBE;
    let area = Rect::new(0.0, 0.0, f64::from(FRAME.0), f64::from(FRAME.1));
    scene.fill(Fill::NonZero, Affine::IDENTITY, PaintRef::Solid(Color::from_rgba8(r, g, b, a)), None, &area);
    let image = offscreen.draw(scene, FRAME, Affine::IDENTITY).map_err(|e| format!("{name}: drawing a test frame: {e}"))?;
    let pixel = gpu.read(&image.texture, [FRAME.0 / 2, FRAME.1 / 2, 1, 1]).map_err(|e| format!("{name}: reading the test frame back: {e}"))?;
    if pixel.len() != 4 || pixel.iter().zip(PROBE).any(|(got, want)| got.abs_diff(want) > TOLERANCE) {
        return Err(format!("{name} drew a test frame, but it read back {pixel:?} instead of {PROBE:?}"));
    }
    let software = info.device_type == wgpu::DeviceType::Cpu;
    Ok((format!("{name}: drew a test frame in {} ms", started.elapsed().as_millis()), software))
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn a_missing_vulkan_loader_gets_its_own_fix() {
        let fix = loader_fix("libvulkan.so.1: cannot open shared object file: No such file or directory");
        for part in [VULKAN_LOADER, "LD_LIBRARY_PATH", "VK_DRIVER_FILES", "libvulkan1", "vulkan-icd-loader", "No such file"] {
            assert!(fix.contains(part), "{part:?} missing from {fix}");
        }
    }

    #[test]
    fn a_loadable_vulkan_loader_adds_no_fix() {
        if unsafe { libloading::Library::new(VULKAN_LOADER) }.is_ok() {
            assert_eq!(vulkan_loader_fix(), None);
        } else {
            assert!(vulkan_loader_fix().is_some_and(|fix| fix.contains("LD_LIBRARY_PATH")));
        }
    }
}
