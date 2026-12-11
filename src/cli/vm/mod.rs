mod dev;
mod devd;
mod fetch;
mod files;
mod guest;
mod install;
#[cfg(windows)]
mod keeper;
mod logs;
mod provision;
mod qemu;
mod shell;
mod smoke;
mod start;
mod stop;
mod usb;

use std::env;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::json;
use sha2::{Digest, Sha256};

const HELP: &str =
    "Usage: acdev vm <fetch|start|status|wait|stop|view|screenshot|wake|run|shell|dev|kill|logs|push|pull|mount|console|login|smoke|provision|usb> [options]
  fetch [--qcow2|--from-iso]     Fetch a verified Dopame OS image
  start [options]                Start a QEMU guest (waits 300 seconds by default)
  status                         Show the saved guest state and readiness
  wait [SECONDS]          Wait for the guest agent (default 300 seconds)
  stop                           Stop the QEMU guest
  view                           Open the viewer for a running QEMU guest
  screenshot FILE [--output N]   Take a PNG screenshot (output 0 by default)
  wake                           Wake a suspended guest
  run [--detach] -- COMMAND      Execute a command in the guest
  shell [-- COMMAND]             Open a guest terminal
  dev [DIR]                      Rebuild and restart a Cargo project in the guest
  kill PID [--force]             Stop a guest process group
  logs [SOURCE] [--follow]       Read the guest journal, file or process log
  push LOCAL [REMOTE]            Send a file or directory to the guest
  pull REMOTE [LOCAL]            Retrieve a file or directory from the guest
  mount                          Mount the shared directory in the guest
  console                        Enable kernel output in the serial log
  login [USER]                   Log in to the guest (default tester)
  smoke                          Check guest login, desktop and pages
  provision [options]            Apply packages and tools to an Arch guest
  usb <add|remove|list>          Manage USB images plugged into the guest";

#[derive(Clone)]
struct Machine {
    dir: PathBuf,
    arch: String,
}

impl Machine {
    fn open() -> io::Result<Self> {
        let configured = env::var_os("ACDEV_VM_DIR").filter(|value| !value.is_empty());
        let directory = configured.map(PathBuf::from).or_else(|| {
            env::var_os("XDG_DATA_HOME")
                .filter(|value| !value.is_empty())
                .or_else(|| if cfg!(windows) { env::var_os("LOCALAPPDATA") } else { None })
                .map(PathBuf::from)
                .or_else(|| env::home_dir().map(|home| home.join(".local/share")))
                .map(|data| data.join("acdev/vm"))
        });
        let dir = std::path::absolute(directory.ok_or_else(|| io::Error::other("set ACDEV_VM_DIR"))?)?;
        let default_arch = if cfg!(target_arch = "aarch64") { "aarch64" } else { "x86_64" };
        let arch = env::var("ACDEV_VM_ARCH").ok().filter(|value| !value.is_empty()).unwrap_or_else(|| default_arch.into());
        if !matches!(arch.as_str(), "x86_64" | "aarch64") {
            return Err(io::Error::other(format!("ACDEV_VM_ARCH={arch}: x86_64 or aarch64")));
        }
        Ok(Self { dir, arch })
    }

    fn state(&self, name: &str) -> PathBuf {
        self.dir.join("run").join(name)
    }

    fn socket(&self, name: &str) -> PathBuf {
        if let Some(dir) = read_trim(&self.state("sockets")) {
            return PathBuf::from(dir).join(name);
        }
        if cfg!(unix) && self.state("devd.sock").as_os_str().len() <= 100 {
            return self.state(name);
        }
        let root = if cfg!(windows) { env::var_os("TEMP").or_else(|| env::var_os("TMP")) } else { env::var_os("XDG_RUNTIME_DIR") };
        let hash: String = Sha256::digest(self.dir.to_string_lossy().as_bytes())[..6].iter().map(|byte| format!("{byte:02x}")).collect();
        root.map(PathBuf::from).unwrap_or_else(env::temp_dir).join(format!("acdev-{hash}")).join(name)
    }

    fn cid(&self) -> u32 {
        let hash = Sha256::digest(self.dir.to_string_lossy().as_bytes());
        3 + u32::from_le_bytes([hash[0], hash[1], hash[2], hash[3]]) % 0xffff0
    }

