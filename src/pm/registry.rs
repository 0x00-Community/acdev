use std::error::Error;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use url::Url;

#[derive(PartialEq, Eq)]
pub(super) struct RegistryUrl(String);

impl Default for RegistryUrl {
    fn default() -> Self {
        Self("https://registry.npmjs.org".into())
    }
}

impl RegistryUrl {
    pub(super) fn parse(raw: &str) -> Result<Self, Box<dyn Error>> {
        let invalid = || "npm registry must be an HTTPS URL without credentials, a query or a fragment";
        let url = Url::parse(raw).map_err(|_| invalid())?;
        if url.scheme() != "https"
            || !url.has_host()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || raw.contains('\\')
            || raw.chars().any(char::is_control)
        {
            return Err(invalid().into());
        }
        Ok(Self(url.as_str().trim_end_matches('/').into()))
    }

    pub(super) fn configured(directory: &Path, explicit: Option<&str>) -> Result<Option<Self>, Box<dyn Error>> {
        if let Some(raw) = explicit {
            return Self::parse(raw).map(Some);
        }
        if let Some(raw) =
            ["npm_config_registry", "NPM_CONFIG_REGISTRY"].iter().find_map(|key| std::env::var(key).ok().filter(|value| !value.trim().is_empty()))
        {
            return Self::parse(raw.trim()).map(Some);
        }
        if let Some(raw) = npmrc(&directory.join(".npmrc"))? {
            return Self::parse(&raw).map(Some);
        }
        let user = ["npm_config_userconfig", "NPM_CONFIG_USERCONFIG"]
            .iter()
            .find_map(|key| std::env::var_os(key).filter(|value| !value.is_empty()))
            .map(PathBuf::from);
        let user = user.or_else(|| std::env::home_dir().map(|home| home.join(".npmrc")));
        let raw = user.as_deref().map(npmrc).transpose()?.flatten();
        raw.as_deref().map(Self::parse).transpose()
    }

    pub(super) fn as_str(&self) -> &str {
        &self.0
    }

    pub(super) fn metadata(&self, name: &str) -> String {
        format!("{}/{}", self.0, name.replace('/', "%2f"))
    }

    pub(super) fn tarball(&self, name: &str, version: impl std::fmt::Display) -> String {
        let tail = name.rsplit('/').next().unwrap_or(name);
        format!("{}/{name}/-/{tail}-{version}.tgz", self.0)
    }
}

fn npmrc(path: &Path) -> Result<Option<String>, io::Error> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let registry = text
        .trim_start_matches('\u{feff}')
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once('=')?;
            (key.trim() == "registry").then_some(value.trim())
        })
        .next_back();
    Ok(registry.map(|value| {
        let quoted = value.strip_prefix('"').and_then(|text| text.split_once('"')).or_else(|| value.strip_prefix('\'').and_then(|text| text.split_once('\'')));
        quoted.map_or_else(|| value.split([' ', '\t']).next().unwrap_or(value), |(value, _)| value).to_owned()
    }))
}
