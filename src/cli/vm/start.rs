use std::env;
use std::fs;
use std::io::{self, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::json;

use super::{Machine, read_trim};

struct Options<'a> {
    image: Option<&'a str>,
    share: Option<&'a str>,
    display: &'a str,
    graphics: &'a str,
    audio: &'a str,
    vga: &'a str,
    resolution: Option<(u16, u16)>,
    wait: u64,
    outputs: u8,
    fresh: bool,
}

impl<'a> Options<'a> {
    fn read(args: &'a [String]) -> io::Result<Self> {
        let mut options = Self {
            image: None,
            share: None,
            display: "window",
            graphics: "auto",
            audio: "host",
            vga: "virtio",
            resolution: None,
            wait: 300,
            outputs: 1,
            fresh: false,
        };
        let mut args = args.iter().map(String::as_str);
        while let Some(arg) = args.next() {
            match arg {
                "--headless" | "--vnc" | "--viewer" | "--sdl" | "--gtk" => {
                    if options.display != "window" {
                        return Err(io::Error::other("use only one of --headless, --vnc, --viewer, --sdl and --gtk"));
                    }
                    options.display = &arg[2..];
                }
                "--fresh" => options.fresh = true,
                _ => {
                    let (flag, value) = arg.split_once('=').map_or_else(|| (arg, args.next()), |(flag, value)| (flag, Some(value)));
                    let value = value.ok_or_else(|| io::Error::other(format!("{flag}: expected a value")))?;
                    match flag {
                        "--image" => options.image = Some(value),
                        "--share" => options.share = Some(value),
                        "--3d" if matches!(value, "auto" | "off" | "virgl" | "venus") => options.graphics = value,
                        "--audio" if matches!(value, "host" | "none" | "wav") => options.audio = value,
                        "--vga" if matches!(value, "virtio" | "std") => options.vga = value,
                        "--wait" => options.wait = value.parse().map_err(io::Error::other)?,
                        "--outputs" => {
                            options.outputs = value
                                .parse()
                                .ok()
                                .filter(|n| (1..=16).contains(n))
                                .ok_or_else(|| io::Error::other("--outputs: expected an integer from 1 to 16"))?
                        }
                        "--resolution" => {
                            options.resolution =
                                value.split_once('x').and_then(|(w, h)| Some((w.parse().ok()?, h.parse().ok()?))).filter(|&(w, h)| w > 0 && h > 0);
                            if options.resolution.is_none() {
                                return Err(io::Error::other("--resolution: expected WIDTHxHEIGHT"));
                            }
                        }
                        _ => return Err(io::Error::other(format!("{flag} {value}: invalid VM start option"))),
                    }
                }
            }
        }
        if options.outputs > 1 && (options.vga == "std" || matches!(options.display, "viewer" | "vnc")) {
            return Err(io::Error::other("multiple outputs need virtio VGA and a QEMU window or --headless"));
        }
        Ok(options)
    }
}

#[cfg(windows)]
fn registered_qemu() -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;

    let registry = PathBuf::from(env::var_os("SystemRoot")?).join(r"System32\reg.exe");
    let result = Command::new(registry).args(["query", r"HKLM\SOFTWARE\QEMU", "/v", "Install_Dir"]).creation_flags(0x08000000).output().ok()?;
    if !result.status.success() {
        return None;
    }
    let output = String::from_utf8_lossy(&result.stdout);
    let path = output.lines().find_map(|line| {
        let line = line.trim().strip_prefix("Install_Dir")?.trim_start();
        let (kind, path) = line.split_once(char::is_whitespace)?;
        (kind == "REG_SZ").then_some(path.trim())
    })?;
    if path.is_empty() { None } else { Some(PathBuf::from(path)) }
}