    fn cli(&self) -> io::Result<PathBuf> {
        if let Some(path) = env::var_os("ACDEV_CLI_BIN") {
            return Ok(path.into());
        }
        let name = format!("acdev{}", env::consts::EXE_SUFFIX);
        let sibling = env::current_exe()?.with_file_name(&name);
        Ok(if sibling.is_file() { sibling } else { PathBuf::from(name) })
    }

    fn guest_cli(&self) -> io::Result<Option<PathBuf>> {
        if let Some(path) = env::var_os("ACDEV_GUEST_BIN") {
            return Ok(Some(path.into()));
        }
        let exe = env::current_exe()?;
        let Some(bin) = exe.parent() else { return Ok(None) };
        let shipped = bin.join("../libexec/guest").join(&self.arch).join("acdev");
        Ok(shipped.is_file().then_some(shipped))
    }

    fn pid(&self) -> Option<u32> {
        self.saved_pid("qemu.pid")
    }

    fn saved_pid(&self, name: &str) -> Option<u32> {
        let pid = read_trim(&self.state(name))?.parse().ok().filter(|&pid| pid > 0)?;
        process_exists(pid).then_some(pid)
    }

    fn running(&self) -> io::Result<u32> {
        self.pid().ok_or_else(|| io::Error::other(format!("no guest is running from {} (acdev vm start)", self.dir.display())))
    }

    fn image(&self) -> Option<PathBuf> {
        if let Some(base) = read_trim(&self.dir.join("disk.base")) {
            return Some(base.into());
        }
        let images = self.dir.join("images");
        let latest = if self.arch == "x86_64" { "latest" } else { "latest-aarch64" };
        read_trim(&images.join(latest))
            .map(|file| images.join(file))
            .or_else(|| if self.arch == "x86_64" { fs::read_link(images.join("latest.qcow2")).ok().map(|file| images.join(file)) } else { None })
    }

    fn status(&self) -> i32 {
        println!("dir: {}", self.dir.display());
        println!("image: {}", self.image().map_or_else(|| "none (acdev vm fetch, or start --image)".into(), |p| p.display().to_string()));
        let accelerator = read_trim(&self.state("accel")).map(|value| format!("{} (this guest)", value.to_uppercase()));
        let default = if cfg!(windows) {
            "WHPX; TCG if it does not start"
        } else if cfg!(target_os = "macos") {
            "HVF; TCG if it does not start"
        } else if fs::OpenOptions::new().read(true).write(true).open("/dev/kvm").is_ok() {
            "KVM"
        } else {
            "TCG (/dev/kvm does not open)"
        };
        let Some(pid) = self.pid() else {
            println!("accelerator: {default}\nguest: not running");
            return 0;
        };
        println!("accelerator: {}", accelerator.as_deref().unwrap_or(default));
        let guest_agent = qemu::Channel::ping(&self.socket("qga.sock"), Duration::from_secs(5)).is_ok();
        let agent = devd::probe(self, Duration::from_secs(3));
        println!("guest: running (pid {pid}), {}", readiness(guest_agent, agent.is_ok()));
        let graphics = read_trim(&self.state("gl")).unwrap_or_default();
        println!("{}", graphics.lines().nth(1).unwrap_or("3D: unknown (the guest was started by an older acdev)"));
        let link = fs::read(self.state("link.json")).ok().and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
        let description = match link.as_ref().and_then(|value| value["kind"].as_str()) {
            Some("unix") => format!("a forwarded socket ({})", link.as_ref().and_then(|value| value["path"].as_str()).unwrap_or("unknown")),
            Some("tcp") => format!("a forwarded port (127.0.0.1:{})", link.as_ref().and_then(|value| value["port"].as_u64()).unwrap_or_default()),
            _ => format!("vsock (cid {})", self.cid()),
        };
        let agent = agent.unwrap_or_else(|error| format!("not answering ({error})"));
        println!("acdevd (over {description}): {agent}");
        println!("serial log: {}", self.dir.join("logs/serial.log").display());
        0
    }

