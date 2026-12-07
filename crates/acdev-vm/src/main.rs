#[cfg(target_os = "linux")]
mod agent;
#[cfg(target_os = "linux")]
mod connect;
#[cfg(target_os = "linux")]
mod devd;
#[cfg(target_os = "linux")]
mod guest;
mod keep;
mod version;
#[cfg(target_os = "linux")]
mod vsock;

use std::process::ExitCode;

const HOST: &str = "acdev-vm connect CID [PORT]
       acdev-vm --version";

#[cfg(target_os = "linux")]
fn usage() -> String {
    format!("usage: {}\n       {HOST}\n       {}\n       {}", keep::USAGE, devd::USAGE, agent::USAGE)
}

#[cfg(not(target_os = "linux"))]
fn usage() -> String {
    format!("usage: {}\n       {HOST}", keep::USAGE)
}

fn exit(done: Result<(), String>) -> ExitCode {
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::from(2)
        }
    }
}

#[cfg(target_os = "linux")]
fn role(name: &str, args: &[String]) -> Option<ExitCode> {
    match name {
        "keep" => Some(exit(keep::main(args))),
        "devd" => Some(exit(devd::main(args))),
        "agent" => Some(agent::main(args)),
        "connect" => Some(exit(connect::main(args))),
        _ => None,
    }
}

#[cfg(not(target_os = "linux"))]
fn role(name: &str, args: &[String]) -> Option<ExitCode> {
    match name {
        "keep" => Some(exit(keep::main(args))),
        "devd" | "agent" => Some(exit(Err(format!("acdev-vm {name}: a guest role; it runs in the Linux guest build")))),
        "connect" => Some(exit(Err("acdev-vm connect: vsock needs a Linux host".to_owned()))),
        _ => None,
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("--version") if args.len() == 1 => {
            println!("{}", version::line());
            ExitCode::SUCCESS
        }
        Some(name) => role(name, &args[1..]).unwrap_or_else(|| exit(Err(usage()))),
        None => exit(Err(usage())),
    }
}
