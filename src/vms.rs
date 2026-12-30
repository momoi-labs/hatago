//! Virtual machines managed through Lima.
//!
//! One Lima instance per machine ([ADR-0023]). On macOS Lima runs on Apple's
//! Virtualization framework (`vz`) bridged through `socket_vmnet`; on Linux it
//! runs on QEMU (`qemu`, using KVM when available) with either Lima's bridged
//! network (`lima-privileged-net`) or user-mode networking. The Host writes the
//! instance template, Lima boots the cloud image, and cloud-init runs the
//! provisioning script during that boot. Only instances carrying this
//! Platform's name prefix are managed.
//!
//! [ADR-0023]: ../docs/adr/0023-virtual-machines-run-on-apple-virtualization.md

use std::{
    collections::HashMap,
    io::Read,
    net::{Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use async_trait::async_trait;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
    process::Command,
    sync::mpsc,
};

use crate::environments::{
    BaseOs, LogSource, MachineUsage, OperationProgress, RunnerObservation, RuntimeProgress,
    VmConfig, VmRuntime, VmState,
};

const PROVISION: &str = include_str!("vms/bootstrap.sh");
/// Only instances under this prefix are ours. Anything else on the Host's
/// Lima belongs to the Operator and is never touched.
const PREFIX: &str = "sf-dev-";
const CONFIG_DIR: &str = "/etc/self-host-environment";
const MACOS_VMNET_SOCKET: &str = "/var/run/self-host-vmnet.sock";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum VmType {
    Vz,
    Qemu,
}

impl VmType {
    fn for_host() -> Self {
        if cfg!(target_os = "macos") {
            Self::Vz
        } else {
            Self::Qemu
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Vz => "vz",
            Self::Qemu => "qemu",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum NetworkAttachment {
    SocketVmnet(&'static str),
    LimaNetwork(String),
    UserMode,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum LinuxNetworkSetting {
    Auto,
    UserMode,
    Named(String),
}

fn parse_linux_network_setting(raw: Option<&str>) -> Result<LinuxNetworkSetting, String> {
    let Some(value) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(LinuxNetworkSetting::Auto);
    };
    if value.eq_ignore_ascii_case("auto") {
        return Ok(LinuxNetworkSetting::Auto);
    }
    if value.eq_ignore_ascii_case("none") || value.eq_ignore_ascii_case("user") {
        return Ok(LinuxNetworkSetting::UserMode);
    }
    let valid = value.len() <= 64
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    if !valid {
        return Err(format!(
            "Invalid HATAGO_LIMA_NETWORK value '{value}'. Use 'auto', 'none', or a Lima network name."
        ));
    }
    Ok(LinuxNetworkSetting::Named(value.to_owned()))
}

fn lima_networks_config_path() -> Option<PathBuf> {
    crate::paths::lima_home()
        .or_else(|| {
            std::env::var_os("LIMA_HOME")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        })
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|value| !value.is_empty())
                .map(|home| PathBuf::from(home).join(".lima"))
        })
        .map(|home| home.join("_config").join("networks.yaml"))
}

fn bridged_interface_from_config(yaml: Option<&str>, network_name: &str) -> Option<String> {
    let Some(text) = yaml else {
        return (network_name == "bridged").then(|| "br0".to_owned());
    };
    let parsed: Value = serde_yaml::from_str(text).ok()?;
    let entry = parsed.get("networks")?.get(network_name)?;
    if entry.get("mode")?.as_str()? != "bridged" {
        return None;
    }
    let iface = entry.get("interface")?.as_str()?.trim();
    (!iface.is_empty()).then(|| iface.to_owned())
}

fn is_linux_bridge(interface: &str) -> bool {
    if interface.is_empty()
        || interface == "."
        || interface == ".."
        || interface.contains('/')
        || interface.contains('\0')
    {
        return false;
    }
    Path::new("/sys/class/net")
        .join(interface)
        .join("bridge")
        .is_dir()
}

fn parse_bridged_start_command(sudoers_output: &str, network: &str) -> Option<Vec<String>> {
    let header = format!("# Manage \"{network}\" network daemons");
    let mut in_section = false;
    for raw_line in sudoers_output.lines() {
        let line = raw_line.trim();
        if line == header {
            in_section = true;
            continue;
        }
        if in_section && line.starts_with("# Manage ") {
            break;
        }
        if !in_section {
            continue;
        }
        if !line.contains("lima-privileged-net")
            || !line.contains(" start ")
            || !line.contains("--mode=bridged")
        {
            continue;
        }
        let cleaned = line.trim_end_matches(['\\', ',', ' ', '\t']);
        let mut tokens: Vec<String> = cleaned
            .split_ascii_whitespace()
            .map(str::to_owned)
            .collect();
        if tokens.first().is_some_and(|token| {
            token.starts_with("sha224:")
                || token.starts_with("sha256:")
                || token.starts_with("sha384:")
                || token.starts_with("sha512:")
        }) {
            tokens.remove(0);
        }
        if tokens.first().is_some_and(|path| path.starts_with('/')) {
            return Some(tokens);
        }
    }
    None
}

fn bridge_arg_from_command(command: &[String]) -> Option<&str> {
    command
        .iter()
        .find_map(|arg| arg.strip_prefix("--bridge="))
        .filter(|bridge| !bridge.is_empty())
}

async fn sudo_allows_command_without_password(command: &[String]) -> bool {
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new("sudo")
            .args(["-k", "-n", "-l", "-l", "-u", "root", "-g", "root", "--"])
            .args(command)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await;
    let Ok(Ok(output)) = output else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    if stdout.contains("!authenticate") || stdout.contains("NOPASSWD") {
        return true;
    }
    let blanket = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new("sudo")
            .args(["-k", "-n", "-u", "root", "-g", "root", "true"])
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await;
    matches!(blanket, Ok(Ok(result)) if result.status.success())
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\x07' {
                            break;
                        }
                        if next == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }
        if !ch.is_control() || ch == '\t' {
            out.push(ch);
        }
    }
    out
}

fn update_create_phase(line: &str, phase: &mut String) -> bool {
    let lower = line.to_ascii_lowercase();
    if lower.contains("attempting to download") || lower.contains("re-downloading") {
        *phase = "Downloading image".into();
        return false;
    }
    if lower.contains("decompressing") {
        *phase = "Decompressing image".into();
        return false;
    }
    if lower.contains("converting") {
        *phase = "Converting disk image".into();
        return false;
    }
    lower.contains("downloaded the image")
        || lower.contains("using the existing")
        || lower.contains("run `limactl start")
}

