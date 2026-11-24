use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const STEP: Duration = Duration::from_millis(50);

pub fn found(program: &str) -> Option<String> {
    let path = std::env::var("PATH").unwrap_or_else(|_| "/usr/local/bin:/usr/bin:/bin".into());
    path.split(':').map(|dir| format!("{dir}/{program}")).find(|full| std::path::Path::new(full).is_file())
}

pub fn within(program: &str, args: &[&str], limit: Duration) -> Result<String, String> {
    let full = found(program).ok_or_else(|| format!("no {program} in the guest"))?;
    let mut child =
        Command::new(&full).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("{program}: {e}"))?;
    let reader = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut text = String::new();
            if let Some(mut pipe) = pipe {
                _ = pipe.read_to_string(&mut text);
            }
            text
        })
    };
    let out = reader(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = reader(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() < limit => std::thread::sleep(STEP),
            Ok(None) | Err(_) => {
                _ = child.kill();
                _ = child.wait();
                break None;
            }
        }
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    match status {
        None => Err(format!("{program} gave no answer within {} s and was stopped; what it said:\n{out}{err}", limit.as_secs())),
        Some(status) if status.success() => Ok(out),
        Some(status) => Err(format!("{program} ended with {status}:\n{out}{err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_past_its_time_is_stopped_and_said_so() {
        let late = within("sleep", &["5"], Duration::from_millis(200)).expect_err("sleep 5 outlives 200 ms");
        assert!(late.contains("no answer within"), "{late}");
        assert_eq!(within("echo", &["hi"], Duration::from_secs(5)), Ok("hi\n".into()));
        assert!(within("acdev-no-such-program", &[], Duration::from_secs(1)).unwrap_err().contains("no acdev-no-such-program"));
    }
}
