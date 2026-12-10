use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

pub const PROTOCOL: u32 = 1;

pub const USAGE: &str = "\
usage: acdev-win serve [<config file> | --config-stdin] [--control-fd N] [--<setting> ...]
       acdev-win --version
";

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Switch,
    Text,
    Path,
    Paths,
    Number,
}

const SETTINGS: &[(&str, &str, Kind)] = &[
    ("app", "app", Kind::Text),
    ("desktop", "desktop", Kind::Text),
    ("lock", "lock", Kind::Text),
    ("package-dir", "packageDirs", Kind::Paths),
    ("headless", "headless", Kind::Switch),
    ("size", "size", Kind::Text),
    ("scale", "scale", Kind::Number),
    ("storage", "storage", Kind::Path),
    ("memory-storage", "memoryStorage", Kind::Switch),
    ("places", "places", Kind::Path),
    ("color-scheme", "colorScheme", Kind::Text),
    ("backend-runtime", "backendRuntime", Kind::Text),
    ("dev", "dev", Kind::Text),
    ("inspect-backend", "inspectBackend", Kind::Number),
    ("debug-dir", "debugDir", Kind::Path),
    ("seconds", "seconds", Kind::Number),
    ("shot", "shot", Kind::Path),
    ("shot-after", "shotAfter", Kind::Number),
    ("null-audio", "nullAudio", Kind::Switch),
    ("fake-capture", "fakeCapture", Kind::Switch),
    ("frame-style", "frameStyle", Kind::Text),
    ("paint-verify", "paintVerify", Kind::Switch),
    ("canvas-max-commands", "canvasMaxCommands", Kind::Number),
    ("web-fps", "webFps", Kind::Number),
    ("profile-dir", "profileDir", Kind::Path),
    ("profile-seconds", "profileSeconds", Kind::Number),
    ("no-code-cache", "noCodeCache", Kind::Switch),
    ("code-cache-dir", "codeCacheDir", Kind::Path),
    ("gpu-cache-dir", "gpuCacheDir", Kind::Path),
    ("gpu-allow-cpu", "gpuAllowCpu", Kind::Switch),
    ("js-dir", "jsDir", Kind::Path),
    ("hud", "hud", Kind::Switch),
    ("no-vsync", "noVsync", Kind::Switch),
    ("host-dump", "hostDump", Kind::Path),
    ("host-fault", "hostFault", Kind::Text),
    ("log", "log", Kind::Text),
];

#[derive(Debug, PartialEq)]
pub enum Target {
    Nothing,
    App(String),
    Desktop(String),
    Lock(String),
}

#[derive(Debug)]
pub struct Serve {
    pub target: Target,
    pub control_fd: Option<i32>,
    pub settings: acde::settings::Settings,
    pub host: acde_hostwin::Settings,
    pub launch: Vec<String>,
    pub log: Option<String>,
}

fn kind_of(key: &str) -> Option<Kind> {
    SETTINGS.iter().find(|(_, name, _)| *name == key).map(|(_, _, kind)| *kind)
}

fn flag_of(arg: &str) -> Option<(&'static str, Kind)> {
    let name = arg.strip_prefix("--")?;
    SETTINGS.iter().find(|(flag, _, _)| *flag == name).map(|(_, key, kind)| (*key, *kind))
}

fn within(dir: &Path, path: &str) -> String {
    if Path::new(path).is_absolute() { path.to_owned() } else { dir.join(path).to_string_lossy().into_owned() }
}