fn parse_lima_progress(line: &str, label: &str) -> Option<OperationProgress> {
    let trimmed = line.trim();
    let (counters, rest) = trimmed.split_once('[')?;
    let (_, tail) = rest.split_once(']')?;
    let counters = counters.trim();
    if !counters.contains(" / ") {
        return None;
    }
    let (done, total) = counters.split_once(" / ")?;
    let done = done.trim();
    let total = total.trim();
    if done.is_empty() || total.is_empty() {
        return None;
    }
    let mut parts = tail.split_whitespace();
    let first = parts.next();
    let (percent, speed) = match first.and_then(|token| token.strip_suffix('%')) {
        Some(pct_text) => {
            let pct = pct_text.parse::<f32>().ok()?;
            let clamped = pct.clamp(0.0, 100.0).round() as u8;
            let rest: Vec<&str> = parts.collect();
            (Some(clamped), rest.join(" "))
        }
        None => {
            let mut rest = Vec::new();
            if let Some(first) = first {
                rest.push(first);
            }
            rest.extend(parts);
            (None, rest.join(" "))
        }
    };
    let transfer = if total == "?" {
        done.to_owned()
    } else {
        format!("{done} / {total}")
    };
    let mut segments = Vec::new();
    if let Some(pct) = percent {
        segments.push(format!("{pct}%"));
    }
    segments.push(transfer);
    if !speed.is_empty() && !speed.starts_with('?') {
        segments.push(speed);
    }
    Some(OperationProgress {
        label: label.to_owned(),
        percent,
        detail: Some(segments.join(" · ")),
    })
}

fn extract_lima_error(line: &str) -> String {
    let trimmed = line.trim();
    if let Some((_, msg)) = trimmed.rsplit_once("msg=") {
        let detail = msg.trim().trim_matches('"');
        if !detail.is_empty() {
            return detail.to_owned();
        }
    }
    if let Some(rest) = trimmed
        .strip_prefix("FATA[")
        .or_else(|| trimmed.strip_prefix("ERRO["))
        && let Some((_, msg)) = rest.split_once(']')
    {
        let detail = msg.trim();
        if !detail.is_empty() {
            return detail.to_owned();
        }
    }
    if trimmed.is_empty() {
        "The machine operation failed.".into()
    } else {
        trimmed.to_owned()
    }
}

fn has_lan_interface(instance: &Value) -> bool {
    instance["config"]["networks"]
        .as_array()
        .is_some_and(|networks| {
            networks
                .iter()
                .any(|network| network["interface"] == "lima0")
        })
}

/// A locally administered unicast MAC, pinned to the machine's durable ID.
fn mac_address(id: &str) -> String {
    let digest = Sha256::digest(id.as_bytes());
    format!(
        "02:{:02x}:{:02x}:{:02x}:{:02x}:{:02x}",
        digest[0], digest[1], digest[2], digest[3], digest[4]
    )
}

/// Canonical's images, one per architecture. Lima picks the one that matches
/// the Host and verifies the digest before it boots anything.
const UBUNTU_IMAGES: &[(&str, &str, &str)] = &[
    (
        "aarch64",
        "https://cloud-images.ubuntu.com/releases/noble/release-20260705/ubuntu-24.04-server-cloudimg-arm64.img",
        "sha256:7df0201546f75b8bcc1044594c806c35749421ad3c9bc1be2a3ab806cfae39cc",
    ),
    (
        "x86_64",
        "https://cloud-images.ubuntu.com/releases/noble/release-20260705/ubuntu-24.04-server-cloudimg-amd64.img",
        "sha256:ffe6203da54deeb6db5d2a98a83f9ec8e55f149d3f7ba622e1abe5fa966ee3d6",
    ),
];

const UBUNTU_2604_IMAGES: &[(&str, &str, &str)] = &[
    (
        "aarch64",
        "https://cloud-images.ubuntu.com/releases/resolute/release-20261212/ubuntu-26.04-server-cloudimg-arm64.img",
        "sha256:7fd0f52ad740e2ab1b174b3019eded655ed9334a5815098eb0e8c0056b9ee950",
    ),
    (
        "x86_64",
        "https://cloud-images.ubuntu.com/releases/resolute/release-20261212/ubuntu-26.04-server-cloudimg-amd64.img",
        "sha256:3deac6366b7ab3a2f0c60e96292362ec707ea245c8a5d3cbdff02f5afaa6f1c0",
    ),
];

/// Oracle's KVM templates for Oracle Linux 10 Update 1, the same pair Lima's
/// own `oraclelinux-10` template pins. They carry cloud-init and boot on vz.
const ORACLE_LINUX_IMAGES: &[(&str, &str, &str)] = &[
    (
        "aarch64",
        "https://yum.oracle.com/templates/OracleLinux/OL10/u1/aarch64/OL10U1_aarch64-kvm-cloud-b178.qcow2",
        "sha256:e203063e0e8b2752a896787ecc44fc506527055ec819b1422a297d60ad968b20",
    ),
    (
        "x86_64",
        "https://yum.oracle.com/templates/OracleLinux/OL10/u1/x86_64/OL10U1_x86_64-kvm-b291.qcow2",
        "sha256:8e59326c4bf7cfa58a6cac404db8ed583fe3a5f4c460e2b73c64988785bb4f0f",
    ),
];

const ARCH_LINUX_IMAGES: &[(&str, &str, &str)] = &[
    (
        "aarch64",
        "https://github.com/SuperGregM/archlinux-arm-lima/releases/download/20261208-0/Arch-Linux-aarch64-cloudimg-20261208.0.qcow2.xz",
        "sha256:9a49a0e6f4223d6302286a0fe0d876e31e637726cbc3dc2d790bf2d7bf83c080",
    ),
    (
        "x86_64",
        "https://geo.mirror.pkgbuild.com/images/v20261215.640028/Arch-Linux-x86_64-cloudimg-20261215.640028.qcow2",
        "sha256:3de1de012f79d1a1f7b06be245563f37074f02502361016419e3dcb35e64cb29",
    ),
];

fn images(os: BaseOs) -> &'static [(&'static str, &'static str, &'static str)] {
    match os {
        BaseOs::Ubuntu2404 => UBUNTU_IMAGES,
        BaseOs::Ubuntu2604 => UBUNTU_2604_IMAGES,
        BaseOs::OracleLinux10 => ORACLE_LINUX_IMAGES,
        BaseOs::ArchLinux => ARCH_LINUX_IMAGES,
    }
}

/// The name the provisioning script switches on.
fn os_family(os: BaseOs) -> &'static str {
    match os {
        BaseOs::Ubuntu2404 | BaseOs::Ubuntu2604 => "ubuntu",
        BaseOs::OracleLinux10 => "oracle-linux",
        BaseOs::ArchLinux => "arch",
    }
}

/// The counters one reading of `/proc` gave, kept so the next reading can be
/// turned into a rate. CPU time is cumulative; percent is a difference.
#[derive(Clone, Copy)]
struct CpuReading {
    busy: u64,
    total: u64,
}

