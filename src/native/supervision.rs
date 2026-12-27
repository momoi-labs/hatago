//! Protected s6 service directories. The daemon connects to an existing scan
//! tree; the Host service manager owns its lifetime, independently of the API.

#[cfg(not(target_os = "macos"))]
use super::CgroupRoot;
use super::ResourceLimits;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use super::{AccountName, LaunchRequest, Purpose};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use anyhow::Context;
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Environment variables injected per slot by the native supervisor.
pub const SLOT_ENV_VARS: [&str; 4] = [
    "SELF_HOST_SLOT",
    "SELF_HOST_REPLICA_INDEX",
    "SELF_HOST_REPLICAS",
    "SELF_HOST_SLOT_DIR",
];

pub fn is_slot_variable(key: &str) -> bool {
    SLOT_ENV_VARS.contains(&key)
}

/// The s6 service directory name for an Application slot. Slot 1
/// (`None`) is always `<id>`, so it keeps one identity at every replica
/// count; slot `n >= 2` is `<id>-<n>`.
pub fn slot_service_id(application_id: &str, slot: Option<u32>) -> String {
    match slot {
        None | Some(1) => application_id.to_owned(),
        Some(n) => format!("{application_id}-{n}"),
    }
}

/// Parses a service directory name belonging to `application_id`.
/// Returns `Some(None)` for `<id>`, `Some(Some(n))` for `<id>-<n>` with
/// `n >= 2`, and `None` for any unrelated directory name.
pub fn parse_slot_service_id(application_id: &str, service_name: &str) -> Option<Option<u32>> {
    if service_name == application_id {
        return Some(None);
    }
    let rest = service_name
        .strip_prefix(application_id)?
        .strip_prefix('-')?;
    if rest.is_empty() || rest.starts_with('0') || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let slot = rest.parse::<u32>().ok()?;
    (slot >= 2).then_some(Some(slot))
}

/// Slot metadata variables injected into every slot process environment.
pub fn slot_environment(slot: u32, replicas: u32, slot_dir: &Path) -> Vec<(String, String)> {
    let slot_text = slot.to_string();
    let replicas_text = replicas.to_string();
    let dir_text = slot_dir.display().to_string();
    vec![
        ("SELF_HOST_SLOT".into(), slot_text.clone()),
        ("SELF_HOST_REPLICA_INDEX".into(), slot_text),
        ("SELF_HOST_REPLICAS".into(), replicas_text),
        ("SELF_HOST_SLOT_DIR".into(), dir_text),
    ]
}

fn validate_service_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        || !id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        bail!("invalid native service id '{id}'");
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ServiceDefinition {
    pub application_id: String,
    pub account: String,
    pub command: Vec<String>,
    pub working_dir: PathBuf,
    pub environment: Vec<(String, String)>,
    pub limits: ResourceLimits,
    #[serde(default)]
    pub recipe: super::mise::NativeRecipe,
    /// Internal candidate input, only consumed by non-root preparation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_build: Option<super::git::BuildInput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_binary: Option<PathBuf>,
    /// An optional command that must exit successfully before s6 reports ready.
    pub readiness: Option<Vec<String>>,
    pub startup_timeout_ms: u64,
    pub stop_grace_ms: u64,
    /// 1-based slot index when `replicas > 1`. `None` for single-replica apps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<u32>,
    /// Total configured replicas for this Application (default 1 when absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replicas: Option<u32>,
    /// Per-slot isolated state directory injected via `SELF_HOST_SLOT_DIR`.
    /// Defaults to `working_dir` when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_dir: Option<PathBuf>,
}

impl ServiceDefinition {
    pub fn service_id(&self) -> String {
        slot_service_id(&self.application_id, self.slot)
    }

    pub fn effective_slot(&self) -> u32 {
        self.slot.unwrap_or(1)
    }

    pub fn effective_replicas(&self) -> u32 {
        self.replicas.unwrap_or(1).max(1)
    }

    pub fn effective_slot_dir(&self) -> &Path {
        self.slot_dir.as_deref().unwrap_or(&self.working_dir)
    }