fn checked(map: Map<String, Value>, base: Option<&Path>) -> Result<Map<String, Value>, String> {
    let mut out = Map::new();
    for (key, value) in map {
        let Some(kind) = kind_of(&key) else { return Err(format!("unknown setting {key}")) };
        let value = match (kind, value) {
            (Kind::Switch, Value::Bool(on)) => Value::Bool(on),
            (Kind::Text, Value::String(text)) => Value::String(text),
            (Kind::Number, Value::Number(number)) => Value::Number(number),
            (Kind::Path, Value::String(path)) => Value::String(base.map_or(path.clone(), |dir| within(dir, &path))),
            (Kind::Paths, Value::Array(paths)) => {
                let paths: Option<Vec<Value>> =
                    paths.into_iter().map(|path| path.as_str().map(|path| Value::String(base.map_or(path.to_owned(), |dir| within(dir, path))))).collect();
                Value::Array(paths.ok_or_else(|| format!("{key}: a list of folders"))?)
            }
            (kind, _) => {
                let wanted = match kind {
                    Kind::Switch => "true or false",
                    Kind::Text | Kind::Path => "a string",
                    Kind::Paths => "a list of folders",
                    Kind::Number => "a number",
                };
                return Err(format!("{key}: {wanted}"));
            }
        };
        out.insert(key, value);
    }
    Ok(out)
}

fn config_file(file: &str) -> Result<Map<String, Value>, String> {
    let text = std::fs::read_to_string(file).map_err(|e| format!("{file}: {e}"))?;
    let base = Path::new(file).parent().map(Path::to_path_buf).unwrap_or_default();
    let base = if base.as_os_str().is_empty() { PathBuf::from(".") } else { base };
    config(&text, Some(&base)).map_err(|e| format!("{file}: {e}"))
}

fn config(text: &str, base: Option<&Path>) -> Result<Map<String, Value>, String> {
    match serde_json::from_str(text) {
        Ok(Value::Object(map)) => checked(map, base),
        Ok(_) => Err("not a JSON object".into()),
        Err(e) => Err(format!("not JSON: {e}")),
    }
}

impl Serve {
    pub fn parse(args: &[String], stdin: impl FnOnce() -> std::io::Result<String>) -> Result<Serve, String> {
        let mut given = Map::new();
        let mut file: Option<&str> = None;
        let mut from_stdin = false;
        let mut control_fd = None;
        let mut extra_dirs = Vec::new();
        let mut rest = args.iter();
        while let Some(arg) = rest.next() {
            if arg == "--config-stdin" {
                from_stdin = true;
                continue;
            }
            let mut value = |name: &str| rest.next().cloned().ok_or_else(|| format!("{name} needs a value"));
            if arg == "--control-fd" {
                let text = value(arg)?;
                control_fd = Some(text.parse::<i32>().ok().filter(|fd| *fd >= 0).ok_or_else(|| format!("--control-fd {text}: a descriptor number"))?);
                continue;
            }
            if !arg.starts_with('-') {
                if file.replace(arg).is_some() {
                    return Err(format!("{arg}: one config file only"));
                }
                continue;
            }
            let Some((key, kind)) = flag_of(arg) else { return Err(format!("unknown setting {arg}")) };
            let parsed = match kind {
                Kind::Switch => Value::Bool(true),
                Kind::Text | Kind::Path => Value::String(value(arg)?),
                Kind::Number => {
                    let text = value(arg)?;
                    let number = text.parse::<f64>().ok().and_then(serde_json::Number::from_f64).ok_or_else(|| format!("{arg} {text}: a number"))?;
                    Value::Number(number)
                }
                Kind::Paths => {
                    extra_dirs.push(Value::String(value(arg)?));
                    continue;
                }
            };
            given.insert(key.to_owned(), parsed);
        }
        if from_stdin && file.is_some() {
            return Err("a config file or --config-stdin, not both".into());
        }
        let mut merged = match (file, from_stdin) {
            (Some(file), _) => config_file(file)?,
            (None, true) => config(&stdin().map_err(|e| format!("--config-stdin: {e}"))?, None).map_err(|e| format!("--config-stdin: {e}"))?,
            (None, false) => Map::new(),
        };
        if !extra_dirs.is_empty() {
            let mut dirs = merged.remove("packageDirs").and_then(|dirs| dirs.as_array().cloned()).unwrap_or_default();
            dirs.extend(extra_dirs);
            merged.insert("packageDirs".into(), Value::Array(dirs));
        }
        merged.extend(given);
        Serve::from_map(merged, control_fd)
    }

