use std::collections::{HashMap, HashSet};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use acde::gpu::{Backdrop, Effect, FilterEffect, Px, Scene, Shadow, wgpu};
use acde::model::{Inbox, Pacer};
use acde::render::{Bar, Decoration, Layer, Plane, RenderHandle};
use acde::vello::{Composer, Hole, Kept, Op, Overrides, Vello, vello};
use vello::kurbo::{Affine, Rect};
use vello::peniko::Color;

use crate::app::server;
use crate::output::compose::{Page, drain};
use crate::output::gpu::Gpu;
use crate::output::surface::{Msg, Shot};
use crate::output::vsync::Follower;
use crate::output::wide::{Widen, tag_png_p3};

const DEFAULT_HZ: f64 = 60.0;
const ALIGN: u32 = 16;
const REFRESH_SLACK: f64 = 0.9;
const IDLE_TRIM: Duration = Duration::from_secs(2);

pub(crate) fn pace(refresh: Option<f64>) -> Duration {
    Duration::from_secs_f64(REFRESH_SLACK / refresh.filter(|hz| *hz > 1.0).unwrap_or(DEFAULT_HZ))
}

struct Scratch {
    size: (u32, u32),
    view: wgpu::TextureView,
    drawn: bool,
    held: Option<Held>,
    wide: bool,
}

struct Held {
    kept: Kept,
    over: Vec<(Scene, Affine)>,
    above: Option<Option<wgpu::TextureView>>,
}

type Part = (Option<Backdrop>, Vec<Shadow>, Effect, Px);

pub(crate) struct Presenter {
    gpu: Arc<Gpu>,
    vello: Vello,
    composer: Composer,
    overrides: Overrides,
    render: RenderHandle,
    inbox: Arc<Inbox>,
    id: u32,
    size: (u32, u32),
    scale: f64,
    panels: HashMap<u32, u32>,
    targets: HashMap<u32, Arc<Page>>,
    unpublished: HashSet<u32>,
    captures: Vec<(mpsc::SyncSender<Result<Shot, String>>, Instant)>,
    scratch: HashMap<u32, Scratch>,
    pacer: Pacer,
    vsync: Option<Follower>,
    dirty: bool,
    bar: Bar,
    decoration: Option<Decoration>,
    overlay: Option<crate::shell::Overlay>,
    hovered: bool,
    menu: Option<acde::render::MenuList>,
    menu_closed: bool,
    trim_at: Option<Instant>,
    idle_at: Option<Instant>,
    velloed: bool,
    widen: Option<Arc<Widen>>,
}

