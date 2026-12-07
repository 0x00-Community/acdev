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

#[test]
fn all_script_entries_preserve_errors_arguments_and_explicit_exit_codes() {
    let work = tempfile::tempdir().unwrap();
    let cases = [
        ("-script.mjs", "acde_sys.stdout(acde_sys.argv[0])", 0, "two words"),
        ("throw.mjs", "throw new Error('sync-error')", 1, ""),
        ("reject.mjs", "await Promise.reject(new Error('async-error'))", 1, ""),
        ("invalid.mjs", "const value = ;", 1, ""),
        ("import.mjs", "import './absent.mjs'", 1, ""),
        ("detached.mjs", "Promise.reject(new Error('detached-error'))", 1, ""),
        ("callback.mjs", "acde_host.setTimer(10, () => { throw new Error('callback-error') }, true)", 1, ""),
        ("caught.mjs", "try { await Promise.reject('caught') } catch {}\nacde_sys.stdout('ok')", 0, "ok"),
        ("exit.mjs", "acde_sys.exit(42)", 42, ""),
    ];
    for (name, text, _, _) in cases {
        std::fs::write(work.path().join(name), text).unwrap();
    }
    for (binary, prefix) in [(env!("CARGO_BIN_EXE_acde"), &[][..]), (env!("CARGO_BIN_EXE_acdev"), &[][..]), (env!("CARGO_BIN_EXE_acdev"), &["runtime"][..])] {
        let run = |args: &[&str]| {
            std::process::Command::new(binary)
                .current_dir(work.path())
                .env("ACDE_HEADLESS", "1")
                .env("XDG_CACHE_HOME", work.path().join("cache"))
                .args(prefix)
                .arg("run")
                .args(args)
                .output()
                .unwrap()
        };
        let help = run(&["--help"]);
        assert!(help.status.success());
        assert!(String::from_utf8_lossy(&help.stdout).contains("run <file>"));
        for (name, _, code, stdout) in cases {
            let output = run(&["--", name, "two words"]);
            assert_eq!(output.status.code(), Some(code), "{binary} {prefix:?} {name}: {output:?}");
            assert_eq!(output.stdout, stdout.as_bytes(), "{binary} {prefix:?} {name}");
        }
        assert_eq!(run(&["missing.mjs"]).status.code(), Some(1));
    }
}

#[test]
fn runtime_help_lists_implemented_commands_and_refuses_stale_entries_before_launch() {
    let acde = env!("CARGO_BIN_EXE_acde");
    let run = |args: &[&str]| std::process::Command::new(acde).args(args).output().unwrap();
    let help = run(&["--help"]);
    assert!(help.status.success());
    let text = String::from_utf8_lossy(&help.stdout);
    for command in ["app", "desktop", "lock"] {
        assert!(text.contains(command));
        let subhelp = run(&[command, "--help"]);
        assert_eq!(subhelp.stdout, help.stdout);
        assert!(subhelp.stderr.is_empty());
    }
    for stale in ["desktops", "sessions", "applications", "open"] {
        assert!(!text.contains(&format!("acde {stale}")));
        let refused = run(&[stale]);
        assert_eq!(refused.status.code(), Some(2));
        assert!(String::from_utf8_lossy(&refused.stderr).contains("unrecognized subcommand"));
    }
}

#[test]
fn arm_vm_fetch_uses_the_architecture_specific_iso_pointer() {
    let work = tempfile::tempdir().unwrap();
    let dist = work.path().join("distribution");
    let vm = work.path().join("vm");
    let images = vm.join("images");
    std::fs::create_dir(&dist).unwrap();
    std::fs::create_dir_all(&images).unwrap();
    let release = "dopameos-20261207T010203Z-aarch64";
    std::fs::write(dist.join("latest"), "dopameos-20261207T010203Z-x86_64.iso\n").unwrap();
    std::fs::write(dist.join("latest-aarch64"), format!("{release}.iso\n")).unwrap();
    let installed = format!("{release}.from-iso.qcow2");
    std::fs::write(images.join(&installed), "cached installed image").unwrap();
    for mode in [&["--from-iso"][..], &[][..]] {
        let output = std::process::Command::new(env!("CARGO_BIN_EXE_acdev"))
            .env("ACDEV_VM_ARCH", "aarch64")
            .env("ACDEV_VM_DIR", &vm)
            .env("ACDEV_VM_DIST", url::Url::from_directory_path(&dist).unwrap().as_str())
            .args(["vm", "fetch"])
            .args(mode)
            .output()
            .unwrap();
        assert!(output.status.success(), "{mode:?}: {output:?}");
        assert_eq!(std::fs::read_to_string(images.join("latest-aarch64")).unwrap(), format!("{installed}\n"));
    }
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
