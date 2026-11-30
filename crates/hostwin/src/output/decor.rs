use acde::gpu::wgpu;
use acde::render::{WindowLook, WindowShadow};

const MOST_LAYERS: usize = 4;
const MOST_RADIUS: f64 = 256.0;
const MOST_OFFSET: f64 = 256.0;
const ROUND: f64 = 2.0;
const MOST_EXPONENT: f64 = 8.0;
pub(crate) const SHADOW_BYTES: u64 = 16 * (4 + 2 * MOST_LAYERS as u64);
const NINE_BYTES: u64 = 64;
const MADE: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Decor {
    pub radius: f64,
    pub exponent: f64,
    pub shadows: Vec<WindowShadow>,
}

impl Decor {
    pub fn of(look: &WindowLook, focused: bool) -> Option<Decor> {
        let radius = look.radius.clamp(0.0, MOST_RADIUS);
        let exponent = acde::gpu::corner::exponent(look.superellipse).clamp(ROUND, MOST_EXPONENT);
        let layers = if focused { &look.focused } else { &look.unfocused };
        let shadows: Vec<WindowShadow> = layers.iter().take(MOST_LAYERS).map(clamped).collect();
        (radius > 0.0 || !shadows.is_empty()).then_some(Decor { radius, exponent, shadows })
    }

    pub fn reach(&self) -> [f64; 4] {
        let mut sides = [0.0f64; 4];
        for s in &self.shadows {
            let out = s.blur * 1.5 + s.spread;
            let more = [out - s.x, out - s.y, out + s.x, out + s.y];
            sides.iter_mut().zip(more).for_each(|(side, more)| *side = side.max(more));
        }
        sides
    }

    fn reach_px(&self, factor: f64) -> [f64; 4] {
        self.reach().map(|side| (side.max(0.0) * factor).ceil() + 1.0)
    }

    pub fn nine(&self, factor: f64) -> Nine {
        let least = (self.radius * factor).ceil() + 1.0;
        let mut core = [least; 4];
        for s in &self.shadows {
            let edge = self.radius.max(-s.spread) + s.blur * 1.5 + 1.0;
            let more = [edge + s.x, edge + s.y, edge - s.x, edge - s.y].map(|v| (v * factor).ceil());
            core.iter_mut().zip(more).for_each(|(side, more)| *side = side.max(more));
        }
        Nine { reach: self.reach_px(factor).map(|v| v as u32), core: core.map(|v| v.max(0.0) as u32) }
    }

