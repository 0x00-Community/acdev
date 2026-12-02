use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::error::Error;
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use deno_npm::registry::{NpmPackageInfo, NpmPackageVersionDistInfoIntegrity, NpmRegistryApi, NpmRegistryPackageInfoLoadError};
use deno_npm::resolution::{NpmResolutionSnapshot, NpmResolutionSnapshotPendingResolver, NpmResolutionSnapshotPendingResolverOptions};
use deno_semver::package::PackageReq;
use serde_json::{Value, json};

#[derive(Default)]
struct Registry {
    infos: RefCell<HashMap<String, Arc<NpmPackageInfo>>>,
    libc: RefCell<HashMap<(String, String), Value>>,
}

fn valid_name(name: &str) -> bool {
    let mut parts = name.split('/');
    let valid = |part: &str| {
        !part.is_empty()
            && part.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric())
            && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    let head = parts.next().unwrap_or("");
    let valid_name = match head.strip_prefix('@') {
        Some(scope) => valid(scope) && parts.next().is_some_and(valid),
        None => valid(head),
    };
    valid_name && parts.next().is_none()
}

#[async_trait::async_trait(?Send)]
impl NpmRegistryApi for Registry {
    async fn package_info(&self, name: &str) -> Result<Arc<NpmPackageInfo>, NpmRegistryPackageInfoLoadError> {
        if let Some(info) = self.infos.borrow().get(name) {
            return Ok(info.clone());
        }
        let load_error = |message: String| NpmRegistryPackageInfoLoadError::LoadError(Arc::new(io::Error::other(message).into()));
        if !valid_name(name) {
            return Err(load_error(format!("invalid npm package name {name}")));
        }
        let url = format!("https://registry.npmjs.org/{}", name.replace('/', "%2f"));
        let response = Command::new("curl")
            .args([
                "--disable",
                "--silent",
                "--show-error",
                "--compressed",
                "--max-time",
                "90",
                "-H",
                "Accept: application/vnd.npm.install-v1+json",
                "--write-out",
                "\\n%{http_code}",
                &url,
            ])
            .output()
            .map_err(|e| load_error(e.to_string()))?;
        if !response.status.success() {
            return Err(load_error(format!("{name}: {}", String::from_utf8_lossy(&response.stderr))));
        }
        let Some(split) = response.stdout.iter().rposition(|&b| b == b'\n') else { return Err(load_error(format!("{name}: missing registry status"))) };
        match &response.stdout[split + 1..] {
            b"200" => {}
            b"404" => return Err(NpmRegistryPackageInfoLoadError::PackageNotExists { package_name: name.into() }),
            status => return Err(load_error(format!("{name}: npm registry HTTP {}", String::from_utf8_lossy(status)))),
        }
        let raw: Value = serde_json::from_slice(&response.stdout[..split]).map_err(|e| load_error(format!("{name}: {e}")))?;
        if let Some(versions) = raw["versions"].as_object() {
            let mut libc = self.libc.borrow_mut();
            for (version, data) in versions {
                if let Some(value) = data.get("libc") {
                    libc.insert((name.into(), version.clone()), value.clone());
                }
            }
        }
        let info = Arc::new(serde_json::from_value::<NpmPackageInfo>(raw).map_err(|e| load_error(format!("{name}: {e}")))?);
        self.infos.borrow_mut().insert(name.into(), info.clone());
        Ok(info)
    }
}

fn specifiers(manifest: &Value) -> Result<BTreeMap<&String, &str>, Box<dyn Error>> {
    let mut specs = BTreeMap::new();
    for field in ["devDependencies", "dependencies", "optionalDependencies"] {
        if let Some(value) = manifest.get(field) {
            let entries = value.as_object().ok_or_else(|| format!("{field} must be an object"))?;
            for (name, value) in entries {
                let range = value.as_str().ok_or_else(|| format!("{name}: expected a version range"))?;
                if !valid_name(name) {
                    return Err(format!("invalid dependency name {name}").into());
                }
                specs.insert(name, range);
            }
        }
    }
    Ok(specs)
}

