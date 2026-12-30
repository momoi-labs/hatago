use super::*;
use crate::custom_images::{Dependency, Recipe};

fn config() -> VmConfig {
    VmConfig {
        name: "workbench".into(),
        cpus: 4,
        memory_gib: 8,
        disk_gib: 40,
        os: Default::default(),
        ssh_public_key: "ssh-ed25519 AAAA test".into(),
        recipe: Recipe {
            name: "T3 Code".into(),
            template_id: Some("t3-code".into()),
            dependencies: vec![Dependency {
                tool: "node".into(),
                version: "24".into(),
                allow_builds: vec![],
                options: Default::default(),
            }],
            setup: vec![],
            build_checks: vec![],
            dockerfile: None,
        },
        command: "t3 serve".into(),
        web_port: 3000,
    }
}

/// The runner only ever names instances under its own prefix, so an
/// identifier that tries to walk out names nothing at all.
#[test]
fn an_identifier_cannot_escape_the_owned_prefix() {
    assert_eq!(instance_name("env-abc123").unwrap(), "sf-dev-env-abc123");
    assert!(instance_name("../../etc").is_err());
    assert!(instance_name("Env-Upper").is_err());
    assert!(instance_name("").is_err());
    assert!(instance_name(&"a".repeat(49)).is_err());
}

/// The recipe reaches the machine inside a quoted shell assignment, so a
/// quote in an Operator's own text cannot start running commands.
#[test]
fn recipe_text_cannot_break_out_of_its_quotes() {
    let mut hostile = config();
    hostile.command = "t3 serve'; rm -rf /; echo '".into();
    let payload = LimaRuntime::default().payload(&hostile);

    assert!(!payload.contains("rm -rf /"));
    assert!(payload.contains("export HATAGO_COMMAND_B64='"));
}

/// The guest answers to the machine's own name rather than Lima's
/// `lima-<instance>`, and a name no hostname can be made from sets none.
#[test]
fn the_machine_is_named_after_its_name() {
    let mut named = config();
    named.name = "Net-Test".into();
    let payload = LimaRuntime::default().payload(&named);
    assert!(payload.contains("export HATAGO_HOSTNAME='net-test'"));

    assert_eq!(guest_hostname("net-test.home.lan"), "net-test");
    assert_eq!(guest_hostname("my machine"), "");
    assert_eq!(guest_hostname("-edge"), "");
}

/// The template is the whole contract with Lima: the Operator's sizes, a
/// forwarded port for the web service, and nothing of the Host mounted in.
#[test]
fn macos_template_uses_vz_and_socket_vmnet() {
    let template = LimaRuntime::default().template_for(
        "env-workbench",
        &config(),
        45123,
        VmType::Vz,
        &NetworkAttachment::SocketVmnet(MACOS_VMNET_SOCKET),
    );

    assert!(template.contains("vmType: vz"));
    assert!(template.contains("cpus: 4"));
    assert!(template.contains("memory: \"8GiB\""));
    assert!(template.contains("disk: \"40GiB\""));
    assert!(template.contains("mounts: []"));
    assert!(template.contains("- guestPort: 3000"));
    assert!(template.contains("hostPort: 45123"));
    let yaml: Value = serde_yaml::from_str(&template).unwrap();
    assert_eq!(yaml["vmType"], "vz");
    assert_eq!(yaml["networks"][0]["socket"], MACOS_VMNET_SOCKET);
    assert_eq!(yaml["networks"][0]["interface"], "lima0");
    let mac = yaml["networks"][0]["macAddress"].as_str().unwrap();
    assert_eq!(mac.len(), 17);
    assert_eq!(u8::from_str_radix(&mac[..2], 16).unwrap() & 3, 2);
    assert_eq!(yaml["portForwards"][0]["hostIP"], "127.0.0.1");
    assert!(template.contains("provision:"));
    assert!(template.contains("SF_STEP"));
}

