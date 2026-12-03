use std::collections::{BTreeMap, HashMap};
use std::hash::BuildHasher;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use acde::model::{
    Binding, Change, Clicks, Combo, DoubleClick, Easing, Event, Inbox, Injected, Look, Mode, Restore, Scope, Shortcuts, Transition, Waker, WindowState,
};

use crate::app::server;
use crate::output::compose::Layer;
use crate::output::decor::Decor;
use crate::output::surface::{Link, Shot};
use crate::platform::Cmd;

pub(crate) mod drag_out;
pub(crate) mod file_drag;
pub(crate) mod menu;
pub(crate) mod pointer;
pub(crate) use pointer::Press;

pub(crate) const CAPTURE_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

pub const FIRST_WEB: u32 = 1 << 20;
const DEFAULT_SIZE: [f64; 2] = [800.0, 600.0];
const MAX_SIDE: f64 = 16384.0;

#[derive(Default)]
pub struct Grant {
    pub desktop: bool,
    pub background: bool,
    pub hidden: bool,
    pub window: Option<u32>,
    pub mode: Option<Mode>,
    pub rect: Option<[f64; 4]>,
    pub size: Option<[f64; 2]>,
    pub parent: Option<u32>,
    pub modal: bool,
    pub host: bool,
}

#[derive(Clone, Debug)]
pub struct WindowInfo {
    pub id: u32,
    pub mode: Mode,
    pub state: WindowState,
    pub rect: [f64; 4],
    pub z: u64,
    pub focus: bool,
    pub hidden: bool,
    pub parent: Option<u32>,
    pub modal: bool,
    pub minimize: bool,
}

#[derive(Default)]
pub(crate) struct Entry {
    pub desktop: bool,
    pub background: bool,
    pub panel: bool,
    pub mode: Mode,
    pub rect: [f64; 4],
    pub placed: bool,
    pub state: WindowState,
    pub restore: Restore,
    pub title: String,
    pub hidden: bool,
    pub opened: bool,
    pub z: u64,
    pub inbox: Option<Arc<Inbox>>,
    pub link: Option<Link>,
    pub app: Option<String>,
    pub hints: Vec<([f64; 4], u32)>,
    pub owner: Option<u32>,
    pub parent: Option<u32>,
    pub modal: bool,
    pub host: bool,
    pub primary: bool,
    pub minimize: bool,
    pub dark_page: bool,
    pub input: Option<[f64; 4]>,
    pub reserve: Option<(u32, f64)>,
    pub frame: f64,
    pub backdrop: Option<([f64; 4], [f64; 5])>,
    pub material: Option<acde::render::WindowMaterial>,
    pub pending: Option<([f64; 4], [f64; 4])>,
    pub drawn: (u32, u32),
    pub menus: Vec<menu::Menu>,
    pub menu_open: Option<menu::Open>,
    pub menu_labels: Vec<[f64; 4]>,
    pub menu_place: Option<acde::render::MenuPlace>,
    pub limits: [f64; 4],
    pub overlay: Option<Overlay>,
    pub told_area: Option<Option<[f64; 4]>>,
    pub bare: bool,
    pub stripped: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Overlay {
    pub height: f64,
    pub controls: acde::render::WindowControls,
    pub drawn: bool,
}

impl Overlay {
    pub fn of(frame: acde::render::WindowFrame, controls: acde::render::WindowControls) -> (f64, Option<Overlay>) {
        match frame {
            acde::render::WindowFrame::None => (0.0, None),
            acde::render::WindowFrame::Bar { height } => (f64::from(height), None),
            acde::render::WindowFrame::Overlay { height } => (0.0, Some(Overlay { height: f64::from(height), controls, drawn: true })),
        }
    }

    fn theme(&self, theme: &acde::render::FrameTheme) -> acde::render::FrameTheme {
        match self.drawn {
            true => *theme,
            false => acde::render::FrameTheme { style: Some(acde::render::FrameStyle::Mac), side: Some(acde::render::ButtonSide::Left), ..*theme },
        }
    }
}

impl Entry {
    pub fn bounds_event(&self) -> Event {
        let [x, y, w, h] = self.rect;
        Event { kind: "bounds".into(), x: Some(x), y: Some(y), width: Some(w), height: Some((h - self.frame).max(1.0)), ..Default::default() }
    }

    pub fn within_limits(&self, [x, y, w, h]: [f64; 4]) -> [f64; 4] {
        let [min_w, min_h, max_w, max_h] = self.limits;
        let clamp = |value: f64, min: f64, max: f64| {
            let value = if min > 0.0 { value.max(min) } else { value };
            if max > 0.0 { value.min(max) } else { value }
        };
        [x, y, clamp(w, min_w, max_w), clamp(h - self.frame, min_h, max_h) + self.frame]
    }

    pub fn grab_hints(&self, theme: &acde::render::FrameTheme) -> Vec<([f64; 4], u32)> {
        let top = self.frame;
        let mut hints: Vec<([f64; 4], u32)> = self.hints.iter().map(|&([x, y, w, h], edges)| ([x, y + top, w, h], edges)).collect();
        if top > 0.0 {
            let frame = hints.len();
            hints.extend(theme.grab_hints(self.rect[2], self.rect[3], top));
            if let (Some([lx, _, lw, _]), Some(([x, _, w, _], _))) = (self.menu_labels.last(), hints.get_mut(frame)) {
                let start = x.max(lx + lw);
                *w = (*x + *w - start).max(0.0);
                *x = start;
            }
        } else if self.resized_at_edges() {
            hints.extend(theme.grab_hints(self.rect[2], self.rect[3], 0.0).into_iter().filter(|(_, edges)| *edges != 0));
        }
        hints
    }

    fn resized_at_edges(&self) -> bool {
        self.window() && (!self.host || self.bare) && self.owner.is_none() && self.opened
    }

    pub fn host_controls(&self) -> bool {
        self.host && !self.stripped
    }

    pub fn host_controls_event(&self) -> Event {
        Event { kind: "hostcontrols".into(), code: Some(u32::from(self.host_controls())), ..Default::default() }
    }

    pub fn decorated(&self) -> bool {
        self.frame > 0.0 || self.overlay.is_some()
    }

    fn fullscreen(&self) -> bool {
        self.state == WindowState::Fullscreen || (self.mode == Mode::Fullscreen && !self.host && !self.primary)
    }

    pub fn controls_rect(&self, theme: &acde::render::FrameTheme) -> Option<[f64; 4]> {
        let o = self.overlay.filter(|o| o.drawn && !self.fullscreen())?;
        o.controls.rect(theme, &acde::render::FrameMetrics::current(), self.rect[2], o.height)
    }

    pub fn on_controls(&self, theme: &acde::render::FrameTheme, x: f64, y: f64) -> bool {
        self.controls_rect(theme).is_some_and(|[cx, cy, cw, ch]| x >= cx && y >= cy && x < cx + cw && y < cy + ch)
    }

    pub fn titlebar_area(&self, theme: &acde::render::FrameTheme) -> Option<[f64; 4]> {
        let o = self.overlay.filter(|_| !self.fullscreen())?;
        o.controls.titlebar_area(&o.theme(theme), &acde::render::FrameMetrics::current(), self.rect[2], o.height)
    }

    pub fn button_at(&self, theme: acde::render::FrameTheme, active: bool, x: f64, y: f64) -> Option<acde::render::FrameButton> {
        let bar = self.bar(theme, active);
        match self.overlay {
            Some(o) if self.fullscreen() || !o.drawn => None,
            Some(o) => o.controls.button_at(&bar, &acde::render::FrameMetrics::current(), x, y),
            None if self.frame > 0.0 => bar.button_at(x, y),
            None => None,
        }
    }

    pub fn menu_msg(&self) -> crate::output::surface::Msg {
        let labels = self.menus.iter().map(|m| m.label.clone()).collect();
        let open = self.menu_open.and_then(|o| Some((o.index, menu::list(self.menus.get(o.index)?, o.hover))));
        crate::output::surface::Msg::Menu(labels, open)
    }

    pub fn tell_menu(&self) {
        if let Some(link) = &self.link {
            link.send(self.menu_msg());
        }
    }

