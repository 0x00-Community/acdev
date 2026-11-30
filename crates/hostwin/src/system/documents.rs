use std::cell::OnceCell;
use std::path::PathBuf;

use objc2::rc::Retained;
use objc2::runtime::NSObject;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::NSApplicationWillFinishLaunchingNotification;
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager, NSNotification, NSNotificationCenter, NSObjectProtocol};

const fn code(name: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*name)
}

const CORE_EVENTS: u32 = code(b"aevt");
const OPEN_DOCUMENTS: u32 = code(b"odoc");
const DIRECT_OBJECT: u32 = code(b"----");
const LIST: u32 = code(b"list");

pub(crate) struct Ivars {
    opened: Box<dyn Fn(Vec<PathBuf>)>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "AcdeHostDocuments"]
    #[ivars = Ivars]
    pub(crate) struct Documents;

    impl Documents {
        #[unsafe(method(willFinishLaunching:))]
        fn will_finish_launching(&self, _: &NSNotification) {
            self.handle_open_events();
        }

        #[unsafe(method(openDocuments:withReply:))]
        fn open_documents(&self, event: &NSAppleEventDescriptor, _: &NSAppleEventDescriptor) {
            let paths = paths(event);
            log::info!("host: the system opens {} with this app", paths.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join(", "));
            if !paths.is_empty() {
                (self.ivars().opened)(paths);
            }
        }
    }

    unsafe impl NSObjectProtocol for Documents {}
);

impl Documents {
    fn new(mtm: MainThreadMarker, opened: impl Fn(Vec<PathBuf>) + 'static) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Ivars { opened: Box::new(opened) });
        unsafe { msg_send![super(this), init] }
    }

    fn handle_open_events(&self) {
        let manager = NSAppleEventManager::sharedAppleEventManager();
        unsafe { manager.setEventHandler_andSelector_forEventClass_andEventID(self, sel!(openDocuments:withReply:), CORE_EVENTS, OPEN_DOCUMENTS) };
    }
}

thread_local! {
    static DOCUMENTS: OnceCell<Retained<Documents>> = const { OnceCell::new() };
}

pub(crate) fn listen(mtm: MainThreadMarker, opened: impl Fn(Vec<PathBuf>) + 'static) {
    DOCUMENTS.with(|cell| {
        if cell.get().is_some() {
            return;
        }
        let documents = Documents::new(mtm, opened);
        let center = NSNotificationCenter::defaultCenter();
        unsafe {
            center.addObserver_selector_name_object(&documents, sel!(willFinishLaunching:), Some(NSApplicationWillFinishLaunchingNotification), None);
        }
        let _ = cell.set(documents);
    });
}

pub(crate) fn paths(event: &NSAppleEventDescriptor) -> Vec<PathBuf> {
    let Some(direct) = event.paramDescriptorForKeyword(DIRECT_OBJECT) else { return Vec::new() };
    let items =
        if direct.descriptorType() == LIST { (1..=direct.numberOfItems()).filter_map(|at| direct.descriptorAtIndex(at)).collect() } else { vec![direct] };
    items.iter().filter_map(|item| item.fileURLValue()).filter_map(|url| url.to_file_path()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_foundation::NSURL;

    fn open_event(direct: &NSAppleEventDescriptor) -> Retained<NSAppleEventDescriptor> {
        let event = NSAppleEventDescriptor::appleEventWithEventClass_eventID_targetDescriptor_returnID_transactionID(CORE_EVENTS, OPEN_DOCUMENTS, None, -1, 0);
        event.setParamDescriptor_forKeyword(direct, DIRECT_OBJECT);
        event
    }

    fn file(path: &str) -> Retained<NSAppleEventDescriptor> {
        NSAppleEventDescriptor::descriptorWithFileURL(&NSURL::from_file_path(path).unwrap())
    }

    #[test]
    fn every_file_of_a_list_is_opened_in_order() {
        let list = NSAppleEventDescriptor::listDescriptor();
        for (at, path) in ["/tmp/a b.txt", "/Users/x/Documents/报告.docx", "/Volumes/USB/folder"].iter().enumerate() {
            list.insertDescriptor_atIndex(&file(path), at as isize + 1);
        }
        assert_eq!(paths(&open_event(&list)), [PathBuf::from("/tmp/a b.txt"), "/Users/x/Documents/报告.docx".into(), "/Volumes/USB/folder".into()]);
    }

    #[test]
    fn a_single_file_is_opened_too_and_an_event_without_files_opens_nothing() {
        assert_eq!(paths(&open_event(&file("/tmp/one.md"))), [PathBuf::from("/tmp/one.md")]);
        assert!(paths(&open_event(&NSAppleEventDescriptor::listDescriptor())).is_empty());
        let empty = NSAppleEventDescriptor::appleEventWithEventClass_eventID_targetDescriptor_returnID_transactionID(CORE_EVENTS, OPEN_DOCUMENTS, None, -1, 0);
        assert!(paths(&empty).is_empty());
    }
}