    fn wait(&self, seconds: u64) -> io::Result<i32> {
        let pid = self.running()?;
        let started = Instant::now();
        let limit = Duration::from_secs(seconds);
        let mut reported = started;
        let socket = self.socket("qga.sock");
        loop {
            let left = limit.saturating_sub(started.elapsed());
            let attempt = if seconds == 0 { Duration::from_secs(5) } else { left.min(Duration::from_secs(5)) };
            let error = match qemu::Channel::ping(&socket, attempt.max(Duration::from_millis(1))) {
                Ok(()) => {
                    eprintln!("acdev vm: guest agent is ready");
                    return Ok(0);
                }
                Err(error) => error,
            };
            if self.pid() != Some(pid) {
                return Err(io::Error::other(format!(
                    "qemu (pid {pid}) ended while waiting for the guest agent; see {}",
                    self.dir.join("logs/qemu.log").display()
                )));
            }
            let left = limit.saturating_sub(started.elapsed());
            if left.is_zero() {
                return Err(io::Error::other(format!(
                    "guest agent did not answer within {seconds} s ({error}); see {}",
                    self.dir.join("logs/serial.log").display()
                )));
            }
            if reported.elapsed() >= Duration::from_secs(15) {
                eprintln!("acdev vm: still waiting for the guest agent: {} s of {seconds} s ({error})", started.elapsed().as_secs());
                reported = Instant::now();
            }
            thread::sleep(left.min(Duration::from_secs(2)));
        }
    }

    fn screenshot(&self, file: &str, head: u32) -> io::Result<i32> {
        self.running()?;
        let graphics = read_trim(&self.state("gl")).unwrap_or_else(|| "off".into());
        if graphics.lines().next() != Some("off") {
            return Err(io::Error::other("screenshot: QMP cannot read the GL display surface; start the guest with --3d off"));
        }
        let count = read_trim(&self.state("outputs")).and_then(|s| s.parse::<u32>().ok()).filter(|&n| n > 0).unwrap_or(1);
        if head >= count {
            return Err(io::Error::other(format!("--output {head}: the guest has {count} output(s), 0 to {}", count - 1)));
        }
        let target = std::path::absolute(file)?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut args = json!({"filename": target, "format":"png"});
        if head > 0 {
            args["device"] = json!("gpu0");
            args["head"] = json!(head);
        }
        qemu::Channel::monitor(&self.socket("qmp.sock"), "screendump", args)?;
        println!("{}", target.display());
        Ok(0)
    }

    fn view(&self) -> io::Result<i32> {
        self.running()?;
        let program = self.cli()?;
        let log = self.dir.join("logs/viewer.log");
        let stdout = fs::OpenOptions::new().create(true).append(true).open(&log)?;
        let stderr = stdout.try_clone()?;
        let child = Command::new(program)
            .args(["tool", "view", "--qmp"])
            .arg(self.socket("qmp.sock"))
            .stdin(std::process::Stdio::null())
            .stdout(stdout)
            .stderr(stderr)
            .spawn()?;
        eprintln!("acdev vm: acdev tool view shows the guest (pid {}; log {})", child.id(), log.display());
        Ok(0)
    }
}

fn readiness(guest_agent: bool, devd: bool) -> &'static str {
    match (guest_agent, devd) {
        (true, true) => "ready",
        (true, false) => "not ready: acdevd does not answer (acdev vm wait starts it again)",
        (false, _) => "not ready yet: the QEMU guest agent does not answer",
    }
}

fn recover(machine: &Machine, error: io::Error) -> io::Error {
    if !devd::is_lost(&error) || machine.pid().is_none() {
        return error;
    }
    let outcome = match guest::revive_devd(machine) {
        Ok(guest::Revived::Answering(version)) => format!("acdevd {version} answers again: run the command again"),
        Ok(guest::Revived::Restarted(version)) => format!("acdevd was not running, so acdev started it again (acdevd {version}): run the command again"),
        Err(revival) => format!("acdev could not start acdevd again ({revival}): acdev vm stop, then acdev vm start"),
    };
    io::Error::new(error.kind(), format!("{error}; {outcome}"))
}

fn read_trim(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok().map(|text| text.trim().to_owned()).filter(|text| !text.is_empty())
}

#[cfg(unix)]
fn process_exists(pid: u32) -> bool {
    use rustix::process::{Pid, test_kill_process};
    i32::try_from(pid).ok().and_then(Pid::from_raw).is_some_and(|pid| !matches!(test_kill_process(pid), Err(rustix::io::Errno::SRCH)))
}

#[cfg(windows)]
fn process_exists(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0;
        let running = GetExitCodeProcess(handle, &mut code) != 0 && code == STILL_ACTIVE as u32;
        CloseHandle(handle);
        running
    }
}