#[test]
fn linux_bridged_template_uses_qemu_and_lima_network() {
    let template = LimaRuntime::default().template_for(
        "env-workbench",
        &config(),
        45123,
        VmType::Qemu,
        &NetworkAttachment::LimaNetwork("bridged".into()),
    );
    let yaml: Value = serde_yaml::from_str(&template).unwrap();

    assert_eq!(yaml["vmType"], "qemu");
    assert_eq!(yaml["networks"][0]["lima"], "bridged");
    assert!(yaml["networks"][0].get("socket").is_none());
    assert_eq!(yaml["networks"][0]["interface"], "lima0");
    let mac = yaml["networks"][0]["macAddress"].as_str().unwrap();
    assert_eq!(mac.len(), 17);
    assert_eq!(u8::from_str_radix(&mac[..2], 16).unwrap() & 3, 2);
    assert_eq!(yaml["portForwards"][0]["hostIP"], "127.0.0.1");
}

#[test]
fn linux_user_mode_template_uses_qemu_without_extra_networks() {
    let template = LimaRuntime::default().template_for(
        "env-workbench",
        &config(),
        45123,
        VmType::Qemu,
        &NetworkAttachment::UserMode,
    );
    let yaml: Value = serde_yaml::from_str(&template).unwrap();

    assert_eq!(yaml["vmType"], "qemu");
    assert!(yaml.get("networks").is_none());
    assert!(!template.contains("self-host-vmnet.sock"));
    assert_eq!(yaml["portForwards"][0]["guestPort"], 3000);
    assert_eq!(yaml["portForwards"][0]["hostPort"], 45123);
}

#[test]
fn host_vm_type_matches_target_os() {
    if cfg!(target_os = "macos") {
        assert_eq!(VmType::for_host(), VmType::Vz);
    } else {
        assert_eq!(VmType::for_host(), VmType::Qemu);
    }
}

#[test]
fn linux_network_setting_parses_auto_user_mode_and_named_networks() {
    assert_eq!(
        parse_linux_network_setting(None).unwrap(),
        LinuxNetworkSetting::Auto
    );
    assert_eq!(
        parse_linux_network_setting(Some("")).unwrap(),
        LinuxNetworkSetting::Auto
    );
    assert_eq!(
        parse_linux_network_setting(Some("auto")).unwrap(),
        LinuxNetworkSetting::Auto
    );
    assert_eq!(
        parse_linux_network_setting(Some("NONE")).unwrap(),
        LinuxNetworkSetting::UserMode
    );
    assert_eq!(
        parse_linux_network_setting(Some("user")).unwrap(),
        LinuxNetworkSetting::UserMode
    );
    assert_eq!(
        parse_linux_network_setting(Some("bridged")).unwrap(),
        LinuxNetworkSetting::Named("bridged".into())
    );
    assert_eq!(
        parse_linux_network_setting(Some("lan-br0")).unwrap(),
        LinuxNetworkSetting::Named("lan-br0".into())
    );
    assert!(parse_linux_network_setting(Some("-bad")).is_err());
    assert!(parse_linux_network_setting(Some("bad name")).is_err());
    assert!(parse_linux_network_setting(Some("bad\nnetwork")).is_err());
}

#[test]
fn bridged_interface_reads_networks_yaml_or_defaults_to_br0() {
    assert_eq!(
        bridged_interface_from_config(None, "bridged").as_deref(),
        Some("br0")
    );
    assert_eq!(bridged_interface_from_config(None, "shared"), None);

    let yaml = r#"
networks:
  bridged:
    mode: bridged
    interface: lanbr0
  shared:
    mode: shared
    gateway: 192.168.105.1
"#;
    assert_eq!(
        bridged_interface_from_config(Some(yaml), "bridged").as_deref(),
        Some("lanbr0")
    );
    assert_eq!(bridged_interface_from_config(Some(yaml), "shared"), None);
    assert_eq!(bridged_interface_from_config(Some(yaml), "missing"), None);
}

