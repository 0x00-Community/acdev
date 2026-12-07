use std::fmt;
use std::io::{self, Read, Write};
use std::path::PathBuf;

use serde_json::Value;

#[cfg(unix)]
use std::os::unix::net::UnixStream;
#[cfg(windows)]
use uds_windows::UnixStream;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint(pub PathBuf);

impl Endpoint {
    fn parse(value: &Value) -> Result<Endpoint, String> {
        match value.get("kind").and_then(Value::as_str) {
            Some("unix") => value
                .get("path")
                .and_then(Value::as_str)
                .filter(|path| !path.is_empty())
                .map(|path| Endpoint(PathBuf::from(path)))
                .ok_or_else(|| "qmp: a unix endpoint without a path".to_owned()),
            _ => Err("qmp: kind is unix (an AF_UNIX socket, Windows too)".to_owned()),
        }
    }

    pub fn connect(&self) -> io::Result<Stream> {
        UnixStream::connect(&self.0).map(Stream)
    }
}

impl fmt::Display for Endpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0.display())
    }
}

pub struct Stream(UnixStream);

impl Stream {
    pub fn try_clone(&self) -> io::Result<Stream> {
        self.0.try_clone().map(Stream)
    }
}

impl Read for Stream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.0.read(buffer)
    }
}

impl Write for Stream {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.0.write(data)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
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
        assert_eq!(unix.qmp, Endpoint(PathBuf::from("/vm/run/keeper.sock")));
        assert_eq!(unix.qmp.to_string(), "/vm/run/keeper.sock");
        let windows = Config::parse(r#"{"argv":["q"],"run":"r","log":"l","qmp":{"kind":"unix","path":"C:\\T\\acdev-1\\keeper.sock"}}"#).unwrap();
        assert_eq!(windows.qmp, Endpoint(PathBuf::from("C:\\T\\acdev-1\\keeper.sock")));
        assert!(windows.env.is_empty());
    }

    #[test]
    fn a_config_that_lacks_something_says_what() {
        let refused = |source: &str| Config::parse(source).unwrap_err();
        let qmp = r#""qmp":{"kind":"unix","path":"k"}"#;
        assert!(refused("nope").starts_with("not JSON"));
        assert_eq!(refused(&format!(r#"{{"run":"r","log":"l",{qmp}}}"#)), "no argv");
        assert_eq!(refused(&format!(r#"{{"argv":[],"run":"r","log":"l",{qmp}}}"#)), "argv is empty");
        assert_eq!(refused(&format!(r#"{{"argv":["q",1],"run":"r","log":"l",{qmp}}}"#)), "an argv entry is not a string");
        assert_eq!(refused(&format!(r#"{{"argv":["q"],"env":{{"A":1}},"run":"r","log":"l",{qmp}}}"#)), "env A is not a string");
        assert_eq!(refused(r#"{"argv":["q"],"run":"r","log":"l","qmp":{"kind":"unix"}}"#), "qmp: a unix endpoint without a path");
        assert_eq!(refused(r#"{"argv":["q"],"run":"r","log":"l","qmp":{"kind":"tcp","port":4444}}"#), "qmp: kind is unix (an AF_UNIX socket, Windows too)");
        assert_eq!(refused(&format!(r#"{{"argv":["q"],"log":"l",{qmp}}}"#)), "no run");
    }
}
