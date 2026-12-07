mod host;
mod journal;
mod link;
mod ops;
mod overlay;
mod screen;
mod state;
mod stuck;

use std::path::PathBuf;
use std::process::ExitCode;

use serde_json::{Value, json};

use crate::guest::key;

pub const USAGE: &str = "acdev-vm agent [--socket PATH]
       acdev-vm agent overlay mount NAME [--reload APP]... [--desktop]
       acdev-vm agent overlay reset [NAME]
       acdev-vm agent stuck [--stalled] [--within SECONDS] [NAME|PID]...";

fn agent() -> Result<std::sync::Arc<state::Agent>, String> {
    let key = key::load(key::FW_CFG).ok_or_else(|| format!("acdev-vm agent: no key at {}: it runs only in a guest acde started", key::FW_CFG))?;
    let key = String::from_utf8(key).map_err(|_| format!("acdev-vm agent: the key at {} is not text", key::FW_CFG))?;
    Ok(state::Agent::new(key))
}

fn serve(args: &[String]) -> Result<(), String> {
    let path = match args {
        [] => PathBuf::from(host::SOCKET),
        [flag, path] if flag == "--socket" => PathBuf::from(path),
        _ => return Err(crate::usage()),
    };
    let agent = agent()?;
    agent.clone().follow();
    host::serve(&path, &agent)
}

pub fn main(args: &[String]) -> ExitCode {
    journal::start();
    let done = match args.first().map(String::as_str) {
        Some("overlay") => overlay(&args[1..]),
        Some("stuck") => stuck(&args[1..]),
        _ => serve(args),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            log::error!("{message}");
            ExitCode::from(2)
        }
    }
}

fn reloads(args: &[String]) -> Result<Vec<Value>, String> {
    let mut asked = Vec::new();
    let mut rest = args.iter();
    while let Some(flag) = rest.next() {
        match flag.as_str() {
            "--reload" => asked.push(json!({ "action": "reload", "app": rest.next().ok_or_else(|| crate::usage())? })),
            "--desktop" => asked.push(json!({ "action": "reload" })),
            _ => return Err(crate::usage()),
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
        _ => return Err(crate::usage()),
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
            "--within" => within = rest.next().and_then(|s| s.parse().ok()).map(std::time::Duration::from_secs).ok_or_else(|| crate::usage())?,
            _ => wanted.push(arg.clone()),
        }
    }
    let agent = agent().ok();
    println!("{}", stuck::report(agent.as_deref(), &wanted, stalled, within));
    Ok(())
}
