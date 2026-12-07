use std::ffi::OsString;

pub const COMMANDS: [&str; 3] = ["daemon", "agent", "tool"];

pub fn builtin(name: &str, args: &[OsString]) -> Option<u8> {
    if !COMMANDS.contains(&name) {
        return None;
    }
    let Some(args) = args.iter().map(|arg| arg.to_str().map(String::from)).collect::<Option<Vec<_>>>() else {
        eprintln!("acdev {name}: arguments must be valid UTF-8");
        return Some(2);
    };
    Some(match name {
        #[cfg(all(target_os = "linux", feature = "guest-tools"))]
        "daemon" => acdevd::run(&args),
        #[cfg(all(target_os = "linux", feature = "guest-tools"))]
        "agent" => acdev_agent::run(&args),
        #[cfg(feature = "host-tools")]
        "tool" => acdevtool::run(&args),
        _ => {
            eprintln!("acdev {name}: unavailable in this build");
            2
        }
    })
}
