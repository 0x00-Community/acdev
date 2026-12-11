use std::ffi::CStr;

use xkbcommon_dl::{xkb_context_flags, xkbcommon_option};

const LIBRARY: &str = "libxkbcommon.so.0";
const X11_LIBRARY: &str = "libxkbcommon-x11.so.0";
const ROOT_VAR: &str = "XKB_CONFIG_ROOT";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Keyboard {
    Ready(Vec<String>),
    NoLibrary(&'static str),
    NoData,
}

impl Keyboard {
    pub fn summary(&self) -> String {
        match self {
            Keyboard::Ready(paths) => format!("libxkbcommon reads keyboard layouts from {}", paths.join(", ")),
            Keyboard::NoLibrary(library) => format!("{library} could not be loaded, and host windows read the keyboard through it"),
            Keyboard::NoData => format!("libxkbcommon found none of its keyboard data directories ({})", root()),
        }
    }

    pub fn fix(&self) -> Option<String> {
        match self {
            Keyboard::Ready(_) => None,
            Keyboard::NoLibrary(library) => Some(format!("install {}, or add the directory that has {library} to LD_LIBRARY_PATH", package(library))),
            Keyboard::NoData => Some(format!("install xkeyboard-config, or set {ROOT_VAR} to its share/X11/xkb directory")),
        }
    }

    pub fn problem(&self) -> Option<String> {
        let fix = self.fix()?;
        Some(format!("no keyboard: {}: {fix}", self.summary()))
    }
}

fn package(library: &str) -> &'static str {
    if library == X11_LIBRARY { "libxkbcommon-x11 (libxkbcommon-x11-0 on Debian and Ubuntu)" } else { "libxkbcommon (libxkbcommon0 on Debian and Ubuntu)" }
}

fn root() -> String {
    match std::env::var_os(ROOT_VAR).filter(|root| !root.is_empty()) {
        Some(root) => format!("{ROOT_VAR}={} is not a readable directory", root.to_string_lossy()),
        None => format!("{ROOT_VAR} is not set, so it looks in its built-in default, usually /usr/share/X11/xkb"),
    }
}

fn x11_session() -> bool {
    let set = |name: &str| std::env::var_os(name).is_some_and(|value| !value.is_empty());
    !set("WAYLAND_DISPLAY") && set("DISPLAY")
}

pub fn probe() -> Keyboard {
    let Some(xkb) = xkbcommon_option() else { return Keyboard::NoLibrary(LIBRARY) };
    if x11_session() && xkbcommon_dl::x11::xkbcommon_x11_option().is_none() {
        return Keyboard::NoLibrary(X11_LIBRARY);
    }
    let context = unsafe { (xkb.xkb_context_new)(xkb_context_flags::XKB_CONTEXT_NO_DEFAULT_INCLUDES) };
    if context.is_null() {
        return Keyboard::NoData;
    }
    let found = unsafe { (xkb.xkb_context_include_path_append_default)(context) } != 0;
    let count = unsafe { (xkb.xkb_context_num_include_paths)(context) };
    let paths = (0..count)
        .filter_map(|index| {
            let path = unsafe { (xkb.xkb_context_include_path_get)(context, index) };
            (!path.is_null()).then(|| unsafe { CStr::from_ptr(path) }.to_string_lossy().into_owned())
        })
        .collect();
    unsafe { (xkb.xkb_context_unref)(context) };
    if found { Keyboard::Ready(paths) } else { Keyboard::NoData }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHILD: &str = "ACDE_KEYBOARD_TEST_CHILD";

    fn in_child(test: &str, env: &[(&str, &str)]) -> String {
        let home = tempfile::tempdir().expect("temporary HOME");
        let mut command = std::process::Command::new(std::env::current_exe().expect("test binary"));
        command.args(["--exact", test, "--nocapture", "--test-threads=1"]).env(CHILD, "1").env("HOME", home.path());
        for name in ["XDG_CONFIG_HOME", "WAYLAND_DISPLAY", "DISPLAY"] {
            command.env_remove(name);
        }
        command.env("XKB_CONFIG_EXTRA_PATH", "/nonexistent/acde-xkb-extra");
        command.envs(env.iter().copied());
        let output = command.output().expect("run the test binary");
        assert!(output.status.success(), "child failed: {}", String::from_utf8_lossy(&output.stderr));
        let stdout = String::from_utf8_lossy(&output.stdout);
        stdout.lines().find_map(|line| line.split_once("keyboard: ")).map(|(_, found)| found.to_owned()).unwrap_or_else(|| panic!("no answer in {stdout}"))
    }

    fn answer(found: &Keyboard) -> String {
        match found {
            Keyboard::Ready(paths) => format!("ready {}", paths.join(":")),
            Keyboard::NoLibrary(library) => format!("no library {library}"),
            Keyboard::NoData => "no data".into(),
        }
    }

    #[test]
    fn probe_answers_in_child() {
        if std::env::var_os(CHILD).is_some() {
            println!("keyboard: {}", answer(&probe()));
        }
    }

    #[test]
    fn missing_layout_data_is_found_before_winit() {
        if std::env::var_os(CHILD).is_some() {
            return;
        }
        let found = in_child("system::keyboard::tests::probe_answers_in_child", &[(ROOT_VAR, "/nonexistent/acde-xkb")]);
        if xkbcommon_option().is_some() {
            assert_eq!(found, "no data");
        } else {
            assert_eq!(found, format!("no library {LIBRARY}"));
        }
    }

    #[test]
    fn a_layout_root_is_listed() {
        if std::env::var_os(CHILD).is_some() || xkbcommon_option().is_none() {
            return;
        }
        let root = tempfile::tempdir().expect("layout root");
        let root = root.path().to_string_lossy().into_owned();
        let found = in_child("system::keyboard::tests::probe_answers_in_child", &[(ROOT_VAR, &root)]);
        assert!(found.strip_prefix("ready ").is_some_and(|paths| paths.split(':').any(|path| path == root)), "{found}");
    }

    #[test]
    fn messages_name_the_variable_and_the_package() {
        assert!(Keyboard::NoData.problem().is_some_and(|text| text.contains("xkeyboard-config") && text.contains(ROOT_VAR)));
        assert!(Keyboard::NoLibrary(LIBRARY).problem().is_some_and(|text| text.contains(LIBRARY) && text.contains("install libxkbcommon (")));
        assert!(Keyboard::NoLibrary(X11_LIBRARY).problem().is_some_and(|text| text.contains("libxkbcommon-x11-0")));
        assert_eq!(Keyboard::Ready(vec!["/usr/share/X11/xkb".into()]).problem(), None);
    }
}
