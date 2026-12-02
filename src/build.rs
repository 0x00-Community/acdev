fn main() {
    for source in ["scripts/cli", "npm/src", "vendor/libacde-next/manifest", "vendor/libacde-next/acde-api"] {
        println!("cargo:rerun-if-changed={source}");
    }
    println!("cargo:rerun-if-env-changed=ACDEV_ESBUILD");
    let status = std::process::Command::new("bash")
        .arg("scripts/cli/check-bundle.sh")
        .arg(std::env::var_os("OUT_DIR").unwrap())
        .status()
        .expect("start check validator bundler");
    assert!(status.success(), "could not bundle check validator");
    println!("cargo:rerun-if-env-changed=DEP_ACDE_NAPI_DEF");
    if let Ok(def) = std::env::var("DEP_ACDE_NAPI_DEF") {
        println!("cargo:rustc-link-arg-bins=/DEF:{def}");
    }
}
