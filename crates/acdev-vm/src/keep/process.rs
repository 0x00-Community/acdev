use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub fn read_pid(file: &Path) -> Option<u32> {
    fs::read_to_string(file).ok()?.trim().parse().ok().filter(|pid| *pid != 0)
}

#[cfg(unix)]
pub fn alive(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else { return false };
    if pid <= 0 {
        return false;
    }
    if unsafe { libc::kill(pid, 0) } == 0 {
        return true;
    }
    io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(windows)]
pub fn alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, GetLastError, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, WaitForSingleObject};
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return unsafe { GetLastError() } == ERROR_ACCESS_DENIED;
    }
    let waited = unsafe { WaitForSingleObject(handle, 0) };
    unsafe { CloseHandle(handle) };
    waited == WAIT_TIMEOUT
}

#[cfg(unix)]
fn detach(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            match libc::fork() {
                -1 => Err(io::Error::last_os_error()),
                0 => Ok(()),
                _ => libc::_exit(0),
            }
        });
    }
}

#[cfg(windows)]
fn detach(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::{CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS};
    command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
}

pub fn spawn_detached(argv: &[String], env: &[(String, String)], log: &Path) -> io::Result<()> {
    let (program, args) = argv.split_first().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "nothing to run"))?;
    let out = OpenOptions::new().create(true).append(true).open(log)?;
    let mut command = Command::new(program);
    command.args(args).envs(env.iter().map(|(name, value)| (name, value))).stdin(Stdio::null()).stdout(out.try_clone()?).stderr(out);
    detach(&mut command);
    let mut started = command.spawn()?;
    if cfg!(unix) {
        started.wait()?;
    }
    Ok(())
}

pub struct Claim {
    file: PathBuf,
}

impl Claim {
    pub fn take(file: PathBuf, what: &str) -> Result<Claim, String> {
        let me = std::process::id();
        for _ in 0..2 {
            match OpenOptions::new().write(true).create_new(true).open(&file) {
                Ok(mut created) => {
                    created.write_all(format!("{me}\n").as_bytes()).map_err(|e| format!("{}: {e}", file.display()))?;
                    return Ok(Claim { file });
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => match read_pid(&file) {
                    Some(pid) if pid != me && alive(pid) => return Err(format!("{what} already runs (pid {pid}, {})", file.display())),
                    _ => fs::remove_file(&file).or_else(|e| if e.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(e) }).map_err(|e| format!("{}: {e}", file.display()))?,
                },
                Err(e) => return Err(format!("{}: {e}", file.display())),
            }
        }
        Err(format!("{}: another process took it at the same time", file.display()))
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        if read_pid(&self.file) == Some(std::process::id()) {
            let _ = fs::remove_file(&self.file);
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("acdev-vm-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_live_process_is_alive_and_a_reaped_one_is_not() {
        assert!(alive(std::process::id()));
        let mut child = Command::new("true").spawn().unwrap();
        let pid = child.id();
        child.wait().unwrap();
        assert!(!alive(pid));
        assert!(!alive(0));
        assert!(!alive(u32::MAX));
    }

    #[test]
    fn a_detached_process_is_nobody_s_child_and_writes_to_the_log() {
        let dir = dir("detached");
        let (log, pid_file) = (dir.join("out.log"), dir.join("pid"));
        let script = "echo $$ > \"$0\"; echo started; echo $PPID > \"$0.parent\"";
        let argv = ["sh", "-c", script, pid_file.to_str().unwrap()].map(String::from);
        spawn_detached(&argv, &[("KEEP_TEST".into(), "1".into())], &log).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !dir.join("pid.parent").exists() || fs::read_to_string(dir.join("pid.parent")).unwrap().trim().is_empty() {
            assert!(Instant::now() < deadline, "the detached process did not run");
            std::thread::sleep(Duration::from_millis(50));
        }
        let parent: u32 = fs::read_to_string(dir.join("pid.parent")).unwrap().trim().parse().unwrap();
        assert_ne!(parent, std::process::id());
        assert_eq!(fs::read_to_string(&log).unwrap(), "started\n");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_claim_refuses_a_live_holder_takes_over_a_dead_one_and_lets_go() {
        let dir = dir("claim");
        let file = dir.join("keeper.pid");
        let mut held = Command::new("sleep").arg("30").spawn().unwrap();
        fs::write(&file, format!("{}\n", held.id())).unwrap();
        let refused = Claim::take(file.clone(), "a keeper").err().unwrap();
        assert_eq!(refused, format!("a keeper already runs (pid {}, {})", held.id(), file.display()));
        held.kill().unwrap();
        held.wait().unwrap();
        let claim = Claim::take(file.clone(), "a keeper").unwrap();
        assert_eq!(read_pid(&file), Some(std::process::id()));
        drop(claim);
        assert!(!file.exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