pub(super) fn qemu_binaries(arch: &str) -> io::Result<(PathBuf, PathBuf)> {
    let ext = if cfg!(windows) { ".exe" } else { "" };
    let system = format!("qemu-system-{arch}{ext}");
    let img = format!("qemu-img{ext}");
    let path = env::var_os("PATH").unwrap_or_default();
    let explicit = env::var_os("ACDEV_QEMU_DIR").map(PathBuf::from);
    let defaults = if cfg!(target_os = "macos") {
        vec!["/opt/homebrew/bin".into(), "/usr/local/bin".into(), "/opt/local/bin".into()]
    } else if cfg!(windows) {
        vec![
            PathBuf::from(env::var_os("ProgramFiles").unwrap_or_else(|| r"C:\Program Files".into())).join("qemu"),
            r"C:\msys64\ucrt64\bin".into(),
            r"C:\msys64\mingw64\bin".into(),
        ]
    } else {
        Vec::new()
    };
    #[cfg(windows)]
    let registered = registered_qemu();
    #[cfg(not(windows))]
    let registered = None;
    explicit
        .into_iter()
        .chain(env::split_paths(&path))
        .chain(registered)
        .chain(defaults)
        .map(|path| (path.join(&system), path.join(&img)))
        .find(|(system, img)| system.is_file() && img.is_file())
        .ok_or_else(|| io::Error::other(format!("install {system} and {img}, or set ACDEV_QEMU_DIR")))
}

fn firmware(qemu: &Path, arm: bool) -> io::Result<(PathBuf, PathBuf)> {
    if let (Some(code), Some(vars)) = (env::var_os("OVMF_CODE"), env::var_os("OVMF_VARS")) {
        return Ok((code.into(), vars.into()));
    }
    let names = if arm { ("edk2-aarch64-code.fd", "edk2-arm-vars.fd") } else { ("edk2-x86_64-code.fd", "edk2-i386-vars.fd") };
    let parent = qemu.parent().unwrap_or(Path::new("."));
    let share = if cfg!(windows) { parent.join("share") } else { parent.join("../share/qemu") };
    let root = Path::new("/usr/share/qemu");
    let candidates = if arm {
        vec![
            ("/usr/share/AAVMF/AAVMF_CODE.fd", "/usr/share/AAVMF/AAVMF_VARS.fd"),
            ("/usr/share/edk2/aarch64/QEMU_CODE.fd", "/usr/share/edk2/aarch64/QEMU_VARS.fd"),
            ("/usr/share/edk2/aarch64/QEMU_EFI-pflash.raw", "/usr/share/edk2/aarch64/vars-template-pflash.raw"),
        ]
    } else {
        vec![
            ("/usr/share/OVMF/OVMF_CODE_4M.fd", "/usr/share/OVMF/OVMF_VARS_4M.fd"),
            ("/usr/share/edk2/x64/OVMF_CODE.4m.fd", "/usr/share/edk2/x64/OVMF_VARS.4m.fd"),
            ("/usr/share/OVMF/OVMF_CODE.fd", "/usr/share/OVMF/OVMF_VARS.fd"),
        ]
    };
    candidates
        .into_iter()
        .map(|(code, vars)| (PathBuf::from(code), PathBuf::from(vars)))
        .chain([(share.join(names.0), share.join(names.1)), (root.join(names.0), root.join(names.1))])
        .find(|(code, vars)| code.is_file() && vars.is_file())
        .ok_or_else(|| io::Error::other("no QEMU UEFI firmware: install OVMF or set both OVMF_CODE and OVMF_VARS"))
}

fn option_path(path: &Path) -> String {
    path.to_string_lossy().replace(',', ",,")
}

pub(super) fn checked(command: &mut Command, action: &str) -> io::Result<Vec<u8>> {
    let program = Path::new(command.get_program()).file_name().unwrap_or_default().to_string_lossy().into_owned();
    let output = command.output().map_err(|error| io::Error::new(error.kind(), format!("{action}: {program} does not run: {error}")))?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    let printed: Vec<_> =
        [&output.stderr, &output.stdout].into_iter().map(|text| String::from_utf8_lossy(text).trim().to_owned()).filter(|text| !text.is_empty()).collect();
    let printed = if printed.is_empty() { "and printed nothing".to_owned() } else { printed.join("\n") };
    Err(io::Error::other(format!("{action}: {program} exited with {}: {printed}", output.status)))
}

fn backing(img: &Path, file: &Path) -> io::Result<Option<PathBuf>> {
    let info = checked(Command::new(img).args(["info", "--output=json", "-U"]).arg(file), &format!("read {}", file.display()))?;
    let info: serde_json::Value =
        serde_json::from_slice(&info).map_err(|error| io::Error::other(format!("read {}: qemu-img info printed no JSON: {error}", file.display())))?;
    Ok(match (info["full-backing-filename"].as_str(), info["backing-filename"].as_str()) {
        (Some(path), _) => Some(PathBuf::from(path)),
        (None, Some(path)) => Some(file.parent().unwrap_or(Path::new(".")).join(path)),
        (None, None) => None,
    })
}

