use std::io;
use std::thread;

use crate::devd::{PORT, copy, port};
use crate::vsock;

pub fn main(args: &[String]) -> Result<(), String> {
    let (cid, port) = match args {
        [cid] => (cid, PORT),
        [cid, value] => (cid, port(Some(value))?),
        _ => return Err(crate::usage()),
    };
    let cid: u32 = cid.parse().map_err(|_| format!("acdev-vm connect: {cid} is not a context id"))?;
    let stream = vsock::connect_to(cid, port).map_err(|e| format!("acdev-vm connect: vsock {cid}:{port}: {e}"))?;
    let back = stream.try_clone().map_err(|e| e.to_string())?;
    let up = thread::spawn(move || {
        copy(io::stdin(), &stream);
        let _ = stream.shutdown(std::net::Shutdown::Write);
    });
    copy(back, io::stdout());
    drop(up);
    Ok(())
}
