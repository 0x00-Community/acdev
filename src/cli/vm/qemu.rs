use std::io::{self, BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};
#[cfg(windows)]
use uds_windows::UnixStream;

use serde_json::{Value, json};

pub(super) struct Channel {
    reader: BufReader<UnixStream>,
    deadline: Instant,
}

impl Channel {
    pub(super) fn open(path: &Path, timeout: Duration) -> io::Result<Self> {
        let stream = UnixStream::connect(path).map_err(|error| io::Error::other(format!("connect {}: {error}", path.display())))?;
        stream.set_write_timeout(Some(timeout)).map_err(|error| io::Error::other(format!("QEMU write timeout: {error}")))?;
        stream.set_read_timeout(Some(timeout))?;
        Ok(Self { reader: BufReader::new(stream), deadline: Instant::now() + timeout })
    }

    fn read(&mut self) -> io::Result<Value> {
        let mut line = Vec::new();
        loop {
            let remaining = self.deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "QEMU response timed out"));
            }
            if self.reader.read_until(b'\n', &mut line).map_err(|error| io::Error::other(format!("QEMU read: {error}")))? == 0 {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "QEMU closed the connection"));
            }
            if let Ok(value) = serde_json::from_slice::<Value>(line.strip_prefix(&[0xff]).unwrap_or(&line)) {
                return Ok(value);
            }
            line.clear();
        }
    }

    fn send(&mut self, request: &Value) -> io::Result<()> {
        let mut stream = self.reader.get_ref();
        serde_json::to_writer(&mut stream, request).map_err(|error| io::Error::other(format!("QEMU write: {error}")))?;
        stream.write_all(b"\n")
    }

    pub(super) fn request(&mut self, command: &str, arguments: Value, id: u32) -> io::Result<Value> {
        self.send(&json!({"execute":command, "arguments":arguments, "id":id}))?;
        loop {
            let response = self.read()?;
            if response.get("id").and_then(Value::as_u64) != Some(u64::from(id)) {
                continue;
            }
            if let Some(value) = response.get("return") {
                return Ok(value.clone());
            }
            return Err(io::Error::other(format!("{command}: {}", response["error"])));
        }
    }

    pub(super) fn monitor(path: &Path, command: &str, args: Value) -> io::Result<Value> {
        let mut channel = Self::open(path, Duration::from_secs(15))?;
        if channel.read()?.get("QMP").is_none() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid QMP greeting"));
        }
        channel.request("qmp_capabilities", json!({}), 1)?;
        channel.request(command, args, 2)
    }

    #[cfg(windows)]
    pub(super) fn shutdown_reason(path: &Path) -> io::Result<String> {
        // The event normally arrives hours after this connection starts.
        let mut channel = Self::open(path, Duration::from_secs(30 * 24 * 60 * 60))?;
        if channel.read()?.get("QMP").is_none() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid QMP greeting"));
        }
        channel.request("qmp_capabilities", json!({}), 1)?;
        loop {
            let message = channel.read()?;
            if message["event"] == "SHUTDOWN" {
                return Ok(message["data"]["reason"].as_str().unwrap_or_default().into());
            }
        }
    }

    pub(super) fn ping(path: &Path, timeout: Duration) -> io::Result<()> {
        Self::guest(path, timeout).map(|_| ())
    }

    pub(super) fn guest(path: &Path, timeout: Duration) -> io::Result<Self> {
        let mut channel = Self::open(path, timeout)?;
        // A unique payload distinguishes a reply from an earlier guest-agent connection.
        let token = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_micros() as u64;
        channel.send(&json!({"execute":"guest-sync", "arguments":{"id":token}}))?;
        loop {
            if channel.read()?.get("return").and_then(Value::as_u64) == Some(token) {
                return Ok(channel);
            }
        }
    }

    pub(super) fn powerdown(path: &Path) -> io::Result<()> {
        let mut agent = Self::guest(path, Duration::from_secs(5))?;
        agent.send(&json!({"execute":"guest-shutdown","arguments":{"mode":"powerdown"}}))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::net::UnixListener;
    use std::thread;

    use super::*;

    #[test]
    fn monitor_waits_for_matching_response_and_ignores_events() {
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let path = dir.path().join("qmp.sock");
        let server = UnixListener::bind(&path).unwrap();
        let worker = thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut requests = BufReader::new(stream.try_clone().unwrap());
            writeln!(stream, "{{\"QMP\":{{}}}}").unwrap();
            for expected in ["qmp_capabilities", "system_wakeup"] {
                let mut line = String::new();
                requests.read_line(&mut line).unwrap();
                let request: Value = serde_json::from_str(&line).unwrap();
                assert_eq!(request["execute"], expected);
                writeln!(stream, "{{\"event\":\"RESUME\"}}").unwrap();
                writeln!(stream, "{}", json!({"id":request["id"],"return":{}})).unwrap();
            }
        });
        assert_eq!(Channel::monitor(&path, "system_wakeup", json!({})).unwrap(), json!({}));
        worker.join().unwrap();
    }

    #[test]
    fn guest_sync_rejects_a_stale_response() {
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let path = dir.path().join("qga.sock");
        let server = UnixListener::bind(&path).unwrap();
        let worker = thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut line = String::new();
            BufReader::new(stream.try_clone().unwrap()).read_line(&mut line).unwrap();
            let request: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(request["execute"], "guest-sync");
            stream.write_all(b"\xff{\"return\":0}\n").unwrap();
            writeln!(stream, "{}", json!({"return":request["arguments"]["id"]})).unwrap();
        });
        Channel::ping(&path, Duration::from_secs(2)).unwrap();
        worker.join().unwrap();
    }
}
