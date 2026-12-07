mod run;
mod ss;

use std::fmt::Write as _;
use std::fs;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::agent::state::Agent;

const WEBS_MOST: Duration = Duration::from_secs(3);
const SS_MOST: Duration = Duration::from_secs(5);
const GDB_MOST: Duration = Duration::from_secs(20);
const GDB_LEAST: Duration = Duration::from_secs(2);

type Target = (String, Result<u32, String>);

fn pid_of(row: &Value, shown: &Value) -> Result<u32, String> {
    let window = row["window"].as_u64().and_then(|id| shown["windows"].as_array()?.iter().find(|w| w["id"].as_u64() == Some(id)));
    let port = || shown["ports"].as_array()?.iter().find(|p| p["web"] == row["name"]);
    let pid = window.and_then(|w| w["pid"].as_u64()).or_else(|| port().and_then(|p| p["pid"].as_u64()));
    pid.and_then(|p| u32::try_from(p).ok()).ok_or_else(|| "no pid for it in the window table or the DevTools ports".to_string())
}

pub fn pick(shown: &Value, wanted: &[String], stalled: bool) -> Vec<Target> {
    let webs = shown["webs"].as_array().cloned().unwrap_or_default();
    let named = |name: &str| webs.iter().find(|w| w["name"] == name).or_else(|| webs.iter().find(|w| w["app"] == name));
    let mut out: Vec<Target> = wanted
        .iter()
        .map(|name| match name.parse::<u32>() {
            Ok(pid) => (name.clone(), Ok(pid)),
            Err(_) => (name.clone(), named(name).ok_or_else(|| format!("no page {name} in webs")).and_then(|row| pid_of(row, shown))),
        })
        .collect();
    if stalled {
        for row in webs.iter().filter(|w| w["stalled"] == true) {
            let name = row["name"].as_str().unwrap_or("page").to_string();
            if !out.iter().any(|(n, _)| *n == name) {
                out.push((name, pid_of(row, shown)));
            }
        }
    }
    out
}

fn read(path: &str) -> String {
    match fs::read(path) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).replace('\0', " ").trim_end().to_string(),
        Err(e) => format!("(unreadable: {e})"),
    }
}

fn threads(pid: u32, out: &mut String) {
    let dir = format!("/proc/{pid}/task");
    let mut tids: Vec<u32> = match fs::read_dir(&dir) {
        Ok(entries) => entries.flatten().filter_map(|e| e.file_name().to_str()?.parse().ok()).collect(),
        Err(e) => {
            _ = writeln!(out, "(unreadable: {dir}: {e})");
            return;
        }
    };
    tids.sort_unstable();
    for tid in tids {
        let at = |file: &str| read(&format!("{dir}/{tid}/{file}"));
        _ = writeln!(out, "{tid} {}\n  wchan: {}\n  syscall: {}\n  stack:", at("comm"), at("wchan"), at("syscall"));
        for line in at("stack").lines() {
            _ = writeln!(out, "    {line}");
        }
    }
}

fn fds(pid: u32, out: &mut String) {
    let dir = format!("/proc/{pid}/fd");
    let mut fds: Vec<u32> = match fs::read_dir(&dir) {
        Ok(entries) => entries.flatten().filter_map(|e| e.file_name().to_str()?.parse().ok()).collect(),
        Err(e) => {
            _ = writeln!(out, "(unreadable: {dir}: {e})");
            return;
        }
    };
    fds.sort_unstable();
    for fd in fds {
        let target = fs::read_link(format!("{dir}/{fd}")).map_or_else(|e| format!("(unreadable: {e})"), |t| t.display().to_string());
        _ = writeln!(out, "{fd} -> {target}");
    }
}

fn gdb(pid: u32, left: Duration) -> String {
    if left < GDB_LEAST {
        return "(not run: no time left within the limit)".into();
    }
    let pid = pid.to_string();
    let args = ["-batch", "-p", pid.as_str(), "-ex", "info threads", "-ex", "thread apply all bt"];
    run::within("gdb", &args, left.min(GDB_MOST)).unwrap_or_else(|why| format!("(no backtrace: {why})"))
}

