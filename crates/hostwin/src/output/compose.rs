use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use acde::gpu::wgpu;

use crate::app::server;
use crate::output::decor::{MadeKey, NinePipeline, ShadowPipeline};
use crate::output::gpu::{Gpu, guarded};

const SHADER: &str = r"
struct Place {
    screen: vec2<f32>,
    origin: vec2<f32>,
    size: vec2<f32>,
    pad: vec2<f32>,
    look: vec4<f32>,
    corner: vec4<f32>,
}

@group(0) @binding(0) var page: texture_2d<f32>;
@group(0) @binding(1) var<uniform> place: Place;

@vertex
fn vs_quad(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let corner = vec2<f32>(f32(i & 1u), f32((i >> 1u) & 1u));
    let p = place.origin + corner * place.size;
    return vec4<f32>(p.x / place.screen.x * 2.0 - 1.0, 1.0 - p.y / place.screen.y * 2.0, 0.0, 1.0);
}

@fragment
fn fs_quad(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let size = vec2<i32>(textureDimensions(page));
    let p = clamp(vec2<i32>(floor((at.xy - place.origin) / place.look.x)), vec2<i32>(0, 0), size - vec2<i32>(1, 1));
    var c = textureLoad(page, p, 0);
    if (place.pad.y > 0.5) {
        if (place.pad.x > 0.5) {
            c = vec4<f32>(to_p3(c.rgb), c.a);
        } else if (c.a > 0.0) {
            c = vec4<f32>(to_p3(c.rgb / c.a) * c.a, c.a);
        }
    }
    let shaped = place.look.y * window_coverage(at.xy, place.origin, place.size, place.corner);
    return select(c, vec4<f32>(c.rgb * c.a, c.a), place.pad.x > 0.5) * shaped;
}
";

const DUMP_DELAY: Duration = Duration::from_millis(300);
const MOTION_TICK: Duration = Duration::from_millis(4);
const PLACE_BYTES: u64 = 64;
const SCREENSHOT_WAIT: Duration = Duration::from_secs(10);
const RETRY: Duration = Duration::from_millis(50);
const FAULT_AT: u64 = 3;
const OFFSCREEN: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
const METER_EVERY: Duration = Duration::from_millis(100);
const METER_IDLE: Duration = Duration::from_millis(500);
const METER_MARGIN: f64 = 8.0;
const BANNER_MARGIN: f64 = 8.0;
const BANNER_MIN_WIDTH: f64 = 120.0;
const BACKGROUND: wgpu::Color = wgpu::Color { r: 0.12, g: 0.12, b: 0.13, a: 1.0 };
const BARE_DESKTOP: wgpu::Color = wgpu::Color::WHITE;

pub(crate) struct Page {
    pub size: (u32, u32),
    pub view: wgpu::TextureView,
    pub texture: wgpu::Texture,
    pub straight: std::sync::atomic::AtomicBool,
    pub p3: std::sync::atomic::AtomicBool,
    pub owner: Arc<acde::gpu::Gpu>,
}

struct Place {
    screen: (u32, u32),
    origin: [f64; 2],
    size: [f64; 2],
    straight: bool,
    convert: bool,
    scale: f32,
    opacity: f32,
    corner: [f32; 2],
}

impl Place {
    fn plain(screen: (u32, u32), origin: [f64; 2], size: [f64; 2], convert: bool) -> Self {
        Self { screen, origin, size, straight: false, convert, scale: 1.0, opacity: 1.0, corner: [0.0, 2.0] }
    }

    fn write(&self, queue: &wgpu::Queue, buffer: &wgpu::Buffer) {
        let flag = |on: bool| f32::from(u8::from(on));
        let values = [
            self.screen.0 as f32,
            self.screen.1 as f32,
            self.origin[0] as f32,
            self.origin[1] as f32,
            self.size[0] as f32,
            self.size[1] as f32,
            flag(self.straight),
            flag(self.convert),
            self.scale,
            self.opacity,
            0.0,
            0.0,
            self.corner[0],
            self.corner[1],
            0.0,
            0.0,
        ];
        let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_ne_bytes()).collect();
        queue.write_buffer(buffer, 0, &bytes);
    }
}

pub(crate) fn bare_desktop(shown: &[&Layer]) -> bool {
    shown.iter().any(|l| l.id == 0) && !shown.iter().any(|l| l.background)
}

pub(crate) struct Layer {
    pub id: u32,
    pub rect: [f64; 4],
    pub backdrop: Option<([f64; 4], [f64; 5])>,
    pub material: Option<acde::render::WindowMaterial>,
    pub frame: f64,
    pub look: acde::model::Look,
    pub background: bool,
    pub decor: Option<crate::output::decor::Decor>,
}

struct Canvas {
    size: (u32, u32),
    texture: wgpu::Texture,
    _place: wgpu::Buffer,
    bind: wgpu::BindGroup,
}

type ShotReply = mpsc::SyncSender<Result<(u32, u32), String>>;

enum Msg {
    Page(u32, Arc<Page>),
    Remove(u32),
    Dirty,
    Resized(u32, u32),
    Screenshot(PathBuf, ShotReply),
    Capture(mpsc::SyncSender<Result<crate::output::surface::Shot, String>>),
    CaptureWindow(u32, mpsc::SyncSender<Result<Option<crate::output::surface::Shot>, String>>),
    Release(mpsc::SyncSender<()>),
    Device(Arc<Gpu>, Option<wgpu::Surface<'static>>),
    Stop,
}

#[derive(Clone)]
pub(crate) struct Compositor(mpsc::Sender<Msg>);

impl Compositor {
    pub fn page(&self, id: u32, page: Arc<Page>) {
        let _ = self.0.send(Msg::Page(id, page));
    }

    pub fn remove(&self, id: u32) {
        let _ = self.0.send(Msg::Remove(id));
    }

    pub fn dirty(&self) {
        let _ = self.0.send(Msg::Dirty);
    }

