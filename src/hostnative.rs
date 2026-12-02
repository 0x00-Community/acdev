use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::Arc;

use acde::binding::{Args, Error, ErrorKind, Later, Value, Values};
use acde_hostwin::{Grant, InjectEvent, Injected, Shell};
use serde_json::Value as Json;

thread_local! {
    static SHELL: RefCell<Option<Shell>> = const { RefCell::new(None) };
}

pub fn exports() -> Values {
    vec![("Shell", Value::Natives(SHELL_NATIVES, vec![("hosted", true.into())]))]
}

acde::natives! { SHELL_NATIVES:
    "broker" => fn broker(args) {
        let shell = Shell::open().ok_or_else(|| error("Shell.broker: no host windows"))?;
        if let Some(icon) = args.json(0).as_ref().and_then(|o| o.get("icon")).and_then(Json::as_str) {
            show_icon(&shell, icon);
        }
        SHELL.with(|s| *s.borrow_mut() = Some(shell));
        Ok(Value::Natives(BROKER, vec![("socketName", "".into()), ("hosted", true.into())]))
    }
}

#[cfg(not(windows))]
fn show_icon(shell: &Shell, path: &str) {
    if let Err(e) = shell.set_icon(std::path::Path::new(path)) {
        log::warn!("Shell.broker: icon {path}: {e}");
    }
}

#[cfg(windows)]
fn show_icon(_: &Shell, path: &str) {
    log::debug!("Shell.broker: icon {path}: the Windows host window shows no session icon yet");
}

fn error(message: impl Into<String>) -> Error {
    Error::new(ErrorKind::Error, message)
}

fn type_error(message: impl Into<String>) -> Error {
    Error::new(ErrorKind::Type, message)
}

fn with<R>(f: impl FnOnce(&Shell) -> R) -> Result<R, Error> {
    SHELL.with(|s| s.borrow().as_ref().map(f)).ok_or_else(|| error("Shell: not open"))
}

fn undefined<T>(_: T) -> Value {
    Value::Undefined
}

fn done(result: Result<(), String>) -> Result<Value, Error> {
    result.map(Value::from).map_err(error)
}

fn window(args: &mut dyn Args, i: usize) -> u32 {
    args.f64(i) as u32
}

fn truthy(value: Option<&Json>) -> bool {
    match value {
        None | Some(Json::Null) => false,
        Some(Json::Bool(b)) => *b,
        Some(Json::Number(n)) => n.as_f64().is_some_and(|n| n != 0.0),
        Some(Json::String(s)) => !s.is_empty(),
        Some(Json::Array(_) | Json::Object(_)) => true,
    }
}

fn numbers<const N: usize>(value: Option<&Json>) -> Option<[f64; N]> {
    let list: Option<Vec<f64>> = value?.as_array()?.iter().map(Json::as_f64).collect();
    list?.try_into().ok()
}

fn grant_of(options: Option<&Json>) -> Grant {
    let mut wanted = Grant::default();
    let Some(options) = options.and_then(Json::as_object) else { return wanted };
    let number = |name: &str| options.get(name).and_then(Json::as_f64).filter(|n| n.is_finite());
    wanted.desktop = truthy(options.get("desktop"));
    wanted.background = truthy(options.get("background"));
    wanted.hidden = truthy(options.get("hidden"));
    wanted.window = number("window").map(|n| n as u32);
    wanted.mode = options.get("mode").and_then(Json::as_str).and_then(|m| m.parse().ok());
    wanted.rect = numbers(options.get("rect"));
    wanted.size = numbers(options.get("size"));
    wanted.parent = number("parent").filter(|n| *n >= 0.0).map(|n| n as u32);
    wanted.modal = truthy(options.get("modal"));
    wanted.host = truthy(options.get("host"));
    wanted
}

fn animation(options: Option<&Json>) -> acde_hostwin::Animate {
    let options = options.and_then(Json::as_object);
    let number = |name: &str| options.and_then(|o| o.get(name)).and_then(Json::as_f64);
    acde_hostwin::Animate {
        opacity: number("opacity"),
        scale: number("scale"),
        dx: number("dx"),
        dy: number("dy"),
        duration_ms: number("duration").unwrap_or(0.0),
        delay_ms: number("delay").unwrap_or(0.0),
        easing: options.and_then(|o| o.get("easing")).and_then(Json::as_str).and_then(|e| e.parse().ok()),
    }
}