fn canonical(path: &Path) -> io::Result<PathBuf> {
    fs::canonicalize(path).map_err(|error| io::Error::new(error.kind(), format!("{}: {error}", path.display())))
}

fn chain(img: &Path, image: &Path) -> io::Result<Vec<PathBuf>> {
    let mut chain = vec![canonical(image)?];
    loop {
        let last = &chain[chain.len() - 1];
        let Some(next) = backing(img, last)? else { return Ok(chain) };
        let next = fs::canonicalize(&next)
            .map_err(|error| io::Error::new(error.kind(), format!("{} is backed by {}, which does not open: {error}", last.display(), next.display())))?;
        if next == *last {
            return Err(io::Error::other(format!("{}: its backing file points at itself, so it no longer holds a guest image", last.display())));
        }
        if chain.contains(&next) {
            let names: Vec<_> = chain.iter().chain([&next]).map(|path| path.display().to_string()).collect();
            return Err(io::Error::other(format!("{}: its backing chain loops ({})", chain[0].display(), names.join(" -> "))));
        }
        chain.push(next);
    }
}

fn prepare_disk(machine: &Machine, image: &Path, vars: &Path, img: &Path, fresh: bool) -> io::Result<()> {
    let disk = machine.dir.join("disk.qcow2");
    let nvram = machine.dir.join("vars.fd");
    let base = machine.dir.join("disk.base");
    let bases = chain(img, image)?;
    let image = &bases[0];
    if let Ok(overlay) = fs::canonicalize(&disk)
        && bases.contains(&overlay)
    {
        return Err(io::Error::other(format!(
            "{} is this VM's overlay disk or is backed by it; start --image with the base image the overlay was made on",
            image.display()
        )));
    }
    let previous = disk
        .is_file()
        .then(|| backing(img, &disk).and_then(|found| found.ok_or_else(|| io::Error::other("it has no backing file"))).and_then(|found| canonical(&found)));
    let previous = match previous {
        Some(Err(error)) if !fresh => {
            return Err(io::Error::new(
                error.kind(),
                format!(
                    "cannot tell which image the overlay disk {} is on ({error}); put its backing file back, or start --fresh to replace it with a new overlay on {}",
                    disk.display(),
                    image.display()
                ),
            ));
        }
        previous => previous.and_then(Result::ok).filter(|_| !fresh),
    };
    if let Some(current) = &previous
        && current == image
    {
        if read_trim(&base).as_deref() != image.to_str() {
            fs::write(&base, format!("{}\n", image.display()))?;
        }
        if !nvram.is_file() {
            fs::copy(vars, &nvram)?;
        }
        return Ok(());
    }
    let stage = tempfile::tempdir_in(&machine.dir)?;
    let new_disk = stage.path().join("disk.qcow2");
    checked(Command::new(img).args(["create", "-q", "-f", "qcow2", "-b"]).arg(image).args(["-F", "qcow2"]).arg(&new_disk), "create the overlay disk")?;
    let new_vars = stage.path().join("vars.fd");
    fs::copy(vars, &new_vars)?;
    fs::rename(new_disk, disk)?;
    fs::rename(new_vars, nvram)?;
    fs::write(base, format!("{}\n", image.display()))?;
    match previous {
        Some(old) => eprintln!("acdev vm: new overlay disk on {}; it replaces the overlay on {} and its changes", image.display(), old.display()),
        None => eprintln!("acdev vm: new overlay disk on {}", image.display()),
    }
    Ok(())
}

const VHOST_VSOCK: &str = "/dev/vhost-vsock";

fn transport(chosen: Option<String>, linux: bool, installer: bool, vsock: bool) -> io::Result<String> {
    match chosen {
        Some(chosen) if chosen == "vsock" && linux && !vsock => Err(io::Error::other(format!(
            "ACDEV_VM_TRANSPORT=vsock: {VHOST_VSOCK} does not open for reading and writing (join its group, often kvm, or use tcp)"
        ))),
        Some(chosen) => Ok(chosen),
        None if linux && !installer && vsock => Ok("vsock".into()),
        None if linux && !installer => {
            eprintln!("acdev vm: {VHOST_VSOCK} does not open for reading and writing: reaching acdevd over a forwarded port (tcp) instead of vsock");
            Ok("tcp".into())
        }
        None => Ok("tcp".into()),
    }
}