    pub fn resized(&self, size: (u32, u32)) {
        let _ = self.0.send(Msg::Resized(size.0, size.1));
    }

    pub fn screenshot(&self, path: PathBuf) -> Result<(u32, u32), String> {
        let (reply, got) = mpsc::sync_channel(1);
        self.0.send(Msg::Screenshot(path, reply)).map_err(|_| "the compositor has stopped".to_owned())?;
        got.recv_timeout(SCREENSHOT_WAIT).map_err(|_| "the compositor did not answer".to_owned())?
    }

    pub fn capture(&self) -> Result<crate::output::surface::Shot, String> {
        let (reply, got) = mpsc::sync_channel(1);
        self.0.send(Msg::Capture(reply)).map_err(|_| "the compositor has stopped".to_owned())?;
        got.recv_timeout(SCREENSHOT_WAIT).map_err(|_| "the compositor did not answer".to_owned())?
    }

    pub fn capture_window(&self, window: u32) -> Result<Option<crate::output::surface::Shot>, String> {
        let (reply, got) = mpsc::sync_channel(1);
        self.0.send(Msg::CaptureWindow(window, reply)).map_err(|_| "the compositor has stopped".to_owned())?;
        got.recv_timeout(SCREENSHOT_WAIT).map_err(|_| "the compositor did not answer".to_owned())?
    }

    pub fn release(&self) {
        let (reply, got) = mpsc::sync_channel(1);
        if self.0.send(Msg::Release(reply)).is_ok() {
            let _ = got.recv_timeout(SCREENSHOT_WAIT);
        }
    }

    pub fn device(&self, gpu: Arc<Gpu>, surface: Option<wgpu::Surface<'static>>) {
        let _ = self.0.send(Msg::Device(gpu, surface));
    }

