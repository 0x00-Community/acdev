pub const MOST_PIXELS: usize = 40 * 1024 * 1024;
const MOST_SIDE: u32 = 16384;

pub fn decode(png: &[u8]) -> Option<(usize, usize, Vec<u8>)> {
    decode_within(png, MOST_PIXELS)
}

pub fn decode_within(png: &[u8], most_pixels: usize) -> Option<(usize, usize, Vec<u8>)> {
    let limits = png::Limits { bytes: most_pixels.checked_mul(4)? };
    let mut decoder = png::Decoder::new_with_limits(std::io::Cursor::new(png), limits);
    decoder.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut reader = decoder.read_info().ok()?;
    let (width, height) = (reader.info().width, reader.info().height);
    if width == 0 || height == 0 || width > MOST_SIDE || height > MOST_SIDE || (width as usize) * (height as usize) > most_pixels {
        return None;
    }
    let mut pixels = vec![0u8; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut pixels).ok()?;
    pixels.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => pixels,
        png::ColorType::GrayscaleAlpha => pixels.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        _ => return None,
    };
    Some((info.width as usize, info.height as usize, rgba))
}

pub fn encode(width: usize, height: usize, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, u32::try_from(width).ok()?, u32::try_from(height).ok()?);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().ok()?;
    writer.write_image_data(rgba).ok()?;
    writer.finish().ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn rgba_survives_a_png_round_trip() {
        let rgba = vec![255, 0, 0, 255, 0, 255, 0, 128];
        let png = super::encode(2, 1, &rgba).unwrap();
        assert_eq!(super::decode(&png), Some((2, 1, rgba)));
    }

    #[test]
    fn images_over_the_limits_and_broken_ones_are_not_decoded() {
        let png = super::encode(4, 4, &[7; 64]).unwrap();
        assert!(super::decode_within(&png, 16).is_some());
        assert_eq!(super::decode_within(&png, 15), None);
        assert_eq!(super::decode(&png[..png.len() - 20]), None);
        assert_eq!(super::decode(b"\x89PNG\r\n\x1a\nnot really"), None);
        let mut header = Vec::new();
        png::Encoder::new(&mut header, 20000, 20000).write_header().unwrap().finish().ok();
        assert_eq!(super::decode(&header), None);
    }
}
