use std::io::{self, Read, Write};
use std::net::TcpStream;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::Duration;
#[cfg(windows)]
use uds_windows::UnixStream;

use serde::Deserialize;

use super::{Machine, read_trim};

const MAX_FRAME: usize = 16 << 20;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Link {
    Tcp { port: u16 },
    Unix { path: std::path::PathBuf },
    Vsock,
}

trait Stream: Read + Write {
    fn input(&mut self) -> io::Result<Box<dyn Write + Send>>;
}

impl Stream for TcpStream {
    fn input(&mut self) -> io::Result<Box<dyn Write + Send>> {
        Ok(Box::new(self.try_clone()?))
    }
}

impl Stream for UnixStream {
    fn input(&mut self) -> io::Result<Box<dyn Write + Send>> {
        Ok(Box::new(self.try_clone()?))
    }
}

struct Relay {
    child: Child,
    input: Option<ChildStdin>,
    output: ChildStdout,
}

impl Read for Relay {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.output.read(buffer)
    }
}

impl Write for Relay {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.input.as_mut().ok_or_else(|| io::Error::other("acdevd relay input moved"))?.write(buffer)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.input.as_mut().ok_or_else(|| io::Error::other("acdevd relay input moved"))?.flush()
    }
}

impl Stream for Relay {
    fn input(&mut self) -> io::Result<Box<dyn Write + Send>> {
        self.input.take().map(|input| Box::new(input) as Box<dyn Write + Send>).ok_or_else(|| io::Error::other("acdevd relay input moved"))
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub(super) struct Devd(Box<dyn Stream>);

impl Devd {
    pub(super) fn connect(machine: &Machine) -> io::Result<Self> {
        let link = match std::fs::read(machine.state("link.json")) {
            Ok(file) => serde_json::from_slice(&file)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => Link::Vsock,
            Err(error) => return Err(error),
        };
        let stream: Box<dyn Stream> = match link {
            Link::Tcp { port } => Box::new(TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(5))?),
            Link::Unix { path } => Box::new(UnixStream::connect(path)?),
            Link::Vsock => {
                let cid = machine.cid();
                let binary = std::env::var_os("ACDEV_DEVD").map(std::path::PathBuf::from).or_else(|| {
                    let path = std::env::current_exe().ok()?.with_file_name(format!("acdevd-{}", machine.arch));
                    path.is_file().then_some(path)
                });
                let mut child = Command::new(binary.unwrap_or_else(|| "acdevd".into()))
                    .args(["connect", &cid.to_string()])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .spawn()?;
                let input = child.stdin.take().expect("piped acdevd stdin");
                let output = child.stdout.take().expect("piped acdevd stdout");
                Box::new(Relay { child, input: Some(input), output })
            }
        };
        let mut client = Self(stream);
        if let Some(key) = read_trim(&machine.state("key")) {
            client.send(b'A', key.as_bytes())?;
        }
        Ok(client)
    }

    pub(super) fn send(&mut self, kind: u8, body: &[u8]) -> io::Result<()> {
        send_frame(&mut self.0, kind, body)
    }

    pub(super) fn input(&mut self) -> io::Result<Box<dyn Write + Send>> {
        self.0.input()
    }

    pub(super) fn receive(&mut self) -> io::Result<(u8, Vec<u8>)> {
        let mut size = [0; 4];
        self.0.read_exact(&mut size)?;
        let size = u32::from_le_bytes(size) as usize;
        if !(1..=MAX_FRAME).contains(&size) {
            return Err(io::Error::other(format!("acdevd sent a frame of {size} bytes")));
        }
        let mut kind = [0];
        self.0.read_exact(&mut kind)?;
        let mut body = vec![0; size - 1];
        self.0.read_exact(&mut body)?;
        if kind[0] == b'X' {
            return Err(io::Error::other(String::from_utf8_lossy(&body).into_owned()));
        }
        Ok((kind[0], body))
    }

    pub(super) fn session_request(mut self, req: &serde_json::Value) -> io::Result<serde_json::Value> {
        use std::io::BufRead;
        self.send(b'C', &[])?;
        if self.receive()?.0 != b'O' {
            return Err(io::Error::other("acdevd could not tunnel to the active session"));
        }
        self.0.write_all(b"{\"type\":\"hello\",\"role\":\"dev\"}\n")?;
        serde_json::to_writer(&mut self.0, req)?;
        self.0.write_all(b"\n")?;
        self.0.flush()?;
        let mut stream = io::BufReader::new(self.0);
        let mut data = String::new();
        loop {
            data.clear();
            if stream.read_line(&mut data)? == 0 {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "guest session closed"));
            }
            let response: serde_json::Value = serde_json::from_str(&data)?;
            if response["type"] == "response" && response["id"] == req["id"] {
                return if response["ok"] == true {
                    Ok(response["result"].clone())
                } else {
                    Err(io::Error::other(format!("guest session: {}", response["error"])))
                };
            }
        }
    }

    pub(super) fn version(mut self) -> io::Result<String> {
        self.send(b'V', &[])?;
        let (kind, body) = self.receive()?;
        if kind != b'O' {
            return Err(io::Error::other("unexpected acdevd response to version"));
        }
        String::from_utf8(body).map_err(io::Error::other)
    }

    pub(super) fn run(self, command: &str, detach: bool) -> io::Result<i32> {
        self.run_with(command, detach, &mut io::stdout())
    }

    pub(super) fn run_with(mut self, command: &str, detach: bool, output: &mut impl Write) -> io::Result<i32> {
        self.send_run(command, detach)?;
        let mut pid = None;
        loop {
            let (kind, body) = self.receive()?;
            match kind {
                b'I' => pid = Some(u32::from_le_bytes(integer(&body)?)),
                b'1' => output.write_all(&body)?,
                b'2' => io::stderr().write_all(&body)?,
                b'Q' if !detach => return Ok(i32::from_le_bytes(integer(&body)?)),
                b'O' if detach => {
                    let pid = pid.ok_or_else(|| io::Error::other("acdevd omitted the process group ID"))?;
                    println!("{pid}");
                    eprintln!("acdev vm: running in the background as process group {pid}; its output goes to guest:{}", String::from_utf8_lossy(&body));
                    return Ok(0);
                }
                _ => return Err(io::Error::other("unexpected acdevd response to run")),
            }
        }
    }

    fn send_run(&mut self, command: &str, detach: bool) -> io::Result<()> {
        let mut request = vec![u8::from(detach)];
        for word in ["/bin/sh", "-c", command] {
            request.extend_from_slice(word.as_bytes());
            request.push(0);
        }
        self.send(b'R', &request)
    }

    pub(super) fn detach(mut self, command: &str) -> io::Result<(u32, String)> {
        self.send_run(command, true)?;
        let mut pid = None;
        loop {
            let (kind, body) = self.receive()?;
            match kind {
                b'I' => pid = Some(u32::from_le_bytes(integer(&body)?)),
                b'O' => {
                    return Ok((
                        pid.ok_or_else(|| io::Error::other("acdevd omitted the process group ID"))?,
                        String::from_utf8(body).map_err(io::Error::other)?,
                    ));
                }
                _ => return Err(io::Error::other("unexpected acdevd response to a detached command")),
            }
        }
    }

    pub(super) fn kill(mut self, pid: u32, force: bool) -> io::Result<i32> {
        let mut body = pid.to_le_bytes().to_vec();
        if force {
            body.push(9);
        }
        self.send(b'K', &body)?;
        if self.receive()?.0 != b'O' {
            return Err(io::Error::other("unexpected acdevd response to kill"));
        }
        eprintln!("acdev vm: stopped process group {pid}");
        Ok(0)
    }
}

pub(super) fn probe(machine: &Machine, timeout: Duration) -> io::Result<String> {
    let guest = machine.clone();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let _ = sender.send(Devd::connect(&guest).and_then(Devd::version));
    });
    receiver.recv_timeout(timeout).map_err(|error| io::Error::other(format!("acdevd version probe: {error}")))?
}

pub(super) fn integer(body: &[u8]) -> io::Result<[u8; 4]> {
    body.try_into().map_err(|_| io::Error::other("acdevd sent an invalid integer frame"))
}

pub(super) fn send_frame(output: &mut impl Write, kind: u8, body: &[u8]) -> io::Result<()> {
    if body.len() >= MAX_FRAME {
        return Err(io::Error::other("acdevd request is too large"));
    }
    output.write_all(&((body.len() + 1) as u32).to_le_bytes())?;
    output.write_all(&[kind])?;
    output.write_all(body)?;
    output.flush()
}