    pub fn stop(&self) {
        let _ = self.0.send(Msg::Stop);
    }
}

struct Meter {
    hud: acde::render::Hud,
    vello: acde::vello::Vello,
    overrides: acde::vello::Overrides,
    layer: Bound,
    scale: f64,
    drawn: Option<Instant>,
    idle_at: Option<Instant>,
}

struct Banners {
    hud: acde::render::Hud,
    vello: acde::vello::Vello,
    overrides: acde::vello::Overrides,
    shown: Vec<Banner>,
}

struct Banner {
    above: Option<u32>,
    key: (String, Vec<String>, (u32, u32)),
    offset: [f64; 2],
    layer: Bound,
}

struct Wanted {
    above: Option<u32>,
    failure: crate::output::banner::Failure,
    origin: [f64; 2],
    at: [f64; 2],
    width: f64,
}

struct Bound {
    page: Arc<Page>,
    place: wgpu::Buffer,
    bind: wgpu::BindGroup,
    shadow: Option<(wgpu::Buffer, wgpu::BindGroup)>,
    nine: Option<NineBound>,
}

struct NineBound {
    key: MadeKey,
    serial: u64,
    buffer: wgpu::Buffer,
    bind: wgpu::BindGroup,
}

#[derive(Clone, Copy, PartialEq)]
enum ShadowWay {
    Direct,
    Nine,
}

struct Prepared {
    id: u32,
    backdrops: Vec<acde::gpu::Backdrop>,
    shadow: Option<ShadowWay>,
}

#[derive(Clone, Copy)]
enum Draw<'a> {
    Page(&'a wgpu::BindGroup),
    Shadow(&'a wgpu::BindGroup),
    Nine(&'a wgpu::BindGroup),
}

#[derive(Clone, Copy)]
struct Pipelines<'a> {
    pages: &'a wgpu::RenderPipeline,
    shadows: Option<&'a wgpu::RenderPipeline>,
    nines: Option<&'a wgpu::RenderPipeline>,
}

impl<'a> Pipelines<'a> {
    fn pages(pages: &'a wgpu::RenderPipeline) -> Self {
        Self { pages, shadows: None, nines: None }
    }
}

pub(crate) fn drain<T>(rx: &mpsc::Receiver<T>, wait: Option<Duration>) -> Option<Vec<T>> {
    let first = match wait {
        Some(wait) => match rx.recv_timeout(wait) {
            Err(mpsc::RecvTimeoutError::Disconnected) => return None,
            got => got.ok(),
        },
        None => Some(rx.recv().ok()?),
    };
    Some(first.into_iter().chain(std::iter::from_fn(|| rx.try_recv().ok())).collect())
}

struct Output {
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    pipeline: wgpu::RenderPipeline,
}

#[derive(Clone, Copy, PartialEq)]
enum Fault {
    Outdated,
    Lost,
    Panic,
}

impl Fault {
    /// `ACDE_HOST_FAULT=<fault>[:<ms>]`: the fault, and when to inject it (that long after the compositor starts; without a
    /// delay, at the third frame).
    fn from_env() -> Option<(Self, Option<Duration>)> {
        let value = std::env::var("ACDE_HOST_FAULT").ok()?;
        let (name, delay) = match value.split_once(':') {
            Some((name, ms)) => match ms.parse::<u64>() {
                Ok(ms) => (name.to_owned(), Some(Duration::from_millis(ms))),
                Err(_) => {
                    log::warn!("ACDE_HOST_FAULT: {ms} is not a delay in milliseconds");
                    return None;
                }
            },
            None => (value, None),
        };
        let fault = match name.as_str() {
            "outdated" => Self::Outdated,
            "lost" => Self::Lost,
            "panic" => Self::Panic,
            other => {
                log::warn!("ACDE_HOST_FAULT: unknown fault {other}");
                return None;
            }
        };
        Some((fault, delay))
    }
}

struct Parts {
    output: Option<Output>,
    offscreen: wgpu::RenderPipeline,
    layout: wgpu::BindGroupLayout,
    shadows: ShadowPipeline,
    nines: NinePipeline,
    composer: acde::vello::Composer,
}

struct Thread {
    gpu: Arc<Gpu>,
    output: Option<Output>,
    size: (u32, u32),
    offscreen: wgpu::RenderPipeline,
    layout: wgpu::BindGroupLayout,
    shadows: ShadowPipeline,
    nines: NinePipeline,
    made: HashMap<MadeKey, crate::output::decor::Made>,
    made_serial: u64,
    dump: Option<PathBuf>,
    dump_at: Option<Instant>,
    pages: HashMap<u32, Bound>,
    composer: acde::vello::Composer,
    canvas: Option<Canvas>,
    retry_at: Option<Instant>,
    fault: Option<Fault>,
    fault_due: Option<Instant>,
    draws: u64,
    meter: Option<Meter>,
    banners: Option<Banners>,
    geometry: HashMap<u32, [f64; 4]>,
    wide: bool,
    bare: bool,
}

fn configuration(gpu: &Gpu, surface: &wgpu::Surface<'static>, size: (u32, u32)) -> Result<wgpu::SurfaceConfiguration, String> {
    let caps = surface.get_capabilities(&gpu.adapter);
    let format = [wgpu::TextureFormat::Bgra8Unorm, wgpu::TextureFormat::Rgba8Unorm]
        .into_iter()
        .find(|f| caps.formats.contains(f))
        .or_else(|| caps.formats.iter().copied().find(|f| !f.is_srgb()))
        .or_else(|| caps.formats.first().copied())
        .ok_or("host window surface has no usable format")?;
    let alpha_mode = if caps.alpha_modes.contains(&wgpu::CompositeAlphaMode::Opaque) {
        wgpu::CompositeAlphaMode::Opaque
    } else {
        caps.alpha_modes.first().copied().unwrap_or(wgpu::CompositeAlphaMode::Auto)
    };
    Ok(wgpu::SurfaceConfiguration {
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
        format,
        color_space: wgpu::SurfaceColorSpace::Auto,
        width: size.0.max(1),
        height: size.1.max(1),
        desired_maximum_frame_latency: if crate::output::vsync::available() { 1 } else { 2 },
        present_mode: wgpu::PresentMode::AutoVsync,
        alpha_mode,
        view_formats: vec![],
    })
}

pub(crate) fn start(gpu: Arc<Gpu>, surface: Option<wgpu::Surface<'static>>, size: (u32, u32)) -> Result<(Compositor, JoinHandle<()>), String> {
    let size = (size.0.max(1), size.1.max(1));
    let Parts { output, offscreen, layout, shadows, nines, composer } = parts(&gpu, surface, size)?;
    let dump = std::env::var_os("ACDE_HOST_DUMP").map(PathBuf::from);
    let (tx, rx) = mpsc::channel();
    let pages = HashMap::new();
    let (fault, fault_due) = match Fault::from_env() {
        Some((fault, delay)) => (Some(fault), delay.map(|d| Instant::now() + d)),
        None => (None, None),
    };
    let mut thread = Thread {
        gpu,
        output,
        size,
        offscreen,
        layout,
        shadows,
        nines,
        made: HashMap::new(),
        made_serial: 0,
        dump,
        dump_at: None,
        pages,
        composer,
        canvas: None,
        retry_at: None,
        fault,
        fault_due,
        draws: 0,
        meter: None,
        banners: None,
        geometry: HashMap::new(),
        wide: false,
        bare: false,
    };
    let run = move || guarded(|| thread.run(&rx));
    let handle = std::thread::Builder::new().name("acde-compose".into()).spawn(run).map_err(|e| format!("compose thread: {e}"))?;
    Ok((Compositor(tx), handle))
}

fn parts(gpu: &Gpu, surface: Option<wgpu::Surface<'static>>, size: (u32, u32)) -> Result<Parts, String> {
    let device = &gpu.shared.device;
    let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("acde compose"),
        entries: &[
            wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 1,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: wgpu::BufferSize::new(PLACE_BYTES),
                },
                count: None,
            },
        ],
    });
    let pipeline_layout =
        device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some("acde compose"), bind_group_layouts: &[Some(&layout)], immediate_size: 0 });
    let source = format!("{}{}{}{SHADER}", crate::output::wide::TO_P3, acde::gpu::corner::WGSL, crate::output::decor::CLIP_WGSL);
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("acde compose"), source: wgpu::ShaderSource::Wgsl(source.into()) });
    let output = match surface {
        Some(surface) => {
            let config = configuration(gpu, &surface, size)?;
            {
                let _lock = gpu.shared.submit_lock();
                surface.configure(device, &config);
            }
            let pipeline = make_pipeline(device, &pipeline_layout, &module, config.format);
            Some(Output { surface, config, pipeline })
        }
        None => None,
    };
    let offscreen = make_pipeline(device, &pipeline_layout, &module, OFFSCREEN);
    let shadows = ShadowPipeline::new(device, OFFSCREEN);
    let nines = NinePipeline::new(device, OFFSCREEN);
    let composer = acde::vello::Composer::new(device, &gpu.shared.queue);
    Ok(Parts { output, offscreen, layout, shadows, nines, composer })
}

fn make_pipeline(device: &wgpu::Device, layout: &wgpu::PipelineLayout, module: &wgpu::ShaderModule, format: wgpu::TextureFormat) -> wgpu::RenderPipeline {
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("acde compose"),
        layout: Some(layout),
        vertex: wgpu::VertexState { module, entry_point: Some("vs_quad"), compilation_options: Default::default(), buffers: &[] },
        fragment: Some(wgpu::FragmentState {
            module,
            entry_point: Some("fs_quad"),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend: Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        primitive: wgpu::PrimitiveState { topology: wgpu::PrimitiveTopology::TriangleStrip, ..Default::default() },
        depth_stencil: None,
        multisample: wgpu::MultisampleState::default(),
        multiview_mask: None,
        cache: None,
    })
}

