use std::path::Path;
use std::sync::Arc;

use acde::runtime::Outgoing;
use block2::DynBlock;
use objc2::rc::Retained;
use objc2::runtime::{NSObject, ProtocolObject};
use objc2::{AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSApplication, NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource, NSEventType, NSFilePromiseProvider,
    NSFilePromiseProviderDelegate, NSPasteboardWriting, NSView, NSWorkspace,
};
use objc2_foundation::{NSArray, NSCocoaErrorDomain, NSError, NSObjectProtocol, NSOperationQueue, NSPoint, NSRect, NSSize, NSString, NSURL};
use objc2_uniform_type_identifiers::UTType;

const ICON: f64 = 64.0;
const FOLDER: &str = "public.folder";
const DATA: &str = "public.data";
const WRITE_FAILED: isize = 512;

pub(crate) struct Promise {
    file: Arc<Outgoing>,
    queue: Retained<NSOperationQueue>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "AcdeHostFilePromise"]
    #[ivars = Promise]
    pub(crate) struct PromiseWriter;

    unsafe impl NSObjectProtocol for PromiseWriter {}

    unsafe impl NSFilePromiseProviderDelegate for PromiseWriter {
        #[unsafe(method_id(filePromiseProvider:fileNameForType:))]
        fn file_name(&self, _: &NSFilePromiseProvider, _: &NSString) -> Retained<NSString> {
            NSString::from_str(self.ivars().file.name())
        }

        #[unsafe(method(filePromiseProvider:writePromiseToURL:completionHandler:))]
        fn write_promise(&self, _: &NSFilePromiseProvider, url: &NSURL, done: &DynBlock<dyn Fn(*mut NSError)>) {
            match write(&self.ivars().file, url) {
                Ok(()) => done.call((std::ptr::null_mut(),)),
                Err(_) => {
                    let failed = NSError::new(WRITE_FAILED, unsafe { NSCocoaErrorDomain });
                    done.call((Retained::as_ptr(&failed).cast_mut(),));
                }
            }
        }

        #[unsafe(method_id(operationQueueForFilePromiseProvider:))]
        fn operation_queue(&self, _: &NSFilePromiseProvider) -> Retained<NSOperationQueue> {
            self.ivars().queue.clone()
        }
    }
);

fn write(file: &Outgoing, url: &NSURL) -> Result<(), String> {
    let target = url.to_file_path().ok_or_else(|| format!("{} is not a file URL", url.absoluteString().map(|s| s.to_string()).unwrap_or_default()))?;
    let written = file.write_to(&target).map_err(|e| e.to_string());
    if written.is_ok() && file.made_by_page() {
        crate::system::quarantine::mark(&target);
    }
    match &written {
        Ok(()) => log::info!("host window: {} written where it was dropped ({})", file.name(), shown(&target)),
        Err(e) => log::warn!("host window: {} was not written to {}: {e}", file.name(), shown(&target)),
    }
    written
}

fn shown(target: &Path) -> String {
    target.parent().map(|dir| dir.display().to_string()).unwrap_or_default()
}

pub(crate) fn file_type(file: &Outgoing) -> String {
    if file.is_folder() {
        return FOLDER.to_owned();
    }
    let extension = Path::new(file.name()).extension().and_then(|e| e.to_str()).unwrap_or_default();
    let found = (!extension.is_empty()).then(|| UTType::typeWithFilenameExtension(&NSString::from_str(extension))).flatten();
    found.map_or_else(|| DATA.to_owned(), |kind| kind.identifier().to_string())
}

pub(crate) fn provider(file: &Arc<Outgoing>) -> Retained<NSFilePromiseProvider> {
    let queue = NSOperationQueue::new();
    let writer = PromiseWriter::alloc().set_ivars(Promise { file: file.clone(), queue });
    let writer: Retained<PromiseWriter> = unsafe { msg_send![super(writer), init] };
    let provider = NSFilePromiseProvider::initWithFileType_delegate(
        NSFilePromiseProvider::alloc(),
        &NSString::from_str(&file_type(file)),
        ProtocolObject::from_ref(&*writer),
    );
    unsafe { provider.setUserInfo(Some(&writer)) };
    provider
}

pub(crate) struct Ivars {
    ended: Box<dyn Fn(bool)>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "AcdeHostDragOut"]
    #[ivars = Ivars]
    pub(crate) struct DragOut;

    unsafe impl NSObjectProtocol for DragOut {}

    unsafe impl NSDraggingSource for DragOut {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operations(&self, _: &NSDraggingSession, context: NSDraggingContext) -> NSDragOperation {
            Self::allowed(context)
        }

        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn ended(&self, _: &NSDraggingSession, _: NSPoint, operation: NSDragOperation) {
            (self.ivars().ended)(operation != NSDragOperation::None);
            SOURCE.with(|source| source.borrow_mut().take());
        }
    }
);

impl DragOut {
    fn allowed(context: NSDraggingContext) -> NSDragOperation {
        if context == NSDraggingContext::WithinApplication { NSDragOperation::None } else { NSDragOperation::Copy }
    }
}

thread_local! {
    static SOURCE: std::cell::RefCell<Option<Retained<DragOut>>> = const { std::cell::RefCell::new(None) };
}