#[test]
fn parses_lima_privileged_net_bridged_start_command_from_sudoers() {
    let sudoers = r#"
# Manage "bridged" network daemons

%wheel ALL=(root:root) NOPASSWD:NOSETENV: \
  sha256:0123456789abcdef /usr/libexec/lima/privileged/lima-privileged-net start --pidfile=/run/lima/bridged_lima-privileged-net.pid --mode=bridged --bridge=lanbr0, \
  sha256:0123456789abcdef /usr/libexec/lima/privileged/lima-privileged-net tap --bridge=lanbr0 --network=bridged -- *, \
  sha256:0123456789abcdef /usr/libexec/lima/privileged/lima-privileged-net stop --pidfile=/run/lima/bridged_lima-privileged-net.pid

# Manage "shared" network daemons

%wheel ALL=(root:root) NOPASSWD:NOSETENV: \
  /usr/libexec/lima/privileged/lima-privileged-net start --pidfile=/run/lima/shared_lima-privileged-net.pid --mode=shared --bridge=lima-shared
"#;
    let cmd = parse_bridged_start_command(sudoers, "bridged").unwrap();
    assert_eq!(
        cmd,
        vec![
            "/usr/libexec/lima/privileged/lima-privileged-net",
            "start",
            "--pidfile=/run/lima/bridged_lima-privileged-net.pid",
            "--mode=bridged",
            "--bridge=lanbr0",
        ]
    );
    assert_eq!(bridge_arg_from_command(&cmd), Some("lanbr0"));
    assert!(parse_bridged_start_command(sudoers, "shared").is_none());
}

#[test]
fn describe_picks_the_image_digest_matching_the_instance_arch() {
    let instance = serde_json::json!({
        "name": "sf-dev-env-workbench",
        "status": "Running",
        "arch": "x86_64",
        "sshLocalPort": 60022,
        "config": {
            "images": [
                {"arch": "aarch64", "digest": "sha256:arm"},
                {"arch": "x86_64", "digest": "sha256:amd"}
            ],
            "portForwards": [],
            "networks": []
        }
    });
    let observation = LimaRuntime::default().describe("env-workbench", &instance);
    assert_eq!(observation.base_image.as_deref(), Some("sha256:amd"));
    assert!(observation.mac_address.is_none());
}

/// The choice of OS reaches both halves: the image Lima boots and the
/// script that provisions it.
#[test]
fn base_os_selects_matching_images_and_provisioning_family() {
    let mut oracle = config();
    oracle.os = BaseOs::OracleLinux10;
    let yaml: Value = serde_yaml::from_str(&LimaRuntime::default().template_for(
        "env-workbench",
        &oracle,
        45123,
        VmType::for_host(),
        &NetworkAttachment::UserMode,
    ))
    .unwrap();
    for image in yaml["images"].as_array().unwrap() {
        assert!(image["location"].as_str().unwrap().contains("/OL10/"));
    }
    assert!(yaml.get("param").is_none());
    let payload = LimaRuntime::default().payload(&oracle);
    assert!(payload.contains("export HATAGO_OS=oracle-linux\n"));

    let mut ubuntu2604 = config();
    ubuntu2604.os = BaseOs::Ubuntu2604;
    let yaml2604: Value = serde_yaml::from_str(&LimaRuntime::default().template_for(
        "env-workbench",
        &ubuntu2604,
        45123,
        VmType::for_host(),
        &NetworkAttachment::UserMode,
    ))
    .unwrap();
    for image in yaml2604["images"].as_array().unwrap() {
        assert!(
            image["location"]
                .as_str()
                .unwrap()
                .contains("ubuntu-26.04-server-cloudimg-")
        );
    }
    assert_eq!(yaml2604["param"]["internal_netplanOptional"], "true");
    assert!(
        LimaRuntime::default()
            .payload(&ubuntu2604)
            .contains("export HATAGO_OS=ubuntu\n")
    );

    let mut arch = config();
    arch.os = BaseOs::ArchLinux;
    let yaml_arch: Value = serde_yaml::from_str(&LimaRuntime::default().template_for(
        "env-workbench",
        &arch,
        45123,
        VmType::for_host(),
        &NetworkAttachment::UserMode,
    ))
    .unwrap();
    for image in yaml_arch["images"].as_array().unwrap() {
        assert!(image["location"].as_str().unwrap().contains("Arch-Linux-"));
    }
    assert!(yaml_arch.get("param").is_none());
    assert!(
        LimaRuntime::default()
            .payload(&arch)
            .contains("export HATAGO_OS=arch\n")
    );

    let ubuntu = LimaRuntime::default().payload(&config());
    assert!(ubuntu.contains("export HATAGO_OS=ubuntu\n"));
}

/// A machine is allowed to run nothing. Lima refuses a forward to port
/// zero, so there must be no forward at all rather than an empty one.
#[test]
fn a_machine_without_a_service_publishes_no_port() {
    let mut bare = config();
    bare.command = String::new();
    bare.web_port = 0;
    let template = LimaRuntime::default().template_for(
        "env-workbench",
        &bare,
        45123,
        VmType::for_host(),
        &NetworkAttachment::UserMode,
    );

    assert!(!template.contains("portForwards"));
    assert!(!template.contains("guestPort"));
    // It is still a machine: sized, provisioned and bootable.
    assert!(template.contains("cpus: 4"));
    assert!(template.contains("provision:"));
}