impl Thread {
    fn run(&mut self, rx: &mpsc::Receiver<Msg>) {
        while let Some(msgs) = drain(rx, self.deadline().map(|at| at.saturating_duration_since(Instant::now()))) {
            if msgs.is_empty() {
                let now = Instant::now();
                if self.dump_at.is_some_and(|at| at <= now) {
                    self.dump_at = None;
                    self.dump();
                }
                let meter = self.meter.as_mut().and_then(|m| m.idle_at.take_if(|at| *at <= now)).is_some();
                if self.retry_at.is_some_and(|at| at <= now) || meter {
                    self.retry_at = None;
                    self.draw();
                }
                continue;
            }
            for msg in msgs {
                match msg {
                    Msg::Page(id, page) if Arc::ptr_eq(&page.owner, &self.gpu.shared) => _ = self.pages.insert(id, self.bind(page)),
                    Msg::Page(..) => {}
                    Msg::Remove(id) => _ = self.pages.remove(&id),
                    Msg::Dirty => {}
                    Msg::Resized(w, h) => {
                        if (w.max(1), h.max(1)) != self.size {
                            self.size = (w.max(1), h.max(1));
                            self.configure();
                        }
                    }
                    Msg::Screenshot(path, reply) => _ = reply.send(self.screenshot(&path)),
                    Msg::Capture(reply) => _ = reply.send(self.png().map(|(width, height, png, _)| crate::output::surface::Shot { width, height, png })),
                    Msg::CaptureWindow(window, reply) => _ = reply.send(self.window_png(window)),
                    Msg::Release(reply) => {
                        self.output = None;
                        let _ = reply.send(());
                    }
                    Msg::Device(gpu, surface) => self.renew(gpu, surface),
                    Msg::Stop => return,
                }
            }
            self.draw();
        }
    }

    fn renew(&mut self, gpu: Arc<Gpu>, surface: Option<wgpu::Surface<'static>>) {
        match parts(&gpu, surface, self.size) {
            Ok(Parts { output, offscreen, layout, shadows, nines, composer }) => {
                self.gpu = gpu;
                self.output = output;
                self.offscreen = offscreen;
                self.layout = layout;
                self.shadows = shadows;
                self.nines = nines;
                self.made.clear();
                self.composer = composer;
                self.pages.clear();
                self.canvas = None;
                self.retry_at = None;
                self.meter = None;
                self.banners = None;
            }
            Err(e) => crate::output::gpu::give_up(&format!("composing on the new GPU device: {e}")),
        }
    }

