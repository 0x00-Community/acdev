use std::cell::Cell;
use std::path::PathBuf;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSDragOperation, NSDraggingDestination, NSDraggingInfo, NSPasteboard, NSPasteboardTypeFileURL,
    NSPasteboardURLReadingFileURLsOnlyKey, NSView,
};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSObjectProtocol, NSPoint, NSURL};

use crate::platform::FileDrag;

pub(crate) struct Ivars {
    send: Box<dyn Fn(FileDrag)>,
    files: Cell<bool>,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "AcdeHostDropTarget"]
    #[ivars = Ivars]
    pub(crate) struct DropTarget;

    impl DropTarget {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(hitTest:))]
        fn hit_test(&self, _: NSPoint) -> *mut NSView {
            std::ptr::null_mut()
        }
    }

    unsafe impl NSObjectProtocol for DropTarget {}

    unsafe impl NSDraggingDestination for DropTarget {
        #[unsafe(method(draggingEntered:))]
        fn dragging_entered(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> NSDragOperation {
            let paths = file_paths(&sender.draggingPasteboard());
            self.ivars().files.set(!paths.is_empty());
            if paths.is_empty() {
                return NSDragOperation::None;
            }
            (self.ivars().send)(FileDrag::Enter { paths, at: Some(self.at(sender)) });
            NSDragOperation::Copy
        }

        #[unsafe(method(draggingUpdated:))]
        fn dragging_updated(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> NSDragOperation {
            if !self.ivars().files.get() {
                return NSDragOperation::None;
            }
            (self.ivars().send)(FileDrag::Move { at: self.at(sender) });
            NSDragOperation::Copy
        }

        #[unsafe(method(draggingExited:))]
        fn dragging_exited(&self, _: Option<&ProtocolObject<dyn NSDraggingInfo>>) {
            if self.ivars().files.replace(false) {
                (self.ivars().send)(FileDrag::Leave);
            }
        }

        #[unsafe(method(wantsPeriodicDraggingUpdates))]
        fn wants_periodic_dragging_updates(&self) -> bool {
            false
        }

        #[unsafe(method(prepareForDragOperation:))]
        fn prepare_for_drag_operation(&self, _: &ProtocolObject<dyn NSDraggingInfo>) -> bool {
            self.ivars().files.get()
        }

        #[unsafe(method(performDragOperation:))]
        fn perform_drag_operation(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> bool {
            self.ivars().files.set(false);
            let paths = file_paths(&sender.draggingPasteboard());
            let any = !paths.is_empty();
            if any {
                (self.ivars().send)(FileDrag::Drop { paths, at: Some(self.at(sender)) });
            }
            any
        }
    }
);

impl DropTarget {
    fn at(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> [f64; 2] {
        let point = self.convertPoint_fromView(sender.draggingLocation(), None);
        [point.x, point.y]
    }
}

pub(crate) fn cover(mtm: MainThreadMarker, view: &NSView, send: impl Fn(FileDrag) + 'static) {
    let target = DropTarget::alloc(mtm).set_ivars(Ivars { send: Box::new(send), files: Cell::new(false) });
    let target: Retained<DropTarget> = unsafe { msg_send![super(target), initWithFrame: view.bounds()] };
    target.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable);
    target.registerForDraggedTypes(&NSArray::from_slice(&[unsafe { NSPasteboardTypeFileURL }]));
    view.addSubview(&target);
    if let Some(window) = view.window() {
        window.unregisterDraggedTypes();
    }
}

pub(crate) fn file_paths(pasteboard: &NSPasteboard) -> Vec<PathBuf> {
    let only_files = NSNumber::new_bool(true);
    let options = NSDictionary::<_, AnyObject>::from_slices(&[unsafe { NSPasteboardURLReadingFileURLsOnlyKey }], &[only_files.as_ref()]);
    let classes = NSArray::from_slice(&[NSURL::class()]);
    let Some(objects) = (unsafe { pasteboard.readObjectsForClasses_options(&classes, Some(&options)) }) else { return Vec::new() };
    objects.iter().filter_map(|object| object.downcast::<NSURL>().ok()).filter_map(|url| url.to_file_path()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_app_kit::NSPasteboardWriting;

    fn written(urls: &[Retained<NSURL>]) -> Retained<NSPasteboard> {
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        pasteboard.clearContents();
        let objects: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = urls.iter().map(|url| ProtocolObject::from_retained(url.clone())).collect();
        assert!(pasteboard.writeObjects(&NSArray::from_retained_slice(&objects)));
        pasteboard
    }

    #[test]
    fn every_file_of_a_drag_is_read_in_one_go() {
        let urls = ["/tmp/a b.txt", "/Users/x/Documents/报告.docx", "/tmp/three.md"].map(|path| NSURL::from_file_path(path).unwrap());
        let pasteboard = written(&urls);
        assert_eq!(file_paths(&pasteboard), [PathBuf::from("/tmp/a b.txt"), "/Users/x/Documents/报告.docx".into(), "/tmp/three.md".into()]);
        let _: () = unsafe { msg_send![&*pasteboard, releaseGlobally] };
    }

    #[test]
    fn links_that_are_not_files_are_left_out() {
        let web = NSURL::URLWithString(&objc2_foundation::NSString::from_str("https://example.com/a.txt")).unwrap();
        let pasteboard = written(&[web, NSURL::from_file_path("/tmp/kept.txt").unwrap()]);
        assert_eq!(file_paths(&pasteboard), [PathBuf::from("/tmp/kept.txt")]);
        let _: () = unsafe { msg_send![&*pasteboard, releaseGlobally] };
    }
}
