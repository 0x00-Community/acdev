use std::io::{self, IsTerminal, Read, Write};

use super::{
    Machine,
    devd::{Devd, integer, send_frame},
};

#[cfg(unix)]
use std::process::{Command, Stdio};

struct Terminal {
    #[cfg(unix)]
    settings: Option<String>,
}

impl Terminal {
    fn raw() -> io::Result<Self> {
        #[cfg(unix)]
        {
            if !io::stdin().is_terminal() {
                return Ok(Self { settings: None });
            }
            let state = Command::new("stty").arg("-g").stdin(Stdio::inherit()).output()?;
            if !state.status.success() || !Command::new("stty").args(["raw", "-echo"]).status()?.success() {
                return Err(io::Error::other("could not prepare the interactive terminal"));
            }
            Ok(Self { settings: Some(String::from_utf8_lossy(&state.stdout).trim().into()) })
        }
        #[cfg(windows)]
        {
            Ok(Self {})
        }
    }

    fn size() -> (u16, u16) {
        #[cfg(unix)]
        if io::stdin().is_terminal()
            && let Ok(output) = Command::new("stty").arg("size").stdin(Stdio::inherit()).stderr(Stdio::null()).output()
            && output.status.success()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            let mut nums = text.split_whitespace().filter_map(|value| value.parse::<u16>().ok());
            if let (Some(rows), Some(cols)) = (nums.next(), nums.next())
                && rows != 0
                && cols != 0
            {
                return (rows, cols);
            }
        }
        (24, 80)
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(state) = self.settings.take() {
            let _ = Command::new("stty").arg(state).status();
        }
    }
}

pub(super) fn run(machine: &Machine, args: &[String]) -> io::Result<i32> {
    machine.running()?;
    let mut client = Devd::connect(machine)?;
    let (rows, cols) = Terminal::size();
    let _mode = Terminal::raw()?;
    let mut payload = Vec::from(rows.to_le_bytes());
    payload.extend_from_slice(&cols.to_le_bytes());
    let term = std::env::var("TERM").unwrap_or_else(|_| "xterm-256color".into());
    payload.extend_from_slice(term.as_bytes());
    payload.push(0);
    let args = match args {
        [separator, rest @ ..] if separator == "--" => rest,
        _ => args,
    };
    if !args.is_empty() {
        for word in ["/bin/sh", "-c", &args.join(" ")] {
            payload.extend_from_slice(word.as_bytes());
            payload.push(0);
        }
    }
    client.send(b'S', &payload)?;
    let mut input = client.input()?;
    std::thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        let mut buffer = [0; 4096];
        loop {
            match stdin.read(&mut buffer) {
                Ok(0) => {
                    let _ = send_frame(&mut input, b'D', &[4]);
                    return;
                }
                Ok(count) => {
                    if send_frame(&mut input, b'D', &buffer[..count]).is_err() {
                        return;
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => return,
            }
        }
    });
    let mut out = io::stdout().lock();
    loop {
        let (kind, body) = client.receive()?;
        match kind {
            b'I' => {}
            b'1' => {
                out.write_all(&body)?;
                out.flush()?;
            }
            b'Q' => return Ok(i32::from_le_bytes(integer(&body)?)),
            _ => return Err(io::Error::other("unexpected acdevd response to shell")),
        }
    }
}