#[test]
fn recreating_the_same_machine_keeps_its_mac() {
    let runtime = LimaRuntime::default();
    let network = |id: &str, config: &VmConfig, port| {
        let yaml: Value = serde_yaml::from_str(&runtime.template_for(
            id,
            config,
            port,
            VmType::Qemu,
            &NetworkAttachment::LimaNetwork("bridged".into()),
        ))
        .unwrap();
        yaml["networks"][0]["macAddress"].clone()
    };
    let first = network("env-workbench", &config(), 45123);
    let mut changed = config();
    changed.name = "renamed".into();
    assert_eq!(first, network("env-workbench", &changed, 45124));
    assert_ne!(first, network("env-other", &config(), 45123));
}

#[cfg(unix)]
#[tokio::test]
async fn inspect_reads_the_lan_lease_without_changing_loopback_access() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!(
        "lima-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    let executable = dir.join("limactl");
    std::fs::write(
        &executable,
        r#"#!/bin/bash
cd "$(dirname "$0")"
if [ "$1" = list ]; then
  cat instance.json
else
  script=$(cat)
  case "$script" in
*'ip -j -4 addr show dev lima0'*) cat lease.json ;;
*versions.json*) sleep 6; echo '{}' ;;
*) exit 1 ;;
  esac
fi
"#,
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let mut instance = serde_json::json!({
        "name": "sf-dev-env-workbench", "status": "Running", "sshLocalPort": 60022,
        "config": {"portForwards": [{"hostPort": port}], "networks": [{
            "interface": "lima0", "macAddress": "02:11:22:33:44:55"
        }]}
    });
    std::fs::write(dir.join("instance.json"), instance.to_string()).unwrap();
    let runtime = LimaRuntime {
        executable: executable.to_string_lossy().into_owned(),
        ..Default::default()
    };
    for address in [Some("192.168.1.41"), Some("192.168.1.42"), None] {
        let entries = address
            .map(|ip| serde_json::json!([{"family":"inet", "local":ip, "scope":"global"}]))
            .unwrap_or(serde_json::json!([]));
        let lease = serde_json::json!([
            {"ifname":"eth0", "addr_info":[{"family":"inet", "local":"192.168.5.15", "scope":"global"}]},
            {"ifname":"lima0", "addr_info":entries}
        ]);
        std::fs::write(dir.join("lease.json"), lease.to_string()).unwrap();
        let observation =
            tokio::time::timeout(Duration::from_secs(5), runtime.inspect("env-workbench"))
                .await
                .expect("lease inspection must not wait for versions")
                .unwrap();
        assert_eq!(observation.lan_address.as_deref(), address);
        assert_eq!(
            observation.mac_address.as_deref(),
            Some("02:11:22:33:44:55")
        );
        assert!(observation.service_ready);
        assert_eq!(
            observation.ssh_command.as_deref(),
            Some("ssh -p 60022 dev@127.0.0.1")
        );
        assert_eq!(
            observation.web_url,
            Some(format!("http://127.0.0.1:{port}"))
        );
    }
    instance["status"] = "Stopped".into();
    std::fs::write(dir.join("instance.json"), instance.to_string()).unwrap();
    let stopped = runtime.inspect("env-workbench").await.unwrap();
    assert!(stopped.lan_address.is_none());
    assert!(!stopped.service_ready);
    std::fs::remove_dir_all(dir).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn inspect_skips_lima0_query_for_user_mode_instances() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!(
        "lima-usermode-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    let executable = dir.join("limactl");
    std::fs::write(
        &executable,
        r#"#!/bin/bash
cd "$(dirname "$0")"
if [ "$1" = list ]; then
  cat instance.json
else
  script=$(cat)
  case "$script" in
*'ip -j -4 addr show dev lima0'*) touch queried-lima0; exit 1 ;;
*versions.json*) echo '{}' ;;
*) exit 1 ;;
  esac