pub(super) fn prepare(directory: &Path, frozen: bool) -> Result<(), Box<dyn Error>> {
    let path = directory.join("acde.lock");
    match fs::File::open(&path) {
        Ok(file) => {
            let lock: Value = serde_json::from_reader(file)?;
            if lock["version"] != 2 || !directory.join("package.json").is_file() {
                return Ok(());
            }
            let manifest: Value = serde_json::from_reader(fs::File::open(directory.join("package.json"))?)?;
            let specs = specifiers(&manifest)?;
            match lock.get("specifiers") {
                Some(existing) if existing == &serde_json::to_value(specs)? => return Ok(()),
                None => return Ok(()),
                _ if frozen => return Err("package.json differs from acde.lock; run acdev pm lock".into()),
                _ => {}
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound && !frozen => {}
        Err(e) => return Err(format!("{}: {e}", path.display()).into()),
    }
    write(directory)
}

pub(super) fn write(directory: &Path) -> Result<(), Box<dyn Error>> {
    let manifest: Value = serde_json::from_reader(fs::File::open(directory.join("package.json"))?)?;
    for key in ["workspaces", "overrides"] {
        if manifest.get(key).is_some() {
            return Err(format!("project-level {key} is not yet supported").into());
        }
    }
    let specs = specifiers(&manifest)?;
    let mut roots = BTreeMap::new();
    let mut local = BTreeMap::new();
    for (&name, &range) in &specs {
        if let Some(relative) = range.strip_prefix("file:") {
            if relative.is_empty() || Path::new(relative).is_absolute() || relative.contains(['\\', ':']) {
                return Err(format!("{name}: expected a relative file: directory").into());
            }
            let pkg: Value = serde_json::from_reader(fs::File::open(directory.join(relative).join("package.json"))?)?;
            if pkg["name"].as_str() != Some(name)
                || pkg["version"].as_str().is_none()
                || ["dependencies", "optionalDependencies", "peerDependencies"]
                    .iter()
                    .any(|k| pkg.get(*k).is_some_and(|v| v.as_object().is_none_or(|o| !o.is_empty())))
            {
                return Err(format!("{name}: expected a named, versioned local leaf package").into());
            }
            local.insert(name, json!({"name":name,"version":pkg["version"],"local":relative,"dependencies":{}}));
        } else {
            let req = range.strip_prefix("npm:").map(str::to_owned).unwrap_or_else(|| format!("{name}@{range}"));
            roots.insert(name, PackageReq::from_str(&req)?);
        }
    }
    let requirements = roots.values().cloned().collect::<Vec<_>>();
    let api = Registry::default();
    let resolver = NpmResolutionSnapshotPendingResolver::new(NpmResolutionSnapshotPendingResolverOptions { api: &api, types_node_version_req: None });
    let snapshot = futures::executor::block_on(resolver.add_pkg_reqs(NpmResolutionSnapshot::new(Default::default()), &requirements)).into_result()?;
    let mut packages: Vec<_> = snapshot.all_packages_for_every_system().collect();
    packages.sort_by(|a, b| a.id.cmp(&b.id));
    let ids: BTreeMap<_, _> = packages.iter().enumerate().map(|(n, p)| (&p.id, format!("p{n}"))).collect();
    let mut pins = BTreeMap::new();
    for &pkg in &packages {
        let nv = &pkg.id.nv;
        let dist = &pkg.dist;
        let NpmPackageVersionDistInfoIntegrity::Integrity { algorithm: "sha512", base64_hash } = dist.integrity() else {
            return Err(format!("{nv}: npm did not supply SHA-512").into());
        };
        let tail = nv.name.split('/').next_back().unwrap_or(&nv.name);
        let expected = format!("https://registry.npmjs.org/{}/-/{tail}-{}.tgz", nv.name, nv.version);
        if dist.tarball != expected {
            return Err(format!("{nv}: unsupported registry tarball URL {}", dist.tarball).into());
        }
        let libc = api.libc.borrow().get(&(nv.name.to_string(), nv.version.to_string())).cloned().unwrap_or_else(|| json!([]));
        let edges: BTreeMap<_, _> = pkg.dependencies.iter().map(|(k, v)| (k, &ids[v])).collect();
        let mut optional = pkg.optional_dependencies.iter().collect::<Vec<_>>();
        optional.sort();
        pins.insert(ids[&pkg.id].clone(), json!({"name":nv.name,"version":nv.version.to_string(),"integrity":format!("sha512-{base64_hash}"),"dependencies":edges,"optional":optional,"os":pkg.system.os,"cpu":pkg.system.cpu,"libc":libc}));
    }
    let mut dependencies = BTreeMap::new();
    for (name, req) in roots {
        dependencies.insert(name, ids[&snapshot.resolve_pkg_from_pkg_req(&req)?.id].clone());
    }
    for (name, pin) in local {
        let id = format!("p{}", pins.len());
        pins.insert(id.clone(), pin);
        dependencies.insert(name, id);
    }
    let mut optional = manifest.get("optionalDependencies").and_then(Value::as_object).into_iter().flat_map(|m| m.keys()).collect::<Vec<_>>();
    optional.sort();
    let lock = json!({"version":2,"registry":"https://registry.npmjs.org","specifiers":specs,"dependencies":dependencies,"packages":pins,"optional":optional});
    let mut stage = tempfile::NamedTempFile::new_in(directory)?;
    serde_json::to_writer_pretty(&mut stage, &lock)?;
    writeln!(stage)?;
    stage.persist(directory.join("acde.lock"))?;
    Ok(())
}