pub struct LimaRuntime {
    executable: String,
    /// `mise ls` costs a call into the machine, and the console polls. Keep
    /// the last answer so an inspection does not pay for it every time.
    versions: Mutex<HashMap<String, Value>>,
    cpu: Mutex<HashMap<String, CpuReading>>,
}

impl Default for LimaRuntime {
    fn default() -> Self {
        let executable = crate::compat::LIMA_BIN
            .value_str()
            .ok()
            .flatten()
            .unwrap_or_else(|| {
                if cfg!(target_os = "macos")
                    && std::path::Path::new("/opt/homebrew/bin/limactl").exists()
                {
                    "/opt/homebrew/bin/limactl".into()
                } else {
                    "limactl".into()
                }
            });
        Self {
            executable,
            versions: Mutex::new(HashMap::new()),
            cpu: Mutex::new(HashMap::new()),
        }
    }
}

/// A `limactl` call, pointed at the data directory's Virtual machines when
/// the Platform has one (#203).
fn limactl(executable: &str) -> Command {
    let mut command = Command::new(executable);
    if let Some(home) = crate::paths::lima_home() {
        command.env("LIMA_HOME", home);
    }
    command
}

/// `None` for anything this crate did not issue, so a crafted identifier
/// cannot name an instance outside the owned prefix.
fn instance_name(id: &str) -> Result<String, String> {
    if id.is_empty()
        || id.len() > 48
        || !id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err("Invalid virtual machine identifier.".into());
    }
    Ok(format!("{PREFIX}{id}"))
}

