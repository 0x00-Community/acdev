use std::io;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::{Machine, devd::Devd, guest};

fn request(machine: &Machine, request: Value) -> io::Result<Value> {
    let (reply, result) = std::sync::mpsc::sync_channel(1);
    let guest = machine.clone();
    std::thread::spawn(move || {
        let _ = reply.send(Devd::connect(&guest).and_then(|client| client.session_request(&request)));
    });
    result.recv_timeout(Duration::from_secs(5)).map_err(io::Error::other)?
}

fn pages(machine: &Machine) -> io::Result<Vec<(String, bool)>> {
    let result = request(machine, json!({"type":"request","id":1,"op":"webs"}))?;
    result["webs"]
        .as_array()
        .ok_or_else(|| io::Error::other("guest session returned no pages"))?
        .iter()
        .map(|page| {
            let name = page["name"].as_str().ok_or_else(|| io::Error::other("guest session returned a page without a name"))?;
            Ok((name.into(), page["stalled"] == true))
        })
        .collect()
}

fn evaluate(machine: &Machine, web: &str, code: &str) -> io::Result<Value> {
    Ok(request(machine, json!({"type":"request","id":1,"op":"eval","web":web,"code":code}))?["value"].clone())
}

fn until<T>(seconds: u64, mut attempt: impl FnMut() -> Option<T>) -> Option<T> {
    let end = Instant::now() + Duration::from_secs(seconds);
    while Instant::now() < end {
        if let Some(result) = attempt() {
            return Some(result);
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    None
}

fn step<T>(name: &'static str, run: impl FnOnce() -> io::Result<T>) -> io::Result<T> {
    let started = Instant::now();
    let status = run();
    match &status {
        Ok(_) => println!("ok   {name} ({:.1} s)", started.elapsed().as_secs_f32()),
        Err(error) => println!("FAIL {name} ({:.1} s): {error}", started.elapsed().as_secs_f32()),
    }
    status
}

fn check(machine: &Machine) -> io::Result<()> {
    step("guest", || machine.wait(60))?;
    let already = step("login page", || {
        until(45, || {
            let pages = pages(machine).ok()?;
            if pages.iter().any(|(name, stalled)| name == "greeter" && !stalled) && evaluate(machine, "greeter", "1").ok()? == 1 {
                return Some(false);
            }
            (!pages.iter().any(|(name, _)| name == "greeter") && pages.iter().any(|(name, stalled)| name == "desktop" && !stalled)).then_some(true)
        })
        .ok_or_else(|| io::Error::other("no answering greeter page within 45 s"))
    })?;
    if already {
        println!("skip login (0.0 s): someone is already logged in");
    } else {
        step("login", || match guest::login(machine, "tester") {
            Err(error) if error.to_string().contains("turned the password down") => {
                std::thread::sleep(Duration::from_secs(3));
                guest::login(machine, "tester")
            }
            result => result,
        })?;
    }
    step("desktop", || {
        until(60, || (evaluate(machine, "desktop", "document.readyState").ok()? == "complete").then_some(()))
            .ok_or_else(|| io::Error::other("the desktop page was not ready within 60 s"))
    })?;
    step("pages", || {
        let mut before = Vec::new();
        let mut stable = Instant::now();
        let end = Instant::now() + Duration::from_secs(20);
        while Instant::now() < end {
            let mut current = pages(machine)?;
            current.sort_unstable();
            if current != before {
                stable = Instant::now();
                before = current;
            }
            if stable.elapsed() >= Duration::from_secs(3) {
                break;
            }
            std::thread::sleep(Duration::from_secs(1));
        }
        if before.is_empty() {
            return Err(io::Error::other("the guest session has no pages"));
        }
        let silent: Vec<_> =
            before.iter().filter(|(name, stalled)| *stalled || evaluate(machine, name, "1").ok() != Some(json!(1))).map(|(name, _)| name.as_str()).collect();
        if silent.is_empty() {
            println!("{} pages answer", before.len());
            Ok(())
        } else {
            Err(io::Error::other(format!("not answering: {}", silent.join(", "))))
        }
    })
}

pub(super) fn run(machine: &Machine) -> io::Result<i32> {
    let start = Instant::now();
    match check(machine) {
        Ok(()) => {
            println!("smoke passed in {:.1} s", start.elapsed().as_secs_f32());
            Ok(0)
        }
        Err(error) => {
            let evidence = machine.dir.join("logs").join("smoke.log");
            let journal = guest::execute(machine, "journalctl -b -n 300 --no-pager", Duration::from_secs(8))
                .map(|result| String::from_utf8_lossy(&result.stdout).into_owned())
                .unwrap_or_default();
            if std::fs::write(&evidence, format!("{error}\n{journal}")).is_ok() {
                eprintln!("acdev vm: evidence {}", evidence.display());
            }
            println!("smoke failed after {:.1} s", start.elapsed().as_secs_f32());
            Ok(1)
        }
    }
}
