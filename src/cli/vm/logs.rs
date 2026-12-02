use std::io::{self, Write};

use regex::bytes::{Regex, RegexBuilder};

use super::{Machine, devd::Devd, shell_quote};

struct LineFilter<W> {
    pattern: Regex,
    sink: W,
    tail: Vec<u8>,
}

impl<W: Write> LineFilter<W> {
    fn finish(self) -> io::Result<()> {
        let mut sink = self.sink;
        if self.pattern.is_match(&self.tail) {
            sink.write_all(&self.tail)?;
        }
        sink.flush()
    }
}

impl<W: Write> Write for LineFilter<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        for part in data.split_inclusive(|&byte| byte == b'\n') {
            self.tail.extend_from_slice(part);
            if part.ends_with(b"\n") {
                if self.pattern.is_match(&self.tail[..self.tail.len() - 1]) {
                    self.sink.write_all(&self.tail)?;
                }
                self.tail.clear();
            }
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.sink.flush()
    }
}

pub(super) fn run(machine: &Machine, args: &[String]) -> io::Result<i32> {
    let mut source = None;
    let mut follow = false;
    let mut lines = 50_u64;
    let mut pattern = None;
    let mut args = args.iter().map(String::as_str);
    while let Some(arg) = args.next() {
        match arg {
            "--follow" | "-f" => follow = true,
            "--lines" => {
                lines = args.next().and_then(|n| n.parse().ok()).ok_or_else(|| io::Error::other("--lines expects a nonnegative whole number"))?;
            }
            "--grep" => {
                pattern = Some(args.next().ok_or_else(|| io::Error::other("--grep expects a regular expression"))?);
            }
            value if !value.starts_with('-') && source.is_none() => source = Some(value),
            value => return Err(io::Error::other(format!("logs: invalid argument {value}"))),
        }
    }
    let filter = pattern.map(|p| RegexBuilder::new(p).case_insensitive(true).build()).transpose().map_err(io::Error::other)?;
    let file = source
        .filter(|value| value.starts_with('/'))
        .map(str::to_owned)
        .or_else(|| source.filter(|value| value.bytes().all(|b| b.is_ascii_digit())).map(|id| format!("/var/log/acdevd/{id}.log")));
    let command = if let Some(file) = file {
        format!("exec tail -n {lines}{} -- {}", if follow { " -F" } else { "" }, shell_quote(&file))
    } else {
        let unit = source.map_or_else(String::new, |unit| format!(" -u {}", shell_quote(unit)));
        format!("exec journalctl --no-pager -o short-precise -n {lines}{}{unit}", if follow { " -f" } else { "" })
    };
    machine.running()?;
    let devd = Devd::connect(machine)?;
    let Some(pattern) = filter else {
        return devd.run(&command, false);
    };
    let mut filter = LineFilter { pattern, sink: io::stdout().lock(), tail: Vec::new() };
    let status = devd.run_with(&command, false, &mut filter)?;
    filter.finish()?;
    Ok(status)
}