fi
"#,
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let instance = serde_json::json!({
        "name": "sf-dev-env-usermode", "status": "Running", "sshLocalPort": 60022,
        "config": {"portForwards": [], "networks": []}
    });
    std::fs::write(dir.join("instance.json"), instance.to_string()).unwrap();
    let runtime = LimaRuntime {
        executable: executable.to_string_lossy().into_owned(),
        ..Default::default()
    };
    let observation = runtime.inspect("env-usermode").await.unwrap();
    assert_eq!(observation.state, VmState::Running);
    assert!(observation.lan_address.is_none());
    assert!(observation.mac_address.is_none());
    assert!(!dir.join("queried-lima0").exists());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn parses_lima_progress_bar_with_ansi_escapes() {
    let raw =
        "\x1b[2K133.00 MiB / 590.50 MiB [\x1b[32m=====>------------\x1b[0m] 22.52% 380.00 KiB/s";
    let clean = strip_ansi(raw);
    let parsed = parse_lima_progress(&clean, "Downloading image").unwrap();
    assert_eq!(parsed.label, "Downloading image");
    assert_eq!(parsed.percent, Some(23));
    assert_eq!(
        parsed.detail.as_deref(),
        Some("23% · 133.00 MiB / 590.50 MiB · 380.00 KiB/s")
    );

    let indeterminate = parse_lima_progress(
        "45.20 MiB / ? [---->--------] 12.50 MiB/s",
        "Decompressing image",
    )
    .unwrap();
    assert_eq!(indeterminate.label, "Decompressing image");
    assert_eq!(indeterminate.percent, None);
    assert_eq!(
        indeterminate.detail.as_deref(),
        Some("45.20 MiB · 12.50 MiB/s")
    );

    assert!(
        parse_lima_progress(
            "INFO[0000] Attempting to download the image",
            "Downloading image"
        )
        .is_none()
    );
    assert_eq!(
        extract_lima_error("FATA[0001] failed to create driver instance: unknown VM type"),
        "failed to create driver instance: unknown VM type"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn stream_pty_emits_structured_download_progress_and_clean_logs() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!(
        "lima-pty-progress-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    let executable = dir.join("limactl");
    std::fs::write(
        &executable,
        r#"#!/bin/bash
printf 'INFO[0000] Attempting to download the image\n' >&2
printf '\033[2K100.00 MiB / 500.00 MiB [\033[32m====>-----------\033[0m] 20.00%% 1.50 MiB/s\r' >&2
printf '\033[2K500.00 MiB / 500.00 MiB [\033[32m================\033[0m] 100.00%% 2.00 MiB/s\r\n' >&2
printf 'INFO[0005] Downloaded the image from "https://example.test/image.img"\n' >&2
"#,
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let runtime = LimaRuntime {
        executable: executable.to_string_lossy().into_owned(),
        ..Default::default()
    };
    let (tx, mut rx) = mpsc::unbounded_channel();
    runtime
        .stream_pty(&["create"], &tx, Duration::from_secs(10))
        .await
        .unwrap();

    let mut progress_updates = Vec::new();
    let mut outputs = Vec::new();
    while let Ok(item) = rx.try_recv() {
        if let Some(Some(p)) = item.progress {
            progress_updates.push(p);
        }
        if !item.output.is_empty() {
            outputs.push(item.output);
        }
    }
    assert!(
        progress_updates
            .iter()
            .any(|p| p.label == "Downloading image" && p.percent == Some(20)),
        "{progress_updates:?}"
    );
    assert!(
        progress_updates
            .iter()
            .any(|p| p.label == "Downloading image" && p.percent == Some(100)),
        "{progress_updates:?}"
    );
    let combined = outputs.join("");
    assert!(
        combined.contains("Attempting to download the image"),
        "{combined}"
    );
    assert!(combined.contains("Downloading image: 20%"), "{combined}");
    assert!(!combined.contains('\x1b'), "ANSI escape leaked: {combined}");
    std::fs::remove_dir_all(dir).unwrap();
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn create_on_linux_writes_qemu_template_without_socket_vmnet() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!(
        "lima-linux-create-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    let executable = dir.join("limactl");
    std::fs::write(
        &executable,
        r#"#!/bin/bash
cd "$(dirname "$0")"
case "$1" in
  list)
if [ -e started ]; then
  echo '{"name":"sf-dev-env-linux","status":"Running","sshLocalPort":60022,"config":{"portForwards":[],"networks":[]}}'
elif [ -e created.yaml ]; then
  echo '{"name":"sf-dev-env-linux","status":"Stopped","sshLocalPort":0,"config":{"portForwards":[],"networks":[]}}'
fi ;;
  create)
cp "$5" created.yaml ;;
  start)
touch started
echo 'INFO[0001] READY.' >&2 ;;
  shell)
script=$(cat)
case "$script" in
  *cloud-init-output.log*) echo 'SF_STEP ready' ;;
  *versions.json*) echo '{}' ;;
  *) exit 1 ;;
