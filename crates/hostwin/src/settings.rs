use std::path::PathBuf;
use std::sync::OnceLock;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Settings {
    pub headless: bool,
    pub size: Option<[f64; 2]>,
    pub scale: Option<f64>,
    pub hud: bool,
    pub no_vsync: bool,
    pub dump: Option<PathBuf>,
    pub fault: Option<String>,
    pub app_id: Option<String>,
}

static GIVEN: OnceLock<Settings> = OnceLock::new();

pub fn configure(settings: Settings) -> Result<(), Settings> {
    GIVEN.set(settings)
}

pub(crate) fn get() -> &'static Settings {
    GIVEN.get_or_init(Settings::default)
}

pub(crate) fn dev() -> Option<String> {
    acde::settings::with(|settings| settings.dev.clone())
}
