use std::collections::HashMap;
use std::sync::{Arc, Mutex, mpsc};
use std::thread::JoinHandle;

use acde::model::{DoubleClick, Event, Inbox, Mode, Waker, WindowState};
use acde::render::{RenderHandle, SurfaceCommand, WindowFrame};

use crate::app::server;
use crate::output::gpu::guarded;
use crate::output::present::Presenter;
use crate::platform::{self, Cmd};

pub(crate) enum Msg {
    Wake,
    Frame,
    Vsync,
    Resized(u32, u32, f64),
    Scroll(f64, f64, f64, f64),
    Pointer(Option<(f64, f64)>),
    Panel(u32, Option<u32>),
    Title(String),
    Fullscreen(bool),
    Theme(acde::render::FrameTheme),
    Active(bool),
    PageDark(bool),
    Menu(Vec<String>, Option<(usize, acde::render::MenuList)>),
    Chrome(f64, Option<crate::shell::Overlay>),
    Hovered(bool),
    Refresh(Option<f64>),
    Capture(mpsc::SyncSender<Result<Shot, String>>),
    Device(Arc<crate::output::gpu::Gpu>),
    Stop,
}

pub struct Shot {
    pub width: u32,
    pub height: u32,
    pub png: Vec<u8>,
}

#[derive(Clone)]
pub(crate) struct Link(mpsc::Sender<Msg>);

impl Link {
    pub(crate) fn send(&self, msg: Msg) {
        let _ = self.0.send(msg);
    }

    #[cfg(test)]
    pub(crate) fn pair() -> (Self, mpsc::Receiver<Msg>) {
        let (tx, rx) = mpsc::channel();
        (Self(tx), rx)
    }

    pub fn resized(&self, width: u32, height: u32, scale: f64) {
        self.send(Msg::Resized(width, height, scale));
    }

    pub fn capture(&self, wait: std::time::Duration) -> Result<Shot, String> {
        let (reply, got) = mpsc::sync_channel(1);
        self.0.send(Msg::Capture(reply)).map_err(|_| "the window is gone".to_owned())?;
        got.recv_timeout(wait).map_err(|_| "the window did not answer".to_owned())?
    }
}

pub struct Surface {
    window: u32,
    inbox: Arc<Inbox>,
    link: Link,
    panels: Mutex<HashMap<u32, u32>>,
    thread: Option<JoinHandle<()>>,
}

pub(crate) fn set_mode(id: u32, mode: Mode) {
    let Some(server) = server() else { return };
    let current = {
        let mut state = server.state();
        let Some(entry) = state.entries.get_mut(&id) else { return };
        if entry.desktop || mode == Mode::Fullscreen || entry.mode == Mode::Fullscreen {
            return;
        }
        entry.mode = mode;
        entry.state
    };
    if !current.allowed(mode) {
        request_state(id, Some(WindowState::Normal));
    }
}

fn largest(server: &crate::app::Server) -> [f64; 2] {
    let max_texture = server.gpu().adapter.limits().max_texture_dimension_2d;
    server.state().largest(max_texture)
}

pub(crate) fn set_bounds(id: u32, bounds: [f64; 4]) {
    let Some(server) = server() else { return };
    let largest = largest(server);
    let [x, y, w, h] = server.state().sane_bounds(bounds, largest);
    let rect = {
        let state = server.state();
        let Some(entry) = state.entries.get(&id) else { return };
        if entry.host {
            drop(state);
            if w.is_finite() || h.is_finite() {
                let [_, _, now_w, now_h] = server.state().screen_rect();
                server.send(Cmd::HostSize([if w.is_finite() { w } else { now_w }, if h.is_finite() { h } else { now_h }]));
            }
            if x.is_finite() || y.is_finite() {
                server.send(Cmd::HostPosition([if x.is_finite() { x } else { 0.0 }, if y.is_finite() { y } else { 0.0 }]));
            }
            return;
        }
        if entry.desktop || entry.panel || entry.state != WindowState::Normal {
            return log::debug!("window {id}: setBounds applies to a normal window");
        }
        let [rx, ry, rw, rh] = entry.rect;
        let pick = |given: f64, now: f64| if given.is_finite() { given } else { now };
        state.placeable([pick(x, rx), pick(y, ry), pick(w, rw), if h.is_finite() { h + entry.frame } else { rh }])
    };
    server.set_rect(id, rect);
}