    pub fn shadow(&self, screen: (u32, u32), window: [f64; 4], factor: f64, opacity: f32, p3: bool) -> Option<([f32; 48], [f64; 4])> {
        if self.shadows.is_empty() || opacity <= 0.0 || window[2] <= 0.0 || window[3] <= 0.0 {
            return None;
        }
        let [left, top, right, bottom] = self.reach_px(factor);
        let bounds = [window[0] - left, window[1] - top, window[2] + left + right, window[3] + top + bottom];
        let mut values = [0.0f32; 48];
        values[..4].copy_from_slice(&[screen.0 as f32, screen.1 as f32, self.shadows.len() as f32, opacity]);
        values[4..8].copy_from_slice(&window.map(|v| v as f32));
        values[8..12].copy_from_slice(&[(self.radius * factor) as f32, self.exponent as f32, f32::from(u8::from(p3)), 0.0]);
        values[12..16].copy_from_slice(&bounds.map(|v| v as f32));
        for (i, s) in self.shadows.iter().enumerate() {
            let at = 16 + i * 8;
            values[at..at + 4].copy_from_slice(&[s.x, s.y, s.blur, s.spread].map(|v| (v * factor) as f32));
            let [r, g, b, a] = s.color.map(|c| f32::from(c) / 255.0);
            values[at + 4..at + 8].copy_from_slice(&[r, g, b, a]);
        }
        Some((values, bounds))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Nine {
    pub reach: [u32; 4],
    pub core: [u32; 4],
}

impl Nine {
    pub fn proxy(&self) -> (u32, u32) {
        (self.core[0] + 1 + self.core[2], self.core[1] + 1 + self.core[3])
    }

    pub fn made(&self) -> (u32, u32) {
        let (w, h) = self.proxy();
        (self.reach[0] + w + self.reach[2], self.reach[1] + h + self.reach[3])
    }

    pub fn fits(&self, (width, height): (u32, u32)) -> bool {
        let (w, h) = self.proxy();
        width >= w && height >= h
    }

    pub fn uniform(&self, screen: (u32, u32), window: [f64; 4], opacity: f32) -> [f32; 16] {
        let [rl, rt, rr, rb] = self.reach.map(f64::from);
        let [cl, ct, cr, cb] = self.core.map(f64::from);
        let bounds = [window[0] - rl, window[1] - rt, window[2] + rl + rr, window[3] + rt + rb];
        let (mw, mh) = self.made();
        let mut values = [0.0f32; 16];
        values[..4].copy_from_slice(&[screen.0 as f32, screen.1 as f32, opacity, 0.0]);
        values[4..8].copy_from_slice(&bounds.map(|v| v as f32));
        values[8..12].copy_from_slice(&[rl + cl, rt + ct, cr + rr, cb + rb].map(|v| v as f32));
        values[12..14].copy_from_slice(&[mw as f32, mh as f32]);
        values
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct MadeKey {
    bits: Vec<u64>,
}

impl MadeKey {
    pub fn of(decor: &Decor, factor: f64, p3: bool) -> Self {
        let layers =
            decor.shadows.iter().flat_map(|s| [s.x, s.y, s.blur, s.spread].map(f64::to_bits).into_iter().chain([u64::from(u32::from_ne_bytes(s.color))]));
        let bits = [decor.radius, decor.exponent, factor].map(f64::to_bits).into_iter().chain([u64::from(p3)]).chain(layers).collect();
        Self { bits }
    }
}

pub(crate) struct Made {
    pub nine: Nine,
    pub view: wgpu::TextureView,
    pub serial: u64,
}

fn clamped(s: &WindowShadow) -> WindowShadow {
    let offset = |v: f64| v.clamp(-MOST_OFFSET, MOST_OFFSET);
    WindowShadow { x: offset(s.x), y: offset(s.y), blur: s.blur.clamp(0.0, MOST_OFFSET), spread: offset(s.spread), color: s.color }
}

pub(crate) const CLIP_WGSL: &str = r"
fn window_coverage(at: vec2<f32>, origin: vec2<f32>, size: vec2<f32>, corner: vec4<f32>) -> f32 {
    if (corner.x <= 0.0) {
        return 1.0;
    }
    let half = size * 0.5;
    return acde_corner_coverage(at - origin - half, half, corner.x, corner.y);
}
";

const SHADOW_WGSL: &str = r"
struct Shadows {
    head: vec4<f32>,
    window: vec4<f32>,
    corner: vec4<f32>,
    bounds: vec4<f32>,
    layers: array<vec4<f32>, 8>,
}

@group(0) @binding(0) var<uniform> s: Shadows;

@vertex
fn vs_shadow(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let corner = vec2<f32>(f32(i & 1u), f32((i >> 1u) & 1u));
    let p = s.bounds.xy + corner * s.bounds.zw;
    return vec4<f32>(p.x / s.head.x * 2.0 - 1.0, 1.0 - p.y / s.head.y * 2.0, 0.0, 1.0);
}

const SAMPLES: i32 = 12;
const ROOT_TWO_PI: f32 = 2.5066283;

fn erf_approx(x: f32) -> f32 {
    let t = 1.0 / (1.0 + 0.3275911 * abs(x));
    let poly = ((((1.0614054 * t - 1.4531520) * t + 1.4214137) * t - 0.28449672) * t + 0.25482959) * t;
    return sign(x) * (1.0 - poly * exp(-x * x));
}

fn span(radius: f32, exponent: f32, into: f32) -> f32 {
    if (radius <= 0.0) {
        return 0.0;
    }
    let t = min(into / radius, 1.0);
    return radius * pow(max(1.0 - pow(t, exponent), 0.0), 1.0 / exponent);
}

fn across(radius: f32, exponent: f32, sigma: f32, p: vec2<f32>, half: vec2<f32>) -> f32 {
    let into = max(radius + abs(p.y) - half.y, 0.0);
    let curved = half.x - radius + span(radius, exponent, into);
    let k = 0.70710678 / sigma;
    return 0.5 * (erf_approx((p.x + curved) * k) - erf_approx((p.x - curved) * k));
}

fn blurred(radius: f32, exponent: f32, sigma: f32, p: vec2<f32>, half: vec2<f32>) -> f32 {
    let low = p.y - half.y;
    let high = p.y + half.y;
    let start = clamp(-3.0 * sigma, low, high);
    let end = clamp(3.0 * sigma, low, high);
    let step = (end - start) / f32(SAMPLES);
    var sum = 0.0;
    for (var i = 0; i < SAMPLES; i++) {
        let at = start + step * (f32(i) + 0.5);
        let gauss = exp(-at * at / (2.0 * sigma * sigma)) / (ROOT_TWO_PI * sigma);
        sum += across(radius, exponent, sigma, vec2<f32>(p.x, p.y - at), half) * gauss * step;
    }
    return sum;
}

fn layer_alpha(at: vec2<f32>, shift: vec4<f32>) -> f32 {
    let size = s.window.zw + 2.0 * shift.w;
    if (size.x <= 0.0 || size.y <= 0.0) {
        return 0.0;
    }
    let half = size * 0.5;
    let center = s.window.xy + shift.xy - shift.w + half;
    let radius = min(max(s.corner.x + shift.w, 0.0), min(half.x, half.y));
    let sigma = shift.z * 0.5;
    if (sigma < 0.25) {
        return acde_corner_coverage(at - center, half, radius, s.corner.y);
    }
    return blurred(radius, s.corner.y, sigma, at - center, half);
}

@fragment
fn fs_shadow(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let inside = window_coverage(at.xy, s.window.xy, s.window.zw, vec4<f32>(s.corner.xy, 0.0, 0.0));
    if (inside >= 1.0) {
        return vec4<f32>(0.0);
    }
    var c = vec4<f32>(0.0);
    let count = i32(s.head.z);
    for (var i = count - 1; i >= 0; i--) {
        let a = layer_alpha(at.xy, s.layers[2 * i]) * s.layers[2 * i + 1].a;
        var rgb = s.layers[2 * i + 1].rgb;
        if (s.corner.z > 0.5) {
            rgb = to_p3(rgb);
        }
        c = vec4<f32>(rgb * a, a) + c * (1.0 - a);
    }
    return c * (1.0 - inside) * s.head.w;
}
";

const NINE_WGSL: &str = r"
struct Nine {
    head: vec4<f32>,
    bounds: vec4<f32>,
    keep: vec4<f32>,
    made: vec4<f32>,
}

@group(0) @binding(0) var made: texture_2d<f32>;
@group(0) @binding(1) var<uniform> n: Nine;

@vertex
fn vs_nine(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let corner = vec2<f32>(f32(i & 1u), f32((i >> 1u) & 1u));
    let p = n.bounds.xy + corner * n.bounds.zw;
    return vec4<f32>(p.x / n.head.x * 2.0 - 1.0, 1.0 - p.y / n.head.y * 2.0, 0.0, 1.0);
}

fn slice(u: f32, keep_low: f32, keep_high: f32, length: f32, made: f32) -> f32 {
    if (u < keep_low) {
        return u;
    }
    if (u >= length - keep_high) {
        return u - (length - made);
    }
    return keep_low;
}

@fragment
fn fs_nine(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let u = at.xy - n.bounds.xy;
    let t = vec2<f32>(slice(u.x, n.keep.x, n.keep.z, n.bounds.z, n.made.x), slice(u.y, n.keep.y, n.keep.w, n.bounds.w, n.made.y));
    let size = vec2<i32>(textureDimensions(made));
    let p = clamp(vec2<i32>(floor(t)), vec2<i32>(0, 0), size - vec2<i32>(1, 1));
    return textureLoad(made, p, 0) * n.head.z;
}
";

pub(crate) struct NinePipeline {
    pub layout: wgpu::BindGroupLayout,
    pub pipeline: wgpu::RenderPipeline,
}

impl NinePipeline {
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("acde compose shadow nine"),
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
                        min_binding_size: wgpu::BufferSize::new(NINE_BYTES),
                    },
                    count: None,
                },
            ],
        });
        let pipeline = over_pipeline(device, &layout, "acde compose shadow nine", NINE_WGSL.into(), ("vs_nine", "fs_nine"), format);
        Self { layout, pipeline }
    }

    pub fn bind(&self, device: &wgpu::Device, made: &wgpu::TextureView) -> (wgpu::Buffer, wgpu::BindGroup) {
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("acde compose shadow nine"),
            size: NINE_BYTES,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("acde compose shadow nine"),
            layout: &self.layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(made) },
                wgpu::BindGroupEntry { binding: 1, resource: buffer.as_entire_binding() },
            ],
        });
        (buffer, bind)
    }
}

