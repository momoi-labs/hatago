use std::path::{Path, PathBuf};

use crate::host_layout::HostLayout;

static LAYOUT: std::sync::OnceLock<HostLayout> = std::sync::OnceLock::new();

pub fn initialize(explicit: Option<PathBuf>) -> anyhow::Result<()> {
    LAYOUT
        .set(HostLayout::discover(explicit)?)
        .map_err(|_| anyhow::anyhow!("Host layout already selected"))
}

fn layout() -> &'static HostLayout {
    LAYOUT.get_or_init(|| HostLayout::discover(None).expect("cannot determine Host layout"))
}

pub fn native_root() -> anyhow::Result<&'static Path> {
    #[cfg(target_os = "macos")]
    {
        Ok(Path::new("/Library/Application Support/self-host"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        static ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
        if let Some(root) = ROOT.get() {
            return Ok(root);
        }
        let root = crate::host_layout::native_root(
            Path::new("/var/lib"),
            Path::new("/etc/systemd/system"),
        )?;
        Ok(ROOT.get_or_init(|| root))
    }
}

/// Under `cfg(test)` this is a temporary directory instead. Bootstrap writes
/// these files as a side effect of being called at all, so a unit test that
/// renders a Corefile with a fixture Host IP used to overwrite the DNS of a
/// Platform running on the same machine — `cargo test` broke name resolution
/// on the LAN. Tests get their own directory so that cannot happen.
pub fn platform_config_dir() -> PathBuf {
    #[cfg(test)]
    {
        test_config_dir()
    }
    #[cfg(not(test))]
    {
        layout().root.clone()
    }
}

/// Whether a data directory was given, rather than the default places.
pub fn data_dir_given() -> bool {
    layout().explicit
}

/// Where Lima keeps Virtual machines, when a data directory was given.
/// Without one, Lima's own default, `~/.lima`.
pub fn lima_home() -> Option<PathBuf> {
    data_dir_given().then(|| layout().root.join("lima"))
}

/// Where native Applications keep their data, when a data directory was given.
pub fn native_data_root() -> Option<PathBuf> {
    data_dir_given().then(|| layout().root.join("native-data"))
}

#[cfg(test)]
fn test_config_dir() -> PathBuf {
    static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        let dir = std::env::temp_dir().join(format!("self-host-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create the test configuration directory");
        dir
    })
    .clone()
}

#[cfg(test)]
mod config_dir_tests {
    use super::platform_config_dir;

    /// A unit test once rewrote a running Platform's Corefile with a fixture
    /// Host IP, and name resolution on the LAN stopped working until someone
    /// noticed. Nothing the suite writes may land in the Operator's home.
    #[test]
    fn tests_never_write_to_the_operators_configuration() {
        let operators = dirs::home_dir()
            .expect("a home directory")
            .join(".config")
            .join("self-host");

        assert_ne!(platform_config_dir(), operators);
    }
}

#[cfg(test)]
mod tests {}