pub(crate) fn set_limits(id: u32, limits: [f64; 4]) {
    let Some(server) = server() else { return };
    let limits = crate::shell::State::sane_limits(limits, largest(server));
    let (host, rect) = {
        let mut state = server.state();
        let Some(entry) = state.entries.get_mut(&id) else { return };
        entry.limits = limits;
        (entry.host, entry.rect)
    };
    if host {
        return server.send(Cmd::HostLimits(limits));
    }
    server.set_rect(id, rect);
}

pub(crate) fn center(id: u32) {
    let Some(server) = server() else { return };
    let rect = {
        let state = server.state();
        let Some(entry) = state.entries.get(&id) else { return };
        if entry.host {
            drop(state);
            return server.send(Cmd::HostCenter);
        }
        if entry.desktop || entry.panel || entry.state != WindowState::Normal {
            return;
        }
        let [wx, wy, ww, wh] = state.work_area();
        let [_, _, w, h] = entry.rect;
        [wx + ((ww - w) / 2.0).max(0.0).round(), wy + ((wh - h) / 2.0).max(0.0).round(), w, h]
    };
    server.set_rect(id, rect);
}

pub(crate) fn set_visible(id: u32, visible: bool) {
    let Some(server) = server() else { return };
    let focused = {
        let mut state = server.state();
        let focused = state.focus == Some(id);
        let Some(entry) = state.entries.get_mut(&id) else { return };
        if entry.host {
            drop(state);
            return server.send(Cmd::HostVisible(visible));
        }
        if entry.desktop || entry.panel || entry.hidden == !visible {
            return;
        }
        entry.hidden = !visible;
        focused
    };
    if visible {
        server.activate(id);
    } else if focused {
        server.focus_top();
    }
    server.refill();
    server.relayout();
}

pub(crate) fn set_frame(id: u32, frame: WindowFrame, controls: acde::render::WindowControls) {
    let Some(server) = server() else { return };
    let changed = {
        let mut state = server.state();
        let Some(entry) = state.entries.get_mut(&id) else { return };
        if !entry.window() {
            return log::debug!("window {id}: only an app window has a frame to change");
        }
        if entry.host {
            let stripped = frame == WindowFrame::None;
            if entry.stripped != stripped {
                entry.stripped = stripped;
                if let Some(inbox) = &entry.inbox {
                    inbox.push(entry.host_controls_event());
                }
            }
            drop(state);
            return server.send(Cmd::HostFrame(frame, controls));
        }
        let (top, overlay) = crate::shell::Overlay::of(frame, controls);
        if (top, overlay) == (entry.frame, entry.overlay) {
            return;
        }
        let mut rect = entry.rect;
        let normal = entry.state == WindowState::Normal;
        if normal {
            rect[3] = (rect[3] - entry.frame + top).max(1.0);
        }
        let page_resized = !normal && top != entry.frame;
        (entry.frame, entry.overlay) = (top, overlay);
        entry.link.clone().map(|link| (link, rect, top, overlay, page_resized))
    };
    let Some((link, rect, top, overlay, page_resized)) = changed else { return };
    link.send(Msg::Chrome(top, overlay));
    server.set_rect(id, rect);
    let size = {
        let state = server.state();
        state.entries.get(&id).filter(|_| page_resized).map(|e| (state.content(e), state.screen[2]))
    };
    if let Some(((w, h), scale)) = size {
        link.resized(w, h, scale);
    }
}

