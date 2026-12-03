fn main() {
    println!("cargo:rustc-env=BUILD_TARGET={}", std::env::var("TARGET").unwrap_or_default());
    println!("cargo:rerun-if-env-changed=DEP_ACDE_NAPI_DEF");
    if let Ok(def) = std::env::var("DEP_ACDE_NAPI_DEF") {
        println!("cargo:rustc-link-arg-bins=/DEF:{def}");
    }
}
