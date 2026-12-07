mod frame;
mod serve;
mod shell;
mod tunnel;

use std::io;
use std::net::TcpListener;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::sync::Arc;
use std::thread;

use crate::guest::key;
use crate::vsock;

pub use tunnel::copy;

pub const PORT: u32 = 5252;
pub const USAGE: &str = "acdev-vm devd [--port PORT] [--allow-socket PATTERN]...";

pub fn port(text: Option<&String>) -> Result<u32, String> {
    text.map_or(Ok(PORT), |t| t.parse().map_err(|_| format!("acdev-vm: {t} is not a port")))
}

struct Options {
    port: u32,
    sockets: tunnel::Sockets,
}

fn options(args: &[String]) -> Result<Options, String> {
    let mut port_text = None;
    let mut patterns = Vec::new();
    let mut rest = args.iter();
    while let Some(flag) = rest.next() {
        let value = rest.next().ok_or_else(|| crate::usage())?;
        match flag.as_str() {
            "--port" => port_text = Some(value),
            "--allow-socket" if value.starts_with('/') => patterns.push(value.clone()),
            _ => return Err(crate::usage()),
        }
    }
    let sockets = if patterns.is_empty() { tunnel::Sockets::defaults() } else { tunnel::Sockets::new(patterns) };
    Ok(Options { port: port(port_text)?, sockets })
}

pub fn main(args: &[String]) -> Result<(), String> {
    let Options { port, sockets } = options(args)?;
    let settings = Arc::new(serve::Settings { logs: serve::log_dir().to_path_buf(), key: key::load(key::FW_CFG), sockets });
    let mut loops = Vec::new();
    match vsock::Listener::bind(port) {
        Ok(listener) => loops.push(answer(format!("vsock port {port}"), move || listener.accept(), settings.clone())),
        Err(e) => eprintln!("acdev-vm devd: vsock port {port}: {e}"),
    }
    match settings.key.is_some().then(|| tcp(port)) {
        Some(Ok(listener)) => loops.push(answer(format!("tcp port {port}"), move || accept_tcp(&listener), settings.clone())),
        Some(Err(e)) => eprintln!("acdev-vm devd: tcp port {port}: {e}"),
        None => eprintln!("acdev-vm devd: no key at {}: not listening on tcp", key::FW_CFG),
    }
    if loops.is_empty() {
        return Err(format!("acdev-vm devd: nothing to listen on (port {port})"));
    }
    for listening in loops {
        let _ = listening.join();
    }
    Ok(())
}

fn tcp(port: u32) -> io::Result<TcpListener> {
    let port = u16::try_from(port).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "above 65535"))?;
    TcpListener::bind(("0.0.0.0", port))
}

fn accept_tcp(listener: &TcpListener) -> io::Result<UnixStream> {
    let (stream, _) = listener.accept()?;
    stream.set_nodelay(true)?;
    Ok(UnixStream::from(OwnedFd::from(stream)))
}

fn answer(name: String, accept: impl Fn() -> io::Result<UnixStream> + Send + 'static, settings: Arc<serve::Settings>) -> thread::JoinHandle<()> {
    eprintln!("acdev-vm devd {}: listening on {name}", crate::version::VERSION);
    thread::spawn(move || {
        loop {
            let stream = match accept() {
                Ok(stream) => stream,
                Err(e) => {
                    eprintln!("acdev-vm devd: accept on {name}: {e}");
                    continue;
                }
            };
            let settings = settings.clone();
            thread::spawn(move || {
                if let Err(e) = serve::handle(stream, &settings) {
                    eprintln!("acdev-vm devd: {e}");
                }
            });
        }
    })
}
