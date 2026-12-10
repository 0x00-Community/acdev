use std::io::{self, IsTerminal, Read, Write};

use super::{
    Machine,
    devd::{Devd, integer, send_frame},
};

struct Terminal {
    #[cfg(unix)]
    settings: Option<rustix::termios::Termios>,
    #[cfg(windows)]
    settings: Option<(windows_sys::Win32::Foundation::HANDLE, u32)>,
}

impl Terminal {
    fn raw() -> io::Result<Self> {
        if !io::stdin().is_terminal() {
            return Ok(Self { settings: None });
        }
        #[cfg(unix)]
        {
            use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};
            let original = tcgetattr(io::stdin())?;
            let mut raw = original.clone();
            raw.make_raw();
            tcsetattr(io::stdin(), OptionalActions::Now, &raw)?;
            Ok(Self { settings: Some(original) })
        }
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Console::*;
            unsafe {
                let input = GetStdHandle(STD_INPUT_HANDLE);
                let mut original = 0;
                if GetConsoleMode(input, &mut original) == 0 {
                    return Err(io::Error::last_os_error());
                }
                let raw = (original & !(ENABLE_ECHO_INPUT | ENABLE_LINE_INPUT | ENABLE_PROCESSED_INPUT)) | ENABLE_VIRTUAL_TERMINAL_INPUT;
                if SetConsoleMode(input, raw) == 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(Self { settings: Some((input, original)) })
            }
        }
    }

    fn size() -> (u16, u16) {
        #[cfg(unix)]
        if let Ok(size) = rustix::termios::tcgetwinsize(io::stdout())
            && size.ws_row != 0
            && size.ws_col != 0
        {
            return (size.ws_row, size.ws_col);
        }
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::Console::*;
            let output = GetStdHandle(STD_OUTPUT_HANDLE);
            let mut info = CONSOLE_SCREEN_BUFFER_INFO::default();
            if GetConsoleScreenBufferInfo(output, &mut info) != 0 {
                let view = info.srWindow;
                if let (Ok(rows), Ok(cols)) =
                    (u16::try_from(i32::from(view.Bottom) - i32::from(view.Top) + 1), u16::try_from(i32::from(view.Right) - i32::from(view.Left) + 1))
                {
                    return (rows, cols);
                }
            }
        }
        (24, 80)
    }

    fn bytes(rows: u16, cols: u16) -> [u8; 4] {
        let [a, b] = rows.to_le_bytes();
        let [c, d] = cols.to_le_bytes();
        [a, b, c, d]
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(state) = self.settings.take() {
            let _ = rustix::termios::tcsetattr(rustix::stdio::stdin(), rustix::termios::OptionalActions::Now, &state);
        }
        #[cfg(windows)]
        if let Some((handle, mode)) = self.settings.take() {
            unsafe {
                windows_sys::Win32::System::Console::SetConsoleMode(handle, mode);
            }
        }
    }
}

pub(super) fn run(machine: &Machine, args: &[String]) -> io::Result<i32> {
    machine.running()?;
    let mut client = Devd::connect(machine)?;
    let (rows, cols) = Terminal::size();
    let mode = Terminal::raw()?;
    let mut payload = Vec::from(Terminal::bytes(rows, cols));
    let term = std::env::var("TERM").unwrap_or_else(|_| "xterm-256color".into());
    payload.extend_from_slice(term.as_bytes());
    payload.push(0);
    let args = match args {
        [separator, rest @ ..] if separator == "--" => rest,
        _ => args,
    };
    if !args.is_empty() {
        for word in ["/bin/sh", "-c", &super::shell_command(args)] {
            payload.extend_from_slice(word.as_bytes());
            payload.push(0);
        }
    }
    client.send(b'S', &payload)?;
    let input = std::sync::Arc::new(std::sync::Mutex::new(client.input()?));
    if mode.settings.is_some() {
        let receiver = input.clone();
        std::thread::spawn(move || {
            let mut before = (rows, cols);
            loop {
                std::thread::sleep(std::time::Duration::from_millis(200));
                let after = Terminal::size();
                if before != after {
                    let Ok(mut stream) = receiver.lock() else {
                        return;
                    };
                    if send_frame(&mut *stream, b'W', &Terminal::bytes(after.0, after.1)).is_err() {
                        return;
                    }
                    before = after;
                }
            }
        });
    }
    std::thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        let mut buffer = [0; 4096];
        loop {
            match stdin.read(&mut buffer) {
                Ok(0) => {
                    if let Ok(mut stream) = input.lock() {
                        let _ = send_frame(&mut *stream, b'D', &[4]);
                    }
                    return;
                }
                Ok(count) => {
                    let Ok(mut stream) = input.lock() else {
                        return;
                    };
                    if send_frame(&mut *stream, b'D', &buffer[..count]).is_err() {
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
