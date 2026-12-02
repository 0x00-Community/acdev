use std::io::{self, Read};

fn check(args: &[String], platform: acde::Shared) -> io::Result<i32> {
    let assets = crate::assets::Assets::load()?;
    let root = assets.root.to_string_lossy().into_owned();
    let argv: Vec<_> = std::iter::once(root).chain(args.iter().cloned()).collect();
    let mut script = String::new();
    let data = include_bytes!("../../scripts/cli/check.mjs.gz");
    flate2::read::GzDecoder::new(&data[..]).read_to_string(&mut script)?;
    script.push_str("\nconst sys = globalThis.acde_sys; sys.exit(runCheck(sys.argv.slice(1), sys.argv[0]));");
    Ok(crate::pm::run_script("check", &script, &argv, platform))
}

pub(crate) fn run(args: &[String], platform: acde::Shared) -> i32 {
    check(args, platform).unwrap_or_else(|error| {
        eprintln!("acdev check: {error}");
        1
    })
}