impl Presenter {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        id: u32,
        gpu: Arc<Gpu>,
        size: (u32, u32),
        scale: f64,
        refresh: Option<f64>,
        vsync: Option<Follower>,
        bar: Bar,
        overlay: Option<crate::shell::Overlay>,
        render: RenderHandle,
        inbox: Arc<Inbox>,
    ) -> Result<Self, String> {
        let (vello, composer, overrides) = Self::drawing(&gpu)?;
        let mut pacer = Pacer::new(Some(pace(refresh)));
        pacer.set_synced(vsync.is_some());
        let vsync = vsync.filter(|_| pacer.synced());
        Ok(Self {
            gpu,
            vello,
            composer,
            overrides,
            render,
            inbox,
            id,
            size,
            scale,
            panels: HashMap::new(),
            targets: HashMap::new(),
            unpublished: HashSet::new(),
            captures: Vec::new(),
            scratch: HashMap::new(),
            pacer,
            vsync,
            dirty: true,
            decoration: (bar.height > 0.0).then(Decoration::new),
            bar,
            overlay,
            hovered: false,
            menu: None,
            menu_closed: false,
            trim_at: None,
            idle_at: None,
            velloed: false,
            widen: None,
        })
    }

    fn drawing(gpu: &Gpu) -> Result<(Vello, Composer, Overrides), String> {
        let vello = Vello::new(&gpu.shared.device, &gpu.shared.queue)?;
        let composer = Composer::new(&gpu.shared.device, &gpu.shared.queue);
        Ok((vello, composer, Overrides::from(gpu.shared.images.clone())))
    }

    fn renew(&mut self, gpu: Arc<Gpu>) {
        if Arc::ptr_eq(&gpu, &self.gpu) {
            return;
        }
        match Self::drawing(&gpu) {
            Ok((vello, composer, overrides)) => {
                (self.vello, self.composer, self.overrides, self.gpu) = (vello, composer, overrides, gpu);
                self.widen = None;
                self.targets.clear();
                self.scratch.clear();
                self.unpublished.clear();
                self.render.invalidate();
                self.dirty = true;
            }
            Err(e) => crate::output::gpu::give_up(&format!("window {} on the new GPU device: {e}", self.id)),
        }
    }

    pub fn run(&mut self, rx: &mpsc::Receiver<Msg>) {
        self.pacer.tell_size(&self.inbox, self.size, self.scale);
        while let Some(msgs) = drain(rx, self.wait()) {
            let (mut stop, mut beat) = (false, false);
            for msg in msgs {
                match msg {
                    Msg::Vsync => beat = true,
                    msg => stop |= self.handle(msg),
                }
            }
            if stop {
                break;
            }
            let tick = match beat {
                true => self.pacer.vsync(&self.inbox),
                false if self.pacer.wait() == Some(Duration::ZERO) => self.pacer.tick(&self.inbox),
                false => None,
            };
            if let Some(now) = tick {
                self.render.tick(now);
            }
            if self.dirty {
                self.paint();
            }
            self.answer_captures();
            if self.trim_at.is_some_and(|at| at <= Instant::now()) {
                self.trim();
            }
            if self.idle_at.is_some_and(|at| at <= Instant::now()) {
                self.idle_at = None;
                self.forget_held();
            }
            if let Some(vsync) = &self.vsync {
                vsync.want(self.pacer.wants());
            }
        }
        for (reply, _) in self.captures.drain(..) {
            let _ = reply.send(Err("the window is gone".to_owned()));
        }
        crate::output::hud::forget(self.id);
        if let Some(compositor) = server().and_then(|s| s.compositor()) {
            for id in self.targets.keys() {
                compositor.remove(*id);
            }
        }
    }

    fn handle(&mut self, msg: Msg) -> bool {
        match msg {
            Msg::Wake => self.dirty = true,
            Msg::Frame => self.pacer.want_frame = true,
            Msg::Resized(width, height, scale) => {
                self.size = (width.max(1), height.max(1));
                self.scale = scale;
                self.pacer.tell_size(&self.inbox, self.size, self.scale);
                self.invalidate();
                self.dirty = true;
            }
            Msg::Pointer(at) => {
                let s = self.scale;
                match at {
                    Some((x, y)) => self.render.pointer((x * s) as f32, (y * s) as f32),
                    None => self.render.pointer(-1.0, -1.0),
                }
            }
            Msg::Scroll(x, y, dx, dy) => {
                let s = self.scale;
                self.render.scroll_at((x * s) as f32, (y * s) as f32, dx * s, dy * s);
            }
            Msg::Panel(dom, window) => {
                match window {
                    Some(window) => _ = self.panels.insert(dom, window),
                    None => {
                        if let Some(window) = self.panels.remove(&dom) {
                            self.targets.remove(&window);
                            self.scratch.remove(&window);
                            self.unpublished.remove(&window);
                            if let Some(compositor) = server().and_then(|s| s.compositor()) {
                                compositor.remove(window);
                            }
                        }
                    }
                }
                self.invalidate();
                self.dirty = true;
            }
            Msg::Title(title) => {
                self.bar.title = title;
                self.invalidate();
                self.dirty = true;
            }
            Msg::Fullscreen(fullscreen) => {
                self.bar.fullscreen = fullscreen;
                self.invalidate();
                self.dirty = true;
            }
            Msg::Theme(theme) => {
                self.bar.theme = theme;
                self.invalidate();
                self.dirty = true;
            }
            Msg::Active(active) => {
                self.bar.active = active;
                self.invalidate();
                self.dirty = true;
            }
            Msg::PageDark(dark) => {
                self.bar.dark_page = dark;
                self.invalidate();
                self.dirty = true;
            }
            Msg::Menu(labels, open) => {
                self.menu_closed |= self.menu.is_some() && open.is_none();
                self.bar.menus = labels;
                self.bar.open = open.as_ref().map(|(index, _)| *index);
                self.menu = open.map(|(_, list)| list);
                self.invalidate();
                self.dirty = true;
            }
            Msg::Chrome(top, overlay) => {
                self.bar.height = overlay.map_or(top, |o| o.height);
                self.overlay = overlay;
                if self.bar.height > 0.0 && self.decoration.is_none() {
                    self.decoration = Some(Decoration::new());
                }
                if overlay.is_none() {
                    self.hovered = false;
                }
                self.forget_drawn();
                self.invalidate();
                self.dirty = true;
            }
            Msg::Hovered(on) => {
                self.hovered = on;
                self.forget_drawn();
                self.invalidate();
                self.dirty = true;
            }
            Msg::Refresh(hz) => {
                let pace = pace(hz);
                log::debug!(target: "perf::raster", "window {} pace ms={:.3}", self.id, pace.as_secs_f64() * 1000.0);
                self.pacer.set_refresh(Some(pace));
            }
            Msg::Capture(reply) => self.captures.push((reply, Instant::now() + crate::shell::CAPTURE_WAIT)),
            Msg::Device(gpu) => self.renew(gpu),
            Msg::Vsync => {}
            Msg::Stop => return true,
        }
        false
    }

    fn invalidate(&mut self) {
        self.render.invalidate();
        self.forget_held();
    }

    fn forget_drawn(&mut self) {
        if let Some(scratch) = self.scratch.get_mut(&self.id) {
            scratch.drawn = false;
        }
    }

    fn forget_held(&mut self) {
        for scratch in self.scratch.values_mut() {
            scratch.held = None;
        }
    }

    fn paint(&mut self) {
        if self.gpu.shared.gone() {
            return;
        }
        self.dirty = false;
        let Some(frame) = self.render.frame() else { return };
        if frame.commit == 0 {
            return;
        }
        self.pacer.animating = frame.animating;
        let started = Instant::now();
        self.velloed = false;
        let (decoration, size, over) = self.framed(Vec::new());
        let top = size.1 - self.size.1;
        if (self.menu.is_some() || std::mem::take(&mut self.menu_closed))
            && let Some(scratch) = self.scratch.get_mut(&self.id)
        {
            scratch.drawn = false;
        }
        let plane = Self::in_layers(frame.plane, frame.size);
        let base = if self.id == 0 { Color::TRANSPARENT } else { Color::WHITE };
        let mut result = self.layered(self.id, size, &plane, top, (decoration, over), base);
        for panel in frame.panels {
            let Some(&window) = self.panels.get(&panel.id) else { continue };
            let size = (panel.size.0.max(1), panel.size.1.max(1));
            let plane = Self::in_layers(panel.plane, panel.size);
            result = result.and_then(|drawn| Ok(self.layered(window, size, &plane, 0, (Vec::new(), None), Color::TRANSPARENT)? || drawn));
            Self::backdrop(window, &plane);
            Self::drawn(window, size);
        }
        let drawn = result.unwrap_or_else(|e| {
            log::warn!("web window: {e}");
            true
        });
        if self.velloed {
            self.trim_at = Some(Instant::now() + IDLE_TRIM);
        }
        if drawn {
            self.idle_at = Some(Instant::now() + IDLE_TRIM);
        }
        if let Some(compositor) = server().and_then(|s| s.compositor()).filter(|_| drawn) {
            compositor.dirty();
        }
        let raster = acde::log::since_ms(started);
        crate::output::hud::frame(self.id, raster);
        log::debug!(target: "perf::raster", "surface ms={raster:.3}");
    }

    fn in_layers(mut plane: Plane, (width, height): (u32, u32)) -> Plane {
        if plane.layers.is_empty() {
            let drawing = std::mem::take(&mut plane.drawing);
            let bounds = Some(Rect::new(0.0, 0.0, f64::from(width), f64::from(height)));
            plane.layers.push(Layer { drawing, bounds, areas: Vec::new(), backdrop: None, filter: None });
        }
        plane
    }

    fn drawn(window: u32, size: (u32, u32)) {
        let Some(server) = server() else { return };
        let mut state = server.state();
        let scale = state.screen[2];
        if let Some(entry) = state.entries.get_mut(&window) {
            entry.drawn = size;
            crate::shell::State::place_when_drawn(entry, scale);
        }
    }

    fn backdrop(window: u32, plane: &Plane) {
        let backdrop = plane
            .layers
            .iter()
            .filter_map(|l| l.backdrop.as_ref())
            .map(|b| {
                let r = b.bounds.intersect(b.clip);
                (
                    [r.x0.floor(), r.y0.floor(), r.width().ceil().max(0.0), r.height().ceil().max(0.0)],
                    [b.radius(), b.blur(), f64::from(b.saturate()), f64::from(b.brightness()), b.exponent()],
                )
            })
            .filter(|([.., w, h], _)| *w > 0.0 && *h > 0.0)
            .max_by(|([.., aw, ah], _), ([.., bw, bh], _)| (aw * ah).total_cmp(&(bw * bh)));
        let Some(server) = server() else { return };
        if let Some(entry) = server.state().entries.get_mut(&window) {
            entry.backdrop = backdrop;
        }
    }

    fn framed(&mut self, page: Vec<(Scene, Affine)>) -> (Vec<(Scene, Affine)>, (u32, u32), Option<Px>) {
        let Some(decoration) = self.decoration.as_mut().filter(|_| self.bar.height > 0.0) else { return (page, self.size, None) };
        let bar = Bar { width: f64::from(self.size.0) / self.scale, scale: self.scale, ..self.bar.clone() };
        if let Some(overlay) = self.overlay {
            let mut scenes = page;
            let over = decoration.controls_rect(&bar, &overlay.controls).filter(|_| !bar.fullscreen).map(|[x, y, w, h]| {
                let s = self.scale;
                let (x0, y0) = ((x * s).floor(), (y * s).floor());
                Px { x: x0 as i32, y: y0 as i32, w: ((x + w) * s).ceil() as i32 - x0 as i32, h: ((y + h) * s).ceil() as i32 - y0 as i32 }
            });
            if over.is_some() {
                scenes.push((decoration.controls(&bar, &overlay.controls, self.hovered), Affine::IDENTITY));
            }
            return (scenes, self.size, over);
        }
        let (_, top) = bar.pixels();
        let down = Affine::translate((0.0, f64::from(top)));
        let mut scenes: Vec<(Scene, Affine)> = page.into_iter().map(|(scene, place)| (scene, down * place)).collect();
        scenes.push((decoration.scene(&bar), Affine::IDENTITY));
        let labels = decoration.menu_labels(&bar);
        let place = match (&self.menu, bar.open.and_then(|i| labels.get(i))) {
            (Some(list), Some(&[x, ..])) => {
                let (scene, place) = decoration.menu_list(&bar, list, x, bar.height);
                scenes.push((scene, Affine::IDENTITY));
                Some(place)
            }
            _ => None,
        };
        if let Some(server) = server()
            && let Some(e) = server.state().entries.get_mut(&self.id)
        {
            e.menu_labels = labels;
            e.menu_place = place;
        }
        (scenes, (self.size.0, self.size.1 + top), Some(Px { x: 0, y: 0, w: self.size.0 as i32, h: top as i32 }))
    }

    fn wait(&self) -> Option<Duration> {
        let now = Instant::now();
        let capture = self.captures.iter().map(|(_, deadline)| deadline.saturating_duration_since(now)).min();
        let trim = self.trim_at.map(|at| at.saturating_duration_since(now));
        let idle = self.idle_at.map(|at| at.saturating_duration_since(now));
        [self.pacer.wait(), capture, trim, idle].into_iter().flatten().min()
    }

    fn trim(&mut self) {
        self.trim_at = None;
        if self.gpu.shared.gone() {
            return;
        }
        self.composer.trim();
        if let Err(e) = self.vello.trim() {
            log::warn!("web window {}: dropping vello's buffers: {e}", self.id);
        }
    }

    fn answer_captures(&mut self) {
        if self.captures.is_empty() {
            return;
        }
        let drawn = self.targets.contains_key(&self.id);
        let now = Instant::now();
        let (due, waiting): (Vec<_>, Vec<_>) = std::mem::take(&mut self.captures).into_iter().partition(|(_, deadline)| drawn || *deadline <= now);
        self.captures = waiting;
        for (reply, _) in due {
            let _ = reply.send(self.capture());
        }
    }

    fn capture(&self) -> Result<Shot, String> {
        let page = self.targets.get(&self.id).ok_or("the window has not drawn a frame yet")?;
        let (width, height) = page.size;
        let rgba = self.gpu.shared.read(&page.texture, [0, 0, width, height])?;
        let png = acde::render::encode_png(width, height, &rgba).ok_or("png encoding failed")?;
        let png = if page.p3.load(std::sync::atomic::Ordering::Relaxed) { tag_png_p3(png) } else { png };
        Ok(Shot { width, height, png })
    }

    fn target(&mut self, window: u32, size: (u32, u32)) -> wgpu::TextureView {
        if let Some(page) = self.targets.get(&window).filter(|p| p.size == size) {
            return page.view.clone();
        }
        let usage = wgpu::TextureUsages::STORAGE_BINDING
            | wgpu::TextureUsages::TEXTURE_BINDING
            | wgpu::TextureUsages::RENDER_ATTACHMENT
            | wgpu::TextureUsages::COPY_SRC
            | wgpu::TextureUsages::COPY_DST;
        let texture = acde::gpu::texture(&self.gpu.shared.device, size, usage, "acde host page");
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let page = Arc::new(Page { size, view: view.clone(), texture, straight: true.into(), p3: false.into(), owner: self.gpu.shared.clone() });
        self.targets.insert(window, page);
        self.unpublished.insert(window);
        view
    }

    fn publish(&mut self, window: u32) {
        if !self.unpublished.remove(&window) {
            return;
        }
        if let (Some(compositor), Some(page)) = (server().and_then(|s| s.compositor()), self.targets.get(&window)) {
            compositor.page(window, page.clone());
        }
    }

    fn straight(&self, window: u32, straight: bool) {
        if let Some(page) = self.targets.get(&window) {
            page.straight.store(straight, std::sync::atomic::Ordering::Relaxed);
        }
    }

    fn layered(
        &mut self,
        window: u32,
        size: (u32, u32),
        plane: &Plane,
        top: u32,
        (over, over_area): (Vec<(Scene, Affine)>, Option<Px>),
        base: Color,
    ) -> Result<bool, String> {
        self.target(window, size);
        let page = self.targets[&window].clone();
        let shared = self.gpu.shared.clone();
        let full = Px::sized(size);
        let dy = f64::from(top);
        let parts: Vec<_> = plane.layers.iter().map(|layer| (layer, Self::part(layer, dy as f32))).collect();
        let wide = Self::wide_hole(&parts, &shared, top, size);
        if let Some(scratch) = self.scratch.get_mut(&window).filter(|s| s.wide != wide.is_some()) {
            scratch.drawn = false;
            scratch.held = None;
        }
        let fresh = self.scratch.get(&window).is_none_or(|s| s.size != size || !s.drawn);
        let view = self.scratch(window, size);
        let region = if fresh { None } else { Self::region(plane, &parts, top, full) };
        let target = region.unwrap_or(full);
        if target.area() == 0 {
            return Ok(false);
        }
        if let Some(scratch) = self.scratch.get_mut(&window) {
            scratch.drawn = false;
        }
        let mut encoder = shared.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("acde host layers") });
        let (started, mut redrawn) = (Instant::now(), 0);
        let room = self.composer.layer_view(size).texture().size();
        let jobs: Vec<Option<(Px, Px)>> = parts
            .iter()
            .map(|(_, (_, shadows, effect, bounds))| {
                let clip = bounds.intersection(target)?;
                Some((clip, bounds.intersection(target.grown(effect.reach(shadows)))?.intersection(full)?))
            })
            .collect();
        let mut scenes: Vec<Option<Scene>> = parts
            .iter()
            .zip(&jobs)
            .map(|((layer, _), job)| {
                let [ox, oy, w, h] = job.as_ref()?.1.xywh();
                let (x, y) = (f64::from(ox), f64::from(oy));
                Some(layer.drawing.scene_for(Rect::new(x, y - dy, x + f64::from(w), y + f64::from(h) - dy))).filter(|scene| !scene.commands.is_empty())
            })
            .collect();
        let clear_of_over = |hole: &Hole| {
            let [x, y, w, h] = hole.rect;
            over_area.is_none_or(|area| !area.overlaps(Px { x: x as i32, y: (y + top) as i32, w: w as i32, h: h as i32 }))
        };
        if let Some(hole) = Self::hole(fresh, &parts, &scenes, &shared, top, full.intersection(target)).filter(clear_of_over) {
            if let Some(scene) = &scenes[0]
                && self.canvas_only(window, &page, &view, scene, &hole, top, &over, wide.is_some())?
            {
                return Ok(true);
            }
        } else if let Some(scratch) = self.scratch.get_mut(&window) {
            scratch.held = None;
        }
        let [r, g, b, a] = base.components;
        self.composer.fill_rects(&mut encoder, &view, [r * a, g * a, b * a, a], [target.xywh()]);
        let gap = parts.iter().flat_map(|(_, (_, shadows, ..))| shadows).map(|s| (3.0 * s.blur).ceil() as u32).max().unwrap_or(0);
        let slots = Self::pack(
            scenes.iter().zip(&jobs).map(|(scene, job)| scene.as_ref().and(job.as_ref()).map(|(_, drawn)| drawn.xywh())),
            (room.width, room.height),
            gap,
        );
        let (mut atlas, mut extent, mut blurred) = (None, (1, 1), Vec::<(u32, wgpu::TextureView)>::new());
        let mut ops = Vec::new();
        for (i, (_, (backdrop, shadows, effect, _))) in parts.iter().enumerate() {
            if let Some(backdrop) = backdrop.as_ref().filter(|b| Px::covering(b.rect).overlaps(target)) {
                self.composer.draw(&mut encoder, &view, &std::mem::take(&mut ops));
                self.composer.backdrop(&mut encoder, &view, backdrop);
            }
            let (Some((clip, drawn)), Some((batch, at))) = (jobs[i], slots[i]) else { continue };
            if atlas != Some(batch) {
                atlas = Some(batch);
                self.composer.draw(&mut encoder, &view, &std::mem::take(&mut ops));
                self.flush(&mut encoder);
                let canvas = self.composer.layer_view(size);
                (extent, blurred) = ((1, 1), Vec::new());
                let mut items = Vec::new();
                for (j, slot) in slots.iter().enumerate() {
                    let (Some((b, [sx, sy])), Some((_, drawn)), Some(mut scene)) = (slot, jobs[j], scenes[j].take()) else { continue };
                    if *b != batch {
                        scenes[j] = Some(scene);
                        continue;
                    }
                    let [ox, oy, w, h] = drawn.xywh();
                    extent = (extent.0.max(sx + w), extent.1.max(sy + h));
                    let (sx, sy) = (f64::from(*sx), f64::from(*sy));
                    let place = Affine::translate((sx - f64::from(ox), sy + dy - f64::from(oy)));
                    // a page drawn before a device loss can still name images of the old device until it draws again
                    acde::vello::clear_stale_images(&mut scene, &self.gpu.shared);
                    items.push((scene, place, Some(Rect::new(sx, sy, sx + f64::from(w), sy + f64::from(h)))));
                    redrawn += 1;
                }
                self.velloed = true;
                self.vello.render_clipped(items, &mut self.overrides, &canvas, extent, Color::TRANSPARENT, Some(&shared))?;
            }
            let [ox, oy, ..] = drawn.xywh();
            for shadow in shadows {
                let sigma = shadow.blur.to_bits();
                let tag = match blurred.iter().position(|(s, _)| *s == sigma) {
                    Some(tag) => tag,
                    None => {
                        let Some(view) = self.composer.blur_layers(&mut encoder, extent, shadow.blur, blurred.len() as u32) else { continue };
                        blurred.push((sigma, view));
                        blurred.len() - 1
                    }
                };
                ops.push(Op::Shadow { shadow: *shadow, rect: drawn.xywh(), at, clip: clip.xywh(), blurred: blurred[tag].1.clone() });
            }
            match effect.is_none() {
                true => ops.push(Op::Place { origin: [ox, oy], at, clip: clip.xywh() }),
                false => {
                    self.composer.draw(&mut encoder, &view, &std::mem::take(&mut ops));
                    self.composer.filtered(&mut encoder, &view, effect, drawn.xywh(), at, clip.xywh());
                }
            }
        }
        self.composer.draw(&mut encoder, &view, &ops);
        if !over.is_empty() && over_area.is_some_and(|area| area.overlaps(target)) {
            self.flush(&mut encoder);
            let canvas = self.composer.layer_view(size);
            let mut over = over;
            for (scene, _) in &mut over {
                acde::vello::clear_stale_images(scene, &self.gpu.shared);
            }
            self.velloed = true;
            self.vello.render(over, &mut self.overrides, &canvas, size, Color::TRANSPARENT, Some(&shared))?;
            self.composer.place(&mut encoder, &view, [0, 0], [0, 0], target.xywh());
        }
        let [x, y, w, h] = target.xywh();
        match &wide {
            Some((hole, scene)) => {
                self.widen_page(&mut encoder, &page, &view, target.xywh(), hole, scene, top)?;
            }
            None => {
                let at = wgpu::Origin3d { x, y, z: 0 };
                encoder.copy_texture_to_texture(
                    wgpu::TexelCopyTextureInfo { texture: view.texture(), mip_level: 0, origin: at, aspect: wgpu::TextureAspect::All },
                    wgpu::TexelCopyTextureInfo { texture: &page.texture, mip_level: 0, origin: at, aspect: wgpu::TextureAspect::All },
                    wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
                );
            }
        }
        self.flush(&mut encoder);
        page.p3.store(wide.is_some(), std::sync::atomic::Ordering::Relaxed);
        self.straight(window, false);
        self.composer.end_frame();
        self.publish(window);
        if let Some(scratch) = self.scratch.get_mut(&window) {
            scratch.drawn = true;
            scratch.wide = wide.is_some();
        }
        let ms = acde::log::since_ms(started);
        log::debug!(target: "perf::layers", "window={window} region={:?} layers={redrawn}/{} wide={} ms={ms:.3}", target.xywh(), parts.len(), wide.is_some());
        Ok(true)
    }

    fn hole(fresh: bool, parts: &[(&Layer, Part)], scenes: &[Option<Scene>], shared: &acde::gpu::Gpu, top: u32, target: Option<Px>) -> Option<Hole> {
        let ([(_, (None, shadows, effect, _))], [Some(scene)], Some(target)) = (parts, scenes, target) else { return None };
        if fresh || !shadows.is_empty() || !effect.is_none() {
            return None;
        }
        let hole = Hole::find(scene, &shared.images)?;
        let [x, y, w, h] = hole.rect;
        let rect = Px { x: x as i32, y: (y + top) as i32, w: w as i32, h: h as i32 };
        target.contains(rect).then_some(hole)
    }

    #[allow(clippy::too_many_arguments)]
    fn canvas_only(
        &mut self,
        window: u32,
        page: &Page,
        view: &wgpu::TextureView,
        scene: &Scene,
        hole: &Hole,
        top: u32,
        over: &[(Scene, Affine)],
        wide: bool,
    ) -> Result<bool, String> {
        let shared = self.gpu.shared.clone();
        let Some(scratch) = self.scratch.get_mut(&window) else { return Ok(false) };
        let mut held = match scratch.held.take() {
            Some(held) if held.over == over && held.kept.matches(scene, hole, &shared.images) => held,
            _ => {
                scratch.held = Some(Held { kept: hole.keep(scene, &shared.images), over: over.to_vec(), above: None });
                return Ok(false);
            }
        };
        let (started, [x, y, w, h]) = (Instant::now(), hole.rect);
        let at = [x, y + top];
        if held.above.is_none() {
            let above = match hole.above(scene) {
                None => None,
                Some(mut above) => {
                    acde::vello::clear_stale_images(&mut above, &shared);
                    let usage = wgpu::TextureUsages::STORAGE_BINDING
                        | wgpu::TextureUsages::TEXTURE_BINDING
                        | wgpu::TextureUsages::COPY_SRC
                        | wgpu::TextureUsages::COPY_DST;
                    let texture = acde::gpu::texture(&shared.device, (w, h), usage, "acde host above");
                    let target = texture.create_view(&wgpu::TextureViewDescriptor::default());
                    let place = Affine::translate((-f64::from(x), -f64::from(y)));
                    self.velloed = true;
                    self.vello.render(vec![(above, place)], &mut self.overrides, &target, (w, h), Color::TRANSPARENT, Some(&shared))?;
                    Some(target)
                }
            };
            held.above = Some(above);
        }
        let mut encoder = shared.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("acde host canvas") });
        let generation = hole.image.generation();
        let extent = wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 };
        let origin = wgpu::Origin3d { x: at[0], y: at[1], z: 0 };
        encoder.copy_texture_to_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &hole.image.texture,
                mip_level: 0,
                origin: wgpu::Origin3d { x: hole.texel[0], y: hole.texel[1], z: 0 },
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyTextureInfo { texture: view.texture(), mip_level: 0, origin, aspect: wgpu::TextureAspect::All },
            extent,
        );
        if let Some(Some(above)) = &held.above {
            self.composer.place_from(&mut encoder, view, above, at, [at[0], at[1], w, h]);
        }
        match hole.image.wide().filter(|_| wide) {
            Some(raw) => {
                Self::copy_raw(&mut encoder, &raw, hole, &page.texture, top, [at[0], at[1], w, h]);
                if let Some(Some(above)) = &held.above {
                    self.widener().draw(&mut encoder, above, &page.view, [0, 0], [at[0], at[1], w, h], true);
                }
            }
            None => encoder.copy_texture_to_texture(
                wgpu::TexelCopyTextureInfo { texture: view.texture(), mip_level: 0, origin, aspect: wgpu::TextureAspect::All },
                wgpu::TexelCopyTextureInfo { texture: &page.texture, mip_level: 0, origin, aspect: wgpu::TextureAspect::All },
                extent,
            ),
        }
        self.flush(&mut encoder);
        hole.image.mark_copied(generation);
        self.straight(window, false);
        self.composer.end_frame();
        self.publish(window);
        let above = matches!(held.above, Some(Some(_)));
        if let Some(scratch) = self.scratch.get_mut(&window) {
            scratch.drawn = true;
            scratch.held = Some(held);
            scratch.wide = wide;
        }
        let ms = acde::log::since_ms(started);
        log::debug!(target: "perf::layers", "window={window} canvas {:?} above={above} ms={ms:.3}", [at[0], at[1], w, h]);
        Ok(true)
    }

    fn wide_hole(parts: &[(&Layer, Part)], shared: &acde::gpu::Gpu, top: u32, (w, h): (u32, u32)) -> Option<(Hole, Scene)> {
        if !shared.images.any_wide() {
            return None;
        }
        let [(layer, (None, shadows, effect, _))] = parts else { return None };
        if !shadows.is_empty() || !effect.is_none() {
            return None;
        }
        let dy = f64::from(top);
        let scene = layer.drawing.scene_for(Rect::new(0.0, -dy, f64::from(w), f64::from(h) - dy));
        let hole = Hole::find(&scene, &shared.images)?;
        hole.image.wide()?;
        Some((hole, scene))
    }

    fn widener(&mut self) -> Arc<Widen> {
        let device = &self.gpu.shared.device;
        if self.widen.as_ref().is_none_or(|w| !w.same_device(device)) {
            self.widen = Some(Arc::new(Widen::new(device, &self.gpu.shared.queue)));
        }
        self.widen.clone().unwrap_or_else(|| unreachable!())
    }

    fn copy_raw(encoder: &mut wgpu::CommandEncoder, raw: &wgpu::Texture, hole: &Hole, page: &wgpu::Texture, top: u32, part: [u32; 4]) {
        let [x, y, w, h] = part;
        let (tx, ty) = (hole.texel[0] + x - hole.rect[0], hole.texel[1] + y - top - hole.rect[1]);
        if raw.width() < tx + w || raw.height() < ty + h {
            return;
        }
        encoder.copy_texture_to_texture(
            wgpu::TexelCopyTextureInfo { texture: raw, mip_level: 0, origin: wgpu::Origin3d { x: tx, y: ty, z: 0 }, aspect: wgpu::TextureAspect::All },
            wgpu::TexelCopyTextureInfo { texture: page, mip_level: 0, origin: wgpu::Origin3d { x, y, z: 0 }, aspect: wgpu::TextureAspect::All },
            wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn widen_page(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        page: &Page,
        view: &wgpu::TextureView,
        target: [u32; 4],
        hole: &Hole,
        scene: &Scene,
        top: u32,
    ) -> Result<(), String> {
        let widen = self.widener();
        widen.draw(encoder, view, &page.view, [target[0], target[1]], target, false);
        let Some(raw) = hole.image.wide() else { return Ok(()) };
        let [hx, hy, hw, hh] = hole.rect;
        let canvas = Px { x: hx as i32, y: (hy + top) as i32, w: hw as i32, h: hh as i32 };
        let Some(part) = canvas.intersection(Px { x: target[0] as i32, y: target[1] as i32, w: target[2] as i32, h: target[3] as i32 }) else { return Ok(()) };
        let [x, y, w, h] = part.xywh();
        Self::copy_raw(encoder, &raw, hole, &page.texture, top, [x, y, w, h]);
        if let Some(mut above) = hole.above(scene) {
            let shared = self.gpu.shared.clone();
            acde::vello::clear_stale_images(&mut above, &shared);
            let usage =
                wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::COPY_DST;
            let texture = acde::gpu::texture(&shared.device, (w, h), usage, "acde host above");
            let target = texture.create_view(&wgpu::TextureViewDescriptor::default());
            self.velloed = true;
            let place = Affine::translate((-f64::from(x), -f64::from(y) + f64::from(top)));
            self.vello.render(vec![(above, place)], &mut self.overrides, &target, (w, h), Color::TRANSPARENT, Some(&shared))?;
            widen.draw(encoder, &target, &page.view, [0, 0], [x, y, w, h], true);
        }
        Ok(())
    }

    fn region(plane: &Plane, parts: &[(&Layer, Part)], top: u32, full: Px) -> Option<Px> {
        let dy = top as f32;
        let damaged = |r: &acde::render::Rect| Px::covering([r.x as f32 - 1.0, r.y as f32 - 1.0 + dy, r.width as f32 + 2.0, r.height as f32 + 2.0]);
        let rects: Vec<Px> = match plane.damage_rects.iter().filter(|r| r.width > 0.0 && r.height > 0.0).map(damaged).collect::<Vec<_>>() {
            rects if rects.is_empty() && plane.damage.width > 0.0 && plane.damage.height > 0.0 => vec![damaged(&plane.damage)],
            rects => rects,
        };
        let Some(mut region) = rects.into_iter().reduce(Px::union).and_then(|r| r.intersection(full)) else { return Some(Px::default()) };
        let reads: Vec<Px> = parts.iter().filter_map(|(_, (b, ..))| b.as_ref().and_then(|b| Px::covering(b.rect).intersection(full))).collect();
        let mut grew = true;
        while grew {
            grew = false;
            for read in &reads {
                if region.overlaps(*read) && !region.contains(*read) {
                    region = region.union(*read);
                    grew = true;
                }
            }
        }
        (region.area() * 2 < full.area()).then_some(region)
    }

    fn pack(rects: impl Iterator<Item = Option<[u32; 4]>>, (width, height): (u32, u32), gap: u32) -> Vec<Option<(usize, [u32; 2])>> {
        let next = |v: u32| (v + gap).next_multiple_of(ALIGN);
        let (mut batch, mut x, mut y, mut row) = (0, 0, 0, 0);
        rects
            .map(|rect| {
                let [_, _, w, h] = rect?;
                if x + w > width {
                    (x, y, row) = (0, next(y + row), 0);
                }
                if y + h > height {
                    (batch, x, y, row) = (batch + 1, 0, 0, 0);
                }
                let at = [x, y];
                (x, row) = (next(x + w), row.max(h));
                Some((batch, at))
            })
            .collect()
    }

    fn scratch(&mut self, window: u32, size: (u32, u32)) -> wgpu::TextureView {
        if self.scratch.get(&window).is_none_or(|s| s.size != size) {
            let usage = wgpu::TextureUsages::STORAGE_BINDING
                | wgpu::TextureUsages::TEXTURE_BINDING
                | wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::COPY_SRC
                | wgpu::TextureUsages::COPY_DST;
            let texture = acde::gpu::texture(&self.gpu.shared.device, size, usage, "acde host layers");
            let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
            self.scratch.insert(window, Scratch { size, view, drawn: false, held: None, wide: false });
        }
        self.scratch[&window].view.clone()
    }

    fn flush(&mut self, encoder: &mut wgpu::CommandEncoder) {
        let shared = &self.gpu.shared;
        self.composer.flush();
        let done = std::mem::replace(encoder, shared.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("acde host layers") }));
        shared.submit([done.finish()]);
    }

    fn part(layer: &Layer, dy: f32) -> Part {
        let backdrop = layer.backdrop.as_ref().map(|b| b.compose().moved((0.0, dy)));
        let mut shadows = Vec::new();
        let mut effect = Effect::default();
        for (e, scale) in layer.filter.iter().flat_map(|f| f.filter.effects().iter().map(|e| (e, f.scale as f32))) {
            match e {
                FilterEffect::DropShadow(d) => {
                    shadows.push(Shadow { dx: d.dx * scale, dy: d.dy * scale, blur: d.std_deviation * scale, color: d.color.components })
                }
                FilterEffect::GaussianBlur(g) => effect.blur(g.std_deviation * scale),
                FilterEffect::ColorMatrix(m) => effect.matrix(m.0),
            }
        }
        let cover = |r: &Rect| Px::covering([r.x0 as f32 - 1.0, r.y0 as f32 - 1.0 + dy, r.width() as f32 + 2.0, r.height() as f32 + 2.0]);
        let bounds = match (&layer.filter, &layer.bounds) {
            (Some(f), _) => cover(&f.bounds),
            (None, Some(b)) => cover(b),
            (None, None) => Px::default(),
        };
        (backdrop, shadows, effect, bounds)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pace_follows_the_monitor_rate() {
        assert_eq!(pace(Some(144.0)), Duration::from_secs_f64(0.9 / 144.0));
        assert_eq!(pace(Some(60.0)), Duration::from_secs_f64(0.9 / 60.0));
        assert_eq!(pace(None), pace(Some(60.0)));
        assert_eq!(pace(Some(1.0)), pace(Some(60.0)), "1 Hz means the driver's default mode");
    }
}