pub(crate) fn host_framed(frame: WindowFrame, controls: acde::render::WindowControls, chrome: platform::HostChrome) {
    let Some(server) = server() else { return };
    let link = {
        let mut state = server.state();
        let Some(id) = state.host_entry() else { return };
        let Some(entry) = state.entries.get_mut(&id) else { return };
        let (overlay, bare) = match chrome {
            platform::HostChrome::System => (None, false),
            platform::HostChrome::Own { drawn, edges } => {
                let overlay = crate::shell::Overlay::of(frame, controls).1.map(|o| crate::shell::Overlay { drawn, ..o });
                (overlay, edges)
            }
        };
        entry.overlay = overlay;
        entry.bare = bare;
        let stripped = matches!(chrome, platform::HostChrome::Own { .. }) && overlay.is_none();
        if entry.stripped != stripped {
            entry.stripped = stripped;
            if let Some(inbox) = &entry.inbox {
                inbox.push(entry.host_controls_event());
            }
        }
        entry.link.clone().map(|link| (link, overlay.filter(|o| o.drawn)))
    };
    if let Some((link, drawn)) = link {
        link.send(Msg::Chrome(0.0, drawn));
    }
    server.relayout();
}

pub(crate) fn request_state(id: u32, to: Option<WindowState>) {
    let Some(server) = server() else { return };
    if server.state().entries.get(&id).is_some_and(|e| e.host) {
        return server.send(Cmd::HostState(to));
    }
    let (change, link, focused) = {
        let mut state = server.state();
        let focused = state.focus == Some(id);
        let Some(change) = state.change_state(id, to) else { return };
        let link = state.entries.get(&id).and_then(|e| e.link.clone().filter(|_| e.decorated()));
        (change, link, focused)
    };
    if let Some(rect) = change.rect {
        server.set_rect(id, rect);
    }
    if let Some(link) = link {
        link.send(Msg::Fullscreen(change.state == WindowState::Fullscreen));
    }
    if change.state == WindowState::Minimized {
        if focused {
            server.focus_top();
        }
    } else if change.previous == WindowState::Minimized {
        server.activate(id);
    }
    server.relayout();
    announce(id, change.state, change.previous);
}

pub(crate) fn announce(id: u32, to: WindowState, from: WindowState) {
    let Some(server) = server() else { return };
    let (state, previous) = (Some(to.as_str().to_owned()), Some(from.as_str().to_owned()));
    server.event(id, Event { kind: "state".into(), state: state.clone(), previous: previous.clone(), ..Default::default() });
    server.broker.push(Event { kind: "windowstate".into(), window: Some(id), state, previous, ..Default::default() });
}

impl Surface {
    pub fn claim(token: u64, render: RenderHandle, frame: WindowFrame, app: Option<String>) -> Result<Self, String> {
        let server = server().ok_or("claimSurface: no host window")?;
        let inbox = Arc::new(Inbox::default());
        let (tx, rx) = mpsc::channel();
        let link = Link(tx);
        let (window, size, scale, refresh, focus, bar, host) = {
            let mut state = server.state();
            let id = state.tokens.remove(&token).ok_or("claimSurface: wrong or already used token")?;
            let (scale, refresh, unfocused, theme, focused) = (state.screen[2], state.refresh, state.focus.is_none(), state.theme, state.focus == Some(id));
            let entry = state.entries.get_mut(&id).ok_or("claimSurface: window is gone")?;
            (entry.frame, entry.overlay) =
                if !entry.window() || entry.host { (0.0, None) } else { crate::shell::Overlay::of(frame, acde::render::WindowControls::default()) };
            entry.told_area = None;
            entry.stripped = entry.host && frame == WindowFrame::None;
            entry.inbox = Some(inbox.clone());
            entry.link = Some(link.clone());
            entry.app = app;
            entry.opened = true;
            if entry.window() && !entry.panel {
                inbox.push(entry.bounds_event());
            }
            let focus = !entry.hidden && !entry.background && (!entry.desktop || unfocused);
            let (bar, overlay, host) = (entry.bar(theme, focused), entry.overlay, entry.host);
            (id, state.content(&state.entries[&id]), scale, refresh, focus, (bar, overlay), host)
        };
        if host {
            server.send(Cmd::HostFrame(frame, acde::render::WindowControls::default()));
        }
        let wake = link.clone();
        render.set_waker(Box::new(move || wake.send(Msg::Wake)));
        render.on_cursor(Box::new(move |cursor| server.send(Cmd::Cursor { window, cursor })));
        let gpu = server.gpu();
        let events = inbox.clone();
        let beat = link.0.clone();
        let vsync = crate::output::vsync::follow(move || beat.send(Msg::Vsync).is_ok());
        let thread = std::thread::Builder::new()
            .name(format!("acde-host-{window}"))
            .spawn(move || {
                guarded(|| match Presenter::new(window, gpu, size, scale, refresh, vsync, bar.0, bar.1, render, events.clone()) {
                    Ok(mut presenter) => presenter.run(&rx),
                    Err(e) => log::error!("window {window}: {e}"),
                });
                events.push(Event::named("exit"));
            })
            .map_err(|e| format!("window thread: {e}"))?;
        if focus {
            server.activate(window);
        } else {
            server.relayout();
        }
        Ok(Self { window, inbox, link, panels: Mutex::new(HashMap::new()), thread: Some(thread) })
    }