pub(crate) fn begin(view: &NSView, files: &[Arc<Outgoing>], ended: impl Fn(bool) + 'static) -> bool {
    let Some(mtm) = MainThreadMarker::new() else { return false };
    let Some(event) = NSApplication::sharedApplication(mtm).currentEvent() else {
        log::warn!("host window: no mouse event to drag files out with");
        return false;
    };
    if !matches!(event.r#type(), NSEventType::LeftMouseDragged | NSEventType::LeftMouseDown) {
        log::warn!("host window: files are dragged out only with the left button held");
        return false;
    }
    let at = view.convertPoint_fromView(event.locationInWindow(), None);
    let workspace = NSWorkspace::sharedWorkspace();
    let items: Vec<Retained<NSDraggingItem>> = files
        .iter()
        .enumerate()
        .map(|(i, file)| {
            let provider = provider(file);
            let writer: &ProtocolObject<dyn NSPasteboardWriting> = ProtocolObject::from_ref(&*provider);
            let item = NSDraggingItem::initWithPasteboardWriter(NSDraggingItem::alloc(), writer);
            let offset = (i.min(4) as f64) * 6.0;
            let frame = NSRect::new(NSPoint::new(at.x - ICON / 2.0 + offset, at.y - ICON / 2.0 + offset), NSSize::new(ICON, ICON));
            let icon = UTType::typeWithIdentifier(&NSString::from_str(&file_type(file))).map(|kind| workspace.iconForContentType(&kind));
            unsafe { item.setDraggingFrame_contents(frame, icon.as_deref().map(|icon| icon.as_ref())) };
            item
        })
        .collect();
    let source = DragOut::alloc(mtm).set_ivars(Ivars { ended: Box::new(ended) });
    let source: Retained<DragOut> = unsafe { msg_send![super(source), init] };
    let session = view.beginDraggingSessionWithItems_event_source(&NSArray::from_retained_slice(&items), &event, ProtocolObject::from_ref(&*source));
    session.setAnimatesToStartingPositionsOnCancelOrFail(true);
    SOURCE.with(|kept| *kept.borrow_mut() = Some(source));
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_app_kit::NSPasteboard;

    struct Scratch(std::path::PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("acde-drag-out-{name}-{}", std::process::id()));
            _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn delegate(provider: &NSFilePromiseProvider) -> Retained<ProtocolObject<dyn NSFilePromiseProviderDelegate>> {
        provider.delegate().expect("the provider keeps its writer")
    }

    fn fulfil(provider: &NSFilePromiseProvider, target: &Path) -> bool {
        let url = NSURL::from_file_path(target).unwrap();
        let ok = Arc::new(std::sync::Mutex::new(None));
        let seen = ok.clone();
        let done = block2::RcBlock::new(move |error: *mut NSError| *seen.lock().unwrap() = Some(error.is_null()));
        delegate(provider).filePromiseProvider_writePromiseToURL_completionHandler(provider, &url, &done);
        ok.lock().unwrap().expect("the promise answers when it is written")
    }

    #[test]
    fn each_file_is_a_promise_named_after_it_with_a_type_from_its_extension() {
        let files = [Arc::new(Outgoing::bytes("报告 1.pdf", b"%PDF".to_vec())), Arc::new(Outgoing::bytes("notes", b"n".to_vec()))];
        let providers: Vec<_> = files.iter().map(provider).collect();
        assert_eq!(providers[0].fileType().to_string(), "com.adobe.pdf");
        assert_eq!(providers[1].fileType().to_string(), "public.data");
        assert!(providers[0].userInfo().is_some(), "the promise keeps its writer alive");
        let named = |provider: &NSFilePromiseProvider| -> String {
            let writer = delegate(provider);
            let kind = provider.fileType();
            let name: Retained<NSString> = unsafe { msg_send![&*writer, filePromiseProvider: provider, fileNameForType: &*kind] };
            name.to_string()
        };
        assert_eq!(named(&providers[0]), "报告 1.pdf");
        assert_eq!(named(&providers[1]), "notes");
    }

    #[test]
    fn the_promises_go_on_a_drag_pasteboard_as_promised_files() {
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        pasteboard.clearContents();
        let files = [Arc::new(Outgoing::bytes("a.txt", b"a".to_vec())), Arc::new(Outgoing::bytes("b.png", b"b".to_vec()))];
        let writers: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = files.iter().map(|file| ProtocolObject::from_retained(provider(file))).collect();
        assert!(pasteboard.writeObjects(&NSArray::from_retained_slice(&writers)));
        let items = pasteboard.pasteboardItems().unwrap();
        assert_eq!(items.len(), 2);
        let types: Vec<String> = items.objectAtIndex(1).types().iter().map(|kind| kind.to_string()).collect();
        assert!(types.iter().any(|kind| kind == "com.apple.NSFilePromiseItemMetaData"), "{types:?}");
        assert!(types.iter().any(|kind| kind == "com.apple.pasteboard.promised-file-content-type"), "{types:?}");
        let _: () = unsafe { msg_send![&*pasteboard, releaseGlobally] };
    }

    #[test]
    fn a_promise_writes_the_bytes_where_the_drop_asks_and_never_over_a_file() {
        let scratch = Scratch::new("write");
        let promised = provider(&Arc::new(Outgoing::bytes("made.txt", b"made".to_vec())));
        let target = scratch.0.join("made.txt");
        assert!(fulfil(&promised, &target));
        assert_eq!(std::fs::read(&target).unwrap(), b"made");
        assert!(crate::system::quarantine::quarantined(&target).is_some(), "bytes a page made are marked as downloaded");
        assert!(!fulfil(&promised, &target), "a second drop on the same name fails rather than replace it");
        assert_eq!(std::fs::read(&target).unwrap(), b"made");
    }

    #[test]
    fn only_drops_outside_the_app_are_offered_a_copy() {
        assert_eq!(DragOut::allowed(NSDraggingContext::OutsideApplication), NSDragOperation::Copy);
        assert_eq!(DragOut::allowed(NSDraggingContext::WithinApplication), NSDragOperation::None);
    }
}