fn shell_quote(word: &str) -> String {
    format!("'{}'", word.replace('\'', "'\\''"))
}

fn shell_command(words: &[impl AsRef<str>]) -> String {
    match words {
        [line] => line.as_ref().to_owned(),
        _ => words.iter().map(|word| shell_quote(word.as_ref())).collect::<Vec<_>>().join(" "),
    }
}

fn command(args: &[String]) -> io::Result<i32> {
    let [sub, args @ ..] = args else {
        return Err(io::Error::other("a subcommand is required (acdev vm --help)"));
    };
    if matches!(sub.as_str(), "-h" | "--help" | "help") {
        println!("{HELP}");
        return Ok(0);
    }
    if matches!(args, [flag] if flag == "--help" || flag == "-h") {
        let usage = match sub.as_str() {
            "fetch" => "acdev vm fetch [--qcow2 | --from-iso]",
            "start" => {
                "acdev vm start [--image FILE] [--fresh] [--share DIR] [--wait SECONDS] [--headless | --vnc | --viewer | --sdl | --gtk] [--outputs N] [--resolution WIDTHxHEIGHT] [--3d auto|off|virgl|venus] [--vga virtio|std] [--audio host|none|wav]"
            }
            "wait" => "acdev vm wait [SECONDS]",
            "screenshot" => "acdev vm screenshot FILE [--output N]",
            "run" => "acdev vm run [--detach] -- COMMAND",
            "shell" => "acdev vm shell [-- COMMAND]",
            "dev" => "acdev vm dev [DIR] [--bin NAME,...] [--run COMMAND] [--profile PROFILE]",
            "logs" => "acdev vm logs [SOURCE] [--follow] [--grep REGEX] [--lines N]",
            "kill" => "acdev vm kill PID [--force]",
            "push" => "acdev vm push LOCAL [REMOTE]",
            "pull" => "acdev vm pull REMOTE [LOCAL]",
            "login" => "acdev vm login [USER]",
            "usb" => "acdev vm usb <add IMAGE [--size SIZE] | remove [IMAGE or ID] | list>",
            "provision" => {
                "acdev vm provision [--acdes DIR] [--acdes-bin FILE | --acdes-bins DIR] [--libacde DIR] [--system-agent-bin FILE] [--manager-node FILE] [--proxy-bin FILE] [--harness FILE] [--kernel-pkgs DIR] [--pkgs DIR] [--user USER] [--no-restart] [--no-wifi] [--no-bluetooth] [--no-battery] [--btvirt FILE]"
            }
            "status" | "stop" | "view" | "wake" | "mount" | "console" | "smoke" => {
                println!("Usage: acdev vm {sub}");
                return Ok(0);
            }
            _ => return Err(io::Error::other(format!("unknown subcommand {sub}"))),
        };
        println!("Usage: {usage}");
        return Ok(0);
    }
    let machine = Machine::open()?;
    let result = match (sub.as_str(), args) {
        #[cfg(windows)]
        ("keep", []) => keeper::run(&machine),
        ("fetch", args) => fetch::run(&machine, args),
        ("start", args) => start::run(&machine, args),
        ("status", []) => Ok(machine.status()),
        ("stop", []) => stop::run(&machine),
        ("wait", []) => wait(&machine, 300),
        ("wait", [seconds]) => wait(&machine, seconds.parse().map_err(io::Error::other)?),
        ("wait", [flag, seconds]) if flag == "--wait" => wait(&machine, seconds.parse().map_err(io::Error::other)?),
        ("view", []) => machine.view(),
        ("screenshot", [file]) => machine.screenshot(file, 0),
        ("screenshot", [file, flag, head]) if flag == "--output" => machine.screenshot(file, head.parse().map_err(io::Error::other)?),
        ("dev", args) => dev::run(&machine, args),
        ("shell", args) => shell::run(&machine, args),
        ("run", args) => {
            let mut detach = false;
            let mut positional = false;
            let mut command = Vec::new();
            for arg in args {
                match arg.as_str() {
                    "--" if !positional => positional = true,
                    "--detach" if !positional => detach = true,
                    _ => command.push(arg.as_str()),
                }
            }
            if command.is_empty() {
                return Err(io::Error::other("run: a command is required"));
            }
            machine.running()?;
            devd::Devd::connect(&machine)?.run(&shell_command(&command), detach)
        }
        ("kill", [pid] | [pid, _]) if args.len() == 1 || args[1] == "--force" => {
            let pid = pid.parse::<u32>().ok().filter(|&pid| pid > 0).ok_or_else(|| io::Error::other("kill: expected a positive process group ID"))?;
            machine.running()?;
            devd::Devd::connect(&machine)?.kill(pid, args.len() == 2)
        }
        ("provision", args) => provision::run(&machine, args),
        ("smoke", []) => smoke::run(&machine),
        ("login", []) => guest::login(&machine, "tester"),
        ("login", [user]) => guest::login(&machine, user),
        ("usb", args) => usb::run(&machine, args),
        ("mount", []) => guest::mount(&machine),
        ("console", []) => guest::console(&machine),
        ("logs", args) => logs::run(&machine, args),
        ("push", [local]) => files::push(&machine, local, None),
        ("push", [local, remote]) => files::push(&machine, local, Some(remote)),
        ("pull", [remote]) => files::pull(&machine, remote, None),
        ("pull", [remote, local]) => files::pull(&machine, remote, Some(local)),
        ("wake", []) => {
            machine.running()?;
            qemu::Channel::monitor(&machine.socket("qmp.sock"), "system_wakeup", json!({}))?;
            eprintln!("acdev vm: sent the wake-up (QMP system_wakeup); a guest that is not asleep ignores it");
            Ok(0)
        }
        _ => Err(io::Error::other(format!("{sub}: unknown subcommand or invalid arguments (acdev vm --help)"))),
    };
    match sub.as_str() {
        "start" | "wait" | "stop" | "status" => result,
        _ => result.map_err(|error| recover(&machine, error)),
    }
}