    fn from_map(map: Map<String, Value>, control_fd: Option<i32>) -> Result<Serve, String> {
        let text = |key: &str| map.get(key).and_then(Value::as_str).map(str::to_owned);
        let path = |key: &str| text(key).map(PathBuf::from);
        let on = |key: &str| map.get(key).and_then(Value::as_bool).unwrap_or(false);
        let number = |key: &str| map.get(key).and_then(Value::as_f64);
        let whole = |key: &str| -> Result<Option<u64>, String> {
            match number(key) {
                None => Ok(None),
                Some(n) if n >= 0.0 && n.fract() == 0.0 && n <= u64::MAX as f64 => Ok(Some(n as u64)),
                Some(n) => Err(format!("{key} {n}: a whole number")),
            }
        };
        let targets: Vec<Target> =
            [text("app").map(Target::App), text("desktop").map(Target::Desktop), text("lock").map(Target::Lock)].into_iter().flatten().collect();
        let mut targets = targets.into_iter();
        let target = targets.next().unwrap_or(Target::Nothing);
        if targets.next().is_some() {
            return Err("one of app, desktop and lock".into());
        }
        if matches!(&target, Target::App(id) | Target::Desktop(id) | Target::Lock(id) if id.is_empty()) {
            return Err("app, desktop and lock need an id or a folder".into());
        }
        let size = match text("size") {
            None => None,
            Some(size) => Some(parse_size(&size).ok_or_else(|| format!("size {size}: WxH, as 1280x800"))?),
        };
        let scale = number("scale");
        if let Some(scale) = scale
            && !(0.5..=4.0).contains(&scale)
        {
            return Err(format!("scale {scale}: from 0.5 to 4"));
        }
        let storage = match (path("storage"), on("memoryStorage")) {
            (Some(_), true) => return Err("storage or memoryStorage, not both".into()),
            (Some(dir), false) => acde::settings::Storage::Dir(dir),
            (None, true) => acde::settings::Storage::Memory,
            (None, false) => acde::settings::Storage::Default,
        };
        if let Some(scheme) = text("colorScheme")
            && scheme != "light"
            && scheme != "dark"
        {
            return Err(format!("colorScheme {scheme}: light or dark"));
        }
        if let Some(runtime) = text("backendRuntime")
            && runtime != "bun"
            && runtime != "node"
        {
            return Err(format!("backendRuntime {runtime}: bun or node"));
        }
        if let Some(style) = text("frameStyle")
            && style != "mac"
            && style != "windows"
        {
            return Err(format!("frameStyle {style}: mac or windows"));
        }
        let inspect = whole("inspectBackend")?;
        if inspect.is_some_and(|port| port > 65535) {
            return Err("inspectBackend: a port, 0 to 65535".into());
        }
        if inspect.is_some() && text("dev").is_none() {
            return Err("inspectBackend needs dev".into());
        }
        let web_fps = number("webFps");
        if web_fps.is_some_and(|fps| fps <= 0.0) {
            return Err("webFps: more than 0".into());
        }
        let absolute = |key: &str| -> Result<Option<PathBuf>, String> {
            match path(key) {
                Some(dir) if !dir.is_absolute() => Err(format!("{key} {}: an absolute folder", dir.display())),
                other => Ok(other),
            }
        };
        let settings = acde::settings::Settings {
            dev: text("dev"),
            debug_dir: path("debugDir"),
            managed: false,
            package_dirs: map
                .get("packageDirs")
                .and_then(Value::as_array)
                .map(|dirs| dirs.iter().filter_map(Value::as_str).map(PathBuf::from).collect())
                .unwrap_or_default(),
            storage,
            places: path("places"),
            color_scheme: text("colorScheme"),
            backend_runtime: text("backendRuntime"),
            inspect_backend: inspect.map(|port| port.to_string()),
            null_audio: on("nullAudio"),
            fake_capture: on("fakeCapture"),
            frame_style: text("frameStyle"),
            paint_verify: on("paintVerify"),
            canvas_max_commands: whole("canvasMaxCommands")?.map(|n| n as usize),
            web_fps,
            profile_dir: path("profileDir"),
            profile_seconds: whole("profileSeconds")?.filter(|seconds| *seconds > 0),
            code_cache: !on("noCodeCache"),
            code_cache_dir: absolute("codeCacheDir")?,
            gpu_cache_dir: absolute("gpuCacheDir")?,
            gpu_allow_cpu: on("gpuAllowCpu"),
            js_dir: path("jsDir"),
        };
        let host = acde_hostwin::Settings {
            headless: on("headless"),
            size,
            scale,
            hud: on("hud"),
            no_vsync: on("noVsync"),
            dump: path("hostDump"),
            fault: text("hostFault"),
            app_id: app_id(&target),
        };
        let mut launch = Vec::new();
        for (key, flag) in [("seconds", "--seconds"), ("shotAfter", "--shot-after")] {
            if let Some(value) = number(key) {
                if value <= 0.0 {
                    return Err(format!("{key} {value}: more than 0"));
                }
                launch.extend([flag.to_owned(), value.to_string()]);
            }
        }
        if let Some(shot) = text("shot") {
            launch.extend(["--shot".to_owned(), shot]);
        }
        if target == Target::Nothing && !launch.is_empty() {
            return Err("seconds, shot and shotAfter need an app, a desktop or a lock page".into());
        }
        Ok(Serve { target, control_fd, settings, host, launch, log: text("log") })
    }

