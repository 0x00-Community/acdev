use std::any::Any;
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{Value, json};

use crate::app::server;

pub const OUTPUT: &str = "host";

static SINKS: Mutex<Vec<acde::InputSink>> = Mutex::new(Vec::new());

pub struct HostDisplay;

impl HostDisplay {
    pub fn shared() -> Arc<dyn acde::Display> {
        Arc::new(Self)
    }
}

fn rect([x, y, width, height]: [f64; 4]) -> Value {
    json!({ "x": x, "y": y, "width": width, "height": height })
}

fn now() -> Result<Value, String> {
    let server = server().ok_or("the host window has not opened yet")?;
    let state = server.state();
    let [width, height, scale] = state.screen;
    let (pixels_wide, pixels_high) = state.pixels(state.screen_rect());
    let mode = json!({ "width": pixels_wide, "height": pixels_high, "refresh": state.refresh.unwrap_or(60.0), "preferred": true });
    Ok(json!({
        "displays": [{
            "id": OUTPUT,
            "name": "acdev",
            "builtin": false,
            "primary": true,
            "enabled": true,
            "mode": mode,
            "modes": [mode],
            "scale": scale,
            "scales": [scale],
            "brightness": null,
            "rotation": 0,
            "bounds": rect([0.0, 0.0, width, height]),
            "workArea": rect(state.work_area()),
        }],
        "nightLight": null,
    }))
}

pub(crate) fn changed() {
    let Ok(state) = now() else { return };
    SINKS.lock().unwrap_or_else(PoisonError::into_inner).retain(|sink| sink(state.clone()));
}

impl acde::Display for HostDisplay {
    fn state(&self) -> Result<Value, String> {
        now()
    }

    fn configure(&self, id: &str, _: &Value) -> Result<(), String> {
        Err(format!("acde.display.configure: {id} is the host window, whose size and scale belong to the host"))
    }

    fn listen(&self, sink: acde::InputSink) {
        SINKS.lock().unwrap_or_else(PoisonError::into_inner).push(sink);
    }

    fn as_any(self: Arc<Self>) -> Arc<dyn Any + Send + Sync> {
        self
    }
}