esac ;;
  *) exit 1 ;;
esac
"#,
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let runtime = LimaRuntime {
        executable: executable.to_string_lossy().into_owned(),
        ..Default::default()
    };
    let (progress, _) = mpsc::unbounded_channel();
    let observation = runtime
        .execute_with_progress("env-linux", "create", &config(), progress)
        .await
        .unwrap();
    assert_eq!(observation.state, VmState::Running);
    assert_eq!(
        observation.ssh_command.as_deref(),
        Some("ssh -p 60022 dev@127.0.0.1")
    );
    let written = std::fs::read_to_string(dir.join("created.yaml")).unwrap();
    let yaml: Value = serde_yaml::from_str(&written).unwrap();
    assert_eq!(yaml["vmType"], "qemu");
    assert!(yaml.get("networks").is_none());
    assert!(!written.contains("self-host-vmnet.sock"));
    std::fs::remove_dir_all(dir).unwrap();
}

/// A `limactl` that answers from files next to it, so a create can be
/// driven without a hypervisor. `list` reports the instance, `start`
/// records that it ran, and a shell answers the scripts the runner sends.
/// The recipe is matched first: its own text mentions the log it writes.
fn fake_lima(instance: &Value, provisioning_log: &str) -> (std::path::PathBuf, LimaRuntime) {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!(
        "lima-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    let executable = dir.join("limactl");
    std::fs::write(
        &executable,
        r#"#!/bin/bash
cd "$(dirname "$0")"
case "$1" in
  list) if [ -e started ]; then sed 's/"Stopped"/"Running"/' instance.json; else cat instance.json; fi ;;
  start) touch started; echo 'INFO[0001] READY. Run `limactl shell` to open the shell.' >&2 ;;
  stop) touch stopped ;;
  shell)
script=$(cat)
case "$script" in
  *SELF_HOST_MISE_TOML_B64*) touch provisioned; echo 'SF_STEP ready' ;;
  *cloud-init-output.log*) cat provisioning.log ;;
  *'ip -j -4 addr show dev lima0'*) echo '[]' ;;
  *versions.json*) echo '{}' ;;
  *) exit 1 ;;
esac ;;
  *) exit 1 ;;
esac
"#,
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(dir.join("instance.json"), instance.to_string()).unwrap();
    std::fs::write(dir.join("provisioning.log"), provisioning_log).unwrap();
    let runtime = LimaRuntime {
        executable: executable.to_string_lossy().into_owned(),
        ..Default::default()
    };
    (dir, runtime)
}

/// Lima only warns when the first boot's script fails, and reports the
/// machine ready anyway. The guest's own `SF_STEP failed:<step>` is what
/// says the create failed, and it says at which step.
#[tokio::test]
async fn a_create_whose_guest_fails_a_step_ends_failed_at_that_step() {
    let instance = serde_json::json!({
        "name": "sf-dev-env-workbench", "status": "Stopped", "sshLocalPort": 0,
        "config": {"portForwards": [], "networks": []}
    });
    let log = "SF_STEP system-packages\nSF_STEP mise\nSF_STEP checks\n\
               Error: Cannot find module 'node-pty'\nSF_STEP failed:checks\n\
               Cloud-init v. 24.4 finished\n";
    let (dir, runtime) = fake_lima(&instance, log);
    let (progress, mut received) = mpsc::unbounded_channel();

    let result = runtime
        .execute_with_progress("env-workbench", "create", &config(), progress)
        .await;

    let error = result.expect_err("a failed provisioning must fail the create");
    assert!(error.contains("checks"), "{error}");
    let mut steps = Vec::new();
    while let Ok(progress) = received.try_recv() {
        steps.extend(progress.step);
    }
    assert_eq!(steps.first().map(String::as_str), Some("booting"));
    assert_eq!(steps.last().map(String::as_str), Some("checks"));
    assert!(!steps.iter().any(|step| step == "ready"));
    // The machine stays up: the Operator reads its log and runs an update.
    assert!(!dir.join("stopped").exists());
    std::fs::remove_dir_all(dir).unwrap();
}

