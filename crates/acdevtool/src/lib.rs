#[cfg(windows)]
mod fit;
mod relay;
#[cfg(unix)]
mod view;

const USAGE: &str = "usage: acdev tool relay SOCKET                                   (join stdin and stdout to the Unix socket SOCKET)
       acdev tool view --qmp QMP_SOCKET [--title TITLE]          (show a QEMU guest started with -display dbus,p2p=yes)
       acdev tool view --qmp QMP_SOCKET --outputs N              (no window: switch the guest's displays 1 to N-1 on, then exit)
       acdev tool fit PID WIDTHxHEIGHT                           (Windows: resize the window of PID once, so QEMU's GTK window reports its size)";

pub fn run(args: &[String]) -> u8 {
    if matches!(args, [flag] if flag == "--help" || flag == "-h") {
        println!("{USAGE}");
        return 0;
    }
    match args.split_first() {
        Some((command, rest)) if command == "relay" => relay::main(rest),
        #[cfg(unix)]
        Some((command, rest)) if command == "view" => view::main(rest),
        #[cfg(not(unix))]
        Some((command, _)) if command == "view" => {
            eprintln!("acdevtool view: not on this platform yet");
            2
        }
        #[cfg(windows)]
        Some((command, rest)) if command == "fit" => fit::main(rest),
        _ => {
            eprintln!("{USAGE}");
            2
        }
    }
}
