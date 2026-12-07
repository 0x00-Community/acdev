use std::fs;

fn level(name: &str) -> String {
    let path = format!("../../vendor/libacde-next/acde-api/{name}");
    println!("cargo:rerun-if-changed={path}");
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e} (git submodule update --init vendor/libacde-next)"));
    let level = text.trim();
    assert!(!level.is_empty() && level.bytes().all(|b| b.is_ascii_digit()), "{path}: not a contract level: {level:?}");
    level.to_owned()
}

fn main() {
    println!("cargo:rustc-env=BUILD_TARGET={}", std::env::var("TARGET").unwrap_or_default());
    println!("cargo:rustc-env=CONTRACT_LEVEL={}", level("api-level"));
    println!("cargo:rustc-env=MIN_CONTRACT_LEVEL={}", level("min-api-level"));
}