    pub fn window(&self) -> u32 {
        self.window
    }

    pub fn pump(&self) -> Vec<Event> {
        self.inbox.drain()
    }

    pub fn has_events(&self) -> bool {
        !self.inbox.is_empty()
    }

    pub fn set_waker(&self, waker: Option<Waker>) {
        self.inbox.set_waker(waker);
    }

    pub fn send(&self, command: SurfaceCommand) {
        use SurfaceCommand as C;
        match command {
            C::RequestFrame => self.link.send(Msg::Frame),
            C::SetClipboard(entries) => platform::clipboard_set(entries, Vec::new()),
            C::ClipboardTypes(reply) => reply(platform::clipboard_types()),
            C::ReadClipboard { mime, reply } => reply(platform::clipboard_read(&mime)),
            C::StartDrag(data, _) => self.start_drag(data, Vec::new()),
            C::Mode(mode) => {
                if let Ok(mode) = Mode::try_from(mode) {
                    set_mode(self.window, mode);
                }
            }
            C::State(state) => {
                if let Ok(state) = WindowState::try_from(state) {
                    request_state(self.window, Some(state));
                }
            }
            C::GrabHint(rect, edges) => self.set_grab_hint(rect, edges),
            C::Backdrop(rect, effect) => self.set_backdrop(rect, effect),
            C::Activate => {
                if let Some(server) = server() {
                    server.activate(self.window);
                }
            }
            C::Grab(kind, true) => {
                let name = if kind == 2 { "keyboard" } else { "pointer" };
                self.inbox.push(Event { kind: "grab".into(), key: Some(name.into()), code: Some(1), ..Default::default() });
            }
            C::Grab(_, false) => {}
            C::PointerLock(on) => match server() {
                Some(server) => server.send(Cmd::PointerLock { window: self.window, on }),
                None if on => self.inbox.push(Event { kind: "pointerlock".into(), code: Some(0), title: Some("request".into()), ..Default::default() }),
                None => {}
            },
            C::OpenPanel { id, token, rect, .. } => self.open_panel(id, token, rect),
            C::PlacePanel { id, rect, input } => self.place_panel(id, rect, input),
            C::ClosePanel(id) => self.close_panel(id),
            C::ReservePanel { id, edge, thickness } => self.reserve_panel(id, edge, thickness),
            C::FrameTheme(theme) => {
                if let Some(server) = server() {
                    server.set_theme(theme);
                }
            }
            C::PageDark(dark) => self.set_page_dark(dark),
            C::DoubleClick(action) => {
                if let (Some(server), Ok(action)) = (server(), DoubleClick::try_from(action)) {
                    server.state().double_click = action;
                }
            }
            C::Title(title) => self.set_title(&title),
            C::ImeArea(rect) => self.set_ime_area(rect),
            C::WindowLook(look) => self.set_window_look(look),
            C::TextInput(_) => {}
            C::Material(material) => self.set_material(material),
            C::Bounds(bounds) => set_bounds(self.window, bounds),
            C::SizeLimits(limits) => set_limits(self.window, limits),
            C::Center => center(self.window),
            C::Visible(visible) => set_visible(self.window, visible),
            C::Frame(frame, controls) => set_frame(self.window, frame, controls),
        }
    }

