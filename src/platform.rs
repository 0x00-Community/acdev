use acde::model::{Event, MessageBoxAnswer, MessageBoxRequest, OpenRequest, SaveRequest, Waker};
use acde::render::{RenderHandle, SurfaceCommand, WindowFrame};
use acde::{Platform, Window};

pub struct Host;

struct Surface(acde_hostwin::Surface);

impl Window for Surface {
    fn window(&self) -> u32 {
        self.0.window()
    }

    fn content_offset(&self) -> (f64, f64) {
        self.0.content_offset()
    }

    fn pump(&self) -> Vec<Event> {
        self.0.pump()
    }

    fn has_events(&self) -> bool {
        self.0.has_events()
    }

    fn set_waker(&self, waker: Option<Waker>) {
        self.0.set_waker(waker)
    }

    fn send(&self, command: SurfaceCommand) {
        self.0.send(command)
    }

    fn minimizable(&self) -> bool {
        self.0.minimizable()
    }

    fn host_controls(&self) -> bool {
        self.0.host_controls()
    }

    fn size(&self) -> Option<(u32, u32, f64)> {
        self.0.size()
    }

    fn hosted(&self) -> bool {
        true
    }

    fn pointer_lock(&self) -> bool {
        self.0.pointer_lock()
    }

    fn start_drag_with_files(&self, data: std::collections::HashMap<String, String>, _: Option<acde::render::DragImage>, files: Vec<acde::runtime::Outgoing>) {
        self.0.start_drag(data, files)
    }

    fn set_clipboard_with_files(&self, entries: Vec<acde::render::ClipboardEntry>, files: Vec<acde::runtime::Outgoing>) {
        self.0.set_clipboard(entries, files)
    }

    fn clipboard_files(&self, reply: acde::ClipboardFilesReply) {
        reply(self.0.clipboard_files())
    }
}

impl Platform for Host {
    fn claim(&self, token: u64, render: RenderHandle, frame: WindowFrame, app: Option<String>) -> Result<Box<dyn Window>, String> {
        acde_hostwin::Surface::claim(token, render, frame, app).map(|s| Box::new(Surface(s)) as Box<dyn Window>)
    }

    fn exports(&self) -> acde::binding::Values {
        crate::hostnative::exports()
    }

    #[cfg(windows)]
    fn content_type(&self, extension: &str) -> Option<String> {
        acde_hostwin::content_type(extension)
    }

    fn choose_folder(&self, title: &str) -> Result<Option<String>, String> {
        crate::chooser::folder(title)
    }

    fn open_files(&self, request: OpenRequest) -> Result<Option<Vec<String>>, String> {
        crate::chooser::open(request)
    }

    fn save_file(&self, request: SaveRequest) -> Result<Option<String>, String> {
        crate::chooser::save(request)
    }

    fn message_box(&self, request: MessageBoxRequest) -> Result<Option<MessageBoxAnswer>, String> {
        crate::chooser::message_box(request)
    }

    fn display(&self) -> Option<std::sync::Arc<dyn acde::Display>> {
        Some(acde_hostwin::HostDisplay::shared())
    }
}
