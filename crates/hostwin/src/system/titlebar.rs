use objc2::rc::Retained;
use objc2_app_kit::{NSButton, NSView, NSWindow, NSWindowButton, NSWindowStyleMask, NSWindowTitleVisibility};
use objc2_foundation::{NSPoint, NSRect};
use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};

use acde::render::{ControlsShown, WindowControls, WindowFrame};

const BUTTONS: [NSWindowButton; 3] = [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton];

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Titlebar {
    own: bool,
    buttons: bool,
    first: Option<[f64; 2]>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Kept {
    container: NSRect,
    origins: [NSPoint; 3],
}

#[derive(Default)]
pub(crate) struct Titlebars {
    now: std::cell::Cell<Titlebar>,
    kept: std::cell::Cell<Option<Kept>>,
}

impl Titlebar {
    pub fn of(frame: WindowFrame, controls: &WindowControls) -> Self {
        match frame {
            WindowFrame::Bar { .. } => Self::default(),
            WindowFrame::None => Self { own: true, buttons: false, first: None },
            WindowFrame::Overlay { .. } => Self { own: true, buttons: controls.shown != ControlsShown::Never, first: controls.first },
        }
    }

    pub fn margin([cx, cy]: [f64; 2], (bw, bh): (f64, f64)) -> [f64; 2] {
        [(cx - bw / 2.0).max(0.0), (cy - bh / 2.0).max(0.0)]
    }

    pub fn origins(margin: [f64; 2], button: (f64, f64), space: f64, container: f64) -> [[f64; 2]; 3] {
        let (bw, bh) = button;
        [0.0, 1.0, 2.0].map(|i| [margin[0] + i * (bw + space), (container - bh) / 2.0])
    }
}

fn ns_window(window: &winit::window::Window) -> Option<Retained<NSWindow>> {
    let Some(RawWindowHandle::AppKit(handle)) = window.window_handle().ok().map(|h| h.as_raw()) else { return None };
    let view: &NSView = unsafe { handle.ns_view.cast::<NSView>().as_ref() };
    view.window()
}

fn buttons(ns_window: &NSWindow) -> Option<[Retained<NSButton>; 3]> {
    let [close, minimize, zoom] = BUTTONS.map(|b| ns_window.standardWindowButton(b));
    Some([close?, minimize?, zoom?])
}

impl Titlebars {
    pub fn apply(&self, window: &winit::window::Window, bar: Titlebar) {
        let Some(ns_window) = ns_window(window) else { return };
        let before = self.now.replace(bar);
        if before.own != bar.own {
            let mask = ns_window.styleMask();
            ns_window.setStyleMask(if bar.own { mask | NSWindowStyleMask::FullSizeContentView } else { mask & !NSWindowStyleMask::FullSizeContentView });
            ns_window.setTitlebarAppearsTransparent(bar.own);
            ns_window.setTitleVisibility(if bar.own { NSWindowTitleVisibility::Hidden } else { NSWindowTitleVisibility::Visible });
        }
        if let Some(buttons) = buttons(&ns_window) {
            for button in &buttons {
                button.setHidden(bar.own && !bar.buttons);
            }
        }
        if before.first.is_some() && bar.first.is_none() {
            self.restore(&ns_window);
        }
        self.place(&ns_window);
        log::info!(
            "host window: title bar {}",
            if !bar.own {
                "the system's"
            } else if bar.buttons {
                "over the page, with the window buttons"
            } else {
                "hidden"
            }
        );
    }

    pub fn relayout(&self, window: &winit::window::Window) {
        if self.now.get().first.is_some()
            && let Some(ns_window) = ns_window(window)
        {
            self.place(&ns_window);
        }
    }

    fn container(close: &NSButton) -> Option<Retained<NSView>> {
        unsafe { close.superview()?.superview() }
    }

    fn restore(&self, ns_window: &NSWindow) {
        let (Some(kept), Some(buttons)) = (self.kept.take(), buttons(ns_window)) else { return };
        let Some(container) = Self::container(&buttons[0]) else { return };
        container.setFrame(kept.container);
        for (button, origin) in buttons.iter().zip(kept.origins) {
            button.setFrameOrigin(origin);
        }
    }

    fn place(&self, ns_window: &NSWindow) {
        let bar = self.now.get();
        let Some(first) = bar.first.filter(|_| bar.own && bar.buttons) else { return };
        let Some(buttons) = buttons(ns_window) else { return };
        let Some(container) = Self::container(&buttons[0]) else { return };
        let frames = buttons.each_ref().map(|b| b.frame());
        if self.kept.get().is_none() {
            self.kept.set(Some(Kept { container: container.frame(), origins: frames.map(|f| f.origin) }));
        }
        let size = (frames[0].size.width, frames[0].size.height);
        let space = (frames[1].origin.x - (frames[0].origin.x + size.0)).max(0.0);
        let margin = Titlebar::margin(first, size);
        let mut frame = container.frame();
        frame.size.height = size.1 + 2.0 * margin[1];
        frame.origin.y = ns_window.frame().size.height - frame.size.height;
        container.setFrame(frame);
        for (button, [x, y]) in buttons.iter().zip(Titlebar::origins(margin, size, space, frame.size.height)) {
            button.setFrameOrigin(NSPoint::new(x, y));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_choice_is_a_system_bar_a_hidden_one_or_one_with_the_buttons() {
        let plain = WindowControls::default();
        assert_eq!(Titlebar::of(WindowFrame::Bar { height: 32 }, &plain), Titlebar::default());
        assert_eq!(Titlebar::of(WindowFrame::None, &plain), Titlebar { own: true, buttons: false, first: None });
        let moved = WindowControls { first: Some([22.0, 17.0]), ..plain };
        assert_eq!(Titlebar::of(WindowFrame::Overlay { height: 35 }, &moved), Titlebar { own: true, buttons: true, first: Some([22.0, 17.0]) });
        let hidden = WindowControls { shown: ControlsShown::Never, ..plain };
        assert!(!Titlebar::of(WindowFrame::Overlay { height: 35 }, &hidden).buttons);
    }

    #[test]
    fn the_buttons_are_centred_on_the_point_the_page_gave() {
        let margin = Titlebar::margin([15.0, 17.5], (14.0, 16.0));
        assert_eq!(margin, [8.0, 9.5]);
        let container = 16.0 + 2.0 * margin[1];
        assert_eq!(Titlebar::origins(margin, (14.0, 16.0), 6.0, container), [[8.0, 9.5], [28.0, 9.5], [48.0, 9.5]]);
    }
}