/// The name the guest calls itself: the first label of the machine's name,
/// the same label its DNS name starts with. Empty when the name cannot be a
/// hostname, and the guest keeps the one Lima gave it.
fn guest_hostname(name: &str) -> String {
    let name = name.trim().to_ascii_lowercase();
    let label = name.split('.').next().unwrap_or_default();
    let valid = !label.is_empty()
        && label.len() <= 63
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if valid {
        label.to_owned()
    } else {
        String::new()
    }
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn encode(value: &str) -> String {
    use std::fmt::Write;
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes = value.as_bytes();
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = u32::from(b[0]) << 16 | u32::from(b[1]) << 8 | u32::from(b[2]);
        for i in 0..4 {
            if i <= chunk.len() {
                let _ = write!(
                    out,
                    "{}",
                    ALPHABET[(n >> (18 - 6 * i)) as usize & 63] as char
                );
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// A free TCP port on the loopback, for Lima to forward the machine's web
/// service to. Asking the kernel avoids racing a range we guessed at.
fn free_port() -> Result<u16, String> {
    std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .map_err(|error| format!("Could not reserve a port for the machine: {error}"))
}

/// Reads `/proc` inside the machine. One call, because a shell into a guest
/// costs more than the three files it reads.
const USAGE_SCRIPT: &str = r#"
head -1 /proc/stat
grep -E '^(MemTotal|MemAvailable):' /proc/meminfo
awk 'NR>2 && $1 !~ /^lo:/ {gsub(/:/,"",$1); rx+=$2; tx+=$10} END {printf "NET %d %d\n", rx, tx}' /proc/net/dev
"#;

/// Turns one `/proc` reading into the same terms an Application is measured
/// in. CPU is a difference against the previous reading, so the first one
/// after a machine starts reports nothing rather than a spike.
fn parse_usage(text: &str, previous: Option<CpuReading>) -> Option<(MachineUsage, CpuReading)> {
    let mut cpu = None;
    let mut total_memory = 0u64;
    let mut available_memory = 0u64;
    let mut rx = 0u64;
    let mut tx = 0u64;
    for line in text.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        match fields.first() {
            Some(&"cpu") => {
                let values: Vec<u64> = fields[1..].iter().filter_map(|v| v.parse().ok()).collect();
                if values.len() < 5 {
                    return None;
                }
                let total: u64 = values.iter().sum();
                // Idle and iowait are the processor waiting, not working.
                let busy = total.saturating_sub(values[3] + values[4]);
                cpu = Some(CpuReading { busy, total });
            }
            Some(&"MemTotal:") => total_memory = fields.get(1)?.parse::<u64>().ok()? * 1024,
            Some(&"MemAvailable:") => available_memory = fields.get(1)?.parse::<u64>().ok()? * 1024,
            Some(&"NET") => {
                rx = fields.get(1)?.parse().ok()?;
                tx = fields.get(2)?.parse().ok()?;
            }
            _ => {}
        }
    }
    let reading = cpu?;
    let percent = match previous {
        Some(before) if reading.total > before.total => {
            let busy = reading.busy.saturating_sub(before.busy) as f64;
            let total = (reading.total - before.total) as f64;
            (busy / total) * 100.0
        }
        _ => 0.0,
    };
    Some((
        MachineUsage {
            cpu_percent: percent,
            memory_bytes: total_memory.saturating_sub(available_memory),
            memory_limit_bytes: total_memory,
            rx_bytes: rx,
            tx_bytes: tx,
        },
        reading,
    ))
}

impl LimaRuntime {
    async fn command(&self, args: &[&str], timeout: Duration) -> Result<String, String> {
        let output = tokio::time::timeout(
            timeout,
            limactl(&self.executable)
                .args(args)
                .stdin(Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| "The machine operation timed out. Inspect it before retrying.".to_string())?
        .map_err(|error| {
            format!("Cannot run Lima: {error}. Install Lima and make it reachable by the Platform.")
        })?;
        if !output.status.success() {
            let message = String::from_utf8_lossy(&output.stderr);
            let last = message.lines().rev().find(|line| !line.trim().is_empty());
            return Err(last.unwrap_or("The machine operation failed.").to_string());
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    /// What Lima knows about the instance, or `None` when there is none.
    ///
    /// Naming the instance would make Lima exit non-zero when it is gone,
    /// which reads as a broken Host rather than a machine that was deleted.
    /// List everything and look for ours instead.
    async fn instance(&self, id: &str) -> Result<Option<Value>, String> {
        let name = instance_name(id)?;
        let listing = self
            .command(&["list", "--json"], Duration::from_secs(20))
            .await?;
        Ok(listing
            .lines()
            .filter(|line| !line.trim().is_empty())
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .find(|instance| instance["name"].as_str() == Some(name.as_str())))
    }

    /// Runs `script` inside the machine as root, and returns what it printed.
    async fn guest(&self, id: &str, script: &str, timeout: Duration) -> Result<String, String> {
        let name = instance_name(id)?;
        let mut child = limactl(&self.executable)
            .args(["shell", &name, "--", "sudo", "bash", "-s"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Cannot open a shell on the machine: {error}"))?;
        let mut input = child.stdin.take().unwrap();
        let text = script.to_owned();
        let write = tokio::spawn(async move { input.write_all(text.as_bytes()).await });
        let output = tokio::time::timeout(timeout, child.wait_with_output())
            .await
            .map_err(|_| "The machine did not answer in time.".to_string())?
            .map_err(|error| format!("Could not read from the machine: {error}"))?;
        let _ = write.await;
        if !output.status.success() {
            let message = String::from_utf8_lossy(&output.stderr);
            let last = message.lines().rev().find(|line| !line.trim().is_empty());
            return Err(last
                .unwrap_or("The machine refused the command.")
                .to_string());
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    /// The provisioning script with this machine's recipe baked in. The same
    /// text runs from cloud-init on the first boot and from a shell on every
    /// update, so there is one description of what a machine should contain.
    fn payload(&self, config: &VmConfig) -> String {
        format!(
            "#!/usr/bin/env bash\n\
             export HATAGO_OS={}\n\
             export HATAGO_HOSTNAME={}\n\
             export HATAGO_SSH_PUBLIC_KEY_B64={}\n\
             export HATAGO_MISE_TOML_B64={}\n\
             export HATAGO_SETUP_B64={}\n\
             export HATAGO_COMMAND_B64={}\n\
             export HATAGO_WEB_PORT={}\n\
             {}",
            os_family(config.os),
            shell_quote(&guest_hostname(&config.name)),
            shell_quote(&encode(&config.ssh_public_key)),
            shell_quote(&encode(&config.recipe.mise_toml())),
            shell_quote(&encode(&config.recipe.setup.join("\n"))),
            shell_quote(&encode(&config.command)),
            config.web_port,
            PROVISION
        )
    }

    async fn resolve_network(&self) -> Result<NetworkAttachment, String> {
        if cfg!(target_os = "macos") {
            return Ok(NetworkAttachment::SocketVmnet(MACOS_VMNET_SOCKET));
        }
        let raw = crate::compat::LIMA_NETWORK
            .value_str()
            .map_err(|error| error.to_string())?;
        match parse_linux_network_setting(raw.as_deref())? {
            LinuxNetworkSetting::UserMode => Ok(NetworkAttachment::UserMode),
            LinuxNetworkSetting::Named(name) => {
                let yaml =
                    lima_networks_config_path().and_then(|path| std::fs::read_to_string(path).ok());
                if let Some(bridge) = bridged_interface_from_config(yaml.as_deref(), &name)
                    && !is_linux_bridge(&bridge)
                {
                    return Err(format!(
                        "Lima bridged network '{name}' requires host bridge '{bridge}', which does not exist. Create the bridge on this Host, configure it in networks.yaml, or set HATAGO_LIMA_NETWORK=none to use user-mode networking."
                    ));
                }
                Ok(NetworkAttachment::LimaNetwork(name))
            }
            LinuxNetworkSetting::Auto => Ok(self.detect_linux_bridged_network().await),
        }
    }

    async fn detect_linux_bridged_network(&self) -> NetworkAttachment {
        let yaml = lima_networks_config_path().and_then(|path| std::fs::read_to_string(path).ok());
        let Some(bridge) = bridged_interface_from_config(yaml.as_deref(), "bridged") else {
            return NetworkAttachment::UserMode;
        };
        if !is_linux_bridge(&bridge) {
            tracing::info!(
                bridge = %bridge,
                "Linux bridge not found; using Lima user-mode networking"
            );
            return NetworkAttachment::UserMode;
        }
        let sudoers = match self.command(&["sudoers"], Duration::from_secs(5)).await {
            Ok(text) => text,
            Err(error) => {
                tracing::info!(
                    %error,
                    "Lima sudoers check unavailable; using Lima user-mode networking"
                );
                return NetworkAttachment::UserMode;
            }
        };
        let Some(command) = parse_bridged_start_command(&sudoers, "bridged") else {
            tracing::info!(
                "Lima bridged network helper not configured; using Lima user-mode networking"
            );
            return NetworkAttachment::UserMode;
        };
        if let Some(cmd_bridge) = bridge_arg_from_command(&command)
            && !is_linux_bridge(cmd_bridge)
        {
            tracing::info!(
                bridge = %cmd_bridge,
                "Linux bridge from Lima config not found; using Lima user-mode networking"
            );
            return NetworkAttachment::UserMode;
        }
        if !sudo_allows_command_without_password(&command).await {
            tracing::info!(
                bridge = %bridge,
                "Lima sudoers rule is not active; using Lima user-mode networking"
            );
            return NetworkAttachment::UserMode;
        }
        tracing::info!(bridge = %bridge, "Using Lima bridged network on Linux");
        NetworkAttachment::LimaNetwork("bridged".into())
    }

    /// The Lima instance template. Nothing from the Host is mounted into the
    /// machine, and containerd stays out: this is a workspace, not a runtime.
    fn template_for(
        &self,
        id: &str,
        config: &VmConfig,
        host_port: u16,
        vm_type: VmType,
        network: &NetworkAttachment,
    ) -> String {
        let images: String = images(config.os)
            .iter()
            .map(|(arch, location, digest)| {
                format!(
                    "  - location: \"{location}\"\n    arch: \"{arch}\"\n    digest: \"{digest}\"\n"
                )
            })
            .collect();
        let script: String = self
            .payload(config)
            .lines()
            .map(|line| format!("      {line}\n"))
            .collect();
        let mac = mac_address(id);
        let networks = match network {
            NetworkAttachment::SocketVmnet(socket) => format!(
                "networks:\n  - socket: {socket}\n    interface: lima0\n    macAddress: \"{mac}\"\n"
            ),
            NetworkAttachment::LimaNetwork(name) => format!(
                "networks:\n  - lima: \"{name}\"\n    interface: lima0\n    macAddress: \"{mac}\"\n"
            ),
            NetworkAttachment::UserMode => String::new(),
        };
        // A machine with no service has no port to publish, and Lima refuses
        // a forward to port zero.
        let forwards = if config.web_port > 0 {
            format!(
                "portForwards:\n  - guestPort: {}\n    hostPort: {host_port}\n    hostIP: 127.0.0.1\n",
                config.web_port
            )
        } else {
            String::new()
        };
        // Avoid 120s systemd-networkd-wait-online stall on Ubuntu 26.04 first boot (LP: #2136392).
        let params = if config.os == BaseOs::Ubuntu2604 {
            "param:\n  internal_netplanOptional: \"true\"\n"
        } else {
            ""
        };
        format!(
            "vmType: {vm_type}\n\
             images:\n{images}\
             cpus: {cpus}\n\
             memory: \"{memory}GiB\"\n\
             disk: \"{disk}GiB\"\n\
             mounts: []\n\
             {networks}\
             containerd:\n  system: false\n  user: false\n\
             ssh:\n  loadDotSSHPubKeys: false\n\
             {params}\
             {forwards}\
             provision:\n  - mode: system\n    script: |\n{script}",
            vm_type = vm_type.as_str(),
            cpus = config.cpus,
            memory = config.memory_gib,
            disk = config.disk_gib,
        )
    }

    /// Runs a Lima command attached to a PTY so Lima's own `pb/v3` progress
    /// bar activates (`isatty(stderr)`), streaming normal log lines and
    /// throttled progress updates to the console.
    async fn stream_pty(
        &self,
        args: &[&str],
        progress: &mpsc::UnboundedSender<RuntimeProgress>,
        timeout: Duration,
    ) -> Result<(), String> {
        let executable = self.executable.clone();
        let owned_args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
        let sender = progress.clone();
        let home = crate::paths::lima_home();
        let pty_system = portable_pty::native_pty_system();
        let pair = pty_system
            .openpty(portable_pty::PtySize {
                rows: 24,
                cols: 120,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| format!("Cannot allocate PTY for Lima: {error}"))?;
        let mut command = portable_pty::CommandBuilder::new(&executable);
        command.args(&owned_args);
        command.env("TERM", "xterm-256color");
        if let Some(home) = home {
            command.env("LIMA_HOME", home);
        }
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| format!("Cannot run Lima: {error}"))?;
        drop(pair.slave);
        let killer = child.clone_killer();
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| format!("Cannot read Lima output: {error}"))?;
        let master = pair.master;

        let handle = tokio::task::spawn_blocking(move || -> Result<(), String> {
            let mut reader = reader;
            let mut child = child;
            let mut buffer = [0u8; 4096];
            let mut pending = Vec::<u8>::new();
            let mut phase = String::from("Downloading image");
            let mut last_line = String::new();
            let mut last_progress_emit: Option<Instant> = None;
            let mut last_log_emit: Option<Instant> = None;
            let mut last_sent_progress: Option<OperationProgress> = None;

            let mut process_segment = |raw: &str| {
                let clean = strip_ansi(raw);
                let trimmed = clean.trim();
                if trimmed.is_empty() {
                    return;
                }
                if let Some(parsed) = parse_lima_progress(trimmed, &phase) {
                    let now = Instant::now();
                    let finished = parsed.percent == Some(100);
                    let emit_progress = finished
                        || last_progress_emit
                            .is_none_or(|prev| now.duration_since(prev) >= Duration::from_secs(1))
                        || last_sent_progress
                            .as_ref()
                            .is_none_or(|prev| prev.label != parsed.label);
                    if emit_progress && last_sent_progress.as_ref() != Some(&parsed) {
                        let emit_log = finished
                            || last_log_emit.is_none_or(|prev| {
                                now.duration_since(prev) >= Duration::from_secs(5)
                            })
                            || last_sent_progress
                                .as_ref()
                                .is_none_or(|prev| prev.label != parsed.label);
                        let output = if emit_log {
                            last_log_emit = Some(now);
                            match &parsed.detail {
                                Some(detail) => format!("{}: {detail}\n", parsed.label),
                                None => format!("{}\n", parsed.label),
                            }
                        } else {
                            String::new()
                        };
                        let _ = sender.send(RuntimeProgress {
                            output,
                            progress: Some(Some(parsed.clone())),
                            ..Default::default()
                        });
                        last_progress_emit = Some(now);
                        last_sent_progress = Some(parsed);
                    }
                    return;
                }
                last_line = trimmed.to_owned();
                let clear = update_create_phase(trimmed, &mut phase);
                if clear {
                    last_sent_progress = None;
                    last_progress_emit = None;
                    last_log_emit = None;
                }
                let _ = sender.send(RuntimeProgress {
                    output: format!("{trimmed}\n"),
                    progress: clear.then_some(None),
                    ..Default::default()
                });
            };

            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(n) => {
                        for &byte in &buffer[..n] {
                            if byte == b'\r' || byte == b'\n' {
                                if !pending.is_empty() {
                                    let text = String::from_utf8_lossy(&pending).into_owned();
                                    pending.clear();
                                    process_segment(&text);
                                }
                            } else {
                                pending.push(byte);
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            if !pending.is_empty() {
                let text = String::from_utf8_lossy(&pending).into_owned();
                process_segment(&text);
            }
            drop(master);
            let status = child.wait().map_err(|error| error.to_string())?;
            let _ = sender.send(RuntimeProgress {
                progress: Some(None),
                ..Default::default()
            });
            if !status.success() {
                return Err(extract_lima_error(&last_line));
            }
            Ok(())
        });

        match tokio::time::timeout(timeout, handle).await {
            Ok(Ok(result)) => result,
            Ok(Err(error)) => Err(format!("Lima operation failed: {error}")),
            Err(_) => {
                let mut killer = killer;
                let _ = killer.kill();
                Err("The machine operation timed out.".into())
            }
        }
    }

    /// Runs a Lima command, sending every line it prints to the Operator as
    /// it appears. A create spends minutes here and says so the whole time.
    async fn stream(
        &self,
        args: &[&str],
        progress: &mpsc::UnboundedSender<RuntimeProgress>,
        timeout: Duration,
    ) -> Result<(), String> {
        let mut child = limactl(&self.executable)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Cannot run Lima: {error}"))?;
        let mut out = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut err = BufReader::new(child.stderr.take().unwrap()).lines();
        let sender = progress.clone();
        let drain = tokio::spawn(async move {
            let mut last = String::new();
            while let Ok(Some(line)) = err.next_line().await {
                last = line.clone();
                let _ = sender.send(RuntimeProgress {
                    output: format!("{line}\n"),
                    ..Default::default()
                });
            }
            last
        });
        let wait = async {
            while let Some(line) = out.next_line().await.map_err(|e| e.to_string())? {
                let _ = progress.send(RuntimeProgress {
                    output: format!("{line}\n"),
                    ..Default::default()
                });
            }
            child.wait().await.map_err(|error| error.to_string())
        };
        let status = tokio::time::timeout(timeout, wait)
            .await
            .map_err(|_| "The machine operation timed out.".to_string())??;
        let last = drain.await.unwrap_or_default();
        if !status.success() {
            let detail = last
                .rsplit("msg=")
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches('"');
            return Err(if detail.is_empty() {
                "The machine operation failed.".into()
            } else {
                detail.to_string()
            });
        }
        Ok(())
    }

    /// Follows the guest's provisioning log while the first boot runs, so the
    /// steps reach the console as cloud-init prints them.
    ///
    /// `limactl shell` refuses until the instance is ready, and ready is
    /// exactly when provisioning ends, so it would only ever report the past.
    /// SSH answers as soon as the guest's sshd does, which is well before
    /// the boot scripts finish. The guest drops that session at least once
    /// while it provisions (cloud-init reloads sshd, the recipe restarts it),
    /// so the follower keeps reattaching until the boot ends and picks the
    /// log up from the line after the last one it received: the log only
    /// grows, so a count is an address into it.
    fn follow(
        &self,
        id: &str,
        progress: mpsc::UnboundedSender<RuntimeProgress>,
        followed: Arc<Mutex<Followed>>,
    ) -> FollowGuard {
        let executable = self.executable.clone();
        let Ok(name) = instance_name(id) else {
            return FollowGuard(None);
        };
        let machine = id.to_owned();
        FollowGuard(Some(tokio::spawn(async move {
            let mut received: usize = 0;
            loop {
                tokio::time::sleep(Duration::from_secs(3)).await;
                let Some((dir, port)) = ssh_target(&executable, &name).await else {
                    continue;
                };
                if port == 0 {
                    continue;
                }
                let config = format!("{dir}/ssh.config");
                if !std::path::Path::new(&config).exists() {
                    continue;
                }
                let Ok(mut child) = Command::new("ssh")
                    .args([
                        "-F",
                        &config,
                        "-o",
                        "StrictHostKeyChecking=no",
                        "-o",
                        "LogLevel=ERROR",
                        &format!("lima-{name}"),
                        &format!(
                            "sudo tail -n +{} -F /var/log/cloud-init-output.log",
                            received + 1
                        ),
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .kill_on_drop(true)
                    .spawn()
                else {
                    continue;
                };
                let mut errors = BufReader::new(child.stderr.take().unwrap());
                let complaint = tokio::spawn(async move {
                    let mut text = String::new();
                    let _ = errors.read_to_string(&mut text).await;
                    text
                });
                let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
                let before = received;
                while let Ok(Some(line)) = lines.next_line().await {
                    received += 1;
                    // Only a step counts as having followed the provisioning.
                    // cloud-init writes its own chatter early and the script's
                    // own output late, so reading lines proves nothing.
                    if let Some(marker) = relay(&line, &progress)
                        && let Ok(mut followed) = followed.lock()
                    {
                        followed.note(marker);
                    }
                }
                let complaint = complaint.await.unwrap_or_default();
                let complaint = complaint.trim();
                // A session that delivered nothing is the guest not answering
                // yet; one that delivered and ended is the guest dropping it.
                if received > before {
                    tracing::info!(
                        machine,
                        lines = received,
                        delivered = received - before,
                        complaint,
                        "the guest dropped its log stream, following again"
                    );
                } else {
                    tracing::debug!(machine, complaint, "the guest's log is not answering yet");
                }
            }
        })))
    }

    async fn read_versions(&self, id: &str) -> Option<Value> {
        let text = self
            .guest(
                id,
                &format!("cat {CONFIG_DIR}/versions.json 2>/dev/null || true"),
                Duration::from_secs(30),
            )
            .await
            .ok()?;
        let parsed: Value = serde_json::from_str(text.trim()).ok()?;
        self.versions
            .lock()
            .ok()?
            .insert(id.to_owned(), parsed.clone());
        Some(parsed)
    }

    fn cached_versions(&self, id: &str) -> Option<Value> {
        self.versions.lock().ok()?.get(id).cloned()
    }

    async fn lan_address(&self, id: &str) -> Option<String> {
        let text = self
            .guest(id, "ip -j -4 addr show dev lima0", Duration::from_secs(2))
            .await
            .ok()?;
        let interfaces: Value = serde_json::from_str(&text).ok()?;
        interfaces
            .as_array()?
            .iter()
            .filter(|interface| interface["ifname"] == "lima0")
            .filter_map(|interface| interface["addr_info"].as_array())
            .flatten()
            .filter(|address| address["family"] == "inet" && address["scope"] == "global")
            .filter_map(|address| address["local"].as_str()?.parse::<Ipv4Addr>().ok())
            .find(|address| {
                !address.is_unspecified()
                    && !address.is_loopback()
                    && !address.is_link_local()
                    && !address.is_multicast()
                    && !address.is_broadcast()
            })
            .map(|address| address.to_string())
    }

    /// What the console shows about a machine Lima already knows.
    fn describe(&self, id: &str, instance: &Value) -> RunnerObservation {
        let state = match instance["status"].as_str() {
            Some("Running") => VmState::Running,
            Some("Stopped") => VmState::Stopped,
            _ => VmState::Unknown,
        };
        let host_port = instance["config"]["portForwards"]
            .as_array()
            .and_then(|forwards| forwards.first())
            .and_then(|forward| forward["hostPort"].as_u64())
            .map(|port| port as u16);
        let arch = instance["arch"].as_str().unwrap_or(std::env::consts::ARCH);
        let image = instance["config"]["images"]
            .as_array()
            .and_then(|images| {
                images
                    .iter()
                    .find(|image| image["arch"].as_str() == Some(arch))
                    .or_else(|| images.first())
            })
            .and_then(|image| image["digest"].as_str())
            .map(str::to_owned);
        RunnerObservation {
            state,
            service_ready: false,
            step: None,
            log: String::new(),
            ssh_command: instance["sshLocalPort"]
                .as_u64()
                .filter(|port| *port > 0)
                .map(|port| format!("ssh -p {port} dev@127.0.0.1")),
            tunnel_command: None,
            web_url: host_port.map(|port| format!("http://127.0.0.1:{port}")),
            base_image: image,
            installed_versions: self.cached_versions(id),
            mac_address: instance["config"]["networks"]
                .as_array()
                .and_then(|networks| {
                    networks
                        .iter()
                        .find(|network| network["interface"] == "lima0")
                })
                .and_then(|network| network["macAddress"].as_str())
                .map(str::to_owned),
            lan_address: None,
        }
    }
}

/// Where an instance keeps its files and which port its SSH answers on, or
/// `None` while Lima has not got that far.
async fn ssh_target(executable: &str, name: &str) -> Option<(String, u64)> {
    let output = limactl(executable)
        .args(["list", "--json"])
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|instance| instance["name"].as_str() == Some(name))
        .map(|instance| {
            (
                instance["dir"].as_str().unwrap_or_default().to_owned(),
                instance["sshLocalPort"].as_u64().unwrap_or(0),
            )
        })
}

/// A line the recipe prints to mark its progress: `SF_STEP <step>` as it
/// reaches each step, `SF_STEP failed:<step>` when one fails.
enum Marker {
    Step(String),
    Failed(String),
}

/// What following the guest's account taught the Host.
#[derive(Default)]
struct Followed {
    /// Whether any step was seen, which is the proof the provisioning was
    /// followed rather than missed.
    caught: bool,
    /// Whether the recipe's last word was seen: `ready`, or the failed step.
    /// The end of the boot cuts the follower off wherever it happens to be,
    /// so a run caught but not seen to its end is read back instead.
    ended: bool,
    /// The step the recipe reported failing on, if it did.
    failed: Option<String>,
}

impl Followed {
    fn note(&mut self, marker: Marker) {
        self.caught = true;
        match marker {
            Marker::Step(step) => self.ended = step == "ready",
            Marker::Failed(step) => {
                self.ended = true;
                self.failed = Some(step);
            }
        }
    }
}

/// Forwards one line of the guest's account and returns what it marks, if
/// anything. The step reaches the record either way: a failed step is still
/// the step the machine is on.
fn relay(line: &str, progress: &mpsc::UnboundedSender<RuntimeProgress>) -> Option<Marker> {
    let payload = line.strip_prefix("SF_STEP ").filter(|payload| {
        payload.len() < 80
            && payload
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b"-:".contains(&b))
    });
    // The recipe reports a failure as `failed:<step>`; the machine is on that
    // step either way, so the step alone is what the record keeps.
    let marker = payload.map(|payload| match payload.strip_prefix("failed:") {
        Some(step) => (true, step),
        None => (false, payload),
    });
    let _ = progress.send(RuntimeProgress {
        step: marker.map(|(_, step)| step.to_owned()),
        log: payload
            .map(|payload| format!("{payload}\n"))
            .unwrap_or_default(),
        output: format!("{line}\n"),
        ..Default::default()
    });
    marker.map(|(failed, step)| {
        if failed {
            Marker::Failed(step.to_owned())
        } else {
            Marker::Step(step.to_owned())
        }
    })
}

/// The error a failed recipe run reports, at the step the guest named when
/// it named one.
fn provisioning_failed(step: Option<&str>) -> String {
    match step {
        Some(step) => {
            format!("Provisioning failed at {step}. The output above is the machine's own account.")
        }
        None => "Provisioning failed. The output above is the machine's own account.".into(),
    }
}

/// Stops following the guest's log when the operation that started it ends.
struct FollowGuard(Option<tokio::task::JoinHandle<()>>);
impl Drop for FollowGuard {
    fn drop(&mut self) {
        if let Some(handle) = self.0.take() {
            handle.abort();
        }
    }
}

/// Whether the machine's web service answers on the port Lima forwards. Lima
/// only publishes the port while something inside is listening, so a refused
/// connection is the service being down rather than a guess about it.
async fn answering(url: Option<&String>) -> bool {
    let Some(port) = url.and_then(|url| url.rsplit(':').next()) else {
        return false;
    };
    let Ok(port) = port.parse::<u16>() else {
        return false;
    };
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    matches!(
        tokio::time::timeout(Duration::from_secs(2), TcpStream::connect(address)).await,
        Ok(Ok(_))
    )
}

#[async_trait]
impl VmRuntime for LimaRuntime {
    async fn inspect(&self, id: &str) -> Result<RunnerObservation, String> {
        let Some(instance) = self.instance(id).await? else {
            return Ok(RunnerObservation {
                state: VmState::Missing,
                ..Default::default()
            });
        };
        let mut observation = self.describe(id, &instance);
        if observation.state == VmState::Running {
            let lan_future = async {
                if has_lan_interface(&instance) {
                    self.lan_address(id).await
                } else {
                    None
                }
            };
            let (service_ready, lan_address) =
                tokio::join!(answering(observation.web_url.as_ref()), lan_future);
            observation.service_ready = service_ready;
            observation.lan_address = lan_address;
            if observation.installed_versions.is_none() {
                // Optional metadata must not consume the API's five-second
                // inspect budget after the current lease has already arrived.
                observation.installed_versions =
                    tokio::time::timeout(Duration::from_millis(500), self.read_versions(id))
                        .await
                        .ok()
                        .flatten();
            }
        }
        Ok(observation)
    }

    async fn execute(
        &self,
        id: &str,
        action: &str,
        config: &VmConfig,
    ) -> Result<RunnerObservation, String> {
        let (progress, _) = mpsc::unbounded_channel();
        self.execute_with_progress(id, action, config, progress)
            .await
    }

    async fn execute_with_progress(
        &self,
        id: &str,
        action: &str,
        config: &VmConfig,
        progress: mpsc::UnboundedSender<RuntimeProgress>,
    ) -> Result<RunnerObservation, String> {
        let name = instance_name(id)?;
        let stage = |step: &str| {
            tracing::info!(machine = id, action, step, "virtual machine stage");
            let _ = progress.send(RuntimeProgress {
                step: Some(step.into()),
                log: format!("{step}\n"),
                output: format!("{step}\n"),
                ..Default::default()
            });
        };
        let mut instance = self.instance(id).await?;

        if action == "delete" {
            if instance.is_some() {
                stage("deleting");
                self.command(&["delete", "--force", &name], Duration::from_secs(300))
                    .await?;
            }
            let _ = self.versions.lock().map(|mut cache| cache.remove(id));
            return Ok(RunnerObservation {
                state: VmState::Missing,
                ..Default::default()
            });
        }

        if action == "create" && instance.is_none() {
            stage("creating");
            let network = self.resolve_network().await?;
            let template =
                self.template_for(id, config, free_port()?, VmType::for_host(), &network);
            let path = std::env::temp_dir().join(format!("{name}.yaml"));
            tokio::fs::write(&path, template)
                .await
                .map_err(|error| format!("Could not write the machine's template: {error}"))?;
            let written = path.to_string_lossy().into_owned();
            let created = self
                .stream_pty(
                    &["create", "--name", &name, "--tty=false", &written],
                    &progress,
                    Duration::from_secs(900),
                )
                .await;
            let _ = tokio::fs::remove_file(&path).await;
            created?;
            instance = self.instance(id).await?;
        }

        let known = instance.ok_or("The machine is missing. Retry creation first.")?;
        let running = known["status"].as_str() == Some("Running");

        match action {
            // The first boot provisions itself: cloud-init runs the recipe
            // before Lima reports the machine ready.
            "create" => {
                if !running {
                    stage("booting");
                    let followed = Arc::new(Mutex::new(Followed::default()));
                    let follow = self.follow(id, progress.clone(), followed.clone());
                    let started = self
                        .stream(&["start", &name], &progress, Duration::from_secs(2400))
                        .await;
                    drop(follow);
                    started?;
                    // Provisioning can finish before SSH is up to be followed,
                    // which a machine with nothing to install usually does.
                    // Read the guest's own account so the record is complete
                    // either way.
                    let followed = followed
                        .lock()
                        .map(|mut followed| std::mem::take(&mut *followed))
                        .unwrap_or_default();
                    let failed = if followed.caught && followed.ended {
                        followed.failed
                    } else {
                        self.replay_provisioning(id, &progress).await
                    };
                    // Lima only warns when the script fails and reports the
                    // machine ready anyway. The guest's account decides.
                    if let Some(step) = failed {
                        return Err(provisioning_failed(Some(&step)));
                    }
                } else {
                    // A machine that is already up is a retry after a failed
                    // provisioning. cloud-init only fires once, so the recipe
                    // runs again over a shell, the way an update does.
                    stage("provisioning");
                    self.run_provisioning(id, config, &progress).await?;
                }
            }
            "start" => {
                if !running {
                    stage("starting");
                    self.stream(&["start", &name], &progress, Duration::from_secs(900))
                        .await?;
                }
            }
            "stop" => {
                if running {
                    stage("stopping");
                    self.command(&["stop", &name], Duration::from_secs(300))
                        .await?;
                }
            }
            "restart" => {
                stage("restarting");
                if running {
                    self.command(&["stop", &name], Duration::from_secs(300))
                        .await?;
                }
                self.stream(&["start", &name], &progress, Duration::from_secs(900))
                    .await?;
            }
            // An update runs the same script the first boot ran, from a shell.
            // cloud-init only fires once, and the script is written to be run
            // again without undoing what is already there.
            "bootstrap" | "update" => {
                if !running {
                    stage("starting");
                    self.stream(&["start", &name], &progress, Duration::from_secs(900))
                        .await?;
                }
                stage("provisioning");
                self.run_provisioning(id, config, &progress).await?;
            }
            other => return Err(format!("Unknown machine action: {other}")),
        }

        // The guest announces its own `ready` when provisioning ends; saying
        // it again here would print the phase twice.
        tracing::info!(machine = id, action, "virtual machine operation finished");
        let instance = self
            .instance(id)
            .await?
            .ok_or("The machine disappeared during the operation.")?;
        let mut observation = self.describe(id, &instance);
        if observation.state == VmState::Running {
            observation.service_ready = answering(observation.web_url.as_ref()).await;
            if has_lan_interface(&instance) {
                observation.lan_address = self.lan_address(id).await;
            }
            observation.installed_versions = self.read_versions(id).await;
        }
        observation.step = Some("ready".into());
        Ok(observation)
    }

    async fn logs(&self, id: &str, source: LogSource) -> Result<String, String> {
        // Both are capped: a boot is a thousand lines and a provisioning run
        // is tens of thousands, and neither is read past its end.
        let script = match source {
            LogSource::Boot => "journalctl -b --no-pager -o short-monotonic | tail -n 2000",
            LogSource::Provisioning => "tail -n 2000 /var/log/cloud-init-output.log",
        };
        self.guest(id, script, Duration::from_secs(60)).await
    }

    async fn sample(&self, id: &str) -> Result<MachineUsage, String> {
        let text = self
            .guest(id, USAGE_SCRIPT, Duration::from_secs(20))
            .await?;
        let previous = self
            .cpu
            .lock()
            .ok()
            .and_then(|cache| cache.get(id).copied());
        let (usage, reading) =
            parse_usage(&text, previous).ok_or("The machine did not report its resource use.")?;
        if let Ok(mut cache) = self.cpu.lock() {
            cache.insert(id.to_owned(), reading);
        }
        Ok(usage)
    }

    async fn open_terminal(
        &self,
        id: &str,
        size: crate::terminal::Size,
    ) -> Result<crate::terminal::Session, String> {
        let name = instance_name(id)?;
        let executable = self.executable.clone();
        // Lima ends the command when its client goes away, so nothing has to
        // be reaped afterwards. `su -l dev` loads the profile that puts mise
        // on PATH.
        tokio::task::spawn_blocking(move || {
            let mut command = portable_pty::CommandBuilder::new(&executable);
            command.args(["shell", &name, "--", "sudo", "-i", "-u", "dev"]);
            command.env("TERM", "xterm-256color");
            if let Some(home) = crate::paths::lima_home() {
                command.env("LIMA_HOME", home);
            }
            crate::terminal::spawn_on_pty(command, size, None)
        })
        .await
        .map_err(|error| format!("Could not open a terminal: {error}"))?
        .map_err(|error| format!("Could not open a terminal: {error}"))
    }
}

impl LimaRuntime {
    /// Reports the provisioning the Host was not there to watch. The guest
    /// keeps its own log, so a run nobody followed is recorded rather than
    /// lost: the steps in the order they happened, then the output. Returns
    /// the step the run failed on, if it did.
    async fn replay_provisioning(
        &self,
        id: &str,
        progress: &mpsc::UnboundedSender<RuntimeProgress>,
    ) -> Option<String> {
        let text = match self
            .guest(
                id,
                "tail -n 4000 /var/log/cloud-init-output.log",
                Duration::from_secs(60),
            )
            .await
        {
            Ok(text) => text,
            Err(error) => {
                tracing::warn!(machine = id, %error, "could not replay provisioning");
                return None;
            }
        };
        tracing::info!(
            machine = id,
            lines = text.lines().count(),
            "replaying provisioning"
        );
        let mut failed = None;
        for line in text.lines() {
            if let Some(Marker::Failed(step)) = relay(line, progress) {
                failed = Some(step);
            }
        }
        failed
    }

    /// Pipes the provisioning script into the machine and forwards each line,
    /// so an update reports its steps the way a first boot does.
    async fn run_provisioning(
        &self,
        id: &str,
        config: &VmConfig,
        progress: &mpsc::UnboundedSender<RuntimeProgress>,
    ) -> Result<(), String> {
        let name = instance_name(id)?;
        let mut child = limactl(&self.executable)
            .args(["shell", &name, "--", "sudo", "bash", "-s"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Cannot open a shell on the machine: {error}"))?;
        let mut input = child.stdin.take().unwrap();
        let payload = self.payload(config);
        let write = tokio::spawn(async move {
            let _ = input.write_all(payload.as_bytes()).await;
            drop(input);
        });
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut errors = BufReader::new(child.stderr.take().unwrap()).lines();
        let sender = progress.clone();
        let drain = tokio::spawn(async move {
            while let Ok(Some(line)) = errors.next_line().await {
                let _ = sender.send(RuntimeProgress {
                    output: format!("stderr: {line}\n"),
                    ..Default::default()
                });
            }
        });
        let mut failed = None;
        let wait = async {
            while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
                if let Some(Marker::Failed(step)) = relay(&line, progress) {
                    failed = Some(step);
                }
            }
            child.wait().await.map_err(|error| error.to_string())
        };
        let status = tokio::time::timeout(Duration::from_secs(2400), wait)
            .await
            .map_err(|_| {
                "Provisioning timed out. Retry once the machine has settled.".to_string()
            })??;
        let _ = write.await;
        let _ = drain.await;
        if !status.success() {
            return Err(provisioning_failed(failed.as_deref()));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