    pub fn shown(&self) -> bool {
        self.opened && !self.hidden && self.state.shown()
    }

    pub fn bar(&self, theme: acde::render::FrameTheme, active: bool) -> acde::render::Bar {
        acde::render::Bar {
            title: self.title.clone(),
            width: self.rect[2],
            height: self.overlay.map_or(self.frame, |o| o.height),
            scale: 1.0,
            style: acde::render::FrameStyle::current(),
            fullscreen: self.fullscreen(),
            theme,
            active,
            dark_page: self.dark_page,
            minimize: self.minimizable(),
            menus: self.menus.iter().map(|m| m.label.clone()).collect(),
            open: self.menu_open.map(|o| o.index),
        }
    }

    pub fn minimizable(&self) -> bool {
        self.host || (self.minimize && self.window() && WindowState::Minimized.allowed(self.mode))
    }

    pub fn window(&self) -> bool {
        !self.desktop && !self.panel && !self.background
    }
}

pub(crate) struct Resized {
    pub rescaled: bool,
    pub rects: Vec<(u32, [f64; 4])>,
    pub work: Option<[f64; 4]>,
}

#[derive(Default)]
pub(crate) struct State {
    pub tokens: HashMap<u64, u32>,
    pub entries: BTreeMap<u32, Entry>,
    pub next: u32,
    pub focus: Option<u32>,
    pub z: u64,
    pub shortcuts: Shortcuts,
    pub screen: [f64; 3],
    pub refresh: Option<f64>,
    pub frames: u64,
    pub work: Option<[f64; 4]>,
    pub double_click: DoubleClick,
    pub clicks: Clicks,
    pub theme: acde::render::FrameTheme,
    pub controls: bool,
    pub standalone: bool,
    pub looks: HashMap<u32, Look>,
    pub transitions: HashMap<u32, Transition>,
    pub window_look: Option<acde::render::WindowLook>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Animate {
    pub opacity: Option<f64>,
    pub scale: Option<f64>,
    pub dx: Option<f64>,
    pub dy: Option<f64>,
    pub duration_ms: f64,
    pub delay_ms: f64,
    pub easing: Option<Easing>,
}

pub(crate) fn now_ms() -> f64 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_secs_f64() * 1000.0
}

impl State {
    pub fn raise(&mut self, id: u32) {
        self.z += 1;
        let z = self.z;
        if let Some(e) = self.entries.get_mut(&id) {
            e.z = z;
        }
        for child in self.descendants(id) {
            self.z += 1;
            let z = self.z;
            if let Some(e) = self.entries.get_mut(&child) {
                e.z = z;
            }
        }
    }

    fn descendants(&self, id: u32) -> Vec<u32> {
        let mut found: Vec<u32> = Vec::new();
        let mut next = vec![id];
        while let Some(parent) = next.pop() {
            for (&child, e) in &self.entries {
                if e.parent == Some(parent) && child != id && !found.contains(&child) {
                    found.push(child);
                    next.push(child);
                }
            }
        }
        found.sort_by_key(|child| self.entries[child].z);
        found
    }

    pub fn focus_target(&self, id: u32) -> Option<u32> {
        let id = match self.entries.get(&id) {
            Some(e) if e.background => return None,
            Some(e) if e.panel => e.owner?,
            _ => id,
        };
        Some(self.modal_child(id).unwrap_or(id))
    }

    pub fn modal_child(&self, id: u32) -> Option<u32> {
        let mut found = None;
        let mut current = id;
        for _ in 0..self.entries.len() {
            let child =
                self.entries.iter().filter(|(_, e)| e.parent == Some(current) && e.modal && e.shown()).max_by_key(|(_, e)| e.z).map(|(&child, _)| child);
            match child {
                Some(child) if child != id => {
                    found = Some(child);
                    current = child;
                }
                _ => break,
            }
        }
        found
    }

    pub fn animate(&mut self, id: u32, spec: Animate, now_ms: f64) -> bool {
        if !self.entries.contains_key(&id) {
            return false;
        }
        let from = self.look(id);
        let to = Look {
            opacity: spec.opacity.map_or(from.opacity, |o| o.clamp(0.0, 1.0) as f32),
            scale: spec.scale.map_or(from.scale, |s| s.max(0.0)),
            dx: spec.dx.unwrap_or(from.dx),
            dy: spec.dy.unwrap_or(from.dy),
        };
        let start_ms = now_ms + spec.delay_ms.max(0.0);
        let transition = Transition { from, to, start_ms, duration_ms: spec.duration_ms.max(0.0), easing: spec.easing.unwrap_or(Easing::Ease) };
        self.transitions.insert(id, transition);
        true
    }

    pub fn look(&self, id: u32) -> Look {
        self.looks.get(&id).copied().unwrap_or_default()
    }

    pub fn advance(&mut self, now_ms: f64) -> Vec<u32> {
        let mut done = Vec::new();
        for (&id, transition) in &self.transitions {
            let (look, finished) = transition.at(now_ms);
            self.looks.insert(id, look);
            if finished {
                done.push(id);
            }
        }
        for id in &done {
            self.transitions.remove(id);
            if self.looks.get(id).is_some_and(|l| *l == Look::default()) {
                self.looks.remove(id);
            }
        }
        done
    }

    pub fn forget(&mut self, id: u32) -> Option<Entry> {
        self.looks.remove(&id);
        self.transitions.remove(&id);
        let gone = self.entries.remove(&id)?;
        for e in self.entries.values_mut().filter(|e| e.parent == Some(id)) {
            e.parent = None;
            e.modal = false;
        }
        Some(gone)
    }

    pub fn host_size(&self, grant: &Grant) -> Option<[f64; 2]> {
        grant.size.filter(|_| grant.host && !grant.desktop && !self.standalone)
    }

    pub fn grant(&mut self, grant: Grant) -> (u32, u64) {
        let grant = Grant { background: grant.background && !grant.desktop, ..grant };
        let id = if grant.desktop {
            0
        } else if let Some(w) = grant.window {
            w
        } else {
            self.next = self.next.max(FIRST_WEB);
            let id = self.next;
            self.next += 1;
            id
        };
        let parent =
            grant.parent.filter(|&p| p != id && !grant.desktop && self.entries.get(&p).is_some_and(Entry::window) && !self.descendants(id).contains(&p));
        let mode = if grant.background { Mode::Fullscreen } else { grant.mode.unwrap_or(if grant.desktop { Mode::Fullscreen } else { Mode::Free }) };
        let placed = grant.rect.is_some();
        let rect = if mode == Mode::Fullscreen {
            let [w, h, _] = self.screen;
            [0.0, 0.0, w, h]
        } else {
            let size = grant.size.unwrap_or(DEFAULT_SIZE);
            grant.rect.unwrap_or_else(|| parent.map_or_else(|| self.centered(size), |p| self.over(p, size)))
        };
        let token = Self::token();
        self.tokens.insert(token, id);
        let panel = mode == Mode::Pinned && !grant.desktop;
        let (desktop, background) = (grant.desktop, grant.background);
        let entry =
            self.entries.entry(id).or_insert_with(|| Entry { desktop, background, panel, mode, rect, placed, hidden: grant.hidden, ..Entry::default() });
        entry.mode = mode;
        entry.parent = parent;
        entry.modal = grant.modal && parent.is_some();
        entry.host = grant.host && self.controls && !grant.desktop && !grant.background;
        entry.primary |= grant.host && !grant.desktop && !grant.background && !self.standalone;
        self.standalone |= grant.host;
        if grant.desktop {
            acde::render::FrameStyle::follow_session();
        }
        let entry = self.entries.get_mut(&id).expect("granted");
        entry.minimize = grant.host || !self.standalone;
        if placed || !entry.opened {
            entry.rect = rect;
            entry.placed = placed;
        }
        if !background {
            self.raise(id);
        }
        (id, token)
    }

    fn rank(id: u32, e: &Entry) -> (u8, u64) {
        if e.background {
            (0, e.z)
        } else if id == 0 {
            (1, 0)
        } else if e.panel || e.mode == Mode::Pinned {
            (3, e.z)
        } else {
            (2, e.z)
        }
    }

