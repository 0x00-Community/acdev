#![cfg(target_os = "linux")]

mod agent;
mod host;
mod journal;
mod link;
mod ops;
mod overlay;
mod screen;
mod stuck;

use std::path::PathBuf;

use acdevd::key;
use serde_json::{Value, json};

const USAGE: &str = "usage: acdev agent serve [--socket PATH]   (in a guest acdev started: the dev socket's line protocol, default /run/acdev/agent.sock)
       acdev agent overlay mount NAME [--reload APP]... [--desktop]   (acdev push: bind /var/lib/acdev/overlay/NAME on the package, reload)
       acdev agent overlay reset [NAME]   (unbind and delete the overlays, or the one of NAME)
       acdev agent stuck [--stalled] [--within SECONDS] [NAME|PID]...   (threads, kernel and user stacks, fds and sockets of stuck pages, as JSON)
       acdev agent --version";

fn agent() -> Result<std::sync::Arc<agent::Agent>, String> {
    let key = key::guest_key().ok_or_else(|| format!("acdev-agent: no key at {}: it runs only in a guest acdev started", key::FW_CFG))?;
    let key = String::from_utf8(key).map_err(|_| format!("acdev-agent: the key at {} is not text", key::FW_CFG))?;
    Ok(agent::Agent::new(key))
}

fn serve(args: &[String]) -> Result<(), String> {
    let path = match args {
        [] => PathBuf::from(host::SOCKET),
        [flag, path] if flag == "--socket" => PathBuf::from(path),
        _ => return Err(USAGE.into()),
    };
    let agent = agent()?;
    agent.clone().follow();
    host::serve(&path, &agent)
}

pub fn run(args: &[String]) -> u8 {
    journal::start();
    if matches!(args, [flag] if flag == "--help" || flag == "-h") {
        println!("{USAGE}");
        return 0;
    }
    let done = match args.first().map(String::as_str) {
        Some("serve") => serve(&args[1..]),
        Some("overlay") => overlay(&args[1..]),
        Some("stuck") => stuck(&args[1..]),
        Some("--version") => {
            println!("acdev agent {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        _ => Err(USAGE.into()),
    };
    match done {
        Ok(()) => 0,
        Err(message) => {
            log::error!("{message}");
            2
        }
    }
}

fn reloads(args: &[String]) -> Result<Vec<Value>, String> {
    let mut asked = Vec::new();
    let mut rest = args.iter();
    while let Some(flag) = rest.next() {
        match flag.as_str() {
            "--reload" => asked.push(json!({ "action": "reload", "app": rest.next().ok_or_else(|| USAGE.to_string())? })),
            "--desktop" => asked.push(json!({ "action": "reload" })),
            _ => return Err(USAGE.into()),
        }
    }
    Ok(asked)
}

fn overlay(args: &[String]) -> Result<(), String> {
    let done = match args {
        [action, name, rest @ ..] if action == "mount" => {
            let asked = reloads(rest)?;
            let mut done = overlay::mount(name)?;
            let agent = agent()?;
            let reloaded: Result<Vec<Value>, String> = asked.into_iter().map(|given| agent.hook("act", given)).collect();
            done["reloaded"] = json!(reloaded?);
            done
        }
        [action, only @ ..] if action == "reset" && only.len() <= 1 => json!({ "reset": overlay::reset(only.first().map(String::as_str))? }),
        _ => return Err(USAGE.into()),
    };
    println!("{done}");
    Ok(())
}

fn stuck(args: &[String]) -> Result<(), String> {
    let mut within = std::time::Duration::from_secs(60);
    let (mut stalled, mut wanted) = (false, Vec::new());
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--stalled" => stalled = true,
            "--within" => within = rest.next().and_then(|s| s.parse().ok()).map(std::time::Duration::from_secs).ok_or_else(|| USAGE.to_string())?,
            _ => wanted.push(arg.clone()),
        }
    }
    let agent = agent().ok();
    println!("{}", stuck::report(agent.as_deref(), &wanted, stalled, within));
    Ok(())
}
