#[test]
fn native_cli() {
    if std::env::var_os("ACDEV_TEST_NATIVE_CLI").is_none() {
        return;
    }
    let status = std::process::Command::new("sh")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .arg("npm/test/run.sh")
        .env("ACDE", env!("CARGO_BIN_EXE_acde"))
        .status()
        .expect("start the native CLI test suite");
    assert!(status.success(), "native CLI tests exited with {status}");
}

#[test]
fn cli_help_and_runtime_forwarding_keep_their_exit_codes() {
    let acde = env!("CARGO_BIN_EXE_acde");
    let run = |args: &[&str]| std::process::Command::new(acde).args(args).output().unwrap();
    let help = run(&["cli", "--help"]);
    assert!(help.status.success());
    assert_eq!(run(&["cli", "help", "--help"]).stdout, help.stdout);

    let version = run(&["-V"]);
    assert!(version.status.success());
    assert_eq!(run(&["cli", "runtime", "-V", "ignored"]).stdout, version.stdout);

    let doctor = run(&["doctor", "--help", "extra"]);
    assert_eq!(doctor.status.code(), Some(2));
    assert!(doctor.stdout.is_empty());
    assert_eq!(doctor.stderr, b"acde doctor: unknown argument --help\nusage: acde doctor [--json]\n");
}

#[cfg(target_os = "linux")]
#[test]
fn sdk_looks_up_paths_with_non_utf8_bytes() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let work = tempfile::tempdir().unwrap();
    let directory = work.path().join(OsStr::from_bytes(b"app-\xff"));
    std::fs::create_dir(&directory).unwrap();
    std::fs::write(directory.join("package.json"), "{}").unwrap();

    let sdk = std::process::Command::new(env!("CARGO_BIN_EXE_acde")).args(["cli", "sdk", "show"]).arg(&directory).output().unwrap();
    assert!(sdk.status.success(), "{}", String::from_utf8_lossy(&sdk.stderr));
    assert!(sdk.stdout.starts_with(b"project: none\n"));
}

#[cfg(unix)]
#[test]
fn broker_reports_non_utf8_arguments_without_panicking() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let argument = OsStr::from_bytes(b"app-\xff");
    let rejected = std::process::Command::new(env!("CARGO_BIN_EXE_acde")).arg("run").arg(argument).output().unwrap();
    assert_eq!(rejected.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&rejected.stderr).contains("argument is not valid UTF-8"));
}