fn launch_options(options: Option<&Json>) -> (Option<String>, Vec<(String, String)>) {
    let options = options.and_then(Json::as_object);
    let cwd = options.and_then(|o| o.get("cwd")).and_then(Json::as_str).map(str::to_owned);
    let env = options.and_then(|o| o.get("env")).and_then(Json::as_object);
    let env = env.map(|env| env.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))).collect()).unwrap_or_default();
    (cwd, env)
}

fn injected(value: Option<&Json>) -> Result<Injected, String> {
    let options = value.and_then(Json::as_object).ok_or("inject: not an object")?;
    let text = |name: &str| options.get(name).and_then(Json::as_str).map(str::to_owned);
    let number = |name: &str| options.get(name).and_then(Json::as_f64).filter(|n| n.is_finite());
    let (x, y, dx, dy) = (number("x"), number("y"), number("dx"), number("dy"));
    let (button, code) = (number("button").map(|b| b as u32), number("code").map(|c| c as u32));
    Injected::try_from(InjectEvent { kind: text("type").unwrap_or_default(), x, y, button, dx, dy, source: text("source"), code })
}

fn shortcut_call(args: &mut dyn Args, on: bool) -> Result<Value, Error> {
    let (combo, kind, owner) = (args.string(0), args.string(1), window(args, 2));
    done(with(|shell| shell.shortcut(&combo, &kind, owner, on))?)
}

fn later(thread: &'static str, work: impl FnOnce() -> Result<Value, Error> + Send + 'static) -> Result<Value, Error> {
    with(|_| ())?;
    Ok(Value::Later(Later::new(thread, work)))
}

fn opened_shell() -> Result<Shell, String> {
    Shell::open().ok_or_else(|| "Shell: not open".to_owned())
}

fn window_value(w: acde_hostwin::WindowInfo, pid: f64) -> Value {
    let parent = w.parent.map_or(Value::Null, Value::from);
    let [x, y, width, height] = w.rect;
    Value::Object(vec![
        ("id", w.id.into()),
        ("window", w.id.into()),
        ("canvas", 0.into()),
        ("mode", w.mode.as_str().into()),
        ("state", w.state.as_str().into()),
        ("x", x.into()),
        ("y", y.into()),
        ("width", width.into()),
        ("height", height.into()),
        ("z", (w.z as f64).into()),
        ("focus", w.focus.into()),
        ("hidden", w.hidden.into()),
        ("pid", pid.into()),
        ("parent", parent),
        ("modal", w.modal.into()),
        ("minimize", w.minimize.into()),
    ])
}

fn path_or_none(args: &mut dyn Args, i: usize) -> Option<PathBuf> {
    args.given(i).then(|| PathBuf::from(args.string(i)))
}

#[cfg(any(windows, target_os = "macos"))]
fn opened(done: Result<(), acde_hostwin::OpenError>) -> Result<Value, Error> {
    match done {
        Ok(()) => Ok(Value::Undefined),
        Err(acde_hostwin::OpenError::Refused(message)) => Err(Error::failure(message, Some(403), "refused")),
        Err(acde_hostwin::OpenError::Failed(message)) => Err(Error::failure(message, Some(500), "failed")),
    }
}

