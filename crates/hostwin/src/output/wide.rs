use acde::gpu::wgpu;

pub(crate) const TO_P3: &str = r"
fn to_p3(c: vec3<f32>) -> vec3<f32> {
    let e = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
    let l = select(pow((e + 0.055) / 1.055, vec3<f32>(2.4)), e / 12.92, e <= vec3<f32>(0.04045));
    let m = mat3x3<f32>(vec3<f32>(0.8224621, 0.0331941, 0.0170827), vec3<f32>(0.1775380, 0.9668058, 0.0723974), vec3<f32>(0.0, 0.0, 0.9105199));
    let s = clamp(m * l, vec3<f32>(0.0), vec3<f32>(1.0));
    return select(1.055 * pow(s, vec3<f32>(1.0 / 2.4)) - 0.055, s * 12.92, s <= vec3<f32>(0.0031308));
}
";

const SHADER: &str = r"
struct Shift {
    offset: vec2<f32>,
    pad: vec2<f32>,
}

@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var<uniform> shift: Shift;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) at: vec4<f32>) -> @location(0) vec4<f32> {
    let c = textureLoad(source, vec2<i32>(floor(at.xy + shift.offset)), 0);
    if (c.a <= 0.0) {
        return vec4<f32>(0.0);
    }
    return vec4<f32>(to_p3(c.rgb / c.a) * c.a, c.a);
}
";

const SHIFT_BYTES: u64 = 16;

pub(crate) struct Widen {
    device: wgpu::Device,
    queue: wgpu::Queue,
    replace: wgpu::RenderPipeline,
    over: wgpu::RenderPipeline,
    layout: wgpu::BindGroupLayout,
}

impl Widen {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue) -> Self {
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("acde host wide"),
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
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: wgpu::BufferSize::new(SHIFT_BYTES),
                    },
                    count: None,
                },
            ],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("acde host wide"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        let source = format!("{TO_P3}{SHADER}");
        let module =
            device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("acde host wide"), source: wgpu::ShaderSource::Wgsl(source.into()) });
        let pipeline = |blend: Option<wgpu::BlendState>| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some("acde host wide"),
                layout: Some(&pipeline_layout),
                vertex: wgpu::VertexState { module: &module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
                fragment: Some(wgpu::FragmentState {
                    module: &module,
                    entry_point: Some("fs"),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState { format: wgpu::TextureFormat::Rgba8Unorm, blend, write_mask: wgpu::ColorWrites::ALL })],
                }),
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        Self {
            device: device.clone(),
            queue: queue.clone(),
            replace: pipeline(None),
            over: pipeline(Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING)),
            layout,
        }
    }

    pub fn same_device(&self, device: &wgpu::Device) -> bool {
        self.device == *device
    }

    pub fn draw(&self, encoder: &mut wgpu::CommandEncoder, src: &wgpu::TextureView, dst: &wgpu::TextureView, from: [u32; 2], rect: [u32; 4], over: bool) {
        let [x, y, w, h] = rect;
        let size = dst.texture().size();
        if w == 0 || h == 0 || x >= size.width || y >= size.height {
            return;
        }
        let (w, h) = (w.min(size.width - x), h.min(size.height - y));
        let shift = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("acde host wide shift"),
            size: SHIFT_BYTES,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let values = [from[0] as f32 - x as f32, from[1] as f32 - y as f32, 0.0, 0.0];
        self.queue.write_buffer(&shift, 0, &values.iter().flat_map(|v| v.to_ne_bytes()).collect::<Vec<u8>>());
        let bind = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("acde host wide"),
            layout: &self.layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(src) },
                wgpu::BindGroupEntry { binding: 1, resource: shift.as_entire_binding() },
            ],
        });
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("acde host wide"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: dst,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Load, store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        pass.set_pipeline(if over { &self.over } else { &self.replace });
        pass.set_bind_group(0, &bind, &[]);
        pass.set_scissor_rect(x, y, w, h);
        pass.draw(0..3, 0..1);
    }
}

fn decode(c: f64) -> f64 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

fn encode(l: f64) -> f64 {
    let l = l.clamp(0.0, 1.0);
    if l <= 0.0031308 { l * 12.92 } else { 1.055 * l.powf(1.0 / 2.4) - 0.055 }
}

pub(crate) fn color_to_p3(c: wgpu::Color) -> wgpu::Color {
    let l = [decode(c.r), decode(c.g), decode(c.b)];
    wgpu::Color {
        r: encode(0.822_462_1 * l[0] + 0.177_538 * l[1]),
        g: encode(0.033_194_1 * l[0] + 0.966_805_8 * l[1]),
        b: encode(0.017_082_7 * l[0] + 0.072_397_4 * l[1] + 0.910_519_9 * l[2]),
        a: c.a,
    }
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            crc = if crc & 1 != 0 { 0xEDB8_8320 ^ (crc >> 1) } else { crc >> 1 };
        }
    }
    !crc
}

pub(crate) fn tag_png_p3(png: Vec<u8>) -> Vec<u8> {
    const AFTER_IHDR: usize = 8 + 4 + 4 + 13 + 4;
    if png.len() < AFTER_IHDR || &png[12..16] != b"IHDR" {
        return png;
    }
    let mut chunk = Vec::with_capacity(16);
    chunk.extend_from_slice(&4u32.to_be_bytes());
    chunk.extend_from_slice(b"cICP");
    chunk.extend_from_slice(&[12, 13, 0, 1]);
    let crc = crc32(&chunk[4..]);
    chunk.extend_from_slice(&crc.to_be_bytes());
    let mut out = Vec::with_capacity(png.len() + chunk.len());
    out.extend_from_slice(&png[..AFTER_IHDR]);
    out.extend_from_slice(&chunk);
    out.extend_from_slice(&png[AFTER_IHDR..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grey_stays_grey_and_srgb_red_is_inside_p3() {
        let grey = color_to_p3(wgpu::Color { r: 0.5, g: 0.5, b: 0.5, a: 1.0 });
        assert!((grey.r - 0.5).abs() < 1e-4 && (grey.g - 0.5).abs() < 1e-4 && (grey.b - 0.5).abs() < 1e-4);
        let red = color_to_p3(wgpu::Color { r: 1.0, g: 0.0, b: 0.0, a: 1.0 });
        assert_eq!([(red.r * 255.0).round(), (red.g * 255.0).round(), (red.b * 255.0).round()], [234.0, 51.0, 35.0]);
    }

    #[test]
    fn the_cicp_chunk_follows_ihdr_with_a_valid_crc() {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&[0; 13]);
        let crc = crc32(&png[12..29]);
        png.extend_from_slice(&crc.to_be_bytes());
        png.extend_from_slice(&[0, 0, 0, 0, b'I', b'E', b'N', b'D', 0xAE, 0x42, 0x60, 0x82]);
        let tagged = tag_png_p3(png);
        assert_eq!(&tagged[37..41], b"cICP");
        assert_eq!(&tagged[41..45], &[12, 13, 0, 1]);
        assert_eq!(u32::from_be_bytes(tagged[45..49].try_into().unwrap()), crc32(&tagged[37..45]));
        assert_eq!(crc32(b"IEND"), 0xAE42_6082);
    }
}
