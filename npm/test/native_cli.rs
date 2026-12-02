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
