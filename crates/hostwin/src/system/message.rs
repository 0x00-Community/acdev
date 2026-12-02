use winit::window::Window;

use crate::MessageBoxRequest;
use crate::platform::MessageReply;

#[cfg(target_os = "macos")]
mod appkit {
    use std::cell::{Cell, RefCell};

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2::rc::Retained;
    use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn, NSAlertStyle, NSControlStateValueOff, NSControlStateValueOn, NSModalResponse, NSView, NSWindow};
    use objc2_foundation::NSString;
    use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use winit::window::Window;

    use crate::platform::MessageReply;
    use crate::{MessageBoxAnswer, MessageBoxRequest};

    thread_local! {
        static SHOWN: RefCell<Vec<Retained<NSAlert>>> = const { RefCell::new(Vec::new()) };
    }

    fn window_of(window: &Window) -> Option<Retained<NSWindow>> {
        let RawWindowHandle::AppKit(handle) = window.window_handle().ok()?.as_raw() else {
            return None;
        };
        let view: &NSView = unsafe { handle.ns_view.cast::<NSView>().as_ref() };
        view.window()
    }

    pub(super) fn style(kind: &str) -> NSAlertStyle {
        match kind {
            "error" => NSAlertStyle::Critical,
            "warning" | "question" => NSAlertStyle::Warning,
            _ => NSAlertStyle::Informational,
        }
    }

    pub(super) fn button(response: NSModalResponse, buttons: usize) -> Option<usize> {
        let at = response.checked_sub(NSAlertFirstButtonReturn)?;
        usize::try_from(at).ok().filter(|at| *at < buttons)
    }

    pub(super) fn show(parent: &Window, request: MessageBoxRequest, reply: MessageReply) {
        let (Some(mtm), Some(window)) = (MainThreadMarker::new(), window_of(parent)) else {
            let _ = reply.send(Ok(None));
            return;
        };
        let alert = NSAlert::new(mtm);
        alert.setAlertStyle(style(&request.kind));
        let headline = if request.message.is_empty() { &request.title } else { &request.message };
        alert.setMessageText(&NSString::from_str(headline));
        alert.setInformativeText(&NSString::from_str(&request.detail));
        for label in &request.buttons {
            alert.addButtonWithTitle(&NSString::from_str(label));
        }
        let buttons = alert.buttons();
        for (at, button) in buttons.iter().enumerate() {
            let key = match at {
                at if at == request.default_id => "\r",
                at if at == request.cancel_id => "\u{1b}",
                _ => "",
            };
            button.setKeyEquivalent(&NSString::from_str(key));
        }
        if !request.checkbox_label.is_empty() {
            alert.setShowsSuppressionButton(true);
            if let Some(checkbox) = alert.suppressionButton() {
                checkbox.setTitle(&NSString::from_str(&request.checkbox_label));
                checkbox.setState(if request.checkbox_checked { NSControlStateValueOn } else { NSControlStateValueOff });
            }
        }
        let (count, cancel, checked) = (request.buttons.len(), request.cancel_id, request.checkbox_checked);
        let reply = Cell::new(Some(reply));
        let shown = alert.clone();
        let handler = RcBlock::new(move |response: NSModalResponse| {
            let checkbox_checked = shown.suppressionButton().map_or(checked, |checkbox| checkbox.state() == NSControlStateValueOn);
            SHOWN.with_borrow_mut(|open| open.retain(|alert| !std::ptr::eq(Retained::as_ptr(alert), Retained::as_ptr(&shown))));
            if let Some(reply) = reply.take() {
                let response = button(response, count).unwrap_or(cancel);
                let _ = reply.send(Ok(Some(MessageBoxAnswer { response, checkbox_checked })));
            }
        });
        SHOWN.with_borrow_mut(|open| open.push(alert.clone()));
        alert.beginSheetModalForWindow_completionHandler(&window, Some(&handler));
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn show(parent: &Window, request: MessageBoxRequest, reply: MessageReply) {
    appkit::show(parent, request, reply);
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn show(_parent: &Window, _request: MessageBoxRequest, reply: MessageReply) {
    let _ = reply.send(Ok(None));
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use objc2_app_kit::{NSAlertFirstButtonReturn, NSAlertStyle};

    use super::appkit::{button, style};

    #[test]
    fn the_answer_is_the_index_of_the_button_pressed_and_nothing_past_the_buttons() {
        assert_eq!(button(NSAlertFirstButtonReturn, 3), Some(0));
        assert_eq!(button(NSAlertFirstButtonReturn + 2, 3), Some(2));
        assert_eq!(button(NSAlertFirstButtonReturn + 3, 3), None);
        assert_eq!(button(NSAlertFirstButtonReturn - 1, 3), None);
    }

    #[test]
    fn electron_types_pick_the_alert_style() {
        assert_eq!(style("error"), NSAlertStyle::Critical);
        assert_eq!(style("warning"), NSAlertStyle::Warning);
        assert_eq!(style("question"), NSAlertStyle::Warning);
        assert_eq!(style("info"), NSAlertStyle::Informational);
        assert_eq!(style("none"), NSAlertStyle::Informational);
    }
}
