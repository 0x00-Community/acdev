mod config;
mod process;

use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::Value;

use config::{Config, Stream};
use process::{Claim, alive, read_pid, spawn_detached};

pub const USAGE: &str = "acdev-vm keep CONFIG.json
       acdev-vm keep --config-stdin";

const NOTED: [&str; 7] = ["SHUTDOWN", "RESET", "POWERDOWN", "STOP", "RESUME", "SUSPEND", "WAKEUP"];

pub struct Patience {
    pub poll: Duration,
    pub gone: Duration,
    pub back: Duration,
}

impl Patience {
    pub const REAL: Patience = Patience { poll: Duration::from_millis(200), gone: Duration::from_secs(10), back: Duration::from_secs(60) };
}

pub fn restarts(shutdown: Option<&Value>) -> bool {
    shutdown.and_then(|data| data.get("reason")).and_then(Value::as_str) == Some("guest-reset")
}

fn ended(shutdown: Option<&Value>) -> String {
    match shutdown.and_then(|data| data.get("reason")).and_then(Value::as_str) {
        Some(reason) => format!("the VM ended (SHUTDOWN {reason}); nothing more to keep"),
        None => "the VM ended (qemu exited without a SHUTDOWN event); nothing more to keep".to_owned(),
    }
}

pub struct Keeper<'a> {
    config: Config,
    patience: Patience,
    say: Box<dyn FnMut(&str) + 'a>,
}