    pub fn launcher(&self) -> Vec<String> {
        let (kind, id) = match &self.target {
            Target::Nothing => return Vec::new(),
            Target::App(id) => ("app", id),
            Target::Desktop(id) => ("desktop", id),
            Target::Lock(id) => ("lock", id),
        };
        [kind.to_owned(), id.clone()].into_iter().chain(self.launch.iter().cloned()).collect()
    }
}

fn app_id(target: &Target) -> Option<String> {
    let (entries, given) = match target {
        Target::Nothing => return None,
        Target::App(id) => ("apps", id),
        Target::Desktop(id) | Target::Lock(id) => ("desktops", id),
    };
    let folder = Path::new(given);
    let id = if folder.is_absolute() || given.starts_with('.') {
        let manifest: Value = serde_json::from_slice(&std::fs::read(folder.join("package.json")).ok()?).ok()?;
        manifest["acde"][entries].as_array()?.first()?["id"].as_str()?.to_owned()
    } else {
        given.clone()
    };
    let usable = id.starts_with(|c: char| c.is_ascii_alphanumeric()) && id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'));
    usable.then_some(id)
}

fn parse_size(text: &str) -> Option<[f64; 2]> {
    let (w, h) = text.split_once('x')?;
    let (w, h) = (w.trim().parse::<f64>().ok()?, h.trim().parse::<f64>().ok()?);
    (w >= 1.0 && h >= 1.0 && w.is_finite() && h.is_finite()).then_some([w, h])
}

pub fn read_stdin() -> std::io::Result<String> {
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text)?;
    Ok(text)
}

pub fn version_line() -> String {
    format!(
        "acdev-win {} (contract level {}, min level {}, protocol {PROTOCOL}, target {})",
        env!("CARGO_PKG_VERSION"),
        acde::API_LEVEL,
        acde::MIN_API_LEVEL,
        env!("BUILD_TARGET")
    )
}