    pub fn place_when_drawn(entry: &mut Entry, scale: f64) -> bool {
        let Some((rect, input)) = entry.pending else { return false };
        let size = ((rect[2] * scale).round() as u32, (rect[3] * scale).round() as u32);
        if size.0.abs_diff(entry.drawn.0) > 1 || size.1.abs_diff(entry.drawn.1) > 1 {
            return false;
        }
        entry.rect = rect;
        entry.input = Some(input);
        entry.pending = None;
        true
    }

    pub fn layers(&self) -> Vec<Layer> {
        let mut shown: Vec<(&u32, &Entry)> = self.entries.iter().filter(|(_, e)| e.shown()).collect();
        shown.sort_by_key(|(id, e)| Self::rank(**id, e));
        shown
            .into_iter()
            .map(|(&id, e)| Layer {
                id,
                rect: e.rect,
                backdrop: e.backdrop,
                material: e.material.clone(),
                frame: e.frame,
                look: self.look(id),
                background: e.background,
                decor: self.decor(id, e),
            })
            .collect()
    }

    pub fn decor(&self, id: u32, e: &Entry) -> Option<Decor> {
        let look = self.window_look.as_ref()?;
        let plain = e.window() && !e.host && e.mode != Mode::Fullscreen && e.state == WindowState::Normal && e.parent.is_none();
        plain.then(|| Decor::of(look, self.focus == Some(id))).flatten()
    }

    pub fn window_rects(&self) -> Vec<(u32, [f64; 4])> {
        self.entries.iter().filter(|(_, e)| e.opened && e.window()).map(|(&id, e)| (id, e.rect)).collect()
    }

    pub fn host_entry(&self) -> Option<u32> {
        self.entries.iter().find(|(_, e)| e.host).map(|(&id, _)| id)
    }

    pub fn set_refresh(&mut self, hz: Option<f64>) -> Option<Vec<Link>> {
        if self.refresh == hz {
            return None;
        }
        self.refresh = hz;
        Some(self.entries.values().filter(|e| !e.panel).filter_map(|e| e.link.clone()).collect())
    }

    pub fn pixels(&self, rect: [f64; 4]) -> (u32, u32) {
        let scale = self.screen[2];
        let side = |logical: f64| {
            let physical = (logical * scale).round();
            if physical.is_finite() { physical.clamp(1.0, MAX_SIDE) as u32 } else { 1 }
        };
        (side(rect[2]), side(rect[3]))
    }

    /// the largest content a page may ask for: what the GPU can draw (`max_texture`, physical pixels) and four screens, in logical pixels
    pub fn largest(&self, max_texture: u32) -> [f64; 2] {
        let scale = self.screen[2].max(f64::MIN_POSITIVE);
        let texture = f64::from(max_texture).min(MAX_SIDE) / scale;
        [texture.min((self.screen[0] * 4.0).max(1.0)), texture.min((self.screen[1] * 4.0).max(1.0))]
    }

    /// page-given bounds made safe: a place that is not finite and a size that is not finite or below 1 stay as they are (NaN),
    /// sizes stop at `largest`, a place stays within four screens of the origin
    pub fn sane_bounds(&self, [x, y, w, h]: [f64; 4], largest: [f64; 2]) -> [f64; 4] {
        let place = |v: f64, screen: f64| if v.is_finite() { v.clamp(-screen * 4.0, screen * 4.0) } else { f64::NAN };
        let size = |v: f64, max: f64| if v.is_finite() && v >= 1.0 { v.min(max).round() } else { f64::NAN };
        [place(x, self.screen[0]), place(y, self.screen[1]), size(w, largest[0]), size(h, largest[1])]
    }

    /// Where a window an app places itself may go, as macOS constrains a window frame to the screen: its top edge (the
    /// title bar) not above the work area, so it never slides under the menu bar, and a strip of [`Self::GRAB`] of its top
    /// left inside the work area, so it can still be grabbed and moved. Drags by the user are not constrained here.
    pub fn placeable(&self, [x, y, w, h]: [f64; 4]) -> [f64; 4] {
        let [wx, wy, ww, wh] = self.work_area();
        let grab = Self::GRAB.min(w).min(ww);
        let x = x.min(wx + ww - grab).max(wx - w + grab);
        let y = y.min(wy + wh - Self::GRAB.min(wh)).max(wy);
        [x, y, w, h]
    }

    /// The part of a window placed by its app that stays on screen to be grabbed, in CSS px
    pub const GRAB: f64 = 40.0;

    /// page-given size limits made safe: anything not finite or not above 0 is no limit (0), the rest stops at `largest`
    pub fn sane_limits(limits: [f64; 4], largest: [f64; 2]) -> [f64; 4] {
        let [a, b, c, d] = limits;
        let one = |v: f64, max: f64| if v.is_finite() && v > 0.0 { v.min(max).round() } else { 0.0 };
        [one(a, largest[0]), one(b, largest[1]), one(c, largest[0]), one(d, largest[1])]
    }

    pub fn titlebar_areas(&mut self) -> Vec<(Arc<Inbox>, Event)> {
        let theme = self.theme;
        let mut told = Vec::new();
        for e in self.entries.values_mut().filter(|e| e.overlay.is_some() || e.told_area.is_some()) {
            let Some(inbox) = e.inbox.clone() else { continue };
            let area = e.titlebar_area(&theme);
            if e.told_area != Some(area) {
                e.told_area = Some(area);
                told.push((inbox, Event::titlebar_area(area)));
            }
        }
        told
    }

    pub fn content(&self, e: &Entry) -> (u32, u32) {
        let [x, y, w, h] = e.rect;
        self.pixels([x, y, w, (h - e.frame).max(1.0)])
    }

    pub fn screen_rect(&self) -> [f64; 4] {
        [0.0, 0.0, self.screen[0], self.screen[1]]
    }

    pub fn work_area(&self) -> [f64; 4] {
        let [mut x, mut y, mut w, mut h] = self.screen_rect();
        for e in self.entries.values().filter(|e| e.panel && e.shown()) {
            let Some((edge, t)) = e.reserve else { continue };
            match edge {
                acde::model::edge::TOP => (y, h) = (y + t, h - t),
                acde::model::edge::BOTTOM => h -= t,
                acde::model::edge::LEFT => (x, w) = (x + t, w - t),
                acde::model::edge::RIGHT => w -= t,
                _ => {}
            }
        }
        [x, y, w.max(1.0), h.max(1.0)]
    }

    pub fn resize(&mut self, screen: [f64; 2], scale: f64) -> Resized {
        let rescaled = self.screen[2] != scale;
        self.screen = [screen[0], screen[1], scale];
        let (whole, work) = (self.screen_rect(), self.work_area());
        let rects = self
            .entries
            .iter()
            .filter_map(|(&id, e)| match e.state {
                _ if id == 0 || e.mode == Mode::Fullscreen || e.state == WindowState::Fullscreen => Some((id, whole)),
                WindowState::Filled => Some((id, work)),
                _ => None,
            })
            .collect();
        let (work, _) = self.refill();
        Resized { rescaled, rects, work }
    }

    pub fn refill(&mut self) -> (Option<[f64; 4]>, Vec<u32>) {
        let work = self.work_area();
        let changed = (self.work != Some(work)).then_some(work);
        self.work = Some(work);
        let filled = self.entries.iter().filter(|(_, e)| e.state == WindowState::Filled && e.rect != work).map(|(&id, _)| id).collect();
        (changed, filled)
    }

    pub fn change_state(&mut self, id: u32, to: Option<WindowState>) -> Option<Change> {
        let (screen, work) = (self.screen_rect(), self.work_area());
        let entry = self.entries.get_mut(&id).filter(|e| e.window())?;
        let to = to.unwrap_or_else(|| entry.restore.back(entry.state));
        if to == WindowState::Minimized && !entry.minimize {
            return None;
        }
        let change = entry.restore.change(entry.mode, entry.state, to, entry.rect, work, screen)?;
        entry.state = change.state;
        Some(change)
    }

    pub fn inbox(&self, id: u32) -> Option<Arc<Inbox>> {
        self.entries.get(&id).and_then(|e| e.inbox.clone())
    }

    fn token() -> u64 {
        static COUNTER: AtomicU64 = AtomicU64::new(1);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        std::collections::hash_map::RandomState::new().hash_one((n, acde::log::now_ms().to_bits())) | 1
    }

