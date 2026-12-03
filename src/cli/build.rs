pub(crate) fn run(args: &[String], platform: acde::Shared) -> i32 {
    let exe = match std::env::current_exe() {
        Ok(path) => path,
        Err(error) => {
            eprintln!("acdev build: {error}");
            return 1;
        }
    };
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        os => os,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        arch => arch,
    };
    let args: Vec<_> =
        [acde::API_LEVEL.to_string(), exe.to_string_lossy().into_owned(), format!("{os}-{arch}")].into_iter().chain(args.iter().cloned()).collect();
    let script = concat!(
        "const esbuildLock = JSON.stringify(",
        include_str!("../../scripts/release/esbuild/acde.lock"),
        ");\n",
        include_str!("../../scripts/cli/build.mjs")
    );
    crate::pm::run_script("build", script, &args, platform)
}
