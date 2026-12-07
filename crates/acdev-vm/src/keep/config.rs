use std::fmt;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, TcpStream};
use std::path::PathBuf;

use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Endpoint {
    Unix(PathBuf),
    Tcp(u16),
}

impl Endpoint {
    fn parse(value: &Value) -> Result<Endpoint, String> {
        match value.get("kind").and_then(Value::as_str) {
            Some("unix") => value
                .get("path")
                .and_then(Value::as_str)
                .filter(|path| !path.is_empty())
                .map(|path| Endpoint::Unix(PathBuf::from(path)))
                .ok_or_else(|| "qmp: a unix endpoint without a path".to_owned()),
            Some("tcp") => value
                .get("port")
                .and_then(Value::as_u64)
                .and_then(|port| u16::try_from(port).ok())
                .filter(|port| *port != 0)
                .map(Endpoint::Tcp)
                .ok_or_else(|| "qmp: a tcp endpoint without a port from 1 to 65535".to_owned()),
            _ => Err("qmp: kind is unix or tcp".to_owned()),
        }
    }

    pub fn connect(&self) -> io::Result<Stream> {
        match self {
            Endpoint::Tcp(port) => TcpStream::connect((Ipv4Addr::LOCALHOST, *port)).map(Stream::Tcp),
            #[cfg(unix)]
            Endpoint::Unix(path) => std::os::unix::net::UnixStream::connect(path).map(Stream::Unix),
            #[cfg(not(unix))]
            Endpoint::Unix(path) => Err(io::Error::new(
                io::ErrorKind::Unsupported,
                format!("{}: a Unix socket; on Windows QEMU's QMP is on loopback TCP", path.display()),
            )),
        }
    }
}

impl fmt::Display for Endpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Endpoint::Unix(path) => write!(f, "{}", path.display()),
            Endpoint::Tcp(port) => write!(f, "127.0.0.1:{port}"),
        }
    }
}

pub enum Stream {
    Tcp(TcpStream),
    #[cfg(unix)]
    Unix(std::os::unix::net::UnixStream),
}

impl Stream {
    pub fn try_clone(&self) -> io::Result<Stream> {
        match self {
            Stream::Tcp(stream) => stream.try_clone().map(Stream::Tcp),
            #[cfg(unix)]
            Stream::Unix(stream) => stream.try_clone().map(Stream::Unix),
        }
    }
}

impl Read for Stream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        match self {
            Stream::Tcp(stream) => stream.read(buffer),
            #[cfg(unix)]
            Stream::Unix(stream) => stream.read(buffer),
        }
    }
}

impl Write for Stream {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        match self {
            Stream::Tcp(stream) => stream.write(data),
            #[cfg(unix)]
            Stream::Unix(stream) => stream.write(data),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Stream::Tcp(stream) => stream.flush(),
            #[cfg(unix)]
            Stream::Unix(stream) => stream.flush(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub argv: Vec<String>,
    pub env: Vec<(String, String)>,
    pub run: PathBuf,
    pub log: PathBuf,
    pub qmp: Endpoint,
}

fn text(value: &Value, what: &str) -> Result<String, String> {
    value.as_str().map(str::to_owned).ok_or_else(|| format!("{what} is not a string"))
}

impl Config {
    pub fn parse(source: &str) -> Result<Config, String> {
        let value: Value = serde_json::from_str(source).map_err(|e| format!("not JSON: {e}"))?;
        let field = |name: &str| value.get(name).ok_or_else(|| format!("no {name}"));
        let argv = field("argv")?
            .as_array()
            .ok_or("argv is not a list")?
            .iter()
            .map(|arg| text(arg, "an argv entry"))
            .collect::<Result<Vec<_>, _>>()?;
        if argv.is_empty() {
            return Err("argv is empty".to_owned());
        }
        let env = match value.get("env") {
            None => Vec::new(),
            Some(env) => env
                .as_object()
                .ok_or("env is not an object")?
                .iter()
                .map(|(name, setting)| Ok((name.clone(), text(setting, &format!("env {name}"))?)))
                .collect::<Result<Vec<_>, String>>()?,
        };
        Ok(Config {
            argv,
            env,
            run: PathBuf::from(text(field("run")?, "run")?),
            log: PathBuf::from(text(field("log")?, "log")?),
            qmp: Endpoint::parse(field("qmp")?)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_config_names_the_command_line_the_files_and_the_keeper_qmp() {
        let unix = Config::parse(
            r#"{"argv":["qemu-system-x86_64","-name","acdev"],"env":{"GDK_BACKEND":"x11"},"run":"/vm/run","log":"/vm/logs/qemu.log",
                "qmp":{"kind":"unix","path":"/vm/run/keeper.sock"}}"#,
        )
        .unwrap();
        assert_eq!(unix.argv, ["qemu-system-x86_64", "-name", "acdev"]);
        assert_eq!(unix.env, [("GDK_BACKEND".to_owned(), "x11".to_owned())]);
        assert_eq!(unix.run, PathBuf::from("/vm/run"));
        assert_eq!(unix.log, PathBuf::from("/vm/logs/qemu.log"));
        assert_eq!(unix.qmp, Endpoint::Unix(PathBuf::from("/vm/run/keeper.sock")));
        let tcp = Config::parse(r#"{"argv":["q"],"run":"r","log":"l","qmp":{"kind":"tcp","port":4444}}"#).unwrap();
        assert_eq!(tcp.qmp, Endpoint::Tcp(4444));
        assert!(tcp.env.is_empty());
        assert_eq!(tcp.qmp.to_string(), "127.0.0.1:4444");
    }

    #[test]
    fn a_config_that_lacks_something_says_what() {
        let refused = |source: &str| Config::parse(source).unwrap_err();
        assert!(refused("nope").starts_with("not JSON"));
        assert_eq!(refused(r#"{"run":"r","log":"l","qmp":{"kind":"tcp","port":1}}"#), "no argv");
        assert_eq!(refused(r#"{"argv":[],"run":"r","log":"l","qmp":{"kind":"tcp","port":1}}"#), "argv is empty");
        assert_eq!(refused(r#"{"argv":["q",1],"run":"r","log":"l","qmp":{"kind":"tcp","port":1}}"#), "an argv entry is not a string");
        assert_eq!(refused(r#"{"argv":["q"],"env":{"A":1},"run":"r","log":"l","qmp":{"kind":"tcp","port":1}}"#), "env A is not a string");
        assert_eq!(refused(r#"{"argv":["q"],"run":"r","log":"l","qmp":{"kind":"tcp","port":0}}"#), "qmp: a tcp endpoint without a port from 1 to 65535");
        assert_eq!(refused(r#"{"argv":["q"],"run":"r","log":"l","qmp":{"kind":"unix"}}"#), "qmp: a unix endpoint without a path");
        assert_eq!(refused(r#"{"argv":["q"],"run":"r","log":"l","qmp":{"kind":"pipe"}}"#), "qmp: kind is unix or tcp");
        assert_eq!(refused(r#"{"argv":["q"],"log":"l","qmp":{"kind":"tcp","port":1}}"#), "no run");
    }
}