    /// Whether two definitions have the same runtime configuration, ignoring
    /// `replicas` so scaling up/down does not restart healthy unchanged slots.
    pub fn config_matches(&self, other: &Self) -> bool {
        self.application_id == other.application_id
            && self.slot == other.slot
            && self.account == other.account
            && self.command == other.command
            && self.working_dir == other.working_dir
            && self.effective_slot_dir() == other.effective_slot_dir()
            && self.environment == other.environment
            && self.limits == other.limits
            && self.recipe == other.recipe
            && self.git_build.as_ref().map(|b| &b.release)
                == other.git_build.as_ref().map(|b| &b.release)
            && self.readiness == other.readiness
            && self.startup_timeout_ms == other.startup_timeout_ms
            && self.stop_grace_ms == other.stop_grace_ms
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(crate) fn environment_fingerprint(&self) -> String {
        use sha2::{Digest, Sha256};
        if let Some(build) = &self.git_build {
            format!(
                "{:x}",
                Sha256::digest(
                    serde_json::to_vec(&(self.recipe.clone(), &build.release)).expect("build JSON")
                )
            )
        } else {
            self.recipe.fingerprint()
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn request(&self, command: Vec<String>, purpose: Purpose) -> Result<LaunchRequest> {
        let account = AccountName::parse(&self.account)?;
        let home = super::resolve(&account)?.home;
        let mut environment = super::mise::environment(&home, &self.environment);
        if self.effective_replicas() > 1 {
            environment.retain(|(key, _)| !is_slot_variable(key));
        }
        let injected: Vec<_> = slot_environment(
            self.effective_slot(),
            self.effective_replicas(),
            self.effective_slot_dir(),
        )
        .into_iter()
        .filter(|(key, _)| !environment.iter().any(|(existing, _)| existing == key))
        .collect();
        environment.extend(injected);
        Ok(LaunchRequest {
            application_id: self.service_id(),
            account,
            command: super::mise::command_at(&home, &self.recipe, &self.working_dir, command),
            working_dir: self.working_dir.clone(),
            environment,
            limits: self.limits.clone(),
            purpose,
        })
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[derive(Debug, Serialize, Deserialize)]
struct StoredService {
    definition: ServiceDefinition,
    #[cfg(target_os = "linux")]
    cgroup_root: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SlotStatus {
    pub slot: u32,
    pub running: bool,
    pub ready: bool,
    pub intended_running: bool,
    pub runner_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uptime_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServiceStatus {
    pub running: bool,
    pub ready: bool,
    pub intended_running: bool,
    pub runner_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uptime_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slots: Vec<SlotStatus>,
    /// The s6 slot services differ from the configured replicas.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stale_slots: bool,
}

impl ServiceStatus {
    pub fn aggregate(slots: Vec<SlotStatus>) -> Self {
        let intended_running = slots.iter().any(|s| s.intended_running);
        let running = slots.iter().any(|s| s.running);
        let ready = !slots.is_empty()
            && intended_running
            && slots
                .iter()
                .filter(|s| s.intended_running)
                .all(|s| s.running && s.ready);
        let runner_pid = slots.iter().find_map(|s| s.runner_pid);
        let uptime_seconds = slots.iter().filter_map(|s| s.uptime_seconds).max();
        let exit_code = slots.iter().find_map(|s| s.exit_code);
        Self {
            running,
            ready,
            intended_running,
            runner_pid,
            uptime_seconds,
            exit_code,
            slots,
            stale_slots: false,
        }
    }
}

/// Parses `s6-svstat -o up,ready,pid,updownfor,exitcode` output.
pub fn parse_svstat(id: &str, text: &str, intended_running: bool) -> Result<ServiceStatus> {
    let fields: Vec<_> = text.split_whitespace().collect();
    if fields.len() != 5 {
        bail!("unexpected s6-svstat response for Application {id}");
    }
    let running = fields[0] == "true";
    let ready = running && fields[1] == "true";
    let runner_pid = if running {
        Some(fields[2].parse()?)
    } else {
        None
    };
    let uptime_seconds = if running {
        fields[3].parse::<u64>().ok()
    } else {
        None
    };
    let exit_code = if !running {
        fields[4].parse::<i64>().ok().filter(|code| *code >= 0)
    } else {
        None
    };
    Ok(ServiceStatus {
        running,
        ready,
        intended_running,
        runner_pid,
        uptime_seconds,
        exit_code,
        slots: Vec::new(),
        stale_slots: false,
    })
}

/// Connecting is read-only with respect to existing processes and intent.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone)]
pub struct Supervisor {
    root: PathBuf,
    binary: PathBuf,
    #[cfg(not(target_os = "macos"))]
    cgroup_root: CgroupRoot,
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) mod host {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::io::{Read, Write};
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;

    const POLL: Duration = Duration::from_millis(25);
    static STOP: AtomicBool = AtomicBool::new(false);
    extern "C" fn terminate(_: libc::c_int) {
        STOP.store(true, Ordering::SeqCst);
    }

    pub(crate) fn require_root() -> Result<()> {
        // SAFETY: geteuid has no arguments or memory effects.
        if unsafe { libc::geteuid() } != 0 {
            bail!(
                "native supervision needs root for N1 launch setup; Application commands still run as their dedicated account"
            );
        }
        Ok(())
    }

    /// Follow no symlinks and reject every writable ancestor, not only the leaf.
    pub(crate) fn protected(path: &Path) -> Result<()> {
        if !path.is_absolute()
            || path.components().any(|c| {
                !matches!(
                    c,
                    std::path::Component::RootDir | std::path::Component::Normal(_)
                )
            })
        {
            bail!(
                "supervision path must be absolute without '..': {}",
                path.display()
            );
        }
        for ancestor in path.ancestors() {
            let metadata = fs::symlink_metadata(ancestor)
                .with_context(|| format!("inspect protected path {}", ancestor.display()))?;
            if metadata.file_type().is_symlink()
                || metadata.uid() != 0
                || metadata.mode() & 0o022 != 0
            {
                bail!(
                    "{} must be root-owned, not a symlink, and not writable by group or others",
                    ancestor.display()
                );
            }
        }
        Ok(())
    }

    pub(crate) fn directory(path: &Path, mode: u32) -> Result<()> {
        if !path.exists() {
            protected(path.parent().context("directory needs a parent")?)?;
            fs::create_dir(path)?;
            fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
        }
        protected(path)
    }

    pub(crate) fn write(path: &Path, content: &[u8], mode: u32) -> Result<()> {
        write_checked(path, content, mode, protected)
    }

    fn write_checked(
        path: &Path,
        content: &[u8],
        mode: u32,
        check_protected: impl Fn(&Path) -> Result<()>,
    ) -> Result<()> {
        check_protected(path.parent().context("file needs a parent")?)?;
        // A stale temporary file after power loss must not block the next boot.
        let temporary = path.with_extension(format!("new-{}", rand::random::<u64>()));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(mode)
            .open(&temporary)?;
        let result = (|| {
            file.write_all(content)?;
            file.sync_all()?;
            fs::rename(&temporary, path)?;
            fs::File::open(path.parent().unwrap())?.sync_all()?;
            Ok::<_, std::io::Error>(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result?;
        Ok(())
    }

    fn write_if_changed_checked(
        path: &Path,
        content: &[u8],
        mode: u32,
        check_protected: impl Fn(&Path) -> Result<()>,
    ) -> Result<bool> {
        if check_protected(path).is_ok()
            && let Ok(metadata) = fs::symlink_metadata(path)
            && !metadata.file_type().is_symlink()
            && metadata.mode() & 0o7777 == mode
            && fs::read(path).ok().as_deref() == Some(content)
        {
            return Ok(false);
        }
        write_checked(path, content, mode, check_protected)?;
        Ok(true)
    }

    pub(crate) fn protected_executable(path: &Path) -> Result<()> {
        protected(path)?;
        ensure_executable_file(path)
    }

    pub(crate) fn ensure_executable_file(path: &Path) -> Result<()> {
        let metadata = fs::symlink_metadata(path)
            .with_context(|| format!("inspect executable path {}", path.display()))?;
        if !metadata.file_type().is_file() || metadata.mode() & 0o111 == 0 {
            bail!("{} must be an executable file", path.display());
        }
        Ok(())
    }

    pub(crate) fn refresh_service_scripts(
        root: &Path,
        service_id: &str,
        binary: &Path,
    ) -> Result<bool> {
        require_root()?;
        protected_executable(binary)?;
        let setlock = tool("s6-setlock")?;
        let s6_log = tool("s6-log")?;
        refresh_service_scripts_checked(root, service_id, binary, &setlock, &s6_log, protected)
    }

    pub(crate) fn refresh_service_scripts_checked(
        root: &Path,
        service_id: &str,
        binary: &Path,
        s6_setlock: &Path,
        s6_log: &Path,
        check_protected: impl Fn(&Path) -> Result<()> + Copy,
    ) -> Result<bool> {
        validate_service_id(service_id)?;
        let service = root.join("services").join(service_id);
        check_protected(&service)?;
        let definition_path = service.join("data/definition.json");
        check_protected(&definition_path)?;
        let mut stored: StoredService = serde_json::from_slice(&fs::read(&definition_path)?)?;
        let expected = stored.definition.service_id();
        if service.file_name().and_then(|p| p.to_str()) != Some(expected.as_str()) {
            bail!("service directory does not match the Application id");
        }
        let mut changed = false;
        let run_script = render_run_script(s6_setlock, binary, &service);
        changed |= write_if_changed_checked(
            &service.join("run"),
            run_script.as_bytes(),
            0o700,
            check_protected,
        )?;
        let finish_script = render_finish_script(binary, &service);
        changed |= write_if_changed_checked(
            &service.join("finish"),
            finish_script.as_bytes(),
            0o700,
            check_protected,
        )?;
        let log_dir = service.join("log");
        if fs::symlink_metadata(&log_dir).is_ok_and(|meta| meta.file_type().is_dir()) {
            let logs_root = root.join("logs");
            if !logs_root.exists() {
                check_protected(root)?;
                fs::create_dir(&logs_root)?;
                fs::set_permissions(&logs_root, fs::Permissions::from_mode(0o700))?;
            }
            check_protected(&logs_root)?;
            let logs = logs_root.join(service_id);
            if !logs.exists() {
                fs::create_dir(&logs)?;
                fs::set_permissions(&logs, fs::Permissions::from_mode(0o700))?;
            }
            check_protected(&logs)?;
            let log_script = render_log_script(s6_log, &logs);
            changed |= write_if_changed_checked(
                &log_dir.join("run"),
                log_script.as_bytes(),
                0o700,
                check_protected,
            )?;
        }
        if rewrite_worker_binary(&mut stored.definition.command, binary) {
            write_checked(
                &definition_path,
                &serde_json::to_vec(&stored)?,
                0o600,
                check_protected,
            )?;
            changed = true;
        }
        Ok(changed)
    }

    pub(crate) fn refresh_all_services(root: &Path, binary: &Path) -> Result<Vec<String>> {
        require_root()?;
        protected_executable(binary)?;
        let setlock = tool("s6-setlock")?;
        let s6_log = tool("s6-log")?;
        refresh_all_services_checked(root, binary, &setlock, &s6_log, protected)
    }

    pub(crate) fn refresh_all_services_checked(
        root: &Path,
        binary: &Path,
        s6_setlock: &Path,
        s6_log: &Path,
        check_protected: impl Fn(&Path) -> Result<()> + Copy,
    ) -> Result<Vec<String>> {
        let services = root.join("services");
        if !services.exists() {
            return Ok(Vec::new());
        }
        check_protected(&services)?;
        let mut refreshed = Vec::new();
        for entry in fs::read_dir(&services)? {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if name.starts_with('.') || validate_service_id(&name).is_err() {
                continue;
            }
            let path = entry.path();
            if !fs::symlink_metadata(&path).is_ok_and(|meta| meta.file_type().is_dir()) {
                continue;
            }
            if !path.join("data/definition.json").exists() {
                continue;
            }
            match refresh_service_scripts_checked(
                root,
                &name,
                binary,
                s6_setlock,
                s6_log,
                check_protected,
            ) {
                Ok(true) => refreshed.push(name),
                Ok(false) => (),
                Err(error) => {
                    tracing::warn!(
                        service = %name,
                        error = %format!("{error:#}"),
                        "failed to refresh native service scripts"
                    );
                }
            }
        }
        refreshed.sort();
        Ok(refreshed)
    }

    pub(crate) fn tool(name: &str) -> Result<PathBuf> {
        // A release bundle is one versioned set. Never mix an incomplete
        // bundle with distribution tools or accept a user-controlled PATH.
        #[cfg(target_os = "linux")]
        let bundle = Path::new("/usr/libexec/self-host/s6");
        #[cfg(target_os = "macos")]
        let bundle = Path::new(super::super::macos::S6);
        if bundle.try_exists()? {
            let path = bundle.join(name);
            protected(&path)?;
            let metadata = fs::metadata(&path)?;
            if !metadata.is_file() || metadata.mode() & 0o111 == 0 {
                bail!("{} must be an executable file", path.display());
            }
            return Ok(path);
        }
        #[cfg(target_os = "linux")]
        for directory in ["/usr/bin", "/bin", "/usr/local/bin"] {
            let path = Path::new(directory).join(name);
            // Debian's /bin is a symlink to /usr/bin. Canonicalize only a
            // system tool, never Operator-controlled supervision paths.
            if let Ok(path) = fs::canonicalize(path) {
                protected(&path)?;
                if fs::metadata(&path)?.mode() & 0o111 != 0 {
                    return Ok(path);
                }
            }
        }
        bail!("missing {name}; reinstall the self-host release with its complete s6 bundle")
    }

    pub(crate) fn run_tool(name: &str, arguments: &[&std::ffi::OsStr]) -> Result<()> {
        let output = Command::new(tool(name)?)
            .args(arguments)
            .env_clear()
            .output()?;
        if !output.status.success() {
            bail!(
                "{name} failed: {}; check that the native supervisor is running",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        Ok(())
    }

    fn read_service(service: &Path) -> Result<StoredService> {
        require_root()?;
        let path = service.join("data/definition.json");
        protected(&path)?;
        let stored: StoredService = serde_json::from_slice(&fs::read(path)?)?;
        let expected = stored.definition.service_id();
        if service.file_name().and_then(|p| p.to_str()) != Some(expected.as_str()) {
            bail!("service directory does not match the Application id");
        }
        Ok(stored)
    }

    pub(crate) fn require_environment(
        service: &Path,
        definition: &ServiceDefinition,
    ) -> Result<()> {
        if definition.recipe.is_empty() {
            return Ok(());
        }
        let receipt = service.join("data/recipe-sha256");
        if !receipt.exists() {
            bail!(
                "native environment preparation has not succeeded; reapply the Application configuration and inspect its logs"
            );
        }
        protected(&receipt)?;
        if fs::read_to_string(receipt)? != definition.environment_fingerprint() {
            bail!(
                "native environment recipe has changed; reapply the Application configuration before starting"
            );
        }
        Ok(())
    }

    #[cfg(target_os = "linux")]
    pub fn finish_service(service: &Path) -> Result<()> {
        let stored = read_service(service)?;
        let root = CgroupRoot::at(stored.cgroup_root).context("cgroup delegation unavailable; enable cpu, memory and pids for self-host-native.service")?;
        root.application(&stored.definition.service_id())?
            .kill(Duration::from_secs(5))?;
        Ok(())
    }

    fn forward(
        reader: impl Read + Send + 'static,
        output: std::sync::mpsc::SyncSender<Vec<u8>>,
    ) -> std::thread::JoinHandle<()> {
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut buffer = [0_u8; 8192];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(count) => {
                        if output.send(buffer[..count].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        })
    }

    fn pipes(
        process: &mut super::super::LaunchedProcess,
        readers: &mut Vec<std::thread::JoinHandle<()>>,
        output: &std::sync::mpsc::SyncSender<Vec<u8>>,
    ) {
        if let Some(pipe) = process.child.stdout.take() {
            readers.push(forward(pipe, output.clone()));
        }
        if let Some(pipe) = process.child.stderr.take() {
            readers.push(forward(pipe, output.clone()));
        }
    }

    pub fn run_service(service: &Path) -> Result<()> {
        let stored = read_service(service)?;
        let definition = &stored.definition;
        #[cfg(target_os = "linux")]
        require_environment(service, definition)?;
        // fstat works on both kernels and does not depend on /proc.
        // SAFETY: fstat fills this stack value, and failure returns before
        // reading it. It also rejects a direct invocation without descriptor 4.
        let mut inherited: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(4, &mut inherited) } != 0 {
            bail!("native-run must inherit its s6 lock");
        }
        let expected = fs::metadata(service.join("data/runner-lock"))?;
        if inherited.st_dev as u64 != expected.dev() || inherited.st_ino as u64 != expected.ino() {
            bail!("native-run requires the s6 service lock; direct invocation is refused");
        }
        #[cfg(target_os = "linux")]
        let root = CgroupRoot::at(stored.cgroup_root).context("cgroup delegation unavailable; enable cpu, memory and pids for self-host-native.service")?;
        // s6-setlock prevents simultaneous runners. Clean orphaned trees
        // before a new launch, including a previous SIGKILL or power loss.
        #[cfg(target_os = "linux")]
        root.application(&definition.service_id())?
            .kill(Duration::from_secs(5))?;
        STOP.store(false, Ordering::SeqCst);
        // SAFETY: handler only sets a lock-free atomic. No allocation or IO.
        unsafe {
            libc::signal(libc::SIGTERM, terminate as *const () as libc::sighandler_t);
            libc::signal(libc::SIGINT, terminate as *const () as libc::sighandler_t);
            // Never leak s6 notification/lock descriptors into Application code.
            libc::fcntl(3, libc::F_SETFD, libc::FD_CLOEXEC);
            libc::fcntl(4, libc::F_SETFD, libc::FD_CLOEXEC);
        }
        #[cfg(target_os = "macos")]
        if service.join("data/preparing").exists() {
            return prepare_service(service, definition);
        }
        #[cfg(target_os = "macos")]
        require_environment(service, definition)?;
        let request = definition.request(definition.command.clone(), Purpose::Main)?;
        #[cfg(target_os = "linux")]
        let launched = super::super::launch(&root, &request);
        #[cfg(target_os = "macos")]
        let launched = super::super::launch(&request);
        let mut main = launched
            .context("native startup refused by N1; check the account, working directory, command and cgroup delegation")?;
        let mut readers = Vec::new();
        let (output, chunks) = std::sync::mpsc::sync_channel(16);
        let redactor = crate::redaction::Redactor::new(&definition.environment);
        let logger = std::thread::spawn(move || redactor.forward(chunks, std::io::stdout()));
        pipes(&mut main, &mut readers, &output);
        let outcome = (|| -> Result<()> {
            let deadline = Instant::now() + Duration::from_millis(definition.startup_timeout_ms);
            if let Some(command) = &definition.readiness {
                loop {
                    if STOP.load(Ordering::SeqCst) {
                        return Ok(());
                    }
                    if main.child.try_wait()?.is_some() {
                        bail!("Application exited before readiness; inspect its logs");
                    }
                    if Instant::now() >= deadline {
                        bail!(
                            "readiness timed out; check the readiness command and startup_timeout_ms"
                        );
                    }
                    #[cfg(target_os = "linux")]
                    let launched = super::super::launch::launch_in(
                        &main.cgroup,
                        &definition.request(command.clone(), Purpose::Hook)?,
                    );
                    #[cfg(target_os = "macos")]
                    let launched =
                        super::super::launch(&definition.request(command.clone(), Purpose::Hook)?);
                    let mut check = launched.context("readiness launch refused by N1")?;
                    pipes(&mut check, &mut readers, &output);
                    let status = loop {
                        if let Some(status) = check.child.try_wait()? {
                            break Some(status);
                        }
                        if STOP.load(Ordering::SeqCst) || Instant::now() >= deadline {
                            check.child.kill()?;
                            check.child.wait()?;
                            break None;
                        }
                        std::thread::sleep(POLL);
                    };
                    if status.is_some_and(|status| status.success()) {
                        break;
                    }
                    std::thread::sleep(POLL);
                }
            }
            if STOP.load(Ordering::SeqCst) {
                return Ok(());
            }
            // SAFETY: fd 3 is the s6 notification pipe, not Application input.
            if unsafe { libc::write(3, b"\n".as_ptr().cast(), 1) } != 1 {
                bail!(
                    "s6 readiness notification failed; run this command only through the protected service directory"
                );
            }
            unsafe {
                libc::close(3);
            }
            loop {
                if STOP.load(Ordering::SeqCst) {
                    return Ok(());
                }
                if let Some(status) = main.child.try_wait()? {
                    if !status.success() {
                        bail!("Application exited with {status}; s6 will restart it");
                    }
                    return Ok(());
                }
                std::thread::sleep(POLL);
            }
        })();
        main.stop(Duration::from_millis(definition.stop_grace_ms))
            .context("failed to clean the Application's process tree")?;
        #[cfg(target_os = "linux")]
        for reader in readers {
            let _ = reader.join();
        }
        #[cfg(target_os = "macos")]
        super::super::macos::drain_readers(readers);
        drop(output);
        #[cfg(target_os = "macos")]
        if !logger.is_finished() {
            return outcome;
        }
        logger
            .join()
            .map_err(|_| anyhow::anyhow!("native log forwarding thread failed"))?
            .context("could not forward native output to s6-log")?;
        outcome
    }

    #[cfg(target_os = "macos")]
    fn prepare_service(service: &Path, definition: &ServiceDefinition) -> Result<()> {
        let logs = service
            .parent()
            .and_then(Path::parent)
            .context("invalid service path")?
            .join("logs")
            .join(&definition.application_id);
        directory(&logs, 0o700)?;
        let log_path = logs.join("recipe.log");
        write(&log_path, b"", 0o600)?;
        let log = OpenOptions::new()
            .append(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(log_path)?;
        let result = super::super::mise::apply(definition, log);
        match result {
            Ok(()) => write(
                &service.join("data/recipe-sha256"),
                definition.environment_fingerprint().as_bytes(),
                0o600,
            )?,
            Err(error) => write(
                &service.join("data/recipe-error"),
                format!("{error:#}").as_bytes(),
                0o600,
            )?,
        }
        // The caller observes the receipt/error before requesting a stop.
        // Preparation stays under s6 even when the API or helper exits.
        if unsafe { libc::write(3, b"\n".as_ptr().cast(), 1) } != 1 {
            bail!("s6 preparation notification failed");
        }
        unsafe {
            libc::close(3);
        }
        while !STOP.load(Ordering::SeqCst) {
            std::thread::sleep(POLL);
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    pub fn finish_service(service: &Path, process_group: i32) -> Result<()> {
        read_service(service)?;
        // s6 passes the previous run's group as finish's fourth argument.
        // Detached descendants are outside this foreground-only boundary.
        if process_group <= 1 || process_group == unsafe { libc::getpgrp() } {
            bail!("invalid s6 process group");
        }
        if unsafe { libc::kill(-process_group, libc::SIGKILL) } != 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error.into());
            }
        }
        Ok(())
    }

    pub fn boot_scan(root: &Path) -> Result<()> {
        require_root()?;
        let binary = std::env::current_exe()?;
        protected_executable(&binary)?;
        for name in [
            "s6-svscan",
            "s6-supervise",
            "s6-svscanctl",
            "s6-svc",
            "s6-svwait",
            "s6-svok",
            "s6-svstat",
            "s6-log",
            "s6-setlock",
        ] {
            tool(name)?;
        }
        if Path::new("/usr/libexec/self-host/s6").try_exists()? {
            tool("s6-ftrigrd")?;
        }
        directory(root, 0o700)?;
        directory(&root.join("services"), 0o700)?;
        if let Err(error) = refresh_all_services(root, &binary) {
            tracing::warn!(
                error = %format!("{error:#}"),
                "failed to refresh native service scripts on boot"
            );
        }
        #[cfg(target_os = "linux")]
        {
            // Move the supervisor into a leaf before enabling domain controllers.
            let membership = fs::read_to_string("/proc/self/cgroup")?;
            let relative = membership
                .lines()
                .find_map(|line| line.strip_prefix("0::"))
                .context("cgroup v2 is required; use a unified Linux cgroup hierarchy")?;
            if relative == "/" {
                bail!(
                    "native-scan needs a delegated service cgroup; start it with self-host-native.service"
                );
            }
            let delegated = Path::new("/sys/fs/cgroup").join(relative.trim_start_matches('/'));
            let managers = delegated.join("supervisor");
            fs::create_dir_all(&managers)?;
            fs::write(
                managers.join("cgroup.procs"),
                std::process::id().to_string(),
            )?;
            fs::write(delegated.join("cgroup.subtree_control"), "+cpu +memory +pids")
            .context("cannot enable cgroup controllers; set Delegate=cpu memory pids on self-host-native.service")?;
            let applications = delegated.join("applications");
            fs::create_dir_all(&applications)?;
            CgroupRoot::at(&applications)?;
            write(
                &root.join("cgroup-root"),
                applications.as_os_str().as_encoded_bytes(),
                0o600,
            )?;
        }
        let error = Command::new(tool("s6-svscan")?)
            .arg(root.join("services"))
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::null())
            .exec();
        Err(error.into())
    }
}

impl Supervisor {
    #[cfg(target_os = "macos")]
    pub fn connect(root: PathBuf, binary: PathBuf) -> Result<Self> {
        host::require_root()?;
        host::protected(&root)?;
        host::protected_executable(&binary)?;
        for name in [
            "s6-svscanctl",
            "s6-svc",
            "s6-svwait",
            "s6-svok",
            "s6-svstat",
            "s6-log",
            "s6-setlock",
            "s6-ftrigrd",
        ] {
            host::tool(name)?;
        }
        Ok(Self { root, binary })
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn prepare_environment(&self, definition: &ServiceDefinition) -> Result<()> {
        use std::ffi::OsStr;
        let service_id = definition.service_id();
        let service = self.service(&service_id)?;
        let fingerprint = definition.environment_fingerprint();
        if self.sync_environment_receipt(definition)? {
            return Ok(());
        }
        self.stop(&service_id, Duration::from_secs(15))?;
        let preparing = service.join("data/preparing");
        if preparing.exists() {
            std::fs::remove_file(&preparing)?;
        }
        let receipt = service.join("data/recipe-sha256");
        if receipt.exists() {
            host::protected(&receipt)?;
            if std::fs::read_to_string(&receipt)? == fingerprint {
                self.write_shared_receipt(&definition.application_id, &fingerprint)?;
                return Ok(());
            }
            std::fs::remove_file(&receipt)?;
        }
        let error = service.join("data/recipe-error");
        if error.exists() {
            std::fs::remove_file(&error)?;
        }
        host::write(&service.join("data/preparing"), b"", 0o600)?;
        // Keep the persistent down file. A reboot must not reapply setup.
        self.change(&service_id, false, Duration::from_secs(15))?;
        host::run_tool("s6-svc", &[OsStr::new("-u"), service.as_os_str()])?;
        let result = host::run_tool(
            "s6-svwait",
            &[
                OsStr::new("-U"),
                OsStr::new("-t"),
                OsStr::new("905000"),
                service.as_os_str(),
            ],
        );
        self.stop(&service_id, Duration::from_secs(15))?;
        std::fs::remove_file(service.join("data/preparing"))?;
        result?;
        if error.exists() {
            bail!("{}", std::fs::read_to_string(error)?);
        }
        if std::fs::read_to_string(&receipt)? != fingerprint {
            bail!("native preparation did not complete");
        }
        self.write_shared_receipt(&definition.application_id, &fingerprint)?;
        Ok(())
    }
    /// Reuses an existing supervision tree, including its running processes.
    #[cfg(target_os = "linux")]
    pub fn connect(root: PathBuf, binary: PathBuf, cgroup_root: CgroupRoot) -> Result<Self> {
        host::require_root()?;
        host::protected(&root)?;
        host::protected_executable(&binary)?;
        if !cgroup_root.path().join("cgroup.kill").exists() {
            bail!(
                "delegated cgroup lacks cgroup.kill; native supervision requires a kernel that supports whole-tree teardown"
            );
        }
        for name in [
            "s6-svscanctl",
            "s6-svc",
            "s6-svwait",
            "s6-svok",
            "s6-svstat",
            "s6-log",
            "s6-setlock",
        ] {
            host::tool(name)?;
        }
        Ok(Self {
            root,
            binary,
            cgroup_root,
        })
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn connect(_: PathBuf, _: PathBuf, _: CgroupRoot) -> Result<Self> {
        bail!("native supervision requires Linux or macOS")
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn service(&self, id: &str) -> Result<PathBuf> {
        validate_service_id(id)?;
        Ok(self.root.join("services").join(id))
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn application_cgroup(&self, id: &str) -> Result<super::ApplicationCgroup> {
        Ok(self.cgroup_root.application(id)?)
    }

    /// Lists existing slot service directories for `application_id`:
    /// `None` is slot 1 (`<id>`), and `Some(k)` is `<id>-<k>`.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(crate) fn list_slots(&self, application_id: &str) -> Result<Vec<Option<u32>>> {
        validate_service_id(application_id)?;
        let services = self.root.join("services");
        if !services.exists() {
            return Ok(Vec::new());
        }
        host::protected(&services)?;
        let mut found = Vec::new();
        for entry in std::fs::read_dir(&services)? {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if let Some(slot) = parse_slot_service_id(application_id, &name) {
                found.push(slot);
            }
        }
        found.sort();
        Ok(found)
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(crate) fn read_definition(&self, service_id: &str) -> Result<Option<ServiceDefinition>> {
        let service = self.service(service_id)?;
        let path = service.join("data/definition.json");
        if !path.exists() {
            return Ok(None);
        }
        host::protected(&path)?;
        let stored: StoredService = serde_json::from_slice(&std::fs::read(path)?)?;
        Ok(Some(stored.definition))
    }

    /// Atomically refreshes `data/definition.json` without stopping a healthy
    /// running slot (e.g. when `replicas` changed on scale-up/scale-down).
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(crate) fn update_definition_in_place(&self, definition: &ServiceDefinition) -> Result<()> {
        let service_id = definition.service_id();
        let service = self.service(&service_id)?;
        host::protected(&service)?;
        let stored = StoredService {
            definition: definition.clone(),
            #[cfg(target_os = "linux")]
            cgroup_root: self.cgroup_root.path().into(),
        };
        host::write(
            &service.join("data/definition.json"),
            &serde_json::to_vec(&stored)?,
            0o600,
        )?;
        host::refresh_service_scripts(&self.root, &service_id, &self.binary)?;
        Ok(())
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn refresh_services(&self) -> Result<Vec<String>> {
        host::refresh_all_services(&self.root, &self.binary)
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn refresh_services(&self) -> Result<Vec<String>> {
        bail!("native supervision requires Linux or macOS")
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn write_shared_receipt(&self, application_id: &str, fingerprint: &str) -> Result<()> {
        let receipts = self.root.join("receipts");
        host::directory(&receipts, 0o700)?;
        host::write(
            &receipts.join(format!("{application_id}.sha256")),
            fingerprint.as_bytes(),
            0o600,
        )
    }

    /// Checks whether the Application's environment fingerprint is already
    /// satisfied (either in this slot or in the shared Application receipt),
    /// and if so copies the receipt into this slot's service directory.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(crate) fn sync_environment_receipt(&self, definition: &ServiceDefinition) -> Result<bool> {
        let service_id = definition.service_id();
        let service = self.service(&service_id)?;
        host::protected(&service.join("data"))?;
        let fingerprint = definition.environment_fingerprint();
        let slot_receipt = service.join("data/recipe-sha256");
        if slot_receipt.exists() {
            host::protected(&slot_receipt)?;
            if std::fs::read_to_string(&slot_receipt)? == fingerprint {
                self.write_shared_receipt(&definition.application_id, &fingerprint)?;
                return Ok(true);
            }
        }
        let shared = self
            .root
            .join("receipts")
            .join(format!("{}.sha256", definition.application_id));
        if shared.exists() {
            host::protected(&shared)?;
            if std::fs::read_to_string(&shared)? == fingerprint {
                host::write(&slot_receipt, fingerprint.as_bytes(), 0o600)?;
                return Ok(true);
            }
        }
        // Check any existing sibling slot or single-replica receipt.
        for existing in self.list_slots(&definition.application_id)? {
            let sibling_id = slot_service_id(&definition.application_id, existing);
            if sibling_id == service_id {
                continue;
            }
            let sibling_receipt = self.service(&sibling_id)?.join("data/recipe-sha256");
            if sibling_receipt.exists() {
                host::protected(&sibling_receipt)?;
                if std::fs::read_to_string(&sibling_receipt)? == fingerprint {
                    self.write_shared_receipt(&definition.application_id, &fingerprint)?;
                    host::write(&slot_receipt, fingerprint.as_bytes(), 0o600)?;
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(crate) fn remove_shared_receipt(&self, application_id: &str) {
        let shared = self
            .root
            .join("receipts")
            .join(format!("{application_id}.sha256"));
        let _ = std::fs::remove_file(shared);
    }

    /// The receipt and bounded log are in root-controlled service storage.
    /// Only the N1 child writes configuration or packages inside the home.
    #[cfg(target_os = "linux")]
    pub(crate) fn prepare_environment(&self, definition: &ServiceDefinition) -> Result<()> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let service_id = definition.service_id();
        let service = self.service(&service_id)?;
        host::protected(&service.join("data"))?;
        let receipt = service.join("data/recipe-sha256");
        let fingerprint = definition.environment_fingerprint();
        if self.sync_environment_receipt(definition)? {
            return Ok(());
        }
        if receipt.exists() {
            std::fs::remove_file(&receipt)?;
        }
        // A daemon exit during a previous preparation must not strand its
        // children. The caller has stopped s6 before reaching this point.
        self.cgroup_root
            .application(&definition.application_id)?
            .kill(Duration::from_secs(5))?;
        let logs = self.root.join("logs").join(&definition.application_id);
        host::directory(&logs, 0o700)?;
        let log_path = logs.join("recipe.log");
        host::write(&log_path, b"", 0o600)?;
        let mut log = std::fs::OpenOptions::new()
            .append(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(log_path)?;
        let result = super::mise::apply(&self.cgroup_root, definition, log.try_clone()?);
        if let Err(error) = &result {
            writeln!(log, "\nNative environment preparation failed: {error:#}")?;
        } else {
            host::write(&receipt, fingerprint.as_bytes(), 0o600)?;
            self.write_shared_receipt(&definition.application_id, &fingerprint)?;
        }
        result
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub(crate) fn prepare_environment(&self, _: &ServiceDefinition) -> Result<()> {
        bail!("native environments require Linux or macOS")
    }

    /// Materializes a new, stopped service. Never overwrites a live definition.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn prepare(&self, definition: &ServiceDefinition) -> Result<()> {
        use std::fs;
        let request = definition.request(definition.command.clone(), Purpose::Main)?;
        super::identity::resolve(&request.account)?;
        if definition.command.is_empty()
            || definition.startup_timeout_ms == 0
            || definition.stop_grace_ms == 0
        {
            bail!("command, startup_timeout_ms and stop_grace_ms must be nonempty/nonzero");
        }
        let services = self.root.join("services");
        host::directory(&services, 0o700)?;
        let service_id = definition.service_id();
        let service = self.service(&service_id)?;
        if service.exists() {
            bail!(
                "Application already has a supervision definition; stop and replace it through the lifecycle adapter"
            );
        }
        // A dot directory is invisible to s6 until the complete tree is renamed.
        let staging = services.join(format!(".{service_id}"));
        host::directory(&staging, 0o700)?;
        host::directory(&staging.join("data"), 0o700)?;
        host::write(&staging.join("data/runner-lock"), b"", 0o600)?;
        let stored = StoredService {
            definition: definition.clone(),
            #[cfg(target_os = "linux")]
            cgroup_root: self.cgroup_root.path().into(),
        };
        host::write(
            &staging.join("data/definition.json"),
            &serde_json::to_vec(&stored)?,
            0o600,
        )?;
        let run_script = render_run_script(&host::tool("s6-setlock")?, &self.binary, &service);
        host::write(&staging.join("run"), run_script.as_bytes(), 0o700)?;
        let finish_script = render_finish_script(&self.binary, &service);
        host::write(&staging.join("finish"), finish_script.as_bytes(), 0o700)?;
        for (name, value) in [
            ("down", ""),
            ("notification-fd", "3\n"),
            ("timeout-finish", "10000\n"),
        ] {
            host::write(&staging.join(name), value.as_bytes(), 0o600)?;
        }
        host::write(
            &staging.join("timeout-kill"),
            format!("{}\n", definition.stop_grace_ms + 6000).as_bytes(),
            0o600,
        )?;
        #[cfg(target_os = "macos")]
        host::write(&staging.join("flag-timeout-killpg"), b"", 0o600)?;
        host::directory(&staging.join("log"), 0o700)?;
        host::directory(&self.root.join("logs"), 0o700)?;
        let logs = self.root.join("logs").join(&service_id);
        host::directory(&logs, 0o700)?;
        let logger = render_log_script(&host::tool("s6-log")?, &logs);
        host::write(&staging.join("log/run"), logger.as_bytes(), 0o700)?;
        fs::rename(staging, service)?;
        fs::File::open(&services)?.sync_all()?;
        host::run_tool(
            "s6-svscanctl",
            &[std::ffi::OsStr::new("-a"), services.as_os_str()],
        )
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn prepare(&self, _: &ServiceDefinition) -> Result<()> {
        bail!("native supervision requires Linux or macOS")
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn change(&self, id: &str, running: bool, timeout: Duration) -> Result<()> {
        use std::ffi::OsStr;
        let service = self.service(id)?;
        host::protected(&service)?;
        if running {
            #[cfg(target_os = "macos")]
            if service.join("data/preparing").exists() {
                bail!("native setup was interrupted; reapply the Application configuration");
            }
            host::refresh_service_scripts(&self.root, id, &self.binary)?;
            let stored: StoredService =
                serde_json::from_slice(&std::fs::read(service.join("data/definition.json"))?)?;
            host::require_environment(&service, &stored.definition)?;
        } else if let Err(error) = host::refresh_service_scripts(&self.root, id, &self.binary) {
            tracing::warn!(
                service = %id,
                error = %format!("{error:#}"),
                "failed to refresh native service scripts before stop"
            );
        }
        let deadline = std::time::Instant::now() + timeout;
        while host::run_tool("s6-svok", &[service.as_os_str()]).is_err() {
            if std::time::Instant::now() >= deadline {
                bail!("s6 has not discovered Application {id}; check self-host-native.service");
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        if running {
            match std::fs::remove_file(service.join("down")) {
                Ok(()) => (),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.into()),
            }
            std::fs::File::open(&service)?.sync_all()?;
        } else {
            host::write(&service.join("down"), b"", 0o600)?;
        }
        host::run_tool(
            "s6-svc",
            &[
                OsStr::new(if running { "-u" } else { "-d" }),
                service.as_os_str(),
            ],
        )?;
        let milliseconds = timeout.as_millis().to_string();
        host::run_tool(
            "s6-svwait",
            &[
                OsStr::new(if running { "-U" } else { "-D" }),
                OsStr::new("-t"),
                OsStr::new(&milliseconds),
                service.as_os_str(),
            ],
        )
        .with_context(|| {
            format!(
                "Application {id} did not become {}; inspect {} and its startup/readiness command",
                if running { "ready" } else { "stopped" },
                self.root.join("logs").join(id).display()
            )
        })
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    fn change(&self, _: &str, _: bool, _: Duration) -> Result<()> {
        bail!("native supervision requires Linux or macOS")
    }

    /// Reads s6's observation and the persistent intent without changing either.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn status(&self, id: &str) -> Result<ServiceStatus> {
        let service = self.service(id)?;
        host::protected(&service)?;
        let output = std::process::Command::new(host::tool("s6-svstat")?)
            .args(["-o", "up,ready,pid,updownfor,exitcode"])
            .arg(&service)
            .env_clear()
            .output()?;
        if !output.status.success() {
            bail!("s6 cannot read Application {id}; check self-host-native.service");
        }
        let text = String::from_utf8(output.stdout)?;
        parse_svstat(id, &text, !service.join("down").exists())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn status(&self, _: &str) -> Result<ServiceStatus> {
        bail!("native supervision requires Linux or macOS")
    }

    pub fn start(&self, id: &str, timeout: Duration) -> Result<()> {
        self.change(id, true, timeout)
    }
    pub fn stop(&self, id: &str, timeout: Duration) -> Result<()> {
        self.change(id, false, timeout)?;
        // Preparation runs through N1 while s6 is down. A daemon crash can
        // leave that tree behind even though s6 has no runner to stop.
        #[cfg(target_os = "linux")]
        self.cgroup_root.application(id)?.kill(timeout)?;
        Ok(())
    }
    pub fn restart(&self, id: &str, timeout: Duration) -> Result<()> {
        self.stop(id, timeout)?;
        self.start(id, timeout)
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn exists(&self, id: &str) -> Result<bool> {
        Ok(self.service(id)?.exists())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn exists(&self, _: &str) -> Result<bool> {
        bail!("native supervision requires Linux or macOS")
    }

    /// Replace only after the existing tree is stopped. The down file keeps
    /// stopped intent through a daemon crash between replacement and start.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn replace(&self, definition: &ServiceDefinition, timeout: Duration) -> Result<()> {
        definition.request(definition.command.clone(), Purpose::Main)?;
        let service_id = definition.service_id();
        self.stop(&service_id, timeout)?;
        let service = self.service(&service_id)?;
        let stored = StoredService {
            definition: definition.clone(),
            #[cfg(target_os = "linux")]
            cgroup_root: self.cgroup_root.path().into(),
        };
        host::write(
            &service.join("data/definition.json"),
            &serde_json::to_vec(&stored)?,
            0o600,
        )?;
        host::refresh_service_scripts(&self.root, &service_id, &self.binary)?;
        Ok(())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn replace(&self, _: &ServiceDefinition, _: Duration) -> Result<()> {
        bail!("native supervision requires Linux or macOS")
    }

    /// Remove generated supervision files, leaving Application data and logs.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn remove(&self, id: &str, timeout: Duration) -> Result<()> {
        use std::ffi::OsStr;
        self.stop(id, timeout)?;
        let service = self.service(id)?;
        let hidden = self.root.join("services").join(format!(".removed-{id}"));
        std::fs::rename(&service, &hidden)?;
        std::fs::File::open(self.root.join("services"))?.sync_all()?;
        // Once hidden, svscan cannot start a replacement while the old
        // supervisor and logger exit.
        for directory in [&hidden, &hidden.join("log")] {
            host::run_tool("s6-svc", &[OsStr::new("-dx"), directory.as_os_str()])?;
        }
        host::run_tool(
            "s6-svscanctl",
            &[OsStr::new("-a"), self.root.join("services").as_os_str()],
        )?;
        let deadline = std::time::Instant::now() + timeout;
        while host::run_tool("s6-svok", &[hidden.as_os_str()]).is_ok()
            || host::run_tool("s6-svok", &[hidden.join("log").as_os_str()]).is_ok()
        {
            if std::time::Instant::now() >= deadline {
                bail!("s6 did not release removed Application {id}");
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        std::fs::remove_dir_all(hidden)?;
        std::fs::File::open(self.root.join("services"))?.sync_all()?;
        Ok(())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn remove(&self, _: &str, _: Duration) -> Result<()> {
        bail!("native supervision requires Linux or macOS")
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn render_run_script(s6_setlock: &Path, binary: &Path, service: &Path) -> String {
    format!(
        "#!/bin/sh\nexec 2>&1\nexec {} -d 4 {} {} native-run --service {}\n",
        quote(s6_setlock),
        quote(&service.join("data/runner-lock")),
        quote(binary),
        quote(service)
    )
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn render_finish_script(binary: &Path, service: &Path) -> String {
    let suffix = if cfg!(target_os = "macos") {
        " --process-group \"$4\""
    } else {
        ""
    };
    format!(
        "#!/bin/sh\nexec 2>&1\nexec {} native-finish --service {}{suffix}\n",
        quote(binary),
        quote(service)
    )
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn render_log_script(s6_log: &Path, logs: &Path) -> String {
    format!(
        "#!/bin/sh\numask 077\nexec {} -b n10 s1048576 T {}\n",
        quote(s6_log),
        quote(logs)
    )
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn rewrite_worker_binary(command: &mut [String], binary: &Path) -> bool {
    let Some(program) = command.first() else {
        return false;
    };
    if command.get(1).map(String::as_str) != Some("native-worker-run") {
        return false;
    }
    if Path::new(program).file_name() != Some(std::ffi::OsStr::new("self-host")) {
        return false;
    }
    let next = binary.display().to_string();
    if program == &next {
        return false;
    }
    command[0] = next;
    true
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use host::finish_service;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use host::{boot_scan, run_service};
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn run_service(_: &Path) -> Result<()> {
    bail!("native supervision requires Linux or macOS")
}
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn finish_service(_: &Path) -> Result<()> {
    bail!("native supervision requires Linux or macOS")
}
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn boot_scan(_: &Path) -> Result<()> {
    bail!("native supervision requires Linux or macOS")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_are_shell_quoted_without_interpolation() {
        assert_eq!(
            quote(Path::new("/root/a' $(touch no)")),
            "'/root/a'\\'' $(touch no)'"
        );
    }

    #[test]
    fn slot_service_ids_keep_slot_one_on_the_legacy_name() {
        assert_eq!(slot_service_id("abc123", None), "abc123");
        assert_eq!(slot_service_id("abc123", Some(1)), "abc123");
        assert_eq!(slot_service_id("abc123", Some(3)), "abc123-3");

        assert_eq!(parse_slot_service_id("abc123", "abc123"), Some(None));
        assert_eq!(parse_slot_service_id("abc123", "abc123-2"), Some(Some(2)));
        assert_eq!(parse_slot_service_id("abc123", "abc123-12"), Some(Some(12)));
        assert_eq!(parse_slot_service_id("abc123", "abc123-1"), None);
        assert_eq!(parse_slot_service_id("abc123", "abc123-0"), None);
        assert_eq!(parse_slot_service_id("abc123", "abc123-02"), None);
        assert_eq!(parse_slot_service_id("abc123", "abc123-foo"), None);
        assert_eq!(parse_slot_service_id("abc123", "abc1234-2"), None);
        assert_eq!(parse_slot_service_id("abc123", "other-2"), None);
    }

    #[test]
    fn slot_environment_injects_all_metadata_vars() {
        let env = slot_environment(
            2,
            4,
            Path::new("/var/lib/self-host/native-data/app/slots/2"),
        );
        assert_eq!(
            env,
            vec![
                ("SELF_HOST_SLOT".into(), "2".into()),
                ("SELF_HOST_REPLICA_INDEX".into(), "2".into()),
                ("SELF_HOST_REPLICAS".into(), "4".into()),
                (
                    "SELF_HOST_SLOT_DIR".into(),
                    "/var/lib/self-host/native-data/app/slots/2".into()
                ),
            ]
        );
    }

    #[test]
    fn svstat_parses_running_and_stopped_with_pid_uptime_and_exit_code() {
        let running = parse_svstat("app", "true true 4242 185 -1\n", true).unwrap();
        assert!(running.running);
        assert!(running.ready);
        assert!(running.intended_running);
        assert_eq!(running.runner_pid, Some(4242));
        assert_eq!(running.uptime_seconds, Some(185));
        assert_eq!(running.exit_code, None);

        let stopped = parse_svstat("app-2", "false false -1 12 137\n", false).unwrap();
        assert!(!stopped.running);
        assert!(!stopped.ready);
        assert!(!stopped.intended_running);
        assert_eq!(stopped.runner_pid, None);
        assert_eq!(stopped.uptime_seconds, None);
        assert_eq!(stopped.exit_code, Some(137));
    }

    #[test]
    fn aggregate_status_combines_slots() {
        let all_up = ServiceStatus::aggregate(vec![
            SlotStatus {
                slot: 1,
                running: true,
                ready: true,
                intended_running: true,
                runner_pid: Some(100),
                uptime_seconds: Some(30),
                exit_code: None,
            },
            SlotStatus {
                slot: 2,
                running: true,
                ready: true,
                intended_running: true,
                runner_pid: Some(200),
                uptime_seconds: Some(50),
                exit_code: None,
            },
        ]);
        assert!(all_up.running);
        assert!(all_up.ready);
        assert!(all_up.intended_running);
        assert_eq!(all_up.runner_pid, Some(100));
        assert_eq!(all_up.uptime_seconds, Some(50));

        // One slot intentionally stopped, one running & ready -> aggregate still ready
        let partial = ServiceStatus::aggregate(vec![
            SlotStatus {
                slot: 1,
                running: true,
                ready: true,
                intended_running: true,
                runner_pid: Some(100),
                uptime_seconds: Some(30),
                exit_code: None,
            },
            SlotStatus {
                slot: 2,
                running: false,
                ready: false,
                intended_running: false,
                runner_pid: None,
                uptime_seconds: None,
                exit_code: Some(0),
            },
        ]);
        assert!(partial.running);
        assert!(partial.ready);
        assert!(partial.intended_running);

        // One slot intended running but crashed -> aggregate not ready
        let degraded = ServiceStatus::aggregate(vec![
            SlotStatus {
                slot: 1,
                running: true,
                ready: true,
                intended_running: true,
                runner_pid: Some(100),
                uptime_seconds: Some(30),
                exit_code: None,
            },
            SlotStatus {
                slot: 2,
                running: false,
                ready: false,
                intended_running: true,
                runner_pid: None,
                uptime_seconds: None,
                exit_code: Some(1),
            },
        ]);
        assert!(degraded.running);
        assert!(!degraded.ready);
        assert!(degraded.intended_running);
    }

    #[test]
    fn config_matches_ignores_replica_count_changes() {
        let mut a = ServiceDefinition {
            application_id: "app".into(),
            account: "sf-app-app".into(),
            command: vec!["/bin/sleep".into(), "10".into()],
            working_dir: PathBuf::from("/home/app/slots/1"),
            environment: vec![("K".into(), "V".into())],
            limits: ResourceLimits::NONE,
            recipe: Default::default(),
            git_build: None,
            build_binary: None,
            readiness: None,
            startup_timeout_ms: 15000,
            stop_grace_ms: 1000,
            slot: Some(1),
            replicas: Some(2),
            slot_dir: Some(PathBuf::from("/home/app/slots/1")),
        };
        let mut b = a.clone();
        b.replicas = Some(4);
        assert!(a.config_matches(&b));

        b.command.push("extra".into());
        assert!(!a.config_matches(&b));

        a.slot = None;
        b.command.pop();
        assert!(!a.config_matches(&b));
    }

    #[test]
    fn service_scripts_render_for_non_usr_local_binary_path() {
        let service = Path::new("/var/lib/self-host/native/services/app1");
        let binary = Path::new("/usr/bin/self-host");
        let run = render_run_script(
            Path::new("/usr/libexec/self-host/s6/s6-setlock"),
            binary,
            service,
        );
        assert_eq!(
            run,
            "#!/bin/sh\nexec 2>&1\nexec '/usr/libexec/self-host/s6/s6-setlock' -d 4 '/var/lib/self-host/native/services/app1/data/runner-lock' '/usr/bin/self-host' native-run --service '/var/lib/self-host/native/services/app1'\n"
        );
        let finish = render_finish_script(binary, service);
        let expected_suffix = if cfg!(target_os = "macos") {
            " --process-group \"$4\""
        } else {
            ""
        };
        assert_eq!(
            finish,
            format!(
                "#!/bin/sh\nexec 2>&1\nexec '/usr/bin/self-host' native-finish --service '/var/lib/self-host/native/services/app1'{expected_suffix}\n"
            )
        );
        let logger = render_log_script(
            Path::new("/usr/libexec/self-host/s6/s6-log"),
            Path::new("/var/lib/self-host/native/logs/app1"),
        );
        assert_eq!(
            logger,
            "#!/bin/sh\numask 077\nexec '/usr/libexec/self-host/s6/s6-log' -b n10 s1048576 T '/var/lib/self-host/native/logs/app1'\n"
        );
    }

    #[test]
    fn rewrite_worker_binary_updates_only_stale_self_host_workers() {
        let next = Path::new("/usr/bin/self-host");
        let mut worker = vec![
            "/usr/local/bin/self-host".into(),
            "native-worker-run".into(),
            "--port".into(),
            "8080".into(),
        ];
        assert!(rewrite_worker_binary(&mut worker, next));
        assert_eq!(worker[0], "/usr/bin/self-host");
        assert!(!rewrite_worker_binary(&mut worker, next));

        let mut regular = vec!["/usr/bin/node".into(), "server.js".into()];
        assert!(!rewrite_worker_binary(&mut regular, next));
        assert_eq!(regular[0], "/usr/bin/node");

        let mut other_cmd = vec!["/usr/local/bin/self-host".into(), "serve".into()];
        assert!(!rewrite_worker_binary(&mut other_cmd, next));
        assert_eq!(other_cmd[0], "/usr/local/bin/self-host");
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn refresh_all_services_rewrites_stale_scripts_and_is_idempotent() {
        use std::os::unix::fs::PermissionsExt;

        let root = std::env::temp_dir().join(format!(
            "self-host-refresh-test-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let services = root.join("services");
        std::fs::create_dir_all(services.join(".s6-svscan")).unwrap();
        std::fs::create_dir_all(services.join(".removed-old")).unwrap();
        std::fs::create_dir_all(services.join("incomplete")).unwrap();

        let make_service = |id: &str, command: Vec<String>| {
            let service = services.join(id);
            std::fs::create_dir_all(service.join("data")).unwrap();
            std::fs::create_dir_all(service.join("log")).unwrap();
            let stored = StoredService {
                definition: ServiceDefinition {
                    application_id: id.into(),
                    account: format!("sf-app-{id}"),
                    command,
                    working_dir: PathBuf::from(format!("/var/lib/self-host/native-data/{id}")),
                    environment: vec![],
                    limits: ResourceLimits::NONE,
                    recipe: Default::default(),
                    git_build: None,
                    build_binary: None,
                    readiness: None,
                    startup_timeout_ms: 15000,
                    stop_grace_ms: 1000,
                    slot: None,
                    replicas: Some(1),
                    slot_dir: None,
                },
                #[cfg(target_os = "linux")]
                cgroup_root: PathBuf::from("/sys/fs/cgroup/self-host"),
            };
            std::fs::write(
                service.join("data/definition.json"),
                serde_json::to_vec(&stored).unwrap(),
            )
            .unwrap();
            let old_binary = Path::new("/usr/local/bin/self-host");
            std::fs::write(
                service.join("run"),
                render_run_script(Path::new("/usr/bin/s6-setlock"), old_binary, &service),
            )
            .unwrap();
            std::fs::write(
                service.join("finish"),
                render_finish_script(old_binary, &service),
            )
            .unwrap();
            std::fs::write(
                service.join("log/run"),
                render_log_script(Path::new("/usr/bin/s6-log"), &root.join("logs").join(id)),
            )
            .unwrap();
            service
        };

        let app1 = make_service("app1", vec!["/bin/sleep".into(), "30".into()]);
        let worker1 = make_service(
            "worker1",
            vec![
                "/usr/local/bin/self-host".into(),
                "native-worker-run".into(),
                "--port".into(),
                "8080".into(),
            ],
        );

        let new_binary = Path::new("/usr/bin/self-host");
        let new_setlock = Path::new("/usr/libexec/self-host/s6/s6-setlock");
        let new_log = Path::new("/usr/libexec/self-host/s6/s6-log");

        let refreshed =
            host::refresh_all_services_checked(&root, new_binary, new_setlock, new_log, |_| Ok(()))
                .unwrap();
        assert_eq!(refreshed, vec!["app1", "worker1"]);

        for (id, service) in [("app1", &app1), ("worker1", &worker1)] {
            let run = std::fs::read_to_string(service.join("run")).unwrap();
            assert!(run.contains("'/usr/bin/self-host' native-run"));
            assert!(run.contains("'/usr/libexec/self-host/s6/s6-setlock'"));
            assert!(!run.contains("/usr/local/bin/self-host"));
            assert_eq!(
                std::fs::metadata(service.join("run"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );

            let finish = std::fs::read_to_string(service.join("finish")).unwrap();
            assert!(finish.contains("'/usr/bin/self-host' native-finish"));
            assert!(!finish.contains("/usr/local/bin/self-host"));
            assert_eq!(
                std::fs::metadata(service.join("finish"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );

            let log_run = std::fs::read_to_string(service.join("log/run")).unwrap();
            assert!(log_run.contains("'/usr/libexec/self-host/s6/s6-log'"));
            assert!(root.join("logs").join(id).is_dir());
        }

        let app1_stored: StoredService =
            serde_json::from_slice(&std::fs::read(app1.join("data/definition.json")).unwrap())
                .unwrap();
        assert_eq!(app1_stored.definition.command, vec!["/bin/sleep", "30"]);

        let worker1_stored: StoredService =
            serde_json::from_slice(&std::fs::read(worker1.join("data/definition.json")).unwrap())
                .unwrap();
        assert_eq!(worker1_stored.definition.command[0], "/usr/bin/self-host");

        let second =
            host::refresh_all_services_checked(&root, new_binary, new_setlock, new_log, |_| Ok(()))
                .unwrap();
        assert!(second.is_empty());

        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn executable_check_rejects_directories_and_non_executable_files() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "self-host-exec-test-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let non_exec = dir.join("not-executable");
        std::fs::write(&non_exec, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&non_exec, std::fs::Permissions::from_mode(0o644)).unwrap();
        let exec = dir.join("executable");
        std::fs::write(&exec, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&exec, std::fs::Permissions::from_mode(0o755)).unwrap();

        assert!(host::ensure_executable_file(&dir).is_err());
        assert!(host::ensure_executable_file(&non_exec).is_err());
        host::ensure_executable_file(&exec).unwrap();

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
