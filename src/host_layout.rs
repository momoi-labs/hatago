use anyhow::{Context, Result, bail};
use std::fs;
use std::io::ErrorKind;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

#[derive(Debug)]
pub struct HostLayout {
    pub root: PathBuf,
    pub explicit: bool,
    pub native: PathBuf,
}

fn metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_symlink() => Ok(Some(
            fs::metadata(path).with_context(|| format!("resolve {}", path.display()))?,
        )),
        Ok(meta) => Ok(Some(meta)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e).with_context(|| format!("inspect {}", path.display())),
    }
}

fn populated(root: &Path, markers: &[&str]) -> Result<bool> {
    let Some(dir) = metadata(root)? else {
        return Ok(false);
    };
    anyhow::ensure!(dir.is_dir(), "{} must be a directory", root.display());
    let mut found = false;
    for marker in markers {
        found |= metadata(&root.join(marker))?.is_some();
    }
    Ok(found)
}

fn choose(base: &Path, present: impl Fn(&Path) -> Result<bool>, hint: &str) -> Result<PathBuf> {
    let new = base.join("hatago");
    let old = base.join("self-host");
    match (present(&new)?, present(&old)?) {
        (true, true) => {
            if let (Some(a), Some(b)) = (metadata(&new)?, metadata(&old)?)
                && (a.dev(), a.ino()) == (b.dev(), b.ino())
            {
                return Ok(if old.is_symlink() { new } else { old });
            }
            bail!(
                "Found state in both {} and {}. {hint}",
                new.display(),
                old.display()
            )
        }
        (false, true) => Ok(old),
        _ => Ok(new),
    }
}

pub fn operator_root(config: &Path) -> Result<PathBuf> {
    metadata(config)?;
    choose(
        config,
        |root| {
            metadata(&root.join("state"))?;
            populated(
                root,
                &[
                    "state/platform.db",
                    "state/platform.json",
                    "config.json",
                    "dns.json",
                    "certs",
                ],
            )
        },
        "Use -D to select the intended data directory.",
    )
}

pub fn native_root(lib: &Path, units: &Path) -> Result<PathBuf> {
    let primary = service(units, "native")?;
    choose(
        lib,
        |root| {
            let selected = populated(root, &["native", "native-data"])?
                || primary.is_some_and(|name| root.ends_with(name));
            if selected {
                for path in [
                    root.to_owned(),
                    root.join("native"),
                    root.join("native-data"),
                ] {
                    anyhow::ensure!(
                        !path.is_symlink(),
                        "native supervision requires a real directory at {}",
                        path.display()
                    );
                }
            }
            Ok(selected)
        },
        "Resolve the conflicting native supervision roots before starting.",
    )
}

pub(crate) fn service(units: &Path, role: &str) -> Result<Option<&'static str>> {
    let mut primary = None;
    let mut alias = None;
    for (name, other) in [("hatago", "self-host"), ("self-host", "hatago")] {
        let path = units.join(format!("{name}-{role}.service"));
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_symlink() => {
                let target = fs::read_link(&path)?;
                let expected = format!("{other}-{role}.service");
                anyhow::ensure!(
                    target == Path::new(&expected) || target == units.join(&expected),
                    "unexpected service alias {}",
                    path.display()
                );
                alias = Some(other);
            }
            Ok(meta) => {
                anyhow::ensure!(
                    meta.is_file() && primary.is_none(),
                    "conflicting or invalid hatago-{role}.service and self-host-{role}.service in {}",
                    units.display()
                );
                primary = Some(name);
            }
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(e) => return Err(e).with_context(|| format!("inspect {}", path.display())),
        }
    }
    anyhow::ensure!(
        alias.is_none() || alias == primary,
        "broken {role} service alias in {}",
        units.display()
    );
    Ok(primary)
}

fn resolve_existing(dir: &Path) -> Result<PathBuf> {
    let mut missing = Vec::new();
    let mut existing = dir;
    loop {
        if metadata(existing)?.is_some() {
            let resolved = fs::canonicalize(existing)?;
            return Ok(missing
                .iter()
                .rev()
                .fold(resolved, |path, part| path.join(part)));
        }
        match (existing.parent(), existing.file_name()) {
            (Some(parent), Some(name)) => {
                missing.push(name.to_owned());
                existing = parent;
            }
            _ => bail!("cannot resolve data directory {}", dir.display()),
        }
    }
}

impl HostLayout {
    pub fn discover(dir: Option<PathBuf>) -> Result<Self> {
        let explicit = dir
            .or_else(|| crate::compat::DATA_DIR.value_os().map(Into::into))
            .filter(|dir| !dir.as_os_str().is_empty())
            .map(|dir| resolve_existing(&std::path::absolute(dir)?))
            .transpose()?;
        let root = match &explicit {
            Some(dir) => dir.clone(),
            None => operator_root(
                &dirs::home_dir()
                    .context("cannot determine home directory; use -D")?
                    .join(".config"),
            )?,
        };
        #[cfg(target_os = "macos")]
        let native = PathBuf::from("/Library/Application Support/self-host");
        #[cfg(not(target_os = "macos"))]
        let native = native_root(Path::new("/var/lib"), Path::new("/etc/systemd/system"))?;
        Ok(Self {
            root,
            explicit: explicit.is_some(),
            native,
        })
    }
}