    fn centered(&self, [w, h]: [f64; 2]) -> [f64; 4] {
        let [sw, sh, _] = self.screen;
        let shown = self.entries.values().filter(|e| e.window()).count() as f64;
        let (w, h) = (w.min(sw.max(320.0)), h.min(sh.max(240.0)));
        [((sw - w) / 2.0 + shown * 32.0).max(0.0), ((sh - h) / 2.0 + shown * 32.0).max(0.0), w, h]
    }

    fn over(&self, parent: u32, [w, h]: [f64; 2]) -> [f64; 4] {
        let [sw, sh, _] = self.screen;
        let [px, py, pw, ph] = self.entries[&parent].rect;
        let (w, h) = (w.min(sw.max(320.0)), h.min(sh.max(240.0)));
        [(px + (pw - w) / 2.0).clamp(0.0, (sw - w).max(0.0)), (py + (ph - h) / 2.0).clamp(0.0, (sh - h).max(0.0)), w, h]
    }
}

pub struct Shell(());

impl Shell {
    pub fn open() -> Option<Self> {
        server().map(|_| Shell(()))
    }

    fn state(&self) -> std::sync::MutexGuard<'static, State> {
        server().expect("hostwin").state()
    }

    #[cfg(not(windows))]
    pub fn set_icon(&self, path: &std::path::Path) -> Result<(), String> {
        let icon = crate::system::icon::AppIcon::load(path)?;
        log::info!("host window: the session icon is {} ({}x{})", path.display(), icon.width, icon.height);
        server().ok_or("no host window")?.send(Cmd::Icon(icon));
        Ok(())
    }

    pub fn set_waker(&self, waker: Option<Waker>) {
        if let Some(s) = server() {
            s.broker.set_waker(waker);
        }
    }

    pub fn pump(&self) -> Vec<Event> {
        server().map(|s| s.broker.drain()).unwrap_or_default()
    }

    pub fn grant(&self, grant: Grant) -> (u32, u64) {
        let (granted, size) = {
            let mut state = self.state();
            let size = state.host_size(&grant);
            (state.grant(grant), size)
        };
        if let Some(size) = size.filter(|_| crate::app::size_from_env().is_none()) {
            server().expect("hostwin").send(Cmd::HostSize(size));
        }
        granted
    }

    pub fn release(&self, window: u32) {
        let mut state = self.state();
        state.tokens.retain(|_, w| *w != window);
        if state.entries.get(&window).is_some_and(|e| !e.opened && e.link.is_none()) {
            state.forget(window);
        }
    }

    pub fn place(&self, window: u32, rect: [f64; 4]) {
        let mut state = self.state();
        let Some(entry) = state.entries.get_mut(&window) else {
            return;
        };
        if !entry.state.moves() {
            return;
        }
        let rect = match entry.mode {
            Mode::Fullscreen => return,
            Mode::Fixed => [rect[0], rect[1], entry.rect[2], entry.rect[3]],
            _ => rect,
        };
        drop(state);
        server().expect("hostwin").set_rect(window, rect);
    }

    pub fn focus(&self, window: u32) {
        let minimized = match self.state().entries.get_mut(&window) {
            Some(e) => {
                e.hidden = false;
                e.state == WindowState::Minimized
            }
            None => false,
        };
        if minimized {
            crate::output::surface::request_state(window, None);
        }
        server().expect("hostwin").activate(window);
    }

    pub fn set_state(&self, window: u32, state: WindowState) {
        crate::output::surface::request_state(window, Some(state));
    }

    pub fn set_menus(&self, window: u32, menus: &str) -> Result<(), String> {
        let menus = menu::parse(menus)?;
        let Some(server) = server() else { return Ok(()) };
        let mut state = server.state();
        let Some(e) = state.entries.get_mut(&window).filter(|e| e.frame > 0.0) else { return Ok(()) };
        if e.menus == menus {
            return Ok(());
        }
        e.menus = menus;
        e.menu_open = e.menu_open.filter(|o| o.index < e.menus.len()).map(|o| menu::Open { hover: None, ..o });
        if e.menus.is_empty() {
            e.menu_labels.clear();
        }
        e.tell_menu();
        Ok(())
    }

    pub fn menus(&self, window: u32) -> Option<String> {
        let server = server()?;
        let state = server.state();
        let e = state.entries.get(&window)?;
        Some(menu::geometry(&e.menus, &e.menu_labels, e.menu_open, e.menu_place.as_ref()).to_string())
    }

    pub fn hide(&self, window: u32, hidden: bool) {
        let mut state = self.state();
        let Some(e) = state.entries.get_mut(&window) else {
            return;
        };
        e.hidden = hidden;
        let panel = e.panel;
        let focused = state.focus == Some(window);
        drop(state);
        let server = server().expect("hostwin");
        if !hidden && !panel {
            self.focus(window);
        } else if focused {
            server.focus_top();
        }
        server.refill();
        server.relayout();
    }

    pub fn close(&self, window: u32) {
        let inbox = self.state().inbox(window);
        if let Some(inbox) = inbox {
            inbox.push(Event::named("close"));
        }
    }

    pub fn inject(&self, event: Injected) {
        server().expect("hostwin").send(Cmd::Inject(event));
    }

    pub fn inject_typed_key(&self, code: u32, pressed: bool, text: String) {
        server().expect("hostwin").send(Cmd::TypedKey { code, pressed, text });
    }

    pub fn inject_commit(&self, text: String) {
        server().expect("hostwin").send(Cmd::Commit(text));
    }

    pub fn drop_files(&self, window: u32, at: Option<[f64; 2]>, paths: Vec<std::path::PathBuf>) -> Result<(), String> {
        if !self.state().entries.get(&window).is_some_and(|e| e.shown()) {
            return Err(format!("no window {window} on screen"));
        }
        server().expect("hostwin").send(Cmd::Drop { window, at, paths });
        Ok(())
    }

    pub fn capture(&self, window: u32) -> Result<Shot, String> {
        let (desktop, link, app) = {
            let state = self.state();
            let entry = state.entries.get(&window).ok_or_else(|| format!("no window {window}"))?;
            (entry.desktop, entry.link.clone(), entry.app.clone())
        };
        if desktop {
            return server().expect("hostwin").compositor().ok_or("the compositor has not started")?.capture();
        }
        if crate::output::banner::covers(app.as_deref())
            && let Some(shot) = server().expect("hostwin").compositor().ok_or("the compositor has not started")?.capture_window(window)?
        {
            return Ok(shot);
        }
        link.ok_or_else(|| format!("window {window} has no page"))?.capture(CAPTURE_WAIT)
    }

    pub fn screenshot(&self, path: std::path::PathBuf) -> Result<(u32, u32), String> {
        server().expect("hostwin").compositor().ok_or("the compositor has not started")?.screenshot(path)
    }

