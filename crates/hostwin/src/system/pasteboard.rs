use std::path::PathBuf;

use acde::render::ClipboardEntry;
use objc2::AnyThread;
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2_app_kit::{
    NSBitmapFormat, NSBitmapImageFileType, NSBitmapImageRep, NSDeviceRGBColorSpace, NSPasteboard, NSPasteboardItem, NSPasteboardType, NSPasteboardTypeFileURL,
    NSPasteboardTypePNG, NSPasteboardTypeString, NSPasteboardTypeTIFF, NSPasteboardWriting,
};
use objc2_foundation::{NSArray, NSData, NSDictionary, NSString, NSURL};

pub(crate) fn general() -> Retained<NSPasteboard> {
    NSPasteboard::generalPasteboard()
}

pub(crate) fn write(pasteboard: &NSPasteboard, entries: &[ClipboardEntry], files: &[PathBuf]) {
    let text = ClipboardEntry::find(entries, ClipboardEntry::TEXT).map(|entry| String::from_utf8_lossy(&entry.data).into_owned());
    let image = ClipboardEntry::find(entries, ClipboardEntry::PNG).and_then(|entry| redrawn(&entry.data));
    let first = NSPasteboardItem::new();
    if let Some(text) = &text {
        first.setString_forType(&NSString::from_str(text), unsafe { NSPasteboardTypeString });
    }
    if let Some((png, tiff)) = &image {
        first.setData_forType(&NSData::with_bytes(png), unsafe { NSPasteboardTypePNG });
        if let Some(tiff) = tiff {
            first.setData_forType(tiff, unsafe { NSPasteboardTypeTIFF });
        }
    }
    let urls: Vec<Retained<NSURL>> = files.iter().filter_map(NSURL::from_file_path).collect();
    let mut items = vec![first];
    for (i, url) in urls.iter().enumerate() {
        if i > 0 {
            items.push(NSPasteboardItem::new());
        }
        let Some(string) = url.absoluteString() else { continue };
        items[i].setString_forType(&string, unsafe { NSPasteboardTypeFileURL });
    }
    pasteboard.clearContents();
    if text.is_some() || image.is_some() || !urls.is_empty() {
        let writers: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = items.into_iter().map(ProtocolObject::from_retained).collect();
        if !pasteboard.writeObjects(&NSArray::from_retained_slice(&writers)) {
            log::warn!("clipboard: the pasteboard did not take what was copied");
        }
    }
    WRITTEN.lock().unwrap_or_else(|e| e.into_inner()).insert(pasteboard.name().to_string(), pasteboard.changeCount());
}

static WRITTEN: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, isize>>> = std::sync::LazyLock::new(Default::default);

fn ours(pasteboard: &NSPasteboard) -> bool {
    WRITTEN.lock().unwrap_or_else(|e| e.into_inner()).get(&pasteboard.name().to_string()) == Some(&pasteboard.changeCount())
}

fn redrawn(png: &[u8]) -> Option<(Vec<u8>, Option<Retained<NSData>>)> {
    let Some((width, height, rgba)) = crate::clipimage::decode(png) else {
        log::warn!("clipboard: the copied image is not a PNG within {} pixels; it is left out", crate::clipimage::MOST_PIXELS);
        return None;
    };
    let png = crate::clipimage::encode(width, height, &rgba)?;
    Some((png, tiff(width, height, &rgba)))
}

fn tiff(width: usize, height: usize, rgba: &[u8]) -> Option<Retained<NSData>> {
    let row = width.checked_mul(4)?;
    let image = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bitmapFormat_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            isize::try_from(width).ok()?,
            isize::try_from(height).ok()?,
            8,
            4,
            true,
            false,
            NSDeviceRGBColorSpace,
            NSBitmapFormat::AlphaNonpremultiplied,
            isize::try_from(row).ok()?,
            32,
        )
    }?;
    let pixels = image.bitmapData();
    if pixels.is_null() || usize::try_from(image.bytesPerRow()).ok()? != row || rgba.len() != row.checked_mul(height)? {
        return None;
    }
    unsafe { std::ptr::copy_nonoverlapping(rgba.as_ptr(), pixels, rgba.len()) };
    image.TIFFRepresentation()
}

fn has(pasteboard: &NSPasteboard, kinds: &[&NSPasteboardType]) -> bool {
    pasteboard.availableTypeFromArray(&NSArray::from_slice(kinds)).is_some()
}

