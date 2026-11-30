use std::path::Path;

const BUILT_IN: &[u8] = include_bytes!("icon.svg");
const SIDE: f32 = 512.0;
const MOST_BYTES: u64 = 8 << 20;

#[derive(Debug)]
pub(crate) struct AppIcon {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl AppIcon {
    pub fn built_in() -> Result<Self, String> {
        Self::svg(BUILT_IN).map_err(|e| format!("the built-in icon: {e}"))
    }

    pub fn load(path: &Path) -> Result<Self, String> {
        let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
        if size > MOST_BYTES {
            return Err(format!("{size} bytes, more than an icon takes ({MOST_BYTES})"));
        }
        let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
        match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
            Some("svg") => Self::svg(&bytes),
            Some("png") => Self::png(&bytes),
            _ => Err("an icon is an .svg or a .png".into()),
        }
    }

    fn svg(bytes: &[u8]) -> Result<Self, String> {
        let tree = resvg::usvg::Tree::from_data(bytes, &resvg::usvg::Options::default()).map_err(|e| format!("not an SVG image: {e}"))?;
        let size = tree.size();
        let scale = SIDE / size.width().max(size.height());
        let (width, height) = ((size.width() * scale).round().max(1.0) as u32, (size.height() * scale).round().max(1.0) as u32);
        let mut pixmap = resvg::tiny_skia::Pixmap::new(width, height).ok_or("an empty SVG image")?;
        resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(scale, scale), &mut pixmap.as_mut());
        let rgba = pixmap.pixels().iter().flat_map(|p| {
            let c = p.demultiply();
            [c.red(), c.green(), c.blue(), c.alpha()]
        });
        Ok(Self { width, height, rgba: rgba.collect() })
    }

    fn png(bytes: &[u8]) -> Result<Self, String> {
        let (width, height, rgba) = crate::clipimage::decode(bytes).ok_or("not a PNG image")?;
        let side = |n: usize| u32::try_from(n).ok().filter(|n| *n > 0);
        let (Some(width), Some(height)) = (side(width), side(height)) else { return Err("an empty PNG image".into()) };
        Ok(Self { width, height, rgba })
    }

    #[cfg(target_os = "macos")]
    pub fn png_bytes(&self) -> Option<Vec<u8>> {
        crate::clipimage::encode(self.width as usize, self.height as usize, &self.rgba)
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn show_in_dock(icon: &AppIcon) {
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    let Some(mtm) = objc2::MainThreadMarker::new() else { return log::warn!("host window: the Dock icon is set on the main thread only") };
    let Some(png) = icon.png_bytes() else { return log::warn!("host window: the icon did not encode") };
    let Some(image) = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&png)) else {
        return log::warn!("host window: AppKit took no image from the icon");
    };
    unsafe { NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&image)) };
    log::info!("host window: the Dock shows the icon ({}x{})", icon.width, icon.height);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel(icon: &AppIcon, x: u32, y: u32) -> [u8; 4] {
        let at = ((y * icon.width + x) * 4) as usize;
        icon.rgba[at..at + 4].try_into().expect("four bytes")
    }

    #[test]
    fn the_built_in_icon_is_a_square_tile_with_clear_margins_and_an_opaque_plate() {
        let icon = AppIcon::built_in().expect("the built-in icon");
        assert_eq!((icon.width, icon.height), (512, 512));
        assert_eq!(pixel(&icon, 4, 4)[3], 0, "the margin");
        assert_eq!(pixel(&icon, 256, 70)[3], 255, "the plate");
    }

    #[test]
    fn an_svg_scales_to_the_longest_side_and_a_png_keeps_its_pixels() {
        let dir = std::env::temp_dir().join(format!("acde-icon-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a scratch folder");
        let svg = dir.join("wide.svg");
        std::fs::write(&svg, r##"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#ff0000"/></svg>"##)
            .expect("written");
        let wide = AppIcon::load(&svg).expect("an SVG icon");
        assert_eq!((wide.width, wide.height), (512, 256));
        assert_eq!(pixel(&wide, 10, 10), [255, 0, 0, 255]);
        let png = dir.join("dot.PNG");
        std::fs::write(&png, crate::clipimage::encode(2, 1, &[0, 0, 255, 255, 0, 255, 0, 128]).expect("encoded")).expect("written");
        let dot = AppIcon::load(&png).expect("a PNG icon");
        assert_eq!((dot.width, dot.height, dot.rgba.as_slice()), (2, 1, [0, 0, 255, 255, 0, 255, 0, 128].as_slice()));
        let text = dir.join("icon.txt");
        std::fs::write(&text, "x").expect("written");
        assert!(AppIcon::load(&text).is_err());
        let broken = dir.join("broken.svg");
        std::fs::write(&broken, "not svg").expect("written");
        assert!(AppIcon::load(&broken).unwrap_err().starts_with("not an SVG image"));
        assert!(AppIcon::load(&dir.join("gone.png")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