    pub fn resize_screen(&self, width: f64, height: f64) -> Result<(), String> {
        if !(width.is_finite() && height.is_finite() && width >= 1.0 && height >= 1.0) {
            return Err(format!("resize: {width}x{height} is not a size"));
        }
        let (reply, got) = std::sync::mpsc::sync_channel(1);
        server().expect("hostwin").send(Cmd::Resize { size: [width, height], reply });
        got.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| "the host window did not answer".to_owned())?
    }

    pub fn quit(&self) {
        server().expect("hostwin").send(Cmd::Exit(0));
    }

    pub fn windows(&self) -> Vec<WindowInfo> {
        let state = self.state();
        let mut list: Vec<WindowInfo> = state
            .entries
            .iter()
            .filter(|(_, e)| (e.opened || e.panel) && !e.background)
            .map(|(&id, e)| WindowInfo {
                id,
                mode: e.mode,
                state: e.state,
                rect: e.rect,
                z: e.z,
                focus: state.focus == Some(id),
                hidden: e.hidden,
                parent: e.parent,
                modal: e.modal,
                minimize: e.minimizable(),
            })
            .collect();
        list.sort_by_key(|w| (w.id != 0, w.z));
        list
    }

    pub fn shortcut(&self, text: &str, scope: &str, owner: u32, on: bool) -> Result<(), String> {
        let combo = Combo::parse(text, crate::keys::by_name)?;
        let scope: Scope = scope.parse()?;
        let mut state = self.state();
        let binding = Binding { combo, scope, owner };
        if on {
            state.shortcuts.register(binding, text).map_err(|e| e.to_string())
        } else {
            state.shortcuts.unregister(combo, scope, owner);
            Ok(())
        }
    }

    pub fn animate(&self, window: u32, spec: Animate) {
        let Some(s) = server() else { return };
        if !s.state().animate(window, spec, now_ms()) {
            return s.broker.push(Event { kind: "windowanimated".into(), window: Some(window), ..Default::default() });
        }
        if let Some(compositor) = s.compositor() {
            compositor.dirty();
        }
    }

    pub fn launch(&self, argv: &[String], cwd: Option<&str>, env: &[(String, String)]) -> Result<u32, String> {
        let (program, args) = argv.split_first().ok_or("launch: no program")?;
        let mut command = std::process::Command::new(program);
        command.args(args).envs(env.iter().map(|(k, v)| (k, v)));
        if let Some(cwd) = cwd {
            command.current_dir(cwd);
        }
        command.spawn().map(|child| child.id()).map_err(|e| format!("launch {program}: {e}"))
    }

    pub fn stats(&self) -> Vec<(&'static str, f64)> {
        let state = self.state();
        vec![("frames", state.frames as f64), ("windows", state.entries.values().filter(|e| e.opened).count() as f64)]
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn screen() -> State {
        State { screen: [1000.0, 800.0, 1.0], ..State::default() }
    }

    pub(crate) fn apply(state: &mut State, id: u32, to: Option<WindowState>) -> Option<WindowState> {
        let change = state.change_state(id, to)?;
        if let Some(rect) = change.rect {
            state.entries.get_mut(&id).expect("changed").rect = rect;
        }
        Some(change.state)
    }

    pub(crate) fn open(state: &mut State, grant: Grant) -> u32 {
        let (id, _) = state.grant(grant);
        state.entries.get_mut(&id).expect("granted").opened = true;
        id
    }

    fn order(state: &State) -> Vec<u32> {
        state.layers().iter().map(|l| l.id).collect()
    }

    #[test]
    fn an_overlay_window_hears_its_titlebar_area_when_it_changes_and_none_in_full_screen() {
        let mut s = screen();
        s.theme = acde::render::FrameTheme { style: Some(acde::render::FrameStyle::Windows), ..Default::default() };
        let w = open(&mut s, Grant { rect: Some([100.0, 100.0, 600.0, 400.0]), ..Grant::default() });
        let inbox = Arc::new(Inbox::default());
        let e = s.entries.get_mut(&w).expect("window");
        e.inbox = Some(inbox.clone());
        let areas = |s: &mut State| s.titlebar_areas().into_iter().map(|(_, e)| (e.x, e.width)).collect::<Vec<_>>();
        assert!(areas(&mut s).is_empty(), "a title bar window has no titlebar area");
        s.entries.get_mut(&w).expect("window").overlay =
            crate::shell::Overlay::of(acde::render::WindowFrame::Overlay { height: 30 }, acde::render::WindowControls::default()).1;
        let caption = acde::render::FrameMetrics::current().caption;
        assert_eq!(areas(&mut s), [(Some(0.0), Some(600.0 - 3.0 * caption))]);
        assert!(areas(&mut s).is_empty(), "told once");
        s.entries.get_mut(&w).expect("window").rect[2] = 800.0;
        assert_eq!(areas(&mut s), [(Some(0.0), Some(800.0 - 3.0 * caption))]);
        apply(&mut s, w, Some(WindowState::Fullscreen));
        assert_eq!(areas(&mut s), [(None, None)], "the buttons fold away in full screen");
        apply(&mut s, w, Some(WindowState::Normal));
        assert_eq!(areas(&mut s).len(), 1);
        s.entries.get_mut(&w).expect("window").overlay = None;
        assert_eq!(areas(&mut s), [(None, None)], "back to a title bar: no area");
        assert!(areas(&mut s).is_empty());
        assert_eq!(inbox.drain().len(), 0, "the caller pushes the events");
    }

    #[test]
    fn the_headless_main_window_keeps_its_overlay_buttons_and_a_stripped_host_has_no_controls() {
        let mut s = screen();
        let primary = open(&mut s, Grant { host: true, mode: Some(Mode::Fullscreen), ..Grant::default() });
        let e = s.entries.get_mut(&primary).expect("headless main window");
        assert!(e.primary && !e.host);
        e.overlay = crate::shell::Overlay::of(acde::render::WindowFrame::Overlay { height: 40 }, acde::render::WindowControls::default()).1;
        assert!(e.titlebar_area(&s.theme).is_some(), "filling the screen is not full screen");
        assert!(e.controls_rect(&s.theme).is_some());
        s.controls = true;
        let host = open(&mut s, Grant { host: true, mode: Some(Mode::Fullscreen), ..Grant::default() });
        let e = s.entries.get_mut(&host).expect("host window");
        assert!(e.host_controls());
        e.stripped = true;
        assert!(!e.host_controls(), "no system title bar, no buttons of the host's");
        assert_eq!(e.host_controls_event().code, Some(0));
    }

    #[test]
    fn a_host_window_that_fills_the_host_is_not_full_screen_for_its_buttons() {
        let mut s = screen();
        s.controls = true;
        let w = open(&mut s, Grant { host: true, mode: Some(Mode::Fullscreen), ..Grant::default() });
        let e = s.entries.get_mut(&w).expect("host window");
        assert!(e.host);
        let controls = acde::render::WindowControls::default();
        e.overlay = crate::shell::Overlay::of(acde::render::WindowFrame::Overlay { height: 40 }, controls).1.map(|o| Overlay { drawn: false, ..o });
        let buttons = acde::render::FrameMetrics::current().buttons();
        assert_eq!(e.titlebar_area(&s.theme), Some([buttons, 0.0, 1000.0 - buttons, 40.0]), "the system's traffic lights, on the left");
        assert!(!e.on_controls(&s.theme, 20.0, 20.0), "the system's buttons take their own presses");
        e.state = WindowState::Fullscreen;
        assert_eq!(e.titlebar_area(&s.theme), None);
    }

    #[test]
    fn a_background_window_lies_under_the_desktop_fills_the_screen_and_is_no_window() {
        let mut s = screen();
        let desktop = open(&mut s, Grant { desktop: true, ..Grant::default() });
        let app = open(&mut s, Grant { rect: Some([100.0, 100.0, 400.0, 200.0]), ..Grant::default() });
        let wall = open(&mut s, Grant { background: true, mode: Some(Mode::Free), rect: Some([5.0, 5.0, 10.0, 10.0]), ..Grant::default() });
        assert_eq!(order(&s), vec![wall, desktop, app]);
        assert_eq!(s.entries[&wall].rect, [0.0, 0.0, 1000.0, 800.0]);
        assert!(!s.entries[&wall].window() && !s.entries[&wall].minimizable());
        assert_eq!(s.window_rects().iter().map(|(id, _)| *id).collect::<Vec<_>>(), vec![app]);
        assert_eq!(s.focus_target(wall), None);
        assert!(s.change_state(wall, Some(WindowState::Minimized)).is_none());
        assert_eq!(s.hit(500.0, 400.0).map(|h| h.target), Some(desktop));
        let resized = s.resize([1200.0, 900.0], 2.0);
        assert!(resized.rects.contains(&(wall, [0.0, 0.0, 1200.0, 900.0])));
        let (desktop_grant, _) = s.grant(Grant { desktop: true, background: true, ..Grant::default() });
        assert!(!s.entries[&desktop_grant].background, "the desktop is never a background");
    }

    #[test]
    fn the_bare_desktop_sits_on_white_until_a_background_window_is_shown() {
        let mut s = screen();
        let bare = |s: &State| crate::output::compose::bare_desktop(&s.layers().iter().collect::<Vec<_>>());
        assert!(!bare(&s), "no desktop: the compositor's own background");
        open(&mut s, Grant { desktop: true, ..Grant::default() });
        assert!(bare(&s));
        let wall = open(&mut s, Grant { background: true, ..Grant::default() });
        assert!(!bare(&s));
        s.entries.get_mut(&wall).expect("granted").hidden = true;
        assert!(bare(&s), "a hidden wallpaper leaves the desktop bare");
        s.forget(wall);
        assert!(bare(&s));
    }

    #[test]
    fn only_plain_windows_take_the_desktop_window_look_by_their_focus() {
        let shadow = |blur: f64| acde::render::WindowShadow { x: 0.0, y: 0.0, blur, spread: 0.0, color: [0, 0, 0, 60] };
        let look = acde::render::WindowLook {
            radius: 12.0,
            superellipse: 2.0,
            focused: vec![shadow(30.0)],
            unfocused: vec![shadow(10.0)],
            motion: acde::gpu::motion::Preset::Standard,
            titlebar: None,
            frame: None,
        };
        let mut s = screen();
        let desktop = open(&mut s, Grant { desktop: true, ..Grant::default() });
        let app = open(&mut s, Grant { rect: Some([100.0, 100.0, 400.0, 200.0]), ..Grant::default() });
        let other = open(&mut s, Grant { rect: Some([200.0, 200.0, 400.0, 200.0]), ..Grant::default() });
        let child = open(&mut s, Grant { parent: Some(app), rect: Some([150.0, 150.0, 200.0, 100.0]), ..Grant::default() });
        let full = open(&mut s, Grant { mode: Some(Mode::Fullscreen), ..Grant::default() });
        let decor = |s: &State, id: u32| s.layers().into_iter().find(|l| l.id == id).and_then(|l| l.decor);
        assert_eq!(decor(&s, app), None, "no look declared: square and flat");
        s.window_look = Some(look.clone());
        s.focus = Some(app);
        assert_eq!(decor(&s, app).map(|d| d.shadows), Some(look.focused.clone()));
        assert_eq!(decor(&s, other).map(|d| d.shadows), Some(look.unfocused.clone()));
        assert_eq!(decor(&s, app).map(|d| d.radius), Some(12.0));
        for id in [desktop, child, full] {
            assert_eq!(decor(&s, id), None, "window {id}");
        }
        assert_eq!(apply(&mut s, other, Some(WindowState::Filled)), Some(WindowState::Filled));
        assert_eq!(decor(&s, other), None, "a filled window has square corners and no shadow");
        assert_eq!(apply(&mut s, other, Some(WindowState::Normal)), Some(WindowState::Normal));
        assert!(decor(&s, other).is_some());
    }

    #[test]
    fn an_animation_moves_the_look_and_the_hit_area_then_ends_once() {
        let mut s = screen();
        let w = open(&mut s, Grant { rect: Some([100.0, 100.0, 400.0, 200.0]), ..Grant::default() });
        let spec = Animate { scale: Some(0.5), opacity: Some(0.25), duration_ms: 100.0, easing: Some(Easing::Linear), ..Animate::default() };
        assert!(s.animate(w, spec, 0.0));
        assert!(!s.animate(9999, spec, 0.0), "no such window");
        assert!(s.advance(50.0).is_empty());
        let half = s.look(w);
        assert!((half.scale - 0.75).abs() < 1e-9 && (half.opacity - 0.625).abs() < 1e-6, "{half:?}");
        assert_eq!(s.advance(100.0), vec![w]);
        assert!(s.advance(150.0).is_empty(), "it ends once");
        assert_eq!(s.layers()[0].look, Look { opacity: 0.25, scale: 0.5, dx: 0.0, dy: 0.0 });
        assert!(s.hit(120.0, 120.0).is_none(), "outside the shrunk window");
        assert_eq!(s.hit(300.0, 200.0).map(|h| h.entry), Some(w));
        s.animate(w, Animate { scale: Some(1.0), opacity: Some(1.0), ..Animate::default() }, 200.0);
        assert_eq!(s.advance(200.0), vec![w]);
        assert!(s.looks.is_empty(), "back to the identity look");
        s.animate(w, spec, 300.0);
        s.forget(w);
        assert!(s.transitions.is_empty() && s.looks.is_empty());
    }

    #[test]
    fn a_child_opens_over_its_parent_and_stays_above_it() {
        let mut s = screen();
        let parent = open(&mut s, Grant { rect: Some([100.0, 100.0, 600.0, 400.0]), ..Grant::default() });
        let child = open(&mut s, Grant { parent: Some(parent), size: Some([200.0, 100.0]), ..Grant::default() });
        let inner = open(&mut s, Grant { parent: Some(child), size: Some([100.0, 50.0]), ..Grant::default() });
        assert_eq!(s.entries[&child].parent, Some(parent));
        assert_eq!(s.entries[&child].rect, [300.0, 250.0, 200.0, 100.0]);
        assert_eq!(s.entries[&inner].rect, [350.0, 275.0, 100.0, 50.0]);
        let other = open(&mut s, Grant::default());
        assert_eq!(order(&s), vec![parent, child, inner, other]);
        s.raise(parent);
        assert_eq!(order(&s), vec![other, parent, child, inner]);
        s.raise(other);
        s.raise(child);
        assert_eq!(order(&s), vec![parent, other, child, inner]);
    }

    #[test]
    fn page_given_bounds_and_limits_are_bounded() {
        let state = State { screen: [1000.0, 800.0, 2.0], ..State::default() };
        let largest = state.largest(8192);
        assert_eq!(largest, [4000.0, 3200.0], "a texture of 8192 px is 4096 logical px at scale 2, four screens are less");
        assert_eq!(state.largest(2048), [1024.0, 1024.0], "a small GPU wins");
        let kept = state.sane_bounds([f64::NAN, f64::INFINITY, f64::NAN, f64::NEG_INFINITY], largest);
        assert!(kept.iter().all(|v| v.is_nan()), "not finite: keep what is there {kept:?}");
        assert!(state.sane_bounds([0.0, 0.0, -5.0, 0.5], largest)[2..].iter().all(|v| v.is_nan()), "below 1: keep");
        assert_eq!(state.sane_bounds([-1e12, 1e12, 1e9, 1e9], largest), [-4000.0, 3200.0, 4000.0, 3200.0]);
        assert_eq!(state.sane_bounds([10.4, 20.0, 420.4, 300.0], largest), [10.4, 20.0, 420.0, 300.0]);
        assert_eq!(State::sane_limits([f64::NAN, -3.0, f64::INFINITY, 1e9], largest), [0.0, 0.0, 0.0, 3200.0]);
        assert_eq!(state.pixels([0.0, 0.0, 1e300, f64::NAN]), (MAX_SIDE as u32, 1), "nothing below saturates the cast");
        assert_eq!(state.pixels([0.0, 0.0, -3.0, 0.2]), (1, 1));
    }

    #[test]
    fn size_limits_hold_the_content_and_leave_the_frame_alone() {
        let entry = Entry { frame: 30.0, limits: [200.0, 100.0, 600.0, 0.0], ..Entry::default() };
        assert_eq!(entry.within_limits([5.0, 6.0, 120.0, 90.0]), [5.0, 6.0, 200.0, 130.0], "below the minimum");
        assert_eq!(entry.within_limits([5.0, 6.0, 900.0, 2000.0]), [5.0, 6.0, 600.0, 2000.0], "above the width maximum, no height maximum");
        let free = Entry { frame: 30.0, ..Entry::default() };
        assert_eq!(free.within_limits([0.0, 0.0, 10.0, 31.0]), [0.0, 0.0, 10.0, 31.0], "no limits");
    }

    #[test]
    fn a_bounds_event_tells_the_window_its_place_and_content_size() {
        let entry = Entry { frame: 30.0, rect: [40.0, 50.0, 420.0, 330.0], ..Entry::default() };
        let event = entry.bounds_event();
        assert_eq!(event.kind, "bounds");
        assert_eq!((event.x, event.y, event.width, event.height), (Some(40.0), Some(50.0), Some(420.0), Some(300.0)));
    }

    #[test]
    fn a_modal_child_takes_its_parents_input() {
        let mut s = screen();
        let parent = open(&mut s, Grant { rect: Some([0.0, 0.0, 600.0, 400.0]), ..Grant::default() });
        let plain = open(&mut s, Grant { parent: Some(parent), rect: Some([400.0, 300.0, 100.0, 50.0]), ..Grant::default() });
        assert_eq!(s.modal_child(parent), None);
        let hit = s.hit(10.0, 10.0).expect("parent");
        assert_eq!((hit.target, hit.blocked), (parent, false));
        let dialog = open(&mut s, Grant { parent: Some(parent), modal: true, rect: Some([200.0, 150.0, 200.0, 100.0]), ..Grant::default() });
        let inner = open(&mut s, Grant { parent: Some(dialog), modal: true, rect: Some([250.0, 175.0, 50.0, 50.0]), ..Grant::default() });
        assert_eq!(s.modal_child(parent), Some(inner));
        assert_eq!(s.modal_child(dialog), Some(inner));
        assert_eq!(s.modal_child(plain), None);
        let hit = s.hit(10.0, 10.0).expect("blocked parent");
        assert_eq!((hit.target, hit.blocked), (inner, true));
        let hit = s.hit(210.0, 160.0).expect("blocked dialog");
        assert_eq!((hit.target, hit.blocked), (inner, true));
        let hit = s.hit(260.0, 180.0).expect("inner");
        assert_eq!((hit.target, hit.blocked), (inner, false));
        let hit = s.hit(410.0, 310.0).expect("plain child");
        assert_eq!((hit.target, hit.blocked), (plain, false));
        s.entries.get_mut(&inner).expect("inner").hidden = true;
        assert_eq!(s.modal_child(parent), Some(dialog));
        assert!(s.forget(dialog).is_some());
        assert_eq!(s.modal_child(parent), None);
        assert_eq!((s.entries[&inner].parent, s.entries[&inner].modal), (None, false));
        assert_eq!(s.hit(10.0, 10.0).map(|h| (h.target, h.blocked)), Some((parent, false)));
    }

    #[test]
    fn focus_asked_for_a_panel_goes_to_its_owner() {
        let mut s = screen();
        let desktop = open(&mut s, Grant { desktop: true, ..Grant::default() });
        let panel = open(&mut s, Grant { mode: Some(Mode::Pinned), rect: Some([0.0, 0.0, 400.0, 40.0]), ..Grant::default() });
        assert!(s.entries[&panel].panel);
        assert_eq!(s.focus_target(panel), None, "a panel not yet opened by a page focuses nothing");
        s.entries.get_mut(&panel).expect("panel").owner = Some(desktop);
        assert_eq!(s.focus_target(panel), Some(desktop));
        assert_eq!(s.focus_target(desktop), Some(desktop));
        let window = open(&mut s, Grant { rect: Some([0.0, 0.0, 600.0, 400.0]), ..Grant::default() });
        let dialog = open(&mut s, Grant { parent: Some(window), modal: true, size: Some([200.0, 100.0]), ..Grant::default() });
        assert_eq!(s.focus_target(window), Some(dialog), "modal children still take their parent's focus");
    }

    #[test]
    fn states_change_rects_and_restore_them() {
        let mut s = screen();
        let w = open(&mut s, Grant { rect: Some([100.0, 100.0, 300.0, 200.0]), ..Grant::default() });
        assert_eq!(apply(&mut s, w, Some(WindowState::Filled)), Some(WindowState::Filled));
        assert_eq!(s.entries[&w].rect, [0.0, 0.0, 1000.0, 800.0]);
        assert!(apply(&mut s, w, Some(WindowState::Fullscreen)).is_some());
        assert_eq!(apply(&mut s, w, None), Some(WindowState::Filled));
        assert!(apply(&mut s, w, Some(WindowState::Normal)).is_some());
        assert_eq!(s.entries[&w].rect, [100.0, 100.0, 300.0, 200.0]);
    }

    #[test]
    fn a_minimized_window_is_not_drawn_or_hit_and_comes_back() {
        let mut s = screen();
        let w = open(&mut s, Grant { rect: Some([100.0, 100.0, 300.0, 200.0]), ..Grant::default() });
        assert!(apply(&mut s, w, Some(WindowState::Minimized)).is_some());
        assert!(s.layers().iter().all(|l| l.id != w));
        assert!(s.hit(150.0, 150.0).is_none());
        assert_eq!(apply(&mut s, w, None), Some(WindowState::Normal));
        assert!(s.layers().iter().any(|l| l.id == w));
    }

    #[test]
    fn desktops_panels_and_fixed_windows_refuse_fill_and_full_screen() {
        let mut s = screen();
        let desktop = open(&mut s, Grant { desktop: true, ..Grant::default() });
        let panel = open(&mut s, Grant { mode: Some(Mode::Pinned), rect: Some([0.0, 0.0, 100.0, 30.0]), ..Grant::default() });
        let fixed = open(&mut s, Grant { mode: Some(Mode::Fixed), rect: Some([10.0, 10.0, 100.0, 100.0]), ..Grant::default() });
        for id in [desktop, panel] {
            for state in WindowState::ALL {
                assert!(apply(&mut s, id, Some(*state)).is_none(), "{id} {state:?}");
            }
        }
        assert!(apply(&mut s, fixed, Some(WindowState::Filled)).is_none());
        assert!(apply(&mut s, fixed, Some(WindowState::Fullscreen)).is_none());
        assert_eq!(s.entries[&fixed].rect, [10.0, 10.0, 100.0, 100.0]);
    }

    #[test]
    fn a_window_an_app_places_stays_below_the_menu_bar_and_within_reach() {
        let mut s = screen();
        let top = open(&mut s, Grant { mode: Some(Mode::Pinned), rect: Some([0.0, 0.0, 1000.0, 34.0]), ..Grant::default() });
        s.entries.get_mut(&top).expect("top").panel = true;
        s.entries.get_mut(&top).expect("top").reserve = Some((acde::model::edge::TOP, 34.0));
        assert_eq!(s.work_area(), [0.0, 34.0, 1000.0, 766.0]);
        assert_eq!(s.placeable([0.0, 0.0, 800.0, 568.0]), [0.0, 34.0, 800.0, 568.0], "x 0 y 0 (Zettlr) goes under the menu bar");
        assert_eq!(s.placeable([100.0, 200.0, 400.0, 300.0]), [100.0, 200.0, 400.0, 300.0], "inside: as asked");
        assert_eq!(s.placeable([5000.0, 5000.0, 400.0, 300.0]), [960.0, 760.0, 400.0, 300.0], "off the far edge: a strip stays");
        assert_eq!(s.placeable([-2000.0, 100.0, 400.0, 300.0]), [-360.0, 100.0, 400.0, 300.0], "off the near edge: a strip stays");
    }

    #[test]
    fn panels_reserve_edges_of_the_work_area() {
        let mut s = screen();
        let top = open(&mut s, Grant { mode: Some(Mode::Pinned), rect: Some([0.0, 0.0, 1000.0, 30.0]), ..Grant::default() });
        let dock = open(&mut s, Grant { mode: Some(Mode::Pinned), rect: Some([0.0, 0.0, 80.0, 800.0]), ..Grant::default() });
        let plain = open(&mut s, Grant { mode: Some(Mode::Pinned), rect: Some([0.0, 700.0, 1000.0, 100.0]), ..Grant::default() });
        for id in [top, dock, plain] {
            s.entries.get_mut(&id).expect("panel").panel = true;
        }
        s.entries.get_mut(&top).expect("top").reserve = Some((acde::model::edge::TOP, 30.0));
        s.entries.get_mut(&dock).expect("dock").reserve = Some((acde::model::edge::LEFT, 80.0));
        assert_eq!(s.work_area(), [80.0, 30.0, 920.0, 770.0]);
        let w = open(&mut s, Grant { rect: Some([200.0, 200.0, 300.0, 200.0]), ..Grant::default() });
        assert_eq!(apply(&mut s, w, Some(WindowState::Filled)), Some(WindowState::Filled));
        assert_eq!(s.entries[&w].rect, [80.0, 30.0, 920.0, 770.0]);
        assert_eq!(s.refill(), (Some([80.0, 30.0, 920.0, 770.0]), vec![]));
        s.entries.get_mut(&dock).expect("dock").hidden = true;
        assert_eq!(s.refill(), (Some([0.0, 30.0, 1000.0, 770.0]), vec![w]));
        s.entries.get_mut(&dock).expect("dock").hidden = false;
        s.entries.get_mut(&top).expect("top").reserve = Some((acde::model::edge::TOP, 50.0));
        assert_eq!(s.refill(), (Some([80.0, 50.0, 920.0, 750.0]), vec![w]));
        assert!(apply(&mut s, w, Some(WindowState::Fullscreen)).is_some());
        assert_eq!(s.entries[&w].rect, [0.0, 0.0, 1000.0, 800.0]);
        assert!(s.refill().1.is_empty());
    }

    #[test]
    fn a_resized_output_reports_its_work_area_and_moves_what_fills_it() {
        let mut s = screen();
        let desktop = open(&mut s, Grant { desktop: true, ..Grant::default() });
        assert_eq!(s.refill().0, Some([0.0, 0.0, 1000.0, 800.0]));
        let filled = open(&mut s, Grant { rect: Some([200.0, 200.0, 300.0, 200.0]), ..Grant::default() });
        let free = open(&mut s, Grant { rect: Some([10.0, 10.0, 100.0, 100.0]), ..Grant::default() });
        assert_eq!(apply(&mut s, filled, Some(WindowState::Filled)), Some(WindowState::Filled));
        let resized = s.resize([400.0, 300.0], 1.0);
        assert!(!resized.rescaled);
        assert_eq!(resized.work, Some([0.0, 0.0, 400.0, 300.0]));
        assert_eq!(resized.rects, vec![(desktop, [0.0, 0.0, 400.0, 300.0]), (filled, [0.0, 0.0, 400.0, 300.0])]);
        assert_eq!(s.entries[&free].rect, [10.0, 10.0, 100.0, 100.0]);
        let again = s.resize([400.0, 300.0], 2.0);
        assert!(again.rescaled);
        assert_eq!(again.work, None);
        let dock = open(&mut s, Grant { mode: Some(Mode::Pinned), rect: Some([0.0, 0.0, 80.0, 300.0]), ..Grant::default() });
        s.entries.get_mut(&dock).expect("dock").panel = true;
        s.entries.get_mut(&dock).expect("dock").reserve = Some((acde::model::edge::LEFT, 80.0));
        assert_eq!(s.resize([900.0, 600.0], 2.0).work, Some([80.0, 0.0, 820.0, 600.0]));
    }

    #[test]
    fn standalone_secondary_windows_cannot_minimize() {
        let mut s = screen();
        let free = open(&mut s, Grant::default());
        assert!(s.entries[&free].minimize);
        let primary = open(&mut s, Grant { host: true, mode: Some(Mode::Fullscreen), ..Grant::default() });
        let second = open(&mut s, Grant { rect: Some([10.0, 10.0, 300.0, 200.0]), ..Grant::default() });
        assert!(s.entries[&primary].minimize && !s.entries[&second].minimize);
        assert!(apply(&mut s, second, Some(WindowState::Minimized)).is_none());
        assert!(apply(&mut s, second, Some(WindowState::Filled)).is_some(), "other states still work");
        s.entries.get_mut(&second).expect("second").frame = 32.0;
        assert!(!s.entries[&second].bar(s.theme, true).minimize);
    }

    #[test]
    fn a_window_says_it_can_minimize_only_where_the_runtime_would_do_it() {
        let mut s = screen();
        let desktop = open(&mut s, Grant { desktop: true, ..Grant::default() });
        let free = open(&mut s, Grant::default());
        let fixed = open(&mut s, Grant { mode: Some(Mode::Fixed), ..Grant::default() });
        let pinned = open(&mut s, Grant { mode: Some(Mode::Pinned), ..Grant::default() });
        let minimizable = |s: &State, id: u32| s.entries[&id].minimizable();
        assert!(minimizable(&s, free) && minimizable(&s, fixed));
        assert!(!minimizable(&s, desktop) && !minimizable(&s, pinned));

        let mut plain = screen();
        let primary = open(&mut plain, Grant { host: true, mode: Some(Mode::Fullscreen), ..Grant::default() });
        assert!(!plain.entries[&primary].host, "this host has no controls of its own");
        assert!(!minimizable(&plain, primary), "nothing would carry it out");
        assert!(apply(&mut plain, primary, Some(WindowState::Minimized)).is_none());
        plain.entries.get_mut(&primary).expect("primary").frame = 32.0;
        assert!(!plain.entries[&primary].bar(plain.theme, true).minimize, "its frame button is greyed");

        let mut controls = State { controls: true, ..screen() };
        let primary = open(&mut controls, Grant { host: true, mode: Some(Mode::Fullscreen), ..Grant::default() });
        assert!(controls.entries[&primary].host && minimizable(&controls, primary), "the host window minimizes for it");
    }

    #[test]
    fn only_the_first_host_grant_sizes_the_host_window() {
        let mut s = screen();
        let free = Grant { size: Some([520.0, 680.0]), ..Grant::default() };
        assert_eq!(s.host_size(&free), None);
        let primary = Grant { host: true, mode: Some(Mode::Fullscreen), size: Some([520.0, 680.0]), ..Grant::default() };
        assert_eq!(s.host_size(&primary), Some([520.0, 680.0]));
        assert_eq!(s.host_size(&Grant { host: true, ..Grant::default() }), None);
        open(&mut s, primary);
        let again = Grant { host: true, mode: Some(Mode::Fullscreen), size: Some([300.0, 200.0]), ..Grant::default() };
        assert_eq!(s.host_size(&again), None);
    }

    #[test]
    fn only_the_first_host_grant_names_the_host_window() {
        let mut s = screen();
        let (desktop, _) = s.grant(Grant { desktop: true, ..Grant::default() });
        let free = open(&mut s, Grant::default());
        let primary = open(&mut s, Grant { host: true, mode: Some(Mode::Fullscreen), ..Grant::default() });
        let second = open(&mut s, Grant { host: true, ..Grant::default() });
        let primaries: Vec<bool> = [desktop, free, primary, second].iter().map(|id| s.entries[id].primary).collect();
        assert_eq!(primaries, [false, false, true, false]);
        s.grant(Grant { window: Some(primary), host: true, ..Grant::default() });
        assert!(s.entries[&primary].primary, "a later grant of the same window keeps it");
    }

    #[test]
    fn a_parent_must_be_another_open_window() {
        let mut s = screen();
        let (desktop, _) = s.grant(Grant { desktop: true, ..Grant::default() });
        let lone = open(&mut s, Grant { parent: Some(999), modal: true, ..Grant::default() });
        assert_eq!((s.entries[&lone].parent, s.entries[&lone].modal), (None, false));
        let on_desktop = open(&mut s, Grant { parent: Some(desktop), ..Grant::default() });
        assert_eq!(s.entries[&on_desktop].parent, None);
        let child = open(&mut s, Grant { parent: Some(lone), ..Grant::default() });
        open(&mut s, Grant { window: Some(lone), parent: Some(child), ..Grant::default() });
        assert_eq!(s.entries[&lone].parent, None);
        open(&mut s, Grant { window: Some(lone), parent: Some(lone), ..Grant::default() });
        assert_eq!(s.entries[&lone].parent, None);
    }

    #[test]
    fn a_new_monitor_rate_reaches_each_window_once() {
        let mut s = screen();
        let window = open(&mut s, Grant::default());
        let panel = open(&mut s, Grant { mode: Some(Mode::Pinned), ..Grant::default() });
        let ((link, got), (shared, _)) = (Link::pair(), Link::pair());
        s.entries.get_mut(&window).expect("window").link = Some(link);
        s.entries.get_mut(&panel).expect("panel").link = Some(shared);
        let links = s.set_refresh(Some(60.0)).expect("changed");
        assert_eq!(links.len(), 1, "a panel is drawn by its owner");
        links[0].send(crate::output::surface::Msg::Refresh(Some(60.0)));
        assert!(matches!(got.try_recv(), Ok(crate::output::surface::Msg::Refresh(Some(60.0)))));
        assert!(s.set_refresh(Some(60.0)).is_none(), "another monitor at the same rate");
        assert!(s.set_refresh(Some(144.0)).is_some());
        assert_eq!(s.refresh, Some(144.0));
    }
}