acde::natives! { BROKER:
    "pump" => fn pump(args) {
        let events = with(Shell::pump)?;
        Ok(Value::Array(events.into_iter().map(acde::event_value).collect()))
    }
    "onEvents" => fn on_events(args) {
        let callback = args.callback(0).ok_or_else(|| type_error("onEvents: not a function"))?;
        let waker: acde_hostwin::Waker = Arc::new(move || _ = callback.call(Vec::new()));
        with(|shell| shell.set_waker(Some(waker))).map(undefined)
    }
    "grant" => fn grant(args) {
        let wanted = grant_of(args.json(0).as_ref());
        let (window, token) = with(|shell| shell.grant(wanted))?;
        Ok(Value::Object(vec![("window", window.into()), ("token", Value::String(token.to_string()))]))
    }
    "place" => fn place(args) {
        let window = window(args, 0);
        let rect = [1, 2, 3, 4].map(|i| args.f64(i));
        with(|shell| shell.place(window, rect)).map(undefined)
    }
    "release" => fn release(args) {
        let window = window(args, 0);
        with(|shell| shell.release(window)).map(undefined)
    }
    "focus" => fn focus(args) {
        let window = window(args, 0);
        with(|shell| shell.focus(window)).map(undefined)
    }
    "hide" => fn hide(args) {
        let (window, hidden) = (window(args, 0), args.bool(1));
        with(|shell| shell.hide(window, hidden)).map(undefined)
    }
    "setState" => fn set_state(args) {
        let window = window(args, 0);
        let state = args.string(1).parse::<acde_hostwin::WindowState>().map_err(|e| type_error(format!("setState: {e}")))?;
        with(|shell| shell.set_state(window, state)).map(undefined)
    }
    "close" => fn close(args) {
        let window = window(args, 0);
        with(|shell| shell.close(window)).map(undefined)
    }
    "launch" => fn launch(args) {
        let argv = args.strings(0).unwrap_or_default();
        let (cwd, env) = launch_options(args.json(1).as_ref());
        with(|shell| shell.launch(&argv, cwd.as_deref(), &env))?.map(Value::from).map_err(error)
    }
    "screenshot" => fn screenshot(args) {
        let path = PathBuf::from(args.string(0));
        later("acde-screenshot", move || match opened_shell().and_then(|shell| shell.screenshot(path)) {
            Ok((width, height)) => Ok(Value::Object(vec![("width", width.into()), ("height", height.into())])),
            Err(e) => Err(Error::failure(format!("screenshot: {e}"), None, "screenshot")),
        })
    }
    "stats" => fn stats(args) {
        let stats = with(Shell::stats)?;
        Ok(Value::Object(stats.into_iter().map(|(name, value)| (name, value.into())).collect()))
    }
    "windows" => fn windows(args) {
        let pid = f64::from(std::process::id());
        let list = with(Shell::windows)?;
        Ok(Value::Array(list.into_iter().map(|w| window_value(w, pid)).collect()))
    }
    "outputs" => fn outputs(args) { Ok(Value::Array(vec![Value::String(acde_hostwin::HOST_OUTPUT.to_owned())])) }
    "animate" => fn animate(args) {
        let (window, spec) = (window(args, 0), animation(args.json(1).as_ref()));
        with(|shell| shell.animate(window, spec)).map(undefined)
    }
    "shortcut" => fn shortcut(args) { shortcut_call(args, true) }
    "unshortcut" => fn unshortcut(args) { shortcut_call(args, false) }
    "setMenus" => fn set_menus(args) {
        let (window, menus) = (window(args, 0), args.string(1));
        done(with(|shell| shell.set_menus(window, &menus))?)
    }
    "menus" => fn menus(args) {
        let window = window(args, 0);
        Ok(with(|shell| shell.menus(window))?.map_or(Value::Null, Value::from))
    }
    "inject" => fn inject(args) {
        let event = injected(args.json(0).as_ref()).map_err(error)?;
        with(|shell| shell.inject(event)).map(undefined)
    }
    "injectSequence" => fn inject_sequence(args) {
        let events = crate::hostinput::sequence(&args.json(0).unwrap_or(Json::Null)).map_err(type_error)?;
        later("acde-input", move || {
            crate::hostinput::play(events).map(Value::from).map_err(|e| Error::failure(format!("injectSequence: {e}"), None, "injectSequence"))
        })
    }
    "commitText" => fn commit_text(args) {
        let text = args.string(0);
        with(|shell| shell.inject_commit(text)).map(undefined)
    }
    "drop" => fn drop_files(args) {
        let window = window(args, 0);
        let paths = args.strings(1).filter(|paths| !paths.is_empty()).ok_or_else(|| type_error("drop: the files are a non-empty list of paths"))?;
        let (x, y) = (Some(args.f64(2)).filter(|n| n.is_finite()), Some(args.f64(3)).filter(|n| n.is_finite()));
        let paths = paths.into_iter().map(PathBuf::from).collect();
        done(with(|shell| shell.drop_files(window, x.zip(y).map(|(x, y)| [x, y]), paths))?)
    }
    "quit" => fn quit(args) { with(Shell::quit).map(undefined) }
    "capture" => fn capture(args) {
        let window = window(args, 0);
        later("acde-capture", move || {
            use base64::Engine;
            match opened_shell().and_then(|shell| shell.capture(window)) {
                Ok(shot) => {
                    let png = base64::engine::general_purpose::STANDARD.encode(&shot.png);
                    Ok(Value::Object(vec![("width", shot.width.into()), ("height", shot.height.into()), ("png", png.into())]))
                }
                Err(e) => Err(Error::failure(format!("capture: {e}"), None, "capture")),
            }
        })
    }
    "devRespond" => fn dev_respond(args) {
        let id = args.f64(0);
        if !id.is_finite() || id.fract() != 0.0 {
            return Err(type_error("devRespond: the id is an integer"));
        }
        let (ok, payload) = (args.bool(1), args.string(2));
        let result = if ok { Ok(payload.as_str()) } else { Err(payload.as_str()) };
        done(with(|_| acde_hostwin::dev_respond(id as i64, result))?)
    }
    "devUpdate" => fn dev_update(args) {
        let id = args.f64(0);
        if !id.is_finite() || id.fract() != 0.0 {
            return Err(type_error("devUpdate: the id is an integer"));
        }
        let message = args.string(1);
        with(|_| acde_hostwin::dev_update(id as i64, &message))?.map(Value::from).map_err(error)
    }
    "devEvent" => fn dev_event(args) {
        let message = args.string(0);
        with(|_| acde_hostwin::dev_event(&message))?.map(|reached| Value::from(reached as f64)).map_err(error)
    }
    "answerFolder" => fn answer_folder(args) {
        let path = path_or_none(args, 0);
        with(|_| acde_hostwin::answer_folder(path)).map(undefined)
    }
    "answerOpen" => fn answer_open(args) {
        let paths = match args.given(0) {
            false => None,
            true => match args.strings(0) {
                Some(paths) if !paths.is_empty() => Some(paths.into_iter().map(PathBuf::from).collect()),
                _ => return Err(type_error("answerOpen: the answer is a non-empty list of paths, or null")),
            },
        };
        with(|_| acde_hostwin::answer_open(paths)).map(undefined)
    }
    "answerMessage" => fn answer_message(args) {
        let answer = match args.given(0) {
            false => None,
            true => {
                let button = args.f64(0);
                if !button.is_finite() || button < 0.0 || button.fract() != 0.0 {
                    return Err(type_error("answerMessage: the answer is a button's index, or null to cancel"));
                }
                Some(acde_hostwin::MessageBoxAnswer { response: button as usize, checkbox_checked: args.bool(1) })
            }
        };
        with(|_| acde_hostwin::answer_message(answer)).map(undefined)
    }
    "answerSave" => fn answer_save(args) {
        let path = path_or_none(args, 0);
        with(|_| acde_hostwin::answer_save(path)).map(undefined)
    }
    "readClipboard" => fn read_clipboard(args) { with(|_| acde_hostwin::clipboard_text()).map(Value::from) }
    "writeClipboard" => fn write_clipboard(args) {
        let text = args.string(0);
        with(|_| acde_hostwin::set_clipboard_text(text)).map(undefined)
    }
    "resizeScreen" => fn resize_screen(args) {
        let (width, height) = (args.f64(0), args.f64(1));
        done(with(|shell| shell.resize_screen(width, height))?)
    }
    "approve" => fn approve(args) {
        let (title, message) = (args.string(0), args.string(1));
        later("acde-approve", move || match acde_hostwin::approve(&title, &message) {
            Ok(answer) => Ok(answer.map_or(Value::Null, Value::from)),
            Err(e) => Err(Error::failure(e, None, "approve")),
        })
    }
    "dismissApproval" => fn dismiss_approval(args) { with(|_| acde_hostwin::dismiss_approval()).map(undefined) }
    #[cfg(any(windows, target_os = "macos"))]
    "openDefault" => fn open_default(args) {
        let target = args.string(0);
        later("acde-open", move || opened(acde_hostwin::open_default(&target)))
    }
    #[cfg(windows)]
    "fileHandlers" => fn file_handlers(args) {
        let extension = args.string(0);
        Ok(Value::Later(Later::new("acde-handlers", move || {
            let list = acde_hostwin::file_handlers(&extension).map_err(|message| Error::failure(message, Some(500), "failed"))?;
            let handler = |h: acde_hostwin::FileHandler| {
                Value::Object(vec![("id", h.name.into()), ("label", h.label.into()), ("icon", h.icon.into()), ("default", h.default.into())])
            };
            Ok(Value::Array(list.into_iter().map(handler).collect()))
        })))
    }
    #[cfg(windows)]
    "openWith" => fn open_with(args) {
        let (handler, path) = (args.string(0), args.string(1));
        later("acde-open", move || opened(acde_hostwin::open_with(&handler, &path)))
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    "notify" => fn notify(args) {
        let (title, body, subtitle) = (args.string(0), args.string(1), args.string(2));
        done(with(|_| acde_hostwin::notify(&title, &body, &subtitle))?)
    }
}
