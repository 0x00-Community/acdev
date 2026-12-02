pub(crate) fn run(args: &[String], platform: acde::Shared) -> i32 {
    let args: Vec<_> = std::iter::once(acde::API_LEVEL.to_string()).chain(args.iter().cloned()).collect();
    crate::pm::run_script("build", include_str!("../../scripts/cli/build.mjs"), &args, platform)
}