pub(crate) fn types(pasteboard: &NSPasteboard) -> Vec<String> {
    let files = !files(pasteboard).is_empty();
    let images = unsafe { [NSPasteboardTypePNG, NSPasteboardTypeTIFF] };
    let image = (!files || ours(pasteboard)) && has(pasteboard, &images);
    let text = pasteboard.stringForType(unsafe { NSPasteboardTypeString }).is_some_and(|text| text.length() > 0);
    [(image, ClipboardEntry::PNG), (text, ClipboardEntry::TEXT)].into_iter().filter(|(has, _)| *has).map(|(_, mime)| mime.to_owned()).collect()
}

pub(crate) fn read(pasteboard: &NSPasteboard, mime: &str) -> Option<Vec<u8>> {
    match mime {
        ClipboardEntry::TEXT => {
            pasteboard.stringForType(unsafe { NSPasteboardTypeString }).map(|text| text.to_string().into_bytes()).filter(|text| !text.is_empty())
        }
        ClipboardEntry::PNG => png(pasteboard),
        _ => None,
    }
}

fn png(pasteboard: &NSPasteboard) -> Option<Vec<u8>> {
    if let Some(png) = pasteboard.dataForType(unsafe { NSPasteboardTypePNG }) {
        return Some(png.to_vec());
    }
    let tiff = pasteboard.dataForType(unsafe { NSPasteboardTypeTIFF })?;
    let image = NSBitmapImageRep::imageRepWithData(&tiff)?;
    let png = unsafe { image.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }?;
    Some(png.to_vec())
}

pub(crate) fn files(pasteboard: &NSPasteboard) -> Vec<PathBuf> {
    crate::system::drop_target::file_paths(pasteboard)
}