    fn bind(&self, page: Arc<Page>) -> Bound {
        let device = &self.gpu.shared.device;
        let place = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("acde compose place"),
            size: PLACE_BYTES,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("acde compose page"),
            layout: &self.layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&page.view) },
                wgpu::BindGroupEntry { binding: 1, resource: place.as_entire_binding() },
            ],
        });
        Bound { page, place, bind, shadow: None, nine: None }
    }

    fn prepare(&mut self) -> Option<Vec<Prepared>> {
        let server = server()?;
        let (layers, scale, done, moving, windows) = {
            let mut state = server.state();
            let done = state.advance(crate::shell::now_ms());
            (state.layers(), state.screen[2], done, !state.transitions.is_empty(), state.window_rects())
        };
        for window in done {
            server.broker.push(acde::model::Event { kind: "windowanimated".into(), window: Some(window), ..Default::default() });
        }
        self.report_geometry(server, windows);
        if moving {
            self.retry_at = Some(Instant::now() + MOTION_TICK);
        }
        let shown: Vec<&Layer> = layers.iter().filter(|l| self.pages.contains_key(&l.id)).collect();
        let relaxed = std::sync::atomic::Ordering::Relaxed;
        self.wide = shown.iter().any(|l| self.pages[&l.id].page.p3.load(relaxed));
        self.bare = bare_desktop(&shown);
        let mut ways = HashMap::new();
        let mut used = HashSet::new();
        for layer in &shown {
            let (straight, p3, (w, h)) = {
                let page = &self.pages[&layer.id].page;
                (page.straight.load(relaxed), page.p3.load(relaxed), page.size)
            };
            let at = acde::model::Rect::new((layer.rect[0] * scale).round(), (layer.rect[1] * scale).round(), f64::from(w), f64::from(h));
            let shown = layer.look.map(&at, scale, &at);
            let zoom = layer.look.scale.max(1e-6);
            let factor = scale * zoom;
            let corner = layer.decor.as_ref().map_or([0.0, 2.0], |d| [(d.radius * factor) as f32, d.exponent as f32]);
            let place = Place {
                screen: self.size,
                origin: [shown.x, shown.y],
                size: [shown.w, shown.h],
                straight,
                convert: self.wide && !p3,
                scale: zoom as f32,
                opacity: layer.look.opacity,
                corner,
            };
            let window = [shown.x, shown.y, shown.w, shown.h];
            let device = &self.gpu.shared.device;
            let queue = &self.gpu.shared.queue;
            place.write(queue, &self.pages[&layer.id].place);
            let Some(decor) = layer.decor.as_ref().filter(|d| !d.shadows.is_empty() && layer.look.opacity > 0.0) else { continue };
            let whole = zoom == 1.0 && decor.nine(scale).fits((w, h));
            let key = whole.then(|| MadeKey::of(decor, scale, self.wide));
            if let Some(key) = key.as_ref().filter(|k| !self.made.contains_key(*k)) {
                self.made_serial += 1;
                if let Some(made) = self.shadows.paint(&self.gpu.shared, decor, scale, self.wide, self.made_serial) {
                    self.made.insert(key.clone(), made);
                }
            }
            let bound = self.pages.get_mut(&layer.id).expect("shown layers have pages");
            if let Some((key, made)) = key.and_then(|k| self.made.get(&k).map(|m| (k, m))) {
                if !bound.nine.as_ref().is_some_and(|n| n.key == key && n.serial == made.serial) {
                    let (buffer, bind) = self.nines.bind(device, &made.view);
                    bound.nine = Some(NineBound { key: key.clone(), serial: made.serial, buffer, bind });
                }
                let values = made.nine.uniform(self.size, window, layer.look.opacity);
                let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_ne_bytes()).collect();
                queue.write_buffer(&bound.nine.as_ref().expect("bound just above").buffer, 0, &bytes);
                used.insert(key);
                ways.insert(layer.id, ShadowWay::Nine);
            } else if let Some((values, _)) = decor.shadow(self.size, window, factor, layer.look.opacity, self.wide) {
                let (buffer, _) = bound.shadow.get_or_insert_with(|| self.shadows.bind(device));
                let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_ne_bytes()).collect();
                queue.write_buffer(buffer, 0, &bytes);
                ways.insert(layer.id, ShadowWay::Direct);
            }
        }
        self.made.retain(|key, _| used.contains(key));
        let backdrop = |layer: &Layer| {
            let ([x, y, w, h], [radius, blur, saturate, brightness, exponent]) = layer.backdrop?;
            let origin = [(layer.rect[0] * scale).round(), (layer.rect[1] * scale).round()];
            let rect = [(origin[0] + x) as f32, (origin[1] + y) as f32, w as f32, h as f32];
            let mut effect = acde::gpu::Effect::default();
            effect.blur(blur as f32);
            if saturate != 1.0 {
                effect.matrix(acde::gpu::ColorMatrix::saturate(saturate as f32).0);
            }
            if brightness != 1.0 {
                effect.matrix(acde::gpu::ColorMatrix::brightness(brightness as f32).0);
            }
            (!effect.is_none()).then_some(acde::gpu::Backdrop { rect, radius: radius as f32, exponent: exponent as f32, effect, ..Default::default() })
        };
        let material = |layer: &Layer| Self::material(layer, self.pages[&layer.id].page.size, scale);
        let prepared = |l: &&Layer| Prepared { id: l.id, backdrops: material(l).into_iter().chain(backdrop(l)).collect(), shadow: ways.get(&l.id).copied() };
        Some(shown.iter().map(prepared).collect())
    }

    fn report_geometry(&mut self, server: &crate::app::Server, windows: Vec<(u32, [f64; 4])>) {
        self.geometry.retain(|id, _| windows.iter().any(|(w, _)| w == id));
        for (window, rect) in windows {
            if self.geometry.insert(window, rect) == Some(rect) {
                continue;
            }
            let [x, y, width, height] = rect;
            server.broker.push(acde::model::Event {
                kind: "windowgeometry".into(),
                window: Some(window),
                x: Some(x),
                y: Some(y),
                width: Some(width),
                height: Some(height),
                ..Default::default()
            });
        }
    }

    fn material(layer: &Layer, (w, h): (u32, u32), scale: f64) -> Option<acde::gpu::Backdrop> {
        let given = layer.material.as_ref()?;
        let material = acde::gpu::material::Material::resolve(&given.name, |warning| log::warn!("window material: {warning}"));
        let glass = material.with_overrides(given.role, acde::gpu::glass::preference(), &given.overrides)?.scaled(scale);
        let (radius, exponent) = layer.decor.as_ref().map_or((0.0, 2.0), |d| (d.radius * scale, d.exponent));
        let bar = (layer.frame * scale).round();
        let height = match given.titlebar {
            true if bar > 0.0 => (bar + radius.ceil()).min(f64::from(h)),
            true => 0.0,
            false => f64::from(h),
        };
        let origin = [(layer.rect[0] * scale).round() as f32, (layer.rect[1] * scale).round() as f32];
        let rect = [origin[0], origin[1], w as f32, height as f32];
        (height > 0.0).then_some(acde::gpu::Backdrop { rect, radius: radius as f32, exponent: exponent as f32, glass: Some(glass), ..Default::default() })
    }

    fn pass<'a>(
        encoder: &mut wgpu::CommandEncoder,
        target: &wgpu::TextureView,
        pipelines: Pipelines<'_>,
        clear: Option<wgpu::Color>,
        draws: impl IntoIterator<Item = Draw<'a>>,
    ) {
        let load = clear.map_or(wgpu::LoadOp::Load, wgpu::LoadOp::Clear);
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("acde compose"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: target,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations { load, store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        let mut current = None;
        for draw in draws {
            let (pipeline, bind) = match draw {
                Draw::Page(bind) => (pipelines.pages, bind),
                Draw::Shadow(bind) => match pipelines.shadows {
                    Some(shadows) => (shadows, bind),
                    None => continue,
                },
                Draw::Nine(bind) => match pipelines.nines {
                    Some(nines) => (nines, bind),
                    None => continue,
                },
            };
            if current.is_none_or(|p| !std::ptr::eq(p, pipeline)) {
                pass.set_pipeline(pipeline);
                current = Some(pipeline);
            }
            pass.set_bind_group(0, bind, &[]);
            pass.draw(0..4, 0..1);
        }
    }

    fn canvas(&mut self) -> wgpu::TextureView {
        let size = self.size;
        if self.canvas.as_ref().is_none_or(|c| c.size != size) {
            let device = &self.gpu.shared.device;
            let usage =
                wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::COPY_DST;
            let texture = acde::gpu::texture(device, size, usage, "acde compose canvas");
            let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
            let place = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("acde compose canvas place"),
                size: PLACE_BYTES,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            let whole = [f64::from(size.0), f64::from(size.1)];
            Place::plain(size, [0.0, 0.0], whole, false).write(&self.gpu.shared.queue, &place);
            let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("acde compose canvas"),
                layout: &self.layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&view) },
                    wgpu::BindGroupEntry { binding: 1, resource: place.as_entire_binding() },
                ],
            });
            self.canvas = Some(Canvas { size, texture, _place: place, bind });
        }
        let canvas = self.canvas.as_ref().expect("made just above");
        canvas.texture.create_view(&wgpu::TextureViewDescriptor::default())
    }

    fn compose(&mut self, encoder: &mut wgpu::CommandEncoder, layers: &[Prepared]) -> wgpu::TextureView {
        let shown = self.meter();
        self.banners();
        let canvas = self.canvas();
        let mut from = 0;
        let mut clear = true;
        let base = if self.bare { BARE_DESKTOP } else { BACKGROUND };
        let background = if self.wide { crate::output::wide::color_to_p3(base) } else { base };
        let (pages, banners, composer) = (&self.pages, &self.banners, &mut self.composer);
        let pipelines = Pipelines { pages: &self.offscreen, shadows: Some(&self.shadows.pipeline), nines: Some(&self.nines.pipeline) };
        let over = |above: Option<u32>| banners.iter().flat_map(|b| &b.shown).filter(move |b| b.above == above).map(|b| Draw::Page(&b.layer.bind));
        let shadow = |l: &Prepared| match l.shadow? {
            ShadowWay::Direct => pages[&l.id].shadow.as_ref().map(|(_, bind)| Draw::Shadow(bind)),
            ShadowWay::Nine => pages[&l.id].nine.as_ref().map(|n| Draw::Nine(&n.bind)),
        };
        let window = move |l: &'_ Prepared| shadow(l).into_iter().chain([Draw::Page(&pages[&l.id].bind)]).chain(over(Some(l.id)));
        let draws = |range: std::ops::Range<usize>| layers[range].iter().flat_map(window);
        for (at, layer) in layers.iter().enumerate() {
            if layer.backdrops.is_empty() {
                continue;
            }
            Self::pass(encoder, &canvas, pipelines, clear.then_some(background), draws(from..at));
            clear = false;
            from = at;
            for backdrop in &layer.backdrops {
                composer.backdrop(encoder, &canvas, backdrop);
            }
        }
        let meter = self.meter.as_ref().filter(|_| shown).map(|m| Draw::Page(&m.layer.bind));
        Self::pass(encoder, &canvas, pipelines, clear.then_some(background), draws(from..layers.len()).chain(over(None)).chain(meter));
        composer.flush();
        canvas
    }

    fn wanted(&self) -> Vec<Wanted> {
        let failures = crate::output::banner::failures();
        if failures.is_empty() {
            return Vec::new();
        }
        let Some(server) = server() else { return Vec::new() };
        let state = server.state();
        let scale = state.screen[2];
        let physical = |[x, y]: [f64; 2]| [(x * scale).round(), (y * scale).round()];
        let mut wanted = Vec::new();
        let mut top = BANNER_MARGIN;
        for failure in failures {
            let height = acde::render::Hud::banner_height(failure.lines.len());
            let windows: Vec<(u32, [f64; 4], f64)> = match failure.app.as_deref() {
                Some(app) => state
                    .entries
                    .iter()
                    .filter(|(_, e)| e.shown() && e.window() && e.app.as_deref() == Some(app))
                    .map(|(&id, e)| (id, e.rect, e.frame))
                    .collect(),
                None => Vec::new(),
            };
            if windows.is_empty() {
                let width = state.screen[0] - 2.0 * BANNER_MARGIN;
                if width >= BANNER_MIN_WIDTH {
                    wanted.push(Wanted { above: None, origin: [0.0, 0.0], at: physical([BANNER_MARGIN, top]), width, failure });
                    top += height + BANNER_MARGIN;
                }
                continue;
            }
            for (id, [x, y, w, _], frame) in windows {
                let width = w - 2.0 * BANNER_MARGIN;
                if width < BANNER_MIN_WIDTH {
                    continue;
                }
                let at = physical([x + BANNER_MARGIN, y + frame + BANNER_MARGIN]);
                wanted.push(Wanted { above: Some(id), origin: physical([x, y]), at, width, failure: failure.clone() });
            }
        }
        wanted
    }

    fn banners(&mut self) {
        let wanted = self.wanted();
        if wanted.is_empty() {
            self.banners = None;
            return;
        }
        if self.banners.is_none() {
            let device = &self.gpu.shared.device;
            match acde::vello::Vello::new(device, &self.gpu.shared.queue) {
                Ok(vello) => {
                    let overrides = acde::vello::Overrides::from(self.gpu.shared.images.clone());
                    self.banners = Some(Banners { hud: acde::render::Hud::new(), vello, overrides, shown: Vec::new() });
                }
                Err(e) => return log::warn!("host window: build banner: {e}"),
            }
        }
        let scale = server().map_or(1.0, |s| s.state().screen[2]);
        let mut old = std::mem::take(&mut self.banners.as_mut().expect("made just above").shown);
        let mut shown = Vec::with_capacity(wanted.len());
        for want in wanted {
            let height = acde::render::Hud::banner_height(want.failure.lines.len());
            let size = ((want.width * scale).ceil().max(1.0) as u32, (height * scale).ceil().max(1.0) as u32);
            let key = (want.failure.title.clone(), want.failure.lines.clone(), size);
            let offset = [want.at[0] - want.origin[0], want.at[1] - want.origin[1]];
            let layer = match old.iter().position(|b| b.above == want.above && b.key == key) {
                Some(at) => old.swap_remove(at).layer,
                None => match self.new_banner(&want, size, scale) {
                    Ok(layer) => layer,
                    Err(e) => {
                        log::warn!("host window: build banner: {e}");
                        continue;
                    }
                },
            };
            let place = Place::plain(self.size, want.at, [f64::from(size.0), f64::from(size.1)], self.wide);
            place.write(&self.gpu.shared.queue, &layer.place);
            shown.push(Banner { above: want.above, key, offset, layer });
        }
        if let Some(banners) = self.banners.as_mut() {
            banners.shown = shown;
        }
    }

    fn new_banner(&mut self, want: &Wanted, size: (u32, u32), scale: f64) -> Result<Bound, String> {
        let device = &self.gpu.shared.device;
        let usage = wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::COPY_DST;
        let texture = acde::gpu::texture(device, size, usage, "acde build banner");
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let page = Arc::new(Page { size, view: view.clone(), texture, straight: false.into(), p3: false.into(), owner: self.gpu.shared.clone() });
        let layer = self.bind(page);
        let gpu = self.gpu.clone();
        let banners = self.banners.as_mut().ok_or("no banners")?;
        let lines: Vec<&str> = want.failure.lines.iter().map(String::as_str).collect();
        let scene = banners.hud.banner(&want.failure.title, &lines, want.width, scale);
        banners.vello.render(
            [(scene, acde::vello::vello::kurbo::Affine::IDENTITY)],
            &mut banners.overrides,
            &view,
            size,
            acde::vello::vello::peniko::Color::TRANSPARENT,
            Some(&gpu.shared),
        )?;
        Ok(layer)
    }

    fn window_png(&mut self, window: u32) -> Result<Option<crate::output::surface::Shot>, String> {
        self.banners();
        let Some(page) = self.pages.get(&window).map(|bound| bound.page.clone()) else { return Ok(None) };
        let relaxed = std::sync::atomic::Ordering::Relaxed;
        let (w, h) = page.size;
        let p3 = page.p3.load(relaxed);
        let whole = self.bind(page.clone());
        let place = |bound: &Bound, origin: [f64; 2], (bw, bh): (u32, u32), straight: bool, convert: bool| {
            let place = Place { straight, ..Place::plain((w, h), origin, [f64::from(bw), f64::from(bh)], convert) };
            place.write(&self.gpu.shared.queue, &bound.place);
        };
        place(&whole, [0.0, 0.0], (w, h), page.straight.load(relaxed), false);
        let over: Vec<Bound> = self
            .banners
            .iter()
            .flat_map(|b| &b.shown)
            .filter(|b| b.above == Some(window))
            .map(|b| {
                let bound = self.bind(b.layer.page.clone());
                place(&bound, b.offset, b.layer.page.size, false, p3);
                bound
            })
            .collect();
        let gpu = self.gpu.clone();
        let usage = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC;
        let texture = acde::gpu::texture(&gpu.shared.device, (w, h), usage, "acde window capture");
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = gpu.shared.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("acde window capture") });
        let draws = std::iter::once(&whole.bind).chain(over.iter().map(|b| &b.bind)).map(Draw::Page);
        Self::pass(&mut encoder, &view, Pipelines::pages(&self.offscreen), Some(wgpu::Color::TRANSPARENT), draws);
        gpu.shared.submit([encoder.finish()]);
        let mut rgba = gpu.shared.read(&texture, [0, 0, w, h])?;
        for pixel in rgba.chunks_exact_mut(4) {
            let alpha = u16::from(pixel[3]);
            if alpha != 0 && alpha != 255 {
                for channel in &mut pixel[..3] {
                    *channel = ((u16::from(*channel) * 255 + alpha / 2) / alpha).min(255) as u8;
                }
            }
        }
        let png = acde::render::encode_png(w, h, &rgba).ok_or("png encoding failed")?;
        let png = if p3 { crate::output::wide::tag_png_p3(png) } else { png };
        Ok(Some(crate::output::surface::Shot { width: w, height: h, png }))
    }

    fn meter(&mut self) -> bool {
        if !crate::output::hud::shown() {
            self.meter = None;
            return false;
        }
        let Some(server) = server() else { return false };
        let (window, rect, scale, budget) = {
            let state = server.state();
            let window = state.focus.or_else(|| state.layers().last().map(|l| l.id));
            let Some((id, e)) = window.and_then(|id| state.entries.get(&id).map(|e| (id, e))) else { return false };
            let [x, y, w, _] = e.rect;
            (id, [x, y + e.frame, w], state.screen[2], 1000.0 / state.refresh.filter(|hz| *hz > 1.0).unwrap_or(60.0))
        };
        let now = Instant::now();
        let size = acde::render::Hud::pixels(scale);
        if self.meter.as_ref().is_none_or(|m| m.scale != scale) {
            match self.new_meter(scale, size) {
                Ok(meter) => self.meter = Some(meter),
                Err(e) => {
                    log::warn!("host window: frame meter: {e}");
                    return false;
                }
            }
        }
        let gpu = self.gpu.clone();
        let Some(meter) = self.meter.as_mut() else { return false };
        if meter.drawn.is_none_or(|at| now.duration_since(at) >= METER_EVERY) {
            let stats = crate::output::hud::stats(window);
            let numbers = stats.as_ref().map(|s| acde::render::HudStats {
                fps: s.fps,
                mean_ms: s.mean_ms,
                worst_ms: s.worst_ms,
                raster_ms: s.raster_ms,
                budget_ms: budget,
                intervals: &s.intervals,
            });
            let scene = meter.hud.scene(numbers.as_ref(), scale);
            let target = meter.layer.page.view.clone();
            let drawn = meter.vello.render(
                [(scene, acde::vello::vello::kurbo::Affine::IDENTITY)],
                &mut meter.overrides,
                &target,
                size,
                acde::vello::vello::peniko::Color::TRANSPARENT,
                Some(&gpu.shared),
            );
            if let Err(e) = drawn {
                log::warn!("host window: frame meter: {e}");
                return false;
            }
            meter.drawn = Some(now);
        }
        meter.idle_at = Some(now + METER_IDLE);
        let [x, y, w] = rect;
        let left = ((x + w) * scale - f64::from(size.0) - METER_MARGIN * scale).max(0.0).round();
        let top = ((y + METER_MARGIN) * scale).round();
        let place = Place::plain(self.size, [left, top], [f64::from(size.0), f64::from(size.1)], self.wide);
        place.write(&gpu.shared.queue, &meter.layer.place);
        true
    }

    fn new_meter(&self, scale: f64, size: (u32, u32)) -> Result<Meter, String> {
        let device = &self.gpu.shared.device;
        let usage = wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_SRC | wgpu::TextureUsages::COPY_DST;
        let texture = acde::gpu::texture(device, size, usage, "acde frame meter");
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let page = Arc::new(Page { size, view, texture, straight: false.into(), p3: false.into(), owner: self.gpu.shared.clone() });
        let vello = acde::vello::Vello::new(device, &self.gpu.shared.queue)?;
        let overrides = acde::vello::Overrides::from(self.gpu.shared.images.clone());
        Ok(Meter { hud: acde::render::Hud::new(), vello, overrides, layer: self.bind(page), scale, drawn: None, idle_at: None })
    }

    fn match_color_space(&mut self) {
        let want = if self.wide { wgpu::SurfaceColorSpace::DisplayP3 } else { wgpu::SurfaceColorSpace::Auto };
        let Some(output) = self.output.as_mut() else { return };
        if output.config.color_space == want {
            return;
        }
        if want == wgpu::SurfaceColorSpace::DisplayP3
            && !output.surface.get_capabilities(&self.gpu.adapter).color_spaces(output.config.format).contains(wgpu::SurfaceColorSpaces::DISPLAY_P3)
        {
            return;
        }
        output.config.color_space = want;
        log::info!("host window surface colour space: {want:?}");
        self.configure();
    }

    fn configure(&mut self) {
        let size = self.size;
        let Some(output) = self.output.as_mut() else { return };
        output.config.width = size.0;
        output.config.height = size.1;
        let _lock = self.gpu.shared.submit_lock();
        output.surface.configure(&self.gpu.shared.device, &output.config);
    }

    fn draw(&mut self) {
        if self.gpu.shared.gone() {
            return;
        }
        let Some(ids) = self.prepare() else { return };
        if self.dump.is_some() && self.dump_at.is_none() {
            self.dump_at = Some(Instant::now() + DUMP_DELAY);
        }
        self.draws += 1;
        let due = match self.fault_due {
            Some(at) => Instant::now() >= at,
            None => self.draws == FAULT_AT,
        };
        if due && self.fault.is_some() {
            self.inject_fault();
            if self.fault_due.is_some() {
                self.fault = None;
            }
        }
        if self.output.is_none() {
            return;
        }
        self.match_color_space();
        let gpu = self.gpu.clone();
        let Some(texture) = self.acquire() else {
            self.retry_at = Some(Instant::now() + RETRY);
            return;
        };
        let target = texture.texture.create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = gpu.shared.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("acde compose") });
        self.compose(&mut encoder, &ids);
        let (Some(output), Some(canvas)) = (&self.output, &self.canvas) else { return };
        Self::pass(&mut encoder, &target, Pipelines::pages(&output.pipeline), Some(BACKGROUND), [Draw::Page(&canvas.bind)]);
        gpu.shared.submit([encoder.finish()]);
        self.composer.end_frame();
        gpu.shared.queue.present(texture);
        if let Some(server) = server() {
            server.state().frames += 1;
        }
    }

    fn deadline(&self) -> Option<Instant> {
        let meter = self.meter.as_ref().and_then(|m| m.idle_at);
        self.dump_at.into_iter().chain(self.retry_at).chain(meter).min()
    }

    fn acquire(&mut self) -> Option<wgpu::SurfaceTexture> {
        for attempt in 0..2 {
            let mut got = self.output.as_ref()?.surface.get_current_texture();
            if self.fault == Some(Fault::Outdated) && self.draws == FAULT_AT && attempt == 0 && matches!(got, wgpu::CurrentSurfaceTexture::Success(_)) {
                log::info!("ACDE_HOST_FAULT: this frame's surface is outdated");
                got = wgpu::CurrentSurfaceTexture::Outdated;
            }
            match got {
                wgpu::CurrentSurfaceTexture::Success(t) | wgpu::CurrentSurfaceTexture::Suboptimal(t) => return Some(t),
                wgpu::CurrentSurfaceTexture::Outdated | wgpu::CurrentSurfaceTexture::Lost => {
                    log::debug!("host window surface outdated or lost, configuring it again (attempt {attempt})");
                    self.configure();
                }
                _ => return None,
            }
        }
        None
    }

    fn inject_fault(&self) {
        match self.fault {
            Some(Fault::Lost) => {
                log::info!("ACDE_HOST_FAULT: destroying the GPU device");
                self.gpu.shared.destroy();
                let _ = self.gpu.shared.device.poll(wgpu::PollType::Wait { submission_index: None, timeout: Some(SCREENSHOT_WAIT) });
            }
            Some(Fault::Panic) => panic!("ACDE_HOST_FAULT: panicking on the compose thread"),
            Some(Fault::Outdated) | None => {}
        }
    }

    fn png(&mut self) -> Result<(u32, u32, Vec<u8>, usize), String> {
        let ids = self.prepare().ok_or("hostwin is not running")?;
        let gpu = self.gpu.clone();
        let (w, h) = self.size;
        let mut encoder = gpu.shared.device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("acde compose offscreen") });
        self.compose(&mut encoder, &ids);
        gpu.shared.submit([encoder.finish()]);
        self.composer.end_frame();
        let texture = &self.canvas.as_ref().ok_or("no canvas")?.texture;
        let rgba = gpu.shared.read(texture, [0, 0, w, h])?;
        let png = acde::render::encode_png(w, h, &rgba).ok_or("png encoding failed")?;
        let png = if self.wide { crate::output::wide::tag_png_p3(png) } else { png };
        Ok((w, h, png, ids.len()))
    }

    fn screenshot(&mut self, path: &std::path::Path) -> Result<(u32, u32), String> {
        let (w, h, png, _) = self.png()?;
        std::fs::write(path, png).map_err(|e| format!("{}: {e}", path.display()))?;
        Ok((w, h))
    }

    fn dump(&mut self) {
        let Some(dir) = self.dump.clone() else { return };
        let _ = std::fs::create_dir_all(&dir);
        match self.png().and_then(|(w, h, png, layers)| std::fs::write(dir.join("screen.png"), png).map(|()| (w, h, layers)).map_err(|e| e.to_string())) {
            Ok((w, h, layers)) => log::info!("ACDE_HOST_DUMP: screen.png {w}x{h}, {layers} layers"),
            Err(e) => log::warn!("ACDE_HOST_DUMP: {e}"),
        }
    }
}