    pub fn start_drag(&self, data: HashMap<String, String>, files: Vec<acde::runtime::Outgoing>) {
        match server() {
            Some(server) => server.send(Cmd::StartDrag { window: self.window, data, files: files.into_iter().map(Arc::new).collect() }),
            None => self.inbox.push(Event { kind: "dragend".into(), button: Some(0), ..Default::default() }),
        }
    }

    pub fn set_clipboard(&self, entries: Vec<acde::render::ClipboardEntry>, files: Vec<acde::runtime::Outgoing>) {
        platform::clipboard_set(entries, files);
    }

    pub fn clipboard_files(&self) -> Vec<std::path::PathBuf> {
        platform::clipboard_files()
    }

    fn set_grab_hint(&self, [x, y, w, h]: [i32; 4], edges: u32) {
        let Some(server) = server() else { return };
        let mut state = server.state();
        let Some(entry) = state.entries.get_mut(&self.window) else { return };
        if w <= 0 || h <= 0 {
            entry.hints.clear();
        } else {
            entry.hints.push(([x, y, w, h].map(f64::from), edges));
        }
    }

    fn set_material(&self, material: acde::render::WindowMaterial) {
        let Some(server) = server() else { return };
        if let Some(entry) = server.state().entries.get_mut(&self.window) {
            entry.material = (material.name != "none").then_some(material);
        }
        if let Some(compositor) = server.compositor() {
            compositor.dirty();
        }
    }

    fn set_window_look(&self, look: Option<acde::render::WindowLook>) {
        let Some(server) = server() else { return };
        {
            let mut state = server.state();
            if !state.entries.get(&self.window).is_some_and(|e| e.desktop) {
                return log::warn!("host window: window {} is not the desktop; only the desktop sets the window look", self.window);
            }
            if state.window_look == look {
                return;
            }
            log::info!("host window: window look {:?}", look.as_ref().map(|l| (l.radius, l.superellipse, l.focused.len(), l.unfocused.len())));
            state.window_look = look;
        }
        if let Some(compositor) = server.compositor() {
            compositor.dirty();
        }
    }

    fn set_backdrop(&self, [x, y, w, h]: [i32; 4], effect: [f64; 5]) {
        let Some(server) = server() else { return };
        let mut state = server.state();
        let scale = state.screen[2];
        let Some(entry) = state.entries.get_mut(&self.window) else { return };
        let top = (entry.frame * scale).round();
        entry.backdrop = (w > 0 && h > 0).then(|| ([f64::from(x), f64::from(y) + top, f64::from(w), f64::from(h)], effect));
        drop(state);
        if let Some(compositor) = server.compositor() {
            compositor.dirty();
        }
    }

    fn panels(&self) -> std::sync::MutexGuard<'_, HashMap<u32, u32>> {
        self.panels.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn open_panel(&self, id: u32, token: u64, rect: [i32; 4]) {
        let Some(server) = server() else { return };
        self.close_panel(id);
        let panel = {
            let mut state = server.state();
            let Some(panel) = state.tokens.remove(&token) else { return };
            let Some(e) = state.entries.get_mut(&panel) else { return };
            e.rect = rect.map(f64::from);
            e.opened = true;
            e.panel = true;
            e.owner = Some(self.window);
            panel
        };
        self.panels().insert(id, panel);
        self.link.send(Msg::Panel(id, Some(panel)));
        server.relayout();
    }

    fn place_panel(&self, id: u32, rect: [i32; 4], input: [i32; 4]) {
        let Some(server) = server() else { return };
        let Some(panel) = self.panels().get(&id).copied() else { return };
        {
            let mut state = server.state();
            let scale = state.screen[2];
            let Some(e) = state.entries.get_mut(&panel) else { return };
            e.pending = Some((rect.map(f64::from), input.map(f64::from)));
            if !crate::shell::State::place_when_drawn(e, scale) {
                return;
            }
        }
        server.relayout();
    }

    fn close_panel(&self, id: u32) {
        let Some(panel) = self.panels().remove(&id) else { return };
        self.link.send(Msg::Panel(id, None));
        if let Some(server) = server() {
            server.state().entries.remove(&panel);
            server.refill();
            server.relayout();
        }
    }