fn one(pid: u32, table: &Result<String, String>, deadline: Instant) -> String {
    let mut out = format!("== process {pid}: {}\n{}\n", read(&format!("/proc/{pid}/comm")), read(&format!("/proc/{pid}/cmdline")));
    _ = writeln!(out, "{}", read(&format!("/proc/{pid}/status")).lines().filter(|l| l.starts_with("State:")).collect::<Vec<_>>().join(""));
    out.push_str("\n== threads (comm, wchan, syscall, kernel stack)\n");
    threads(pid, &mut out);
    out.push_str("\n== file descriptors\n");
    fds(pid, &mut out);
    out.push_str("\n== unix sockets (ss -xp), with who holds the other end\n");
    match table {
        Ok(table) => ss::of(table, pid).iter().for_each(|row| _ = writeln!(out, "{row}")),
        Err(why) => _ = writeln!(out, "(no ss: {why})"),
    }
    out.push_str("\n== user stacks (gdb)\n");
    out.push_str(&gdb(pid, deadline.saturating_duration_since(Instant::now())));
    out
}

pub fn report(agent: Option<&Agent>, wanted: &[String], stalled: bool, within: Duration) -> Value {
    let deadline = Instant::now() + within;
    let named = stalled || wanted.iter().any(|w| w.parse::<u32>().is_err());
    let shown = match agent.filter(|_| named).map(|a| a.hook_within("webs", Value::Null, WEBS_MOST)) {
        Some(Ok(line)) => line["result"].clone(),
        Some(Err(why)) => json!({ "error": why }),
        None => Value::Null,
    };
    let mut targets = pick(&shown, wanted, stalled);
    if let Some(why) = shown["error"].as_str() {
        targets.iter_mut().filter(|(_, pid)| pid.is_err()).for_each(|(_, pid)| *pid = Err(format!("webs did not answer: {why}")));
    }
    let table = run::within("ss", &["-xp"], SS_MOST);
    let rows: Vec<Value> = targets
        .into_iter()
        .map(|(name, pid)| match pid {
            Ok(pid) => json!({ "name": name, "pid": pid, "text": one(pid, &table, deadline) }),
            Err(error) => json!({ "name": name, "error": error }),
        })
        .collect();
    json!({ "targets": rows })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_found_by_name_app_or_pid_and_the_stalled_ones_are_added() {
        let shown = json!({
            "webs": [
                { "name": "desktop", "app": null, "window": 0 },
                { "name": "files#1", "app": "files", "window": 7, "stalled": true },
                { "name": "notes", "app": "notes", "window": null },
                { "name": "lock", "app": null, "window": null, "stalled": true },
            ],
            "windows": [{ "id": 0, "pid": 50 }, { "id": 7, "pid": 70 }],
            "ports": [{ "web": "notes", "pid": 80 }],
        });
        let asked = |names: &[&str], stalled| pick(&shown, &names.iter().map(|n| n.to_string()).collect::<Vec<_>>(), stalled);
        assert_eq!(
            asked(&["desktop", "files", "notes", "123"], false),
            vec![("desktop".to_string(), Ok(50)), ("files".to_string(), Ok(70)), ("notes".to_string(), Ok(80)), ("123".to_string(), Ok(123))]
        );
        let stalled = asked(&["files#1"], true);
        assert_eq!(stalled.len(), 2);
        assert_eq!(stalled[0], ("files#1".to_string(), Ok(70)));
        assert!(stalled[1].1.is_err(), "lock has no pid anywhere");
        assert!(asked(&["mail"], false)[0].1.as_ref().unwrap_err().contains("no page mail"));
    }

    #[test]
    fn gdb_is_not_started_without_time_left() {
        assert!(gdb(1, Duration::from_millis(10)).contains("no time left"));
    }
}