/// A create that finds its machine already up is a retry after a failed
/// provisioning. cloud-init only fires once, so the runner runs the recipe
/// over a shell, the way an update does, rather than calling the machine
/// ready because it is on.
#[tokio::test]
async fn retrying_a_create_on_a_running_machine_reprovisions_it() {
    let instance = serde_json::json!({
        "name": "sf-dev-env-workbench", "status": "Running", "sshLocalPort": 0,
        "config": {"portForwards": [], "networks": []}
    });
    let (dir, runtime) = fake_lima(&instance, "SF_STEP failed:checks\n");
    let (progress, mut received) = mpsc::unbounded_channel();

    let observation = runtime
        .execute_with_progress("env-workbench", "create", &config(), progress)
        .await
        .unwrap();

    assert!(dir.join("provisioned").exists());
    assert_eq!(observation.step.as_deref(), Some("ready"));
    let mut steps = Vec::new();
    while let Ok(progress) = received.try_recv() {
        steps.extend(progress.step);
    }
    assert_eq!(steps, ["provisioning", "ready"]);
    std::fs::remove_dir_all(dir).unwrap();
}

/// Every image Lima may pick must carry a digest, or a machine would boot
/// whatever the mirror served that day.
#[test]
fn every_image_is_pinned_by_digest() {
    for (os, origins) in [
        (
            BaseOs::Ubuntu2404,
            &["https://cloud-images.ubuntu.com/"][..],
        ),
        (
            BaseOs::Ubuntu2604,
            &["https://cloud-images.ubuntu.com/"][..],
        ),
        (
            BaseOs::OracleLinux10,
            &["https://yum.oracle.com/templates/"][..],
        ),
        (
            BaseOs::ArchLinux,
            &[
                "https://geo.mirror.pkgbuild.com/images/",
                "https://github.com/SuperGregM/archlinux-arm-lima/releases/download/",
            ][..],
        ),
    ] {
        let arches: Vec<_> = images(os).iter().map(|(arch, _, _)| *arch).collect();
        assert_eq!(arches, ["aarch64", "x86_64"]);
        for (_, location, digest) in images(os) {
            assert!(
                origins.iter().any(|origin| location.starts_with(origin)),
                "{location}"
            );
            assert!(digest.starts_with("sha256:"));
        }
    }
}

fn proc(busy: u64, idle: u64, memory_available: u64) -> String {
    format!(
        "cpu  {busy} 0 0 {idle} 0 0 0 0\n\
         MemTotal:       4000000 kB\n\
         MemAvailable:   {memory_available} kB\n\
         NET 1000 2000\n"
    )
}

/// CPU time only climbs, so a percentage is the difference between two
/// readings. The first one has nothing to subtract and reports none.
#[test]
fn cpu_is_a_difference_and_the_first_reading_has_none() {
    let (first, reading) = parse_usage(&proc(100, 900, 1000000), None).unwrap();
    assert_eq!(first.cpu_percent, 0.0);

    // Half the next interval was spent working.
    let (second, _) = parse_usage(&proc(600, 1400, 1000000), Some(reading)).unwrap();
    assert!((second.cpu_percent - 50.0).abs() < 0.001);
}

/// Memory is what is in use, not what is allocated: a machine that caches
/// aggressively is not a machine that is full.
#[test]
fn memory_is_what_the_machine_cannot_get_back() {
    let (usage, _) = parse_usage(&proc(100, 900, 1000000), None).unwrap();

    assert_eq!(usage.memory_limit_bytes, 4000000 * 1024);
    assert_eq!(usage.memory_bytes, (4000000 - 1000000) * 1024);
    assert_eq!((usage.rx_bytes, usage.tx_bytes), (1000, 2000));
}

/// A reading the machine could not produce is refused rather than
/// recorded as a machine using nothing.
#[test]
fn an_unreadable_machine_reports_nothing_rather_than_zero() {
    assert!(parse_usage("", None).is_none());
    assert!(parse_usage("MemTotal: 100 kB\n", None).is_none());
}