pub(crate) fn copy(pasteboard: &NSPasteboard, entries: Vec<ClipboardEntry>, files: &[acde::runtime::Outgoing]) {
    let located = crate::system::spill::locations(files);
    write(pasteboard, &entries, &located);
    if !files.is_empty() {
        log::info!("clipboard: {} of {} file(s) copied for the system", located.len(), files.len());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::msg_send;

    struct Private(Retained<NSPasteboard>);

    impl Private {
        fn new() -> Self {
            let pasteboard = NSPasteboard::pasteboardWithUniqueName();
            pasteboard.clearContents();
            Self(pasteboard)
        }
    }

    impl Drop for Private {
        fn drop(&mut self) {
            let _: () = unsafe { msg_send![&*self.0, releaseGlobally] };
        }
    }

    const PNG: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08,
        0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0x00,
        0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    #[test]
    fn text_and_an_image_go_on_together_and_come_back() {
        let board = Private::new();
        write(&board.0, &[ClipboardEntry::text("caption"), ClipboardEntry::new(ClipboardEntry::PNG, PNG)], &[]);
        assert_eq!(types(&board.0), ["image/png", "text/plain"]);
        assert_eq!(read(&board.0, "text/plain").as_deref(), Some(&b"caption"[..]));
        assert_eq!(read(&board.0, "image/png").and_then(|png| crate::clipimage::decode(&png)), crate::clipimage::decode(PNG));
        assert!(files(&board.0).is_empty());
        assert_eq!(read(&board.0, "text/uri-list"), None);
    }

    #[test]
    fn a_broken_or_oversized_image_from_a_page_never_reaches_the_pasteboard() {
        let board = Private::new();
        let mut huge = Vec::new();
        png::Encoder::new(&mut huge, 20000, 20000).write_header().unwrap().finish().ok();
        for bad in [&PNG[..PNG.len() - 12], b"\x89PNG\r\n\x1a\nnot an image".as_slice(), huge.as_slice()] {
            write(&board.0, &[ClipboardEntry::text("caption"), ClipboardEntry::new(ClipboardEntry::PNG, bad)], &[]);
            assert_eq!(types(&board.0), ["text/plain"]);
            let kinds: Vec<String> = board.0.types().unwrap().iter().map(|kind| kind.to_string()).collect();
            assert!(!kinds.iter().any(|kind| kind == "public.png" || kind == "public.tiff"), "{kinds:?}");
        }
    }

    #[test]
    fn the_image_on_the_pasteboard_is_one_hostwin_drew_again_in_png_and_tiff() {
        let board = Private::new();
        let rgba = [255, 0, 0, 255, 0, 255, 0, 128];
        let png = crate::clipimage::encode(2, 1, &rgba).unwrap();
        let padded = [png.as_slice(), b"trailing bytes after IEND"].concat();
        write(&board.0, &[ClipboardEntry::new(ClipboardEntry::PNG, padded.clone())], &[]);
        let written = board.0.dataForType(unsafe { NSPasteboardTypePNG }).unwrap().to_vec();
        assert_ne!(written, padded, "the page's bytes are not passed on as they came");
        assert_eq!(crate::clipimage::decode(&written), Some((2, 1, rgba.to_vec())));
        let tiff = board.0.dataForType(unsafe { NSPasteboardTypeTIFF }).unwrap();
        let back = NSBitmapImageRep::imageRepWithData(&tiff).unwrap();
        assert_eq!((back.pixelsWide(), back.pixelsHigh()), (2, 1));
    }

    #[test]
    fn an_image_another_app_put_there_as_tiff_is_read_as_png() {
        let board = Private::new();
        let tiff = tiff(1, 1, &[0, 0, 255, 255]).unwrap();
        board.0.setData_forType(Some(&tiff), unsafe { NSPasteboardTypeTIFF });
        assert_eq!(types(&board.0), ["image/png"]);
        let png = read(&board.0, "image/png").unwrap();
        assert_eq!(&png[..8], &PNG[..8]);
        assert_eq!(crate::clipimage::decode(&png).map(|(w, h, _)| (w, h)), Some((1, 1)));
    }

    #[test]
    fn files_go_on_as_one_item_each_with_the_text_on_the_first_like_finder_puts_them() {
        let board = Private::new();
        let paths = [PathBuf::from("/tmp/a b.txt"), PathBuf::from("/Users/x/Documents/报告.docx")];
        write(&board.0, &[ClipboardEntry::text("a b.txt\n报告.docx")], &paths);
        let items = board.0.pasteboardItems().unwrap();
        assert_eq!(items.len(), 2);
        assert!(items.objectAtIndex(0).stringForType(unsafe { NSPasteboardTypeString }).is_some());
        assert!(items.objectAtIndex(1).stringForType(unsafe { NSPasteboardTypeString }).is_none());
        assert_eq!(files(&board.0), paths);
        assert_eq!(types(&board.0), ["text/plain"]);
    }

    #[test]
    fn the_icon_finder_puts_next_to_copied_files_is_not_offered_as_an_image() {
        let board = Private::new();
        let item = NSPasteboardItem::new();
        item.setData_forType(&NSData::with_bytes(PNG), unsafe { NSPasteboardTypePNG });
        let url = NSURL::from_file_path("/tmp/icon-owner.txt").unwrap().absoluteString().unwrap();
        item.setString_forType(&url, unsafe { NSPasteboardTypeFileURL });
        assert!(board.0.writeObjects(&NSArray::from_retained_slice(&[ProtocolObject::from_retained(item)])));
        assert_eq!(types(&board.0), Vec::<String>::new());
        assert_eq!(files(&board.0), [PathBuf::from("/tmp/icon-owner.txt")]);
    }

    #[test]
    fn an_image_copied_in_dopame_with_its_file_stays_an_image_until_someone_else_copies() {
        let board = Private::new();
        write(&board.0, &[ClipboardEntry::text("/p/a.png"), ClipboardEntry::new(ClipboardEntry::PNG, PNG)], &[PathBuf::from("/p/a.png")]);
        assert_eq!(types(&board.0), ["image/png", "text/plain"]);
        assert_eq!(files(&board.0), [PathBuf::from("/p/a.png")]);
        board.0.clearContents();
        let item = NSPasteboardItem::new();
        item.setData_forType(&NSData::with_bytes(PNG), unsafe { NSPasteboardTypePNG });
        item.setString_forType(&NSURL::from_file_path("/q/b.txt").unwrap().absoluteString().unwrap(), unsafe { NSPasteboardTypeFileURL });
        assert!(board.0.writeObjects(&NSArray::from_retained_slice(&[ProtocolObject::from_retained(item)])));
        assert_eq!(types(&board.0), Vec::<String>::new());
    }

    #[test]
    fn copying_nothing_empties_the_pasteboard() {
        let board = Private::new();
        write(&board.0, &[ClipboardEntry::text("old")], &[]);
        write(&board.0, &[], &[]);
        assert!(types(&board.0).is_empty());
        assert!(files(&board.0).is_empty());
    }

    #[test]
    fn copied_files_that_live_on_disk_are_not_copied_again_and_made_ones_are() {
        let board = Private::new();
        let made = acde::runtime::Outgoing::bytes("made.txt", b"made".to_vec());
        copy(&board.0, vec![ClipboardEntry::text("made.txt")], &[made]);
        let on_board = files(&board.0);
        assert_eq!(on_board.len(), 1);
        assert_eq!(std::fs::read(&on_board[0]).unwrap(), b"made");
        assert_eq!(on_board[0].file_name().and_then(|n| n.to_str()), Some("made.txt"));
    }
}