impl<'a> Keeper<'a> {
    pub fn new(config: Config, patience: Patience, say: impl FnMut(&str) + 'a) -> Keeper<'a> {
        Keeper { config, patience, say: Box::new(say) }
    }

    fn file(&self, name: &str) -> PathBuf {
        self.config.run.join(name)
    }

    fn qemu(&self) -> Option<u32> {
        read_pid(&self.file("qemu.pid")).filter(|pid| alive(*pid))
    }

    pub fn keep(&mut self) -> Result<(), String> {
        let _claim = Claim::take(self.file("keeper.pid"), "acdev-vm keep: a keeper for this VM")?;
        let mut qemu = self
            .qemu()
            .ok_or_else(|| format!("acdev-vm keep: no QEMU runs from {} (its qemu.pid names no live process)", self.config.run.display()))?;
        (self.say)(&format!("keeping qemu (pid {qemu}) over QMP {}", self.config.qmp));
        loop {
            let shutdown = self.watch(qemu);
            if !restarts(shutdown.as_ref()) {
                self.unmark();
                (self.say)(&ended(shutdown.as_ref()));
                return Ok(());
            }
            (self.say)("the guest rebooted (SHUTDOWN guest-reset) and qemu exited: starting it again");
            qemu = self.restart(qemu)?;
            (self.say)(&format!("qemu runs again (pid {qemu})"));
        }
    }

    fn watch(&mut self, qemu: u32) -> Option<Value> {
        let mut shutdown = None;
        loop {
            match self.config.qmp.connect() {
                Ok(stream) => {
                    if let Err(e) = self.listen(stream, &mut shutdown) {
                        (self.say)(&format!("QMP {}: {e}", self.config.qmp));
                    }
                }
                Err(_) if alive(qemu) => {
                    thread::sleep(self.patience.poll);
                    continue;
                }
                Err(_) => return shutdown,
            }
            if self.gone(qemu) {
                return shutdown;
            }
            (self.say)(&format!("QMP closed and qemu (pid {qemu}) still runs: connecting again"));
        }
    }

    fn listen(&mut self, stream: Stream, shutdown: &mut Option<Value>) -> io::Result<()> {
        let mut commands = stream.try_clone()?;
        let mut lines = BufReader::new(stream);
        let mut line = String::new();
        loop {
            line.clear();
            if lines.read_line(&mut line)? == 0 {
                return Ok(());
            }
            let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
            if message.get("QMP").is_some() {
                commands.write_all(b"{\"execute\":\"qmp_capabilities\"}\n")?;
                continue;
            }
            let Some(event) = message.get("event").and_then(Value::as_str) else { continue };
            let data = message.get("data").cloned().unwrap_or(Value::Null);
            if event == "SHUTDOWN" {
                if restarts(Some(&data)) {
                    self.mark()?;
                } else {
                    self.unmark();
                }
            }
            if NOTED.contains(&event) {
                (self.say)(&if data.is_null() { event.to_owned() } else { format!("{event} {data}") });
            }
            if event == "SHUTDOWN" {
                *shutdown = Some(data);
            }
        }
    }

    fn gone(&self, qemu: u32) -> bool {
        let deadline = Instant::now() + self.patience.gone;
        while alive(qemu) {
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(self.patience.poll);
        }
        true
    }

    fn mark(&self) -> io::Result<()> {
        let marker = self.file("restarting");
        fs::write(&marker, format!("{}\n", std::process::id())).map_err(|e| io::Error::new(e.kind(), format!("{}: {e}", marker.display())))
    }

    fn unmark(&self) {
        let _ = fs::remove_file(self.file("restarting"));
    }

    fn restart(&mut self, old: u32) -> Result<u32, String> {
        self.mark().map_err(|e| format!("acdev-vm keep: {e}"))?;
        let started = self.start_again(old);
        self.unmark();
        started
    }

    fn start_again(&mut self, old: u32) -> Result<u32, String> {
        let _ = fs::remove_file(self.file("qemu.pid"));
        spawn_detached(&self.config.argv, &self.config.env, &self.config.log)
            .map_err(|e| format!("acdev-vm keep: starting {} again: {e}", self.config.argv[0]))?;
        let deadline = Instant::now() + self.patience.back;
        while Instant::now() < deadline {
            if let Some(pid) = self.qemu().filter(|pid| *pid != old) {
                return Ok(pid);
            }
            thread::sleep(self.patience.poll);
        }
        Err(format!(
            "acdev-vm keep: qemu did not start again in {} s; see {}",
            self.patience.back.as_secs(),
            self.config.log.display()
        ))
    }
}

fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

fn stamp(time: SystemTime) -> String {
    let seconds = time.duration_since(UNIX_EPOCH).map(|since| since.as_secs()).unwrap_or(0);
    let (year, month, day) = civil((seconds / 86_400) as i64);
    let rest = seconds % 86_400;
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

pub fn main(args: &[String]) -> Result<(), String> {
    let source = match args {
        [flag] if flag == "--config-stdin" => {
            let mut text = String::new();
            io::stdin().read_to_string(&mut text).map_err(|e| format!("acdev-vm keep: stdin: {e}"))?;
            text
        }
        [file] if !file.starts_with("--") => fs::read_to_string(file).map_err(|e| format!("acdev-vm keep: {file}: {e}"))?,
        _ => return Err(crate::usage()),
    };
    let config = Config::parse(&source).map_err(|e| format!("acdev-vm keep: the config: {e}"))?;
    Keeper::new(config, Patience::REAL, |line| eprintln!("{} {line}", stamp(SystemTime::now()))).keep()
}

#[cfg(all(test, unix))]
mod tests {
    use super::config::Endpoint;
    use super::*;
    use std::os::unix::net::UnixListener;
    use std::process::Command;
    use std::sync::{Arc, Mutex};

    const QUICK: Patience = Patience { poll: Duration::from_millis(20), gone: Duration::from_secs(5), back: Duration::from_secs(10) };

    #[test]
    fn the_clock_reads_as_utc() {
        assert_eq!(stamp(UNIX_EPOCH), "1970-01-01T00:00:00Z");
        assert_eq!(stamp(UNIX_EPOCH + Duration::from_secs(951_782_400 + 3_723)), "2000-02-29T01:02:03Z");
        assert_eq!(stamp(UNIX_EPOCH + Duration::from_secs(1_796_601_599)), "2026-12-06T23:59:59Z");
    }

    #[test]
    fn only_a_guest_reset_starts_qemu_again() {
        assert!(restarts(Some(&serde_json::json!({ "guest": true, "reason": "guest-reset" }))));
        for reason in ["guest-shutdown", "host-qmp-quit", "host-signal", "host-qmp-system-reset", "guest-panic"] {
            assert!(!restarts(Some(&serde_json::json!({ "guest": reason.starts_with("guest"), "reason": reason }))));
        }
        assert!(!restarts(Some(&serde_json::json!({}))));
        assert!(!restarts(None));
    }

    struct Vm {
        dir: PathBuf,
        qmp: PathBuf,
    }

    impl Vm {
        fn new(name: &str) -> Vm {
            let dir = std::env::temp_dir().join(format!("acdev-vm-keep-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            let qmp = dir.join("keeper.sock");
            Vm { dir, qmp }
        }

        fn argv(&self, seconds: &str) -> Vec<String> {
            let script = "echo $$ > \"$0/qemu.pid\"; echo \"qemu $1\"; exec sleep \"$1\"";
            ["sh", "-c", script, self.dir.to_str().unwrap(), seconds].map(String::from).to_vec()
        }

        fn config(&self, argv: Vec<String>) -> Config {
            Config { argv, env: Vec::new(), run: self.dir.clone(), log: self.dir.join("qemu.log"), qmp: Endpoint(self.qmp.clone()) }
        }

        fn first(&self, seconds: &str) -> thread::JoinHandle<()> {
            let argv = self.argv(seconds);
            let mut child = Command::new(&argv[0]).args(&argv[1..]).spawn().unwrap();
            while read_pid(&self.dir.join("qemu.pid")) != Some(child.id()) {
                thread::sleep(Duration::from_millis(10));
            }
            thread::spawn(move || {
                child.wait().unwrap();
            })
        }

        fn serve(&self, sessions: Vec<Vec<&'static str>>) -> thread::JoinHandle<Vec<String>> {
            let listener = UnixListener::bind(&self.qmp).unwrap();
            thread::spawn(move || {
                let mut heard = Vec::new();
                for events in sessions {
                    let (stream, _) = listener.accept().unwrap();
                    let mut writer = stream.try_clone().unwrap();
                    let mut lines = BufReader::new(stream);
                    writer.write_all(b"{\"QMP\":{\"version\":{},\"capabilities\":[]}}\n").unwrap();
                    let mut line = String::new();
                    lines.read_line(&mut line).unwrap();
                    heard.push(line.trim().to_owned());
                    writer.write_all(b"{\"return\":{}}\n").unwrap();
                    for event in events {
                        writer.write_all(format!("{event}\n").as_bytes()).unwrap();
                    }
                }
                heard
            })
        }

        fn said(&self, config: Config) -> (Result<(), String>, Vec<String>) {
            let lines = Arc::new(Mutex::new(Vec::new()));
            let keeper_lines = lines.clone();
            let marker = self.dir.join("restarting");
            let pid = self.dir.join("qemu.pid");
            let kept = Keeper::new(config, QUICK, move |line| {
                let state = format!("[restarting {}, qemu.pid {}]", marker.exists(), read_pid(&pid).is_some_and(alive));
                keeper_lines.lock().unwrap().push(if line.starts_with("SHUTDOWN") { format!("{line} {state}") } else { line.to_owned() });
            })
            .keep();
            let said = lines.lock().unwrap().clone();
            (kept, said)
        }
    }

    impl Drop for Vm {
        fn drop(&mut self) {
            if let Some(pid) = read_pid(&self.dir.join("qemu.pid")) {
                unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
            }
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn a_guest_reset_starts_qemu_again_detached_and_a_shutdown_ends_the_keeper() {
        let vm = Vm::new("reset");
        let first = vm.first("0.3");
        let old = read_pid(&vm.dir.join("qemu.pid")).unwrap();
        let reset = r#"{"event":"SHUTDOWN","data":{"guest":true,"reason":"guest-reset"}}"#;
        let shutdown = r#"{"event":"SHUTDOWN","data":{"guest":true,"reason":"guest-shutdown"}}"#;
        let server = vm.serve(vec![vec![reset], vec![shutdown]]);
        let (kept, said) = vm.said(vm.config(vm.argv("0.3")));
        first.join().unwrap();
        kept.unwrap();
        assert_eq!(server.join().unwrap(), [r#"{"execute":"qmp_capabilities"}"#; 2]);
        let again = said.iter().find_map(|line| line.strip_prefix("qemu runs again (pid ")).unwrap();
        assert_ne!(again.trim_end_matches(')'), old.to_string());
        assert_eq!(said.first().unwrap(), &format!("keeping qemu (pid {old}) over QMP {}", vm.qmp.display()));
        assert_eq!(said.last().unwrap(), "the VM ended (SHUTDOWN guest-shutdown); nothing more to keep");
        assert!(said.iter().any(|line| line == "SHUTDOWN {\"guest\":true,\"reason\":\"guest-reset\"} [restarting true, qemu.pid true]"));
        assert!(said.iter().any(|line| line == "SHUTDOWN {\"guest\":true,\"reason\":\"guest-shutdown\"} [restarting false, qemu.pid true]"));
        assert_eq!(fs::read_to_string(vm.dir.join("qemu.log")).unwrap(), "qemu 0.3\n");
        assert!(!vm.dir.join("restarting").exists());
        assert!(!vm.dir.join("keeper.pid").exists());
    }

    #[test]
    fn qemu_that_ends_without_a_reset_is_not_started_again() {
        let vm = Vm::new("ended");
        let first = vm.first("0.2");
        let server = vm.serve(vec![vec![]]);
        let (kept, said) = vm.said(vm.config(vm.argv("30")));
        first.join().unwrap();
        kept.unwrap();
        server.join().unwrap();
        assert_eq!(said.last().unwrap(), "the VM ended (qemu exited without a SHUTDOWN event); nothing more to keep");
        assert!(!vm.dir.join("qemu.log").exists());
    }

    #[test]
    fn a_keeper_needs_a_running_qemu_and_a_qemu_that_does_not_come_back_is_reported() {
        let vm = Vm::new("absent");
        let (kept, _) = vm.said(vm.config(vm.argv("1")));
        assert_eq!(kept.unwrap_err(), format!("acdev-vm keep: no QEMU runs from {} (its qemu.pid names no live process)", vm.dir.display()));
        let first = vm.first("0.2");
        let server = vm.serve(vec![vec![r#"{"event":"SHUTDOWN","data":{"guest":true,"reason":"guest-reset"}}"#]]);
        let config = Config { argv: ["sh", "-c", "exit 3"].map(String::from).to_vec(), ..vm.config(Vec::new()) };
        let quick = Patience { back: Duration::from_millis(300), ..QUICK };
        let kept = Keeper::new(config, quick, |_| ()).keep();
        first.join().unwrap();
        server.join().unwrap();
        assert_eq!(kept.unwrap_err(), format!("acdev-vm keep: qemu did not start again in 0 s; see {}", vm.dir.join("qemu.log").display()));
        assert!(!vm.dir.join("restarting").exists());
    }
}