    fn reserve_panel(&self, id: u32, edge: u32, thickness: f64) {
        let Some(server) = server() else { return };
        let Some(panel) = self.panels().get(&id).copied() else { return };
        let reserve = (edge != 0 && thickness > 0.0).then_some((edge, thickness));
        match server.state().entries.get_mut(&panel) {
            Some(e) if e.reserve != reserve => e.reserve = reserve,
            _ => return,
        }
        server.refill();
    }

    pub fn pointer_lock(&self) -> bool {
        platform::pointer_lock()
    }

    pub fn minimizable(&self) -> bool {
        server().is_some_and(|s| s.state().entries.get(&self.window).is_some_and(|e| e.minimizable()))
    }

    pub fn host_controls(&self) -> bool {
        server().is_some_and(|s| s.state().entries.get(&self.window).is_some_and(|e| e.host_controls()))
    }

    pub fn size(&self) -> Option<(u32, u32, f64)> {
        let server = server()?;
        let state = server.state();
        state.entries.get(&self.window).map(|e| {
            let (w, h) = state.content(e);
            (w, h, state.screen[2])
        })
    }

    pub fn content_offset(&self) -> (f64, f64) {
        let frame = server().and_then(|s| s.state().entries.get(&self.window).map(|e| e.frame));
        (0.0, frame.unwrap_or(0.0))
    }

    fn set_page_dark(&self, dark: bool) {
        let Some(server) = server() else { return };
        let framed = match server.state().entries.get_mut(&self.window) {
            Some(e) if e.dark_page != dark => {
                e.dark_page = dark;
                e.decorated()
            }
            _ => false,
        };
        if framed {
            self.link.send(Msg::PageDark(dark));
        }
    }

    fn set_title(&self, title: &str) {
        let Some(server) = server() else { return };
        let (framed, host) = match server.state().entries.get_mut(&self.window) {
            Some(e) => {
                e.title = title.to_owned();
                (e.frame > 0.0, e.host || e.primary)
            }
            None => (false, false),
        };
        if framed {
            self.link.send(Msg::Title(title.to_owned()));
        }
        if self.window == 0 || host {
            server.send(Cmd::Title(title.to_owned()));
        }
    }

    fn set_ime_area(&self, [x, y, w, h]: [f64; 4]) {
        let Some(server) = server() else { return };
        let origin = {
            let state = server.state();
            if state.focus != Some(self.window) {
                return;
            }
            state.entries.get(&self.window).map(|e| [e.rect[0], e.rect[1] + e.frame])
        };
        if let Some([ox, oy]) = origin {
            server.send(Cmd::ImeArea([ox + x, oy + y, w, h]));
        }
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        if let Some(server) = server() {
            server.send(Cmd::PointerLock { window: self.window, on: false });
        }
        self.link.send(Msg::Stop);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        let Some(server) = server() else { return };
        let panels: Vec<u32> = self.panels().drain().map(|(_, w)| w).collect();
        let (gone, focused) = {
            let mut state = server.state();
            state.tokens.retain(|_, w| *w != self.window);
            state.shortcuts.forget(self.window);
            for panel in &panels {
                state.entries.remove(panel);
            }
            let focused = state.focus == Some(self.window);
            if focused {
                state.focus = None;
            }
            (state.forget(self.window), focused)
        };
        if let Some(compositor) = server.compositor() {
            compositor.remove(self.window);
            for panel in panels {
                compositor.remove(panel);
            }
        }
        if focused {
            let parent = gone.as_ref().and_then(|e| e.parent).filter(|p| server.state().entries.get(p).is_some_and(|e| e.opened && !e.hidden));
            match parent {
                Some(parent) => server.activate(parent),
                None => server.focus_top(),
            }
        }
        server.relayout();
        let Some(entry) = gone else { return };
        if !entry.window() || entry.mode == Mode::Pinned {
            return;
        }
        let [x, y, w, h] = entry.restore.normal_rect(entry.state, entry.rect);
        server.broker.push(Event {
            kind: "windowgone".into(),
            window: Some(self.window),
            x: Some(x),
            y: Some(y),
            width: Some(w),
            height: Some(h),
            ..Default::default()
        });
    }
}