fn wait(machine: &Machine, seconds: u64) -> io::Result<i32> {
    machine.wait(seconds)?;
    guest::ensure_devd(machine)?;
    Ok(0)
}

pub(crate) fn run(args: &[String]) -> i32 {
    command(args).unwrap_or_else(|error| {
        eprintln!("acdev vm: {error}");
        1
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::{Machine, readiness, shell_command};
    use std::fs;
    use std::path::PathBuf;
    use std::process::Command;

    #[test]
    fn the_guest_is_ready_only_when_acdevd_answers_too() {
        assert_eq!(readiness(true, true), "ready");
        assert!(readiness(true, false).starts_with("not ready: acdevd does not answer"));
        assert!(readiness(false, true).starts_with("not ready yet: the QEMU guest agent"));
        assert!(readiness(false, false).starts_with("not ready yet"));
    }

    #[test]
    fn start_without_an_image_keeps_the_overlay_base_over_the_newest_download() {
        let root = tempfile::tempdir().unwrap();
        let machine = Machine { dir: root.path().into(), arch: "x86_64".into() };
        fs::create_dir_all(root.path().join("images")).unwrap();
        fs::write(root.path().join("images/latest"), "dopameos-20261122T062717Z-x86_64.from-iso.qcow2\n").unwrap();
        assert_eq!(machine.image(), Some(root.path().join("images/dopameos-20261122T062717Z-x86_64.from-iso.qcow2")));
        fs::write(root.path().join("disk.base"), "/images/dopameos-20261209-1.from-iso.qcow2\n").unwrap();
        assert_eq!(machine.image(), Some(PathBuf::from("/images/dopameos-20261209-1.from-iso.qcow2")));
    }

    fn guest(words: &[&str]) -> String {
        let output = Command::new("/bin/sh").arg("-c").arg(shell_command(words)).output().unwrap();
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap()
    }

    #[test]
    fn several_words_reach_the_guest_as_the_same_argv() {
        let words = ["printf", "%s\\0", "two words", "line1\nline2", "it's", "$HOME", "", "*", "a;b|c", "\\"];
        let argv = guest(&words);
        assert_eq!(argv.split_terminator('\0').collect::<Vec<_>>(), &words[2..]);
        assert_eq!(guest(&["sh", "-c", "echo line1\necho line2"]), "line1\nline2\n");
    }

    #[test]
    fn one_word_stays_a_shell_command_line() {
        assert_eq!(guest(&["echo a | tr a b; echo c"]), "b\nc\n");
    }
}
