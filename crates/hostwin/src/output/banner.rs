use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard};

pub(crate) const LINES: usize = 2;
const LINE_MAX: usize = 400;

static FAILED: Mutex<BTreeMap<Option<String>, String>> = Mutex::new(BTreeMap::new());

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Failure {
    pub app: Option<String>,
    pub title: String,
    pub lines: Vec<String>,
}

fn failed() -> MutexGuard<'static, BTreeMap<Option<String>, String>> {
    FAILED.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn set(app: Option<String>, error: Option<String>) -> bool {
    let mut failed = failed();
    match error {
        Some(error) => failed.insert(app, error.clone()).is_none_or(|before| before != error),
        None => failed.remove(&app).is_some(),
    }
}

pub(crate) fn covers(app: Option<&str>) -> bool {
    let failed = failed();
    app.is_some_and(|app| failed.contains_key(&Some(app.to_owned())))
}

pub(crate) fn failures() -> Vec<Failure> {
    failed().iter().map(|(app, error)| Failure { app: app.clone(), title: title(app.as_deref()), lines: lines(error) }).collect()
}

pub(crate) fn title(app: Option<&str>) -> String {
    match app {
        Some(app) => format!("Build failed: {app} still runs its last good build"),
        None => "Build failed: the desktop still runs its last good build".to_owned(),
    }
}

pub(crate) fn lines(error: &str) -> Vec<String> {
    error
        .lines()
        .map(str::trim)
        .filter(|line| line.chars().any(char::is_alphanumeric) && !line.to_lowercase().starts_with("build failed"))
        .take(LINES)
        .map(|line| match line.char_indices().nth(LINE_MAX) {
            Some((at, _)) => line[..at].to_owned(),
            None => line.to_owned(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_banner_skips_the_tools_build_failed_line_and_frames_without_words() {
        let vite = "Build failed with 1 error:\n\n[builtin:vite-transform] Unexpected token\n   ╭─[ src/App.tsx:7:18 ]\n   │\n 7 │   const broken = = 1";
        assert_eq!(lines(vite), ["[builtin:vite-transform] Unexpected token", "╭─[ src/App.tsx:7:18 ]"]);
        assert_eq!(lines("src/main.ts:3:1: error: Expected \";\""), ["src/main.ts:3:1: error: Expected \";\""]);
        assert!(lines("Build failed\n│\n╰──").is_empty());
        assert_eq!(lines(&"x".repeat(1000))[0].len(), LINE_MAX);
    }

    #[test]
    fn a_failure_shows_until_the_next_good_build_of_the_same_app() {
        assert!(set(Some("banner-test".into()), Some("boom".into())));
        assert!(!set(Some("banner-test".into()), Some("boom".into())));
        assert!(covers(Some("banner-test")));
        assert!(!covers(None));
        assert!(failures().iter().any(|f| f.app.as_deref() == Some("banner-test") && f.lines == ["boom"]));
        assert!(set(Some("banner-test".into()), None));
        assert!(!covers(Some("banner-test")));
        assert!(!set(Some("banner-test".into()), None));
    }
}