pub fn ready_line(result: &Result<acde_hostwin::Ready, String>) -> Value {
    match result {
        Ok(ready) => {
            let adapter = &ready.adapter;
            json!({
                "ready": true,
                "pid": std::process::id(),
                "version": env!("CARGO_PKG_VERSION"),
                "protocol": PROTOCOL,
                "dev": ready.dev,
                "cdp": ready.cdp,
                "headless": ready.headless,
                "screen": { "width": ready.screen[0], "height": ready.screen[1], "scale": ready.scale },
                "gpu": {
                    "name": adapter.name,
                    "backend": adapter.backend.to_str(),
                    "type": format!("{:?}", adapter.device_type),
                    "driver": adapter.driver,
                    "driverInfo": adapter.driver_info,
                    "vendor": adapter.vendor,
                    "device": adapter.device,
                    "cpu": adapter.device_type == acde::gpu::wgpu::DeviceType::Cpu,
                    "tier": ready.tier,
                    "renderer": {
                        "computeShaders": ready.renderer.compute_shaders,
                        "storageBuffersPerStage": ready.renderer.storage_buffers_per_stage,
                        "workgroupInvocations": ready.renderer.workgroup_invocations,
                    },
                },
            })
        }
        Err(error) => json!({ "ready": false, "pid": std::process::id(), "error": error }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use acde::gpu::wgpu;

    fn ready(device_type: wgpu::DeviceType, tier: Option<&'static str>) -> acde_hostwin::Ready {
        acde_hostwin::Ready {
            dev: None,
            cdp: None,
            adapter: wgpu::AdapterInfo {
                name: "llvmpipe (LLVM 19.1.7, 128 bits)".into(),
                vendor: 65541,
                driver: "llvmpipe".into(),
                driver_info: "Mesa 25.0.7".into(),
                ..wgpu::AdapterInfo::new(device_type, wgpu::Backend::Vulkan)
            },
            tier,
            renderer: acde::vello::Capacity { compute_shaders: true, storage_buffers_per_stage: 8, workgroup_invocations: 256 },
            headless: true,
            screen: [400.0, 300.0],
            scale: 1.0,
        }
    }

    #[test]
    fn the_ready_line_says_the_tier_whether_the_adapter_is_a_cpu_and_what_the_renderer_depends_on() {
        let line = ready_line(&Ok(ready(wgpu::DeviceType::Cpu, Some("WebGPU features"))));
        let gpu = &line["gpu"];
        assert_eq!(gpu["type"], "Cpu");
        assert_eq!(gpu["cpu"], true);
        assert_eq!(gpu["tier"], "WebGPU features");
        assert_eq!(gpu["renderer"], json!({ "computeShaders": true, "storageBuffersPerStage": 8, "workgroupInvocations": 256 }));
        assert_eq!(gpu["backend"], "vulkan");
        assert_eq!(line["protocol"], PROTOCOL);
    }

    #[test]
    fn a_hardware_adapter_is_not_a_cpu_and_an_unknown_tier_is_null() {
        let line = ready_line(&Ok(ready(wgpu::DeviceType::IntegratedGpu, None)));
        assert_eq!(line["gpu"]["cpu"], false);
        assert_eq!(line["gpu"]["tier"], Value::Null);
    }

    #[test]
    fn a_runtime_that_cannot_draw_says_why() {
        let line = ready_line(&Err("web layer unavailable: llvmpipe: vello cannot draw on it: no compute shaders".into()));
        assert_eq!(line["ready"], false);
        assert_eq!(line["error"], "web layer unavailable: llvmpipe: vello cannot draw on it: no compute shaders");
    }

    fn parse(args: &[&str]) -> Result<Serve, String> {
        Serve::parse(&args.iter().map(|a| a.to_string()).collect::<Vec<_>>(), || Ok(String::new()))
    }

    #[test]
    fn settings_come_from_arguments() {
        let serve = parse(&[
            "--app",
            "notes",
            "--headless",
            "--size",
            "1280x800",
            "--scale",
            "2",
            "--package-dir",
            "/a",
            "--package-dir",
            "/b",
            "--memory-storage",
            "--dev",
            "/tmp/dev.sock",
            "--inspect-backend",
            "9229",
            "--control-fd",
            "3",
            "--hud",
            "--seconds",
            "5",
        ])
        .unwrap();
        assert_eq!(serve.target, Target::App("notes".into()));
        assert_eq!(serve.control_fd, Some(3));
        assert!(serve.host.headless && serve.host.hud);
        assert_eq!(serve.host.size, Some([1280.0, 800.0]));
        assert_eq!(serve.host.scale, Some(2.0));
        assert_eq!(serve.settings.package_dirs, [PathBuf::from("/a"), PathBuf::from("/b")]);
        assert_eq!(serve.settings.storage, acde::settings::Storage::Memory);
        assert_eq!(serve.settings.dev.as_deref(), Some("/tmp/dev.sock"));
        assert_eq!(serve.settings.inspect_backend.as_deref(), Some("9229"));
        assert_eq!(serve.launcher(), ["app", "notes", "--seconds", "5"]);
    }

    #[test]
    fn the_host_window_app_id_is_the_targets_id_or_its_folders_first_entry() {
        assert_eq!(app_id(&Target::App("notes".into())).as_deref(), Some("notes"));
        assert_eq!(app_id(&Target::Lock("dopame".into())).as_deref(), Some("dopame"));
        assert_eq!(app_id(&Target::App("记账".into())), None);
        assert_eq!(app_id(&Target::Nothing), None);
        let dir = std::env::temp_dir().join(format!("acdev-app-id-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("package.json"), r#"{ "acde": { "desktops": [{ "id": "dopame" }] } }"#).unwrap();
        let folder = dir.to_string_lossy().into_owned();
        assert_eq!(app_id(&Target::Desktop(folder.clone())).as_deref(), Some("dopame"));
        assert_eq!(app_id(&Target::App(folder)), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn no_target_is_a_bare_host() {
        let serve = parse(&["--headless"]).unwrap();
        assert_eq!(serve.target, Target::Nothing);
        assert!(serve.launcher().is_empty());
        assert_eq!(serve.settings, acde::settings::Settings::default());
    }

    #[test]
    fn a_config_on_stdin_is_overridden_by_arguments() {
        let args: Vec<String> = ["--config-stdin", "--size", "800x600", "--package-dir", "/more"].iter().map(|a| a.to_string()).collect();
        let serve = Serve::parse(&args, || Ok(r#"{"desktop":"dopame","size":"1440x900","packageDirs":["/pkgs"],"backendRuntime":"bun"}"#.into())).unwrap();
        assert_eq!(serve.target, Target::Desktop("dopame".into()));
        assert_eq!(serve.host.size, Some([800.0, 600.0]));
        assert_eq!(serve.settings.package_dirs, [PathBuf::from("/pkgs"), PathBuf::from("/more")]);
        assert_eq!(serve.settings.backend_runtime.as_deref(), Some("bun"));
    }

    #[test]
    fn a_config_file_resolves_its_folders_beside_it() {
        let dir = std::env::temp_dir().join(format!("acdev-win-serve-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("serve.json");
        std::fs::write(&file, r#"{"desktop":"dopame","packageDirs":["packages"],"storage":"/abs"}"#).unwrap();
        let serve = parse(&[file.to_str().unwrap()]).unwrap();
        assert_eq!(serve.settings.package_dirs, [dir.join("packages")]);
        assert_eq!(serve.settings.storage, acde::settings::Storage::Dir("/abs".into()));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn wrong_settings_are_refused_with_the_reason() {
        for (args, said) in [
            (&["--app", "a", "--desktop", "d"][..], "one of app, desktop and lock"),
            (&["--size", "big"][..], "size big: WxH, as 1280x800"),
            (&["--scale", "9"][..], "scale 9: from 0.5 to 4"),
            (&["--storage", "/s", "--memory-storage"][..], "storage or memoryStorage, not both"),
            (&["--color-scheme", "blue"][..], "colorScheme blue: light or dark"),
            (&["--inspect-backend", "9229"][..], "inspectBackend needs dev"),
            (&["--seconds", "3"][..], "seconds, shot and shotAfter need an app, a desktop or a lock page"),
            (&["--nope"][..], "unknown setting --nope"),
            (&["--app"][..], "--app needs a value"),
            (&["--control-fd", "x"][..], "--control-fd x: a descriptor number"),
            (&["--config-stdin", "file.json"][..], "a config file or --config-stdin, not both"),
        ] {
            assert_eq!(parse(args).unwrap_err(), said, "{args:?}");
        }
        let unknown = Serve::parse(&["--config-stdin".to_owned()], || Ok(r#"{"ACDE_PATH":"/x"}"#.into())).unwrap_err();
        assert_eq!(unknown, "--config-stdin: unknown setting ACDE_PATH");
    }

    #[test]
    fn the_version_line_names_contract_protocol_and_target() {
        let line = version_line();
        assert!(line.starts_with(&format!(
            "acdev-win {} (contract level {}, min level {}, protocol {PROTOCOL}, target ",
            env!("CARGO_PKG_VERSION"),
            acde::API_LEVEL,
            acde::MIN_API_LEVEL
        )));
        assert!(!line.contains('\n'));
    }
}
