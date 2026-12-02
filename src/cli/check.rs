use std::env;
use std::path::{Path, PathBuf};

pub(crate) const VALIDATOR: &str = include_str!(concat!(env!("OUT_DIR"), "/check.mjs"));

pub(crate) fn run(args: &[String], platform: acde::Shared) -> i32 {
    let root = env::var_os("ACDEV_CLI_ROOT")
        .map(PathBuf::from)
        .or_else(|| {
            let exe = env::current_exe().ok()?;
            let installed = exe.parent().and_then(Path::parent)?.join("lib/acdev");
            installed.is_dir().then_some(installed)
        })
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("npm"));
    let root = root.to_string_lossy().into_owned();
    let argv: Vec<_> = std::iter::once(root).chain(args.iter().cloned()).collect();
    let script = format!("{VALIDATOR}\nconst sys = globalThis.acde_sys; sys.exit(runCheck(sys.argv.slice(1), sys.argv[0]));");
    crate::pm::run_script("check", &script, &argv, platform)
}