pub(super) fn run(machine: &Machine, args: &[String]) -> io::Result<i32> {
    boot(machine, args, None)
}

pub(super) fn boot(machine: &Machine, args: &[String], installer: Option<&Path>) -> io::Result<i32> {
    let options = Options::read(args)?;
    fs::create_dir_all(machine.dir.join("run"))?;
    let lock = fs::OpenOptions::new().write(true).create(true).truncate(false).open(machine.state("start.lock"))?;
    lock.try_lock().map_err(|error| io::Error::other(format!("another start is preparing this VM: {error}")))?;
    if let Some(pid) = machine.pid() {
        return Err(io::Error::other(format!("qemu is already running (pid {pid}); use acdev vm stop")));
    }
    let image = options
        .image
        .map(PathBuf::from)
        .or_else(|| machine.image())
        .ok_or_else(|| io::Error::other("no guest image (acdev vm fetch, or start --image FILE)"))?;
    let image = canonical(&image).map_err(|error| io::Error::new(error.kind(), format!("guest image {error}")))?;
    let arm = machine.arch == "aarch64";
    let (qemu, img) = qemu_binaries(&machine.arch)?;
    let (code, vars) = firmware(&qemu, arm)?;
    let qmp = machine.socket("qmp.sock");
    let qga = machine.socket("qga.sock");
    let logs = machine.dir.join("logs");
    fs::create_dir_all(&logs)?;
    fs::create_dir_all(machine.dir.join("run"))?;
    if let Some(parent) = qmp.parent() {
        fs::create_dir_all(parent)?;
    }
    prepare_disk(machine, &image, &vars, &img, options.fresh)?;
    for file in [qmp.clone(), qga.clone(), machine.state("qemu.pid"), machine.state("usb.json")] {
        match fs::remove_file(file) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(io::Error::other)?;
    let key: String = key.iter().map(|byte| format!("{byte:02x}")).collect();
    let mut user_file = fs::OpenOptions::new();
    user_file.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        user_file.mode(0o600);
    }
    let key_path = machine.state("key");
    match fs::remove_file(&key_path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    user_file.open(&key_path)?.write_all(key.as_bytes())?;
    let vsock_usable = cfg!(target_os = "linux") && fs::OpenOptions::new().read(true).write(true).open(VHOST_VSOCK).is_ok();
    let transport = transport(env::var("ACDEV_VM_TRANSPORT").ok(), cfg!(target_os = "linux"), installer.is_some(), vsock_usable)?;
    let (forward, link, vsock) = match transport.as_str() {
        "tcp" => {
            let local = TcpListener::bind(("127.0.0.1", 0))?;
            let port = local.local_addr()?.port();
            (format!(",hostfwd=tcp:127.0.0.1:{port}-:5252"), json!({"kind":"tcp","port":port}), None)
        }
        "unix" => {
            let path = machine.socket("devd.sock");
            match fs::remove_file(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
            (format!(",hostfwd=unix:{}-:5252", option_path(&path)), json!({"kind":"unix","path":path}), None)
        }
        "vsock" if cfg!(target_os = "linux") => (String::new(), json!({"kind":"vsock"}), Some(format!("vhost-vsock-pci,guest-cid={}", machine.cid()))),
        _ => return Err(io::Error::other(format!("ACDEV_VM_TRANSPORT={transport}: this host needs tcp or unix (Linux also supports vsock)"))),
    };
    fs::write(machine.state("link.json"), serde_json::to_vec(&link)?)?;
    let native = (arm && cfg!(target_arch = "aarch64")) || (!arm && cfg!(target_arch = "x86_64"));
    let mut accel = Vec::new();
    if native && cfg!(target_os = "macos") {
        accel.push("hvf");
    }
    if native && cfg!(target_os = "linux") && fs::OpenOptions::new().read(true).write(true).open("/dev/kvm").is_ok() {
        accel.push("kvm");
    }
    if native && cfg!(windows) && installer.is_none() {
        accel.push("whpx");
    }
    accel.push("tcg");
    let render_node = cfg!(target_os = "linux")
        && fs::read_dir("/dev/dri").ok().into_iter().flatten().flatten().any(|entry| entry.file_name().to_string_lossy().starts_with("renderD"));
    let gl_allowed = options.vga != "std"
        && !matches!(options.display, "vnc" | "viewer")
        && !(options.display == "headless" && (options.outputs > 1 || cfg!(windows)))
        && (render_node || cfg!(windows));
    let auto_gl = options.graphics == "auto" && options.display != "headless" && gl_allowed;
    let requested_gl = matches!(options.graphics, "virgl" | "venus");
    if requested_gl && !gl_allowed {
        return Err(io::Error::other("3D requires QEMU's virtio GL device, a compatible display, and (on Linux) a GPU render node"));
    }
    if options.graphics == "venus" && !cfg!(target_os = "linux") {
        return Err(io::Error::other("Venus needs a Linux host with QEMU Vulkan support"));
    }
    let mut tries = Vec::new();
    for accelerator in accel {
        tries.push((accelerator, auto_gl || requested_gl));
        if auto_gl {
            tries.push((accelerator, false));
        }
    }
    let mut failure = String::new();
    for (accelerator, gl) in tries {
        let mut command = Command::new(&qemu);
        command.args([
            "-name",
            "acdev",
            "-machine",
            if arm { "virt,gic-version=max" } else { "q35" },
            "-accel",
            accelerator,
            "-cpu",
            if accelerator == "tcg" || accelerator == "whpx" && !arm { "max" } else { "host" },
            "-smp",
            &env::var("ACDEV_VM_CPUS").unwrap_or_else(|_| "4".into()),
            "-m",
            &env::var("ACDEV_VM_MEMORY").unwrap_or_else(|_| "8G".into()),
        ]);
        command
            .args([
                "-nodefaults",
                "-drive",
                &format!("if=pflash,format=raw,readonly=on,file={}", option_path(&code)),
                "-drive",
                &format!("if=pflash,format=raw,file={}", option_path(&machine.dir.join("vars.fd"))),
                "-drive",
                &format!("file={},format=qcow2,if=none,id=hd0", option_path(&machine.dir.join("disk.qcow2"))),
                "-device",
                "virtio-blk-pci,drive=hd0,bootindex=1",
                "-device",
                "virtio-keyboard-pci",
                "-device",
                "virtio-tablet-pci",
                "-device",
                "qemu-xhci,id=xhci",
                "-device",
                "virtio-serial",
                "-nic",
                &format!("user,model=virtio-net-pci{forward}"),
                "-fw_cfg",
                &format!("name=opt/acdev/key,file={}", option_path(&key_path)),
                "-chardev",
                &format!("socket,path={},server=on,wait=off,id=qga0", option_path(&qga)),
                "-device",
                "virtserialport,chardev=qga0,name=org.qemu.guest_agent.0",
                "-qmp",
                &format!("unix:{},server=on,wait=off", option_path(&qmp)),
                "-serial",
                &format!("file:{}", option_path(&logs.join("serial.log"))),
                "-pidfile",
            ])
            .arg(machine.state("qemu.pid"));
        if let Some(iso) = installer {
            command.args(["-drive", &format!("file={},media=cdrom,readonly=on,if=none,id=cd0", option_path(iso))]);
            if arm {
                command.args(["-device", "virtio-scsi-pci,id=scsi0", "-device", "scsi-cd,drive=cd0,bootindex=0"]);
            } else {
                command.args(["-device", "ide-cd,drive=cd0,bootindex=0"]);
            }
        }
        if let Some(device) = &vsock {
            command.args(["-device", device]);
        }
        if !arm {
            command.args(["-global", "ICH9-LPC.disable_s3=0"]);
        }
        for (id, slot) in [("rp1", 11), ("rp2", 12)] {
            command.args(["-device", &format!("pcie-root-port,id={id},chassis={slot},slot={slot}")]);
        }
        let device = match (arm, options.vga, gl) {
            (true, "std", _) => "bochs-display",
            (false, "std", _) => "VGA",
            (true, _, true) => "virtio-gpu-gl-pci",
            (false, _, true) => "virtio-vga-gl",
            (true, _, _) => "virtio-gpu-pci",
            (false, _, _) => "virtio-vga",
        };
        let mut gpu = format!("{device},id=gpu0");
        if options.graphics == "venus" {
            gpu.push_str(",blob=true,hostmem=4G,venus=true");
        }
        if options.outputs > 1 {
            gpu.push_str(&format!(",max_outputs={}", options.outputs));
        }
        if let Some((w, h)) = options.resolution {
            gpu.push_str(&format!(",xres={w},yres={h}"));
        }
        let display = match options.display {
            "headless" if options.outputs > 1 => "dbus,p2p=yes",
            "headless" if gl => "egl-headless",
            "headless" => "none",
            "viewer" => "dbus,p2p=yes",
            "vnc" => "vnc=127.0.0.1:0",
            "sdl" if gl => "sdl,gl=on",
            "gtk" if gl => "gtk,gl=on",
            "sdl" => "sdl",
            "gtk" => "gtk",
            _ if cfg!(target_os = "macos") => "cocoa",
            _ if gl => "gtk,gl=on",
            _ => "gtk",
        };
        command.args(["-device", &gpu, "-display", display]);
        if let Some(share) = options.share {
            let share = fs::canonicalize(share)?;
            if !share.is_dir() {
                return Err(io::Error::other("--share must name a directory"));
            }
            fs::write(machine.state("share"), share.to_string_lossy().as_bytes())?;
            command.args(["-virtfs", &format!("local,path={},mount_tag=acdev,security_model=none,id=share0", option_path(&share))]);
        } else {
            fs::write(machine.state("share"), "")?;
        }
        let audio = match options.audio {
            "wav" => format!("wav,id=snd0,path={}", option_path(&logs.join("audio.wav"))),
            "host" if cfg!(windows) => "dsound,id=snd0".into(),
            "host" if cfg!(target_os = "macos") => "coreaudio,id=snd0".into(),
            "host" if cfg!(target_os = "linux") => {
                let drivers = Command::new(&qemu).args(["-audiodev", "help"]).output()?;
                let available = String::from_utf8_lossy(&drivers.stdout);
                let driver = ["pipewire", "pa"].into_iter().find(|driver| available.split_whitespace().any(|word| word == *driver)).unwrap_or("none");
                format!("{driver},id=snd0")
            }
            _ => "none,id=snd0".into(),
        };
        command.args(["-audiodev", &audio, "-device", "ich9-intel-hda,id=sound0", "-device", "hda-duplex,bus=sound0.0,audiodev=snd0"]);
        let log = fs::OpenOptions::new().create(true).append(true).open(logs.join("qemu.log"))?;
        command.stdin(Stdio::null()).stdout(log.try_clone()?).stderr(log);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(8);
        }
        #[cfg(windows)]
        let mut child = if accelerator == "whpx" {
            command.args(["-action", "reboot=shutdown"]);
            super::keeper::spawn(machine, &mut command)?
        } else {
            command.spawn()?
        };
        #[cfg(unix)]
        let mut child = command.spawn()?;
        let limit = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(status) = child.try_wait()? {
                failure = format!("QEMU ({accelerator}) exited with {status}");
                break;
            }
            if let Some(pid) = machine.pid()
                && (accelerator == "whpx" || pid == child.id())
            {
                fs::write(machine.state("accel"), accelerator)?;
                fs::write(machine.state("outputs"), options.outputs.to_string())?;
                let graphics = if options.graphics == "venus" {
                    "venus"
                } else if gl {
                    "virgl"
                } else {
                    "off"
                };
                fs::write(machine.state("gl"), format!("{graphics}\n3D: {graphics}\n"))?;
                eprintln!("acdev vm: qemu is running (pid {}); serial log {}", pid, logs.join("serial.log").display());
                if options.display == "viewer" {
                    machine.view()?;
                }
                if options.display == "headless" && options.outputs > 1 {
                    let status =
                        Command::new(machine.cli()?).args(["tool", "view", "--qmp"]).arg(&qmp).args(["--outputs", &options.outputs.to_string()]).status()?;
                    if !status.success() {
                        return Err(io::Error::other("acdev tool view could not switch on the additional VM displays"));
                    }
                }
                if options.wait != 0 {
                    machine.wait(options.wait)?;
                    super::guest::start_devd(machine)?;
                }
                return Ok(0);
            }
            if Instant::now() >= limit {
                child.kill()?;
                child.wait()?;
                failure = format!("QEMU ({accelerator}) did not write its pidfile");
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
    Err(io::Error::other(format!("{failure}; see {}", logs.join("qemu.log").display())))
}

#[cfg(test)]
mod tests {
    use super::transport;

    #[test]
    fn vsock_only_when_the_host_can_open_it() {
        let pick =
            |chosen: Option<&str>, linux, installer, vsock| transport(chosen.map(String::from), linux, installer, vsock).map_err(|error| error.to_string());
        assert_eq!(pick(None, true, false, true).unwrap(), "vsock");
        assert_eq!(pick(None, true, false, false).unwrap(), "tcp");
        assert_eq!(pick(None, true, true, true).unwrap(), "tcp");
        assert_eq!(pick(None, false, false, false).unwrap(), "tcp");
        assert_eq!(pick(Some("vsock"), true, false, true).unwrap(), "vsock");
        assert!(pick(Some("vsock"), true, false, false).unwrap_err().contains("/dev/vhost-vsock does not open"));
        assert_eq!(pick(Some("tcp"), true, false, true).unwrap(), "tcp");
        assert_eq!(pick(Some("unix"), true, false, false).unwrap(), "unix");
    }

    #[cfg(unix)]
    mod overlay {
        use super::super::{Machine, prepare_disk};
        use std::fs;
        use std::os::unix::fs::PermissionsExt;
        use std::path::{Path, PathBuf};

        const QEMU_IMG: &str = r#"#!/bin/sh
FIXTURE=$(dirname "$0")
printf '%s\n' "$*" >> "$FIXTURE/calls"
case "$1" in
info)
    [ -f "$4" ] || { echo "qemu-img: Could not open '$4': No such file or directory" >&2; exit 1; }
    backing=$(cat "$4")
    if [ -n "$backing" ]; then printf '{"full-backing-filename": "%s"}\n' "$backing"; else echo '{}'; fi ;;
create)
    [ ! -f "$FIXTURE/crash" ] || kill -SEGV $$
    seen=' '
    next=$6
    while [ -n "$next" ]; do
        [ -f "$next" ] || { echo "qemu-img: Could not open backing image '$next'" >&2; exit 1; }
        case "$seen" in *" $next "*) kill -SEGV $$ ;; esac
        seen="$seen$next "
        next=$(cat "$next")
    done
    printf '%s' "$6" > "$9" ;;
*) exit 2 ;;
esac
"#;

        struct Fixture {
            _root: tempfile::TempDir,
            dir: PathBuf,
            img: PathBuf,
            vars: PathBuf,
            machine: Machine,
        }

        impl Fixture {
            fn new() -> Self {
                let root = tempfile::tempdir().unwrap();
                let dir = fs::canonicalize(root.path()).unwrap();
                let img = dir.join("qemu-img");
                fs::write(&img, QEMU_IMG).unwrap();
                fs::set_permissions(&img, fs::Permissions::from_mode(0o755)).unwrap();
                let vars = dir.join("vars-template.fd");
                fs::write(&vars, "vars").unwrap();
                fs::create_dir_all(dir.join("vm/images")).unwrap();
                let machine = Machine { dir: dir.join("vm"), arch: "x86_64".into() };
                Self { _root: root, dir, img, vars, machine }
            }

            fn image(&self, name: &str, backing: &str) -> PathBuf {
                let path = self.machine.dir.join("images").join(name);
                fs::write(&path, backing).unwrap();
                path
            }

            fn prepare(&self, image: &Path, fresh: bool) -> Result<(), String> {
                prepare_disk(&self.machine, image, &self.vars, &self.img, fresh).map_err(|error| error.to_string())
            }

            fn creates(&self) -> usize {
                fs::read_to_string(self.dir.join("calls")).unwrap_or_default().lines().filter(|line| line.starts_with("create")).count()
            }

            fn overlay_backing(&self) -> String {
                fs::read_to_string(self.machine.dir.join("disk.qcow2")).unwrap()
            }

            fn base(&self) -> String {
                fs::read_to_string(self.machine.dir.join("disk.base")).unwrap_or_default().trim().to_owned()
            }
        }

        #[test]
        fn reuses_the_overlay_on_its_real_backing_file_and_records_it() {
            let fixture = Fixture::new();
            let first = fixture.image("first.qcow2", "");
            let second = fixture.image("second.qcow2", "");
            fixture.prepare(&first, false).unwrap();
            assert_eq!(fixture.creates(), 1);
            fs::write(fixture.machine.dir.join("disk.base"), format!("{}\n", second.display())).unwrap();
            fixture.prepare(&first, false).unwrap();
            assert_eq!(fixture.creates(), 1, "the overlay already on first.qcow2 was replaced");
            assert_eq!(fixture.base(), first.display().to_string());
            fixture.prepare(&second, false).unwrap();
            assert_eq!(fixture.creates(), 2);
            assert_eq!(fixture.overlay_backing(), second.display().to_string());
            assert_eq!(fixture.base(), second.display().to_string());
            fixture.prepare(&second, true).unwrap();
            assert_eq!(fixture.creates(), 3);
        }

        #[test]
        fn refuses_an_image_that_backs_onto_itself_before_qemu_img_crashes() {
            let fixture = Fixture::new();
            let looped = fixture.machine.dir.join("images/looped.qcow2");
            fixture.image("looped.qcow2", &looped.display().to_string());
            let error = fixture.prepare(&looped, false).unwrap_err();
            assert!(error.contains("backing file points at itself"), "{error}");
            assert_eq!(fixture.creates(), 0);
            let a = fixture.machine.dir.join("images/a.qcow2");
            let b = fixture.image("b.qcow2", &a.display().to_string());
            fixture.image("a.qcow2", &b.display().to_string());
            let error = fixture.prepare(&a, false).unwrap_err();
            assert!(error.contains("backing chain loops"), "{error}");
            let renamed = fixture.image("renamed.qcow2", &fixture.machine.dir.join("images/gone.qcow2").display().to_string());
            let error = fixture.prepare(&renamed, false).unwrap_err();
            assert!(error.contains("gone.qcow2, which does not open"), "{error}");
            assert_eq!(fixture.creates(), 0);
        }

        #[test]
        fn refuses_the_overlay_itself_as_the_image() {
            let fixture = Fixture::new();
            let base = fixture.image("base.qcow2", "");
            fixture.prepare(&base, false).unwrap();
            let overlay = fixture.machine.dir.join("disk.qcow2");
            let error = fixture.prepare(&overlay, false).unwrap_err();
            assert!(error.contains("this VM's overlay disk"), "{error}");
            let child = fixture.image("child.qcow2", &overlay.display().to_string());
            let error = fixture.prepare(&child, false).unwrap_err();
            assert!(error.contains("this VM's overlay disk"), "{error}");
            assert_eq!(fixture.overlay_backing(), base.display().to_string());
            assert_eq!(fixture.creates(), 1);
        }

        #[test]
        fn keeps_an_overlay_whose_backing_file_cannot_be_found_unless_fresh() {
            let fixture = Fixture::new();
            let base = fixture.image("base.qcow2", "");
            fixture.prepare(&base, false).unwrap();
            let renamed = fixture.machine.dir.join("images/renamed.qcow2");
            fs::rename(&base, &renamed).unwrap();
            let error = fixture.prepare(&renamed, false).unwrap_err();
            assert!(error.contains("cannot tell which image the overlay disk") && error.contains("--fresh"), "{error}");
            assert_eq!(fixture.overlay_backing(), base.display().to_string());
            assert_eq!(fixture.creates(), 1);
            fixture.prepare(&renamed, true).unwrap();
            assert_eq!(fixture.overlay_backing(), renamed.display().to_string());
            assert_eq!(fixture.creates(), 2);
        }

        #[test]
        fn a_failed_qemu_img_create_says_how_it_ended() {
            let fixture = Fixture::new();
            let base = fixture.image("base.qcow2", "");
            fs::write(fixture.dir.join("crash"), "").unwrap();
            let error = fixture.prepare(&base, false).unwrap_err();
            assert!(error.contains("signal") && error.contains("printed nothing"), "{error}");
            assert!(!fixture.machine.dir.join("disk.qcow2").exists());
        }
    }
}