fn over_pipeline(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    label: &str,
    source: String,
    (vertex, fragment): (&str, &str),
    format: wgpu::TextureFormat,
) -> wgpu::RenderPipeline {
    let pipeline_layout =
        device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: Some(label), bind_group_layouts: &[Some(layout)], immediate_size: 0 });
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some(label), source: wgpu::ShaderSource::Wgsl(source.into()) });
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(label),
        layout: Some(&pipeline_layout),
        vertex: wgpu::VertexState { module: &module, entry_point: Some(vertex), compilation_options: Default::default(), buffers: &[] },
        fragment: Some(wgpu::FragmentState {
            module: &module,
            entry_point: Some(fragment),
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

pub(crate) struct ShadowPipeline {
    pub layout: wgpu::BindGroupLayout,
    pub pipeline: wgpu::RenderPipeline,
    made: wgpu::RenderPipeline,
}

impl ShadowPipeline {
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("acde compose shadow"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: wgpu::BufferSize::new(SHADOW_BYTES),
                },
                count: None,
            }],
        });
        let source = format!("{}{}{CLIP_WGSL}{SHADOW_WGSL}", crate::output::wide::TO_P3, acde::gpu::corner::WGSL);
        let pipeline = over_pipeline(device, &layout, "acde compose shadow", source.clone(), ("vs_shadow", "fs_shadow"), format);
        let made = over_pipeline(device, &layout, "acde compose shadow made", source, ("vs_shadow", "fs_shadow"), MADE);
        Self { layout, pipeline, made }
    }

    pub fn paint(&self, gpu: &acde::gpu::Gpu, decor: &Decor, factor: f64, p3: bool, serial: u64) -> Option<Made> {
        let nine = decor.nine(factor);
        let (w, h) = nine.made();
        let proxy = nine.proxy();
        let window = [f64::from(nine.reach[0]), f64::from(nine.reach[1]), f64::from(proxy.0), f64::from(proxy.1)];
        let (values, _) = decor.shadow((w, h), window, factor, 1.0, p3)?;
        let device = &gpu.device;
        let (buffer, bind) = self.bind(device);
        let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_ne_bytes()).collect();
        gpu.queue.write_buffer(&buffer, 0, &bytes);
        let usage = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_SRC;
        let texture = acde::gpu::texture(device, (w, h), usage, "acde compose shadow made");
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("acde compose shadow made") });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("acde compose shadow made"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&self.made);
            pass.set_bind_group(0, &bind, &[]);
            pass.draw(0..4, 0..1);
        }
        gpu.submit([encoder.finish()]);
        Some(Made { nine, view, serial })
    }

    pub fn bind(&self, device: &wgpu::Device) -> (wgpu::Buffer, wgpu::BindGroup) {
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("acde compose shadow"),
            size: SHADOW_BYTES,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("acde compose shadow"),
            layout: &self.layout,
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: buffer.as_entire_binding() }],
        });
        (buffer, bind)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use acde::gpu::motion::Preset;

    fn shadow(x: f64, y: f64, blur: f64, spread: f64, alpha: u8) -> WindowShadow {
        WindowShadow { x, y, blur, spread, color: [0, 0, 0, alpha] }
    }

    fn look(focused: Vec<WindowShadow>, unfocused: Vec<WindowShadow>) -> WindowLook {
        WindowLook { radius: 12.0, superellipse: 2.0, focused, unfocused, motion: Preset::Standard, titlebar: None, frame: None }
    }

    #[test]
    fn the_focus_state_picks_its_own_shadow_layers() {
        let look = look(vec![shadow(0.0, 8.0, 24.0, 0.0, 80)], vec![shadow(0.0, 2.0, 8.0, 0.0, 40), shadow(0.0, 0.0, 1.0, 0.0, 20)]);
        assert_eq!(Decor::of(&look, true).expect("decorated").shadows, look.focused);
        assert_eq!(Decor::of(&look, false).expect("decorated").shadows, look.unfocused);
    }

    #[test]
    fn a_superellipse_value_is_an_exponent_of_two_kept_between_round_and_eight() {
        let mut given = look(Vec::new(), Vec::new());
        given.superellipse = 2.0;
        assert_eq!(Decor::of(&given, true).expect("rounded").exponent, 4.0);
        given.superellipse = 1.0;
        assert_eq!(Decor::of(&given, true).expect("rounded").exponent, 2.0);
        given.superellipse = 10.0;
        assert_eq!(Decor::of(&given, true).expect("rounded").exponent, 8.0);
    }

    #[test]
    fn a_look_with_square_corners_and_no_shadows_decorates_nothing() {
        let mut given = look(Vec::new(), Vec::new());
        given.radius = 0.0;
        assert_eq!(Decor::of(&given, true), None);
    }

    #[test]
    fn layers_past_four_and_values_out_of_range_are_cut() {
        let many: Vec<_> = (0..6).map(|i| shadow(f64::from(i), 999.0, -3.0, -999.0, 10)).collect();
        let mut given = look(many, Vec::new());
        given.radius = 1000.0;
        let decor = Decor::of(&given, true).expect("decorated");
        assert_eq!(decor.shadows.len(), MOST_LAYERS);
        assert_eq!(decor.radius, MOST_RADIUS);
        assert!(decor.shadows.iter().all(|s| s.y == MOST_OFFSET && s.blur == 0.0 && s.spread == -MOST_OFFSET));
    }

    #[test]
    fn the_reach_covers_blur_spread_and_offset_on_each_side() {
        let decor = Decor { radius: 0.0, exponent: 2.0, shadows: vec![shadow(4.0, 10.0, 20.0, 2.0, 50), shadow(-2.0, 0.0, 4.0, 0.0, 50)] };
        assert_eq!(decor.reach(), [28.0, 22.0, 36.0, 42.0]);
    }

    #[test]
    fn the_uniform_scales_layers_to_screen_pixels_and_grows_the_quad_by_the_reach() {
        let decor = Decor { radius: 10.0, exponent: 4.0, shadows: vec![shadow(0.0, 4.0, 8.0, 0.0, 255)] };
        let (values, bounds) = decor.shadow((800, 600), [100.0, 50.0, 200.0, 100.0], 2.0, 0.5, false).expect("a shadow");
        assert_eq!(&values[..4], &[800.0, 600.0, 1.0, 0.5]);
        assert_eq!(&values[8..10], &[20.0, 4.0]);
        assert_eq!(&values[16..20], &[0.0, 8.0, 16.0, 0.0]);
        assert_eq!(&values[20..24], &[0.0, 0.0, 0.0, 1.0]);
        assert_eq!(bounds, [75.0, 33.0, 250.0, 150.0]);
        assert_eq!(decor.shadow((800, 600), [0.0, 0.0, 10.0, 10.0], 1.0, 0.0, false), None);
    }

    fn drawn(gpu: &crate::output::gpu::Gpu, size: (u32, u32), pipeline: &wgpu::RenderPipeline, bind: &wgpu::BindGroup) -> Vec<u8> {
        let device = &gpu.shared.device;
        let usage = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC;
        let texture = acde::gpu::texture(device, size, usage, "decor test");
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, bind, &[]);
            pass.draw(0..4, 0..1);
        }
        gpu.shared.submit([encoder.finish()]);
        gpu.shared.read(&texture, [0, 0, size.0, size.1]).expect("read back")
    }

    fn direct(gpu: &crate::output::gpu::Gpu, shadows: &ShadowPipeline, decor: &Decor, size: (u32, u32), window: [f64; 4], factor: f64) -> Vec<u8> {
        let (values, _) = decor.shadow(size, window, factor, 1.0, false).expect("a shadow");
        let (buffer, bind) = shadows.bind(&gpu.shared.device);
        let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_ne_bytes()).collect();
        gpu.shared.queue.write_buffer(&buffer, 0, &bytes);
        drawn(gpu, size, &shadows.pipeline, &bind)
    }

    #[test]
    fn a_nine_slice_reaches_its_core_and_reach_on_each_side_and_fits_windows_at_least_its_proxy() {
        let decor = Decor { radius: 12.0, exponent: 4.0, shadows: vec![shadow(4.0, 10.0, 20.0, 2.0, 50)] };
        let nine = decor.nine(1.0);
        assert_eq!(nine.reach, [29, 23, 37, 43]);
        assert_eq!(nine.core, [47, 53, 39, 33]);
        assert_eq!(nine.proxy(), (87, 87));
        assert_eq!(nine.made(), (153, 153));
        assert!(nine.fits((87, 87)) && nine.fits((800, 600)));
        assert!(!nine.fits((86, 600)) && !nine.fits((800, 86)));
        assert_eq!(decor.nine(2.0).core, [94, 106, 78, 66]);
        let square = Decor { radius: 30.0, exponent: 2.0, shadows: vec![shadow(-80.0, 0.0, 0.0, 0.0, 50)] };
        assert_eq!(square.nine(1.0).core[2], 111, "never inside the corner rounding");
        assert_eq!(square.nine(1.0).core[0], 31);
        assert_ne!(MadeKey::of(&decor, 1.0, false), MadeKey::of(&decor, 2.0, false));
        assert_ne!(MadeKey::of(&decor, 1.0, false), MadeKey::of(&decor, 1.0, true));
        assert_eq!(MadeKey::of(&decor, 1.0, false), MadeKey::of(&decor.clone(), 1.0, false));
    }

    #[test]
    fn the_nine_slice_draws_what_the_shadow_shader_draws_for_a_large_window() {
        let Ok(gpu) = crate::output::gpu::Gpu::open() else { return eprintln!("skipped: no GPU") };
        let device = &gpu.shared.device;
        let format = wgpu::TextureFormat::Rgba8Unorm;
        let shadows = ShadowPipeline::new(device, format);
        let nines = NinePipeline::new(device, format);
        let layers = vec![shadow(0.0, 22.0, 70.0, 0.0, 70), shadow(6.0, 6.0, 18.0, 4.0, 40), shadow(0.0, 0.0, 1.0, -1.0, 30)];
        let decor = Decor { radius: 12.0, exponent: 4.0, shadows: layers };
        let size = (1400u32, 1000u32);
        let window = [300.0, 220.0, 803.0, 571.0];
        let factor = 2.0;
        let made = shadows.paint(&gpu.shared, &decor, factor, false, 1).expect("made");
        assert!(made.nine.fits((window[2] as u32, window[3] as u32)));
        let (buffer, bind) = nines.bind(device, &made.view);
        let bytes: Vec<u8> = made.nine.uniform(size, window, 1.0).iter().flat_map(|v| v.to_ne_bytes()).collect();
        gpu.shared.queue.write_buffer(&buffer, 0, &bytes);
        let sliced = drawn(&gpu, size, &nines.pipeline, &bind);
        let exact = direct(&gpu, &shadows, &decor, size, window, factor);
        let worst = sliced.iter().zip(&exact).map(|(a, b)| a.abs_diff(*b)).max().expect("pixels");
        assert!(worst <= 2, "the largest channel difference is {worst}");
        assert!(exact.chunks_exact(4).filter(|p| p[3] > 0).count() > 100_000, "a real shadow was drawn");
    }

    #[test]
    fn the_shadow_shader_fades_out_from_the_window_and_leaves_its_inside_clear() {
        let Ok(gpu) = crate::output::gpu::Gpu::open() else { return eprintln!("skipped: no GPU") };
        let device = &gpu.shared.device;
        let size = (200u32, 200u32);
        let format = wgpu::TextureFormat::Rgba8Unorm;
        let shadows = ShadowPipeline::new(device, format);
        let decor = Decor { radius: 16.0, exponent: 4.0, shadows: vec![shadow(0.0, 0.0, 20.0, 0.0, 255)] };
        let (values, _) = decor.shadow(size, [50.0, 50.0, 100.0, 100.0], 1.0, 1.0, false).expect("a shadow");
        let (buffer, bind) = shadows.bind(device);
        let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_ne_bytes()).collect();
        gpu.shared.queue.write_buffer(&buffer, 0, &bytes);
        let usage = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC;
        let texture = acde::gpu::texture(device, size, usage, "decor test");
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations { load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT), store: wgpu::StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });
            pass.set_pipeline(&shadows.pipeline);
            pass.set_bind_group(0, &bind, &[]);
            pass.draw(0..4, 0..1);
        }
        gpu.shared.submit([encoder.finish()]);
        let data = gpu.shared.read(&texture, [0, 0, size.0, size.1]).expect("read back");
        let alpha = |x: u32, y: u32| f32::from(data[((y * size.0 + x) * 4 + 3) as usize]) / 255.0;
        assert_eq!(alpha(100, 100), 0.0, "under the window");
        assert_eq!(alpha(60, 60), 0.0, "inside a rounded corner");
        let edge = alpha(48, 100);
        assert!(edge > 0.35 && edge < 0.65, "next to the left edge: {edge}");
        assert!(alpha(40, 100) < edge && alpha(30, 100) < alpha(40, 100), "fades away from the window");
        assert!(alpha(15, 100) < 0.02, "gone at 1.75 blur: {}", alpha(15, 100));
        let (left, top) = (alpha(46, 100), alpha(100, 46));
        assert!((left - top).abs() < 0.02, "the same on each side: {left} {top}");
        assert!(alpha(48, 48) < edge, "the corner past the rounding is lighter: {} vs {edge}", alpha(48, 48));
    }
}
