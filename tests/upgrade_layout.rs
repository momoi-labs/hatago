#[path = "support/home.rs"]
mod home;

use hatago::file_store::FileStateStore;
use hatago::host_layout::{native_root, operator_root};
use hatago::paths;
use hatago::store::StateStore;
use home::Home;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::process::Command;

#[test]
fn each_marker_selects_the_populated_root_without_writing() {
    for marker in [
        "state/platform.db",
        "state/platform.json",
        "config.json",
        "dns.json",
        "certs",
    ] {
        for name in ["self-host", "hatago"] {
            let home = Home::new();
            let config = home.0.join(".config");
            assert_eq!(operator_root(&config).unwrap(), config.join("hatago"));
            assert!(!config.exists());
            let root = config.join(name);
            let path = root.join(marker);
            if marker == "certs" {
                fs::create_dir_all(&path).unwrap();
            } else {
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(&path, "existing").unwrap();
            }
            assert_eq!(operator_root(&config).unwrap(), root);
            assert_eq!(fs::read_dir(&config).unwrap().count(), 1);
        }
    }
}

#[test]
fn aliases_are_one_root_but_io_errors_are_fatal() {
    let home = Home::new();
    let legacy = home.0.join("self-host");
    let preferred = home.0.join("hatago");
    fs::create_dir_all(legacy.join("certs")).unwrap();
    fs::create_dir(&preferred).unwrap();
    assert_eq!(operator_root(&home.0).unwrap(), legacy);
    fs::remove_dir(&preferred).unwrap();
    symlink(&legacy, &preferred).unwrap();
    assert_eq!(operator_root(&home.0).unwrap(), legacy);
    fs::remove_file(&preferred).unwrap();
    symlink("missing", &preferred).unwrap();
    assert!(operator_root(&home.0).is_err());
    fs::remove_file(&preferred).unwrap();
    symlink("missing", legacy.join("state")).unwrap();
    assert!(operator_root(&home.0).is_err());
    fs::remove_file(legacy.join("state")).unwrap();
    fs::write(legacy.join("state"), "not a directory").unwrap();
    assert!(operator_root(&home.0).is_err());
}

async fn seed(root: &Path, key: &str) {
    let store = FileStateStore::open(root.join("state")).unwrap();
    store.store_state("api_key", key).await.unwrap();
}

fn read_key(command: &mut Command, expected: &str) {
    let output = command.args(["init", "--show-key"]).output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), expected);
}

#[tokio::test]
async fn cli_uses_existing_state_and_refuses_ambiguous_defaults_before_writes() {
    use std::os::unix::process::CommandExt;
    let home = Home::new();
    let old = home.0.join(".config/self-host");
    let new = home.0.join(".config/hatago");
    seed(&old, "old").await;
    for name in ["hatago", "self-host"] {
        read_key(home.cli().arg0(name), "old");
        assert!(!new.exists());
    }
    fs::create_dir_all(&new).unwrap();
    fs::write(new.join("config.json"), "{}").unwrap();
    let output = home.cli().arg("serve").output().unwrap();
    assert!(!output.status.success());
    let message = String::from_utf8(output.stderr).unwrap();
    for part in [old.to_str().unwrap(), new.to_str().unwrap(), "-D"] {
        assert!(message.contains(part), "{message}");
    }
    assert!(!new.join("state").exists());
    seed(&new, "new").await;
    let third = home.0.join("other");
    seed(&third, "flag").await;
    read_key(home.cli().env("SELF_HOST_DATA_DIR", &old), "old");
    read_key(
        home.cli()
            .env("HATAGO_DATA_DIR", &new)
            .env("SELF_HOST_DATA_DIR", &old),
        "new",
    );
    read_key(
        home.cli()
            .env("HATAGO_DATA_DIR", &new)
            .env("SELF_HOST_DATA_DIR", &old)
            .arg("-D")
            .arg(&third),
        "flag",
    );
    fs::remove_dir_all(&old).unwrap();
    read_key(
        home.cli()
            .env("HATAGO_DATA_DIR", "")
            .env("SELF_HOST_DATA_DIR", &third),
        "new",
    );
}

#[test]
fn default_roots_keep_lima_and_native_home_semantics() {
    if let Some(expected) = std::env::var_os("EXPECTED_ROOT") {
        let explicit = std::env::var_os("EXPLICIT").is_some();
        let flag = std::env::var_os("FLAG").map(Into::into);
        paths::initialize(flag).unwrap();
        let root = Path::new(&expected);
        assert_eq!(paths::platform_config_dir(), root);
        assert_eq!(paths::data_dir_given(), explicit);
        assert_eq!(paths::lima_home(), explicit.then(|| root.join("lima")));
        assert_eq!(
            paths::native_data_root(),
            explicit.then(|| root.join("native-data"))
        );
        return;
    }
    let home = Home::new();
    let run = |expected: &str, variable: Option<&str>| {
        let mut child = Command::new(std::env::current_exe().unwrap());
        child
            .env_clear()
            .env("HOME", &home.0)
            .env("EXPECTED_ROOT", home.0.join(expected))
            .args([
                "--exact",
                "default_roots_keep_lima_and_native_home_semantics",
            ]);
        if let Some(name) = variable {
            child
                .env("EXPLICIT", "1")
                .env(name, home.0.join("alias/new/platform"));
        }
        assert!(child.status().unwrap().success());
    };
    run(".config/hatago", None);
    fs::create_dir_all(home.0.join(".config/self-host/certs")).unwrap();
    run(".config/self-host", None);
    assert!(!home.0.join(".config/hatago").exists());
    symlink(&home.0, home.0.join("alias")).unwrap();
    for key in ["FLAG", "HATAGO_DATA_DIR", "SELF_HOST_DATA_DIR"] {
        run("new/platform", Some(key));
    }
    assert!(!home.0.join("new").exists());
}

#[test]
fn native_state_and_primary_unit_decide_the_physical_tree() {
    for marker in ["native", "native-data", "service"] {
        for (name, other) in [("self-host", "hatago"), ("hatago", "self-host")] {
            let home = Home::new();
            let lib = home.0.join("var/lib");
            let units = home.0.join("etc/systemd/system");
            assert_eq!(native_root(&lib, &units).unwrap(), lib.join("hatago"));
            assert!(!lib.exists());
            if marker == "service" {
                fs::create_dir_all(&units).unwrap();
                let primary = format!("{name}-native.service");
                fs::write(units.join(&primary), "unit").unwrap();
                symlink(&primary, units.join(format!("{other}-native.service"))).unwrap();
            } else {
                fs::create_dir_all(lib.join(name).join(marker)).unwrap();
            }
            assert_eq!(native_root(&lib, &units).unwrap(), lib.join(name));
            fs::create_dir_all(lib.join(other).join("native")).unwrap();
            let error = native_root(&lib, &units).unwrap_err().to_string();
            assert!(error.contains("var/lib/hatago") && error.contains("var/lib/self-host"));
        }
    }
}

#[test]
fn native_discovery_ignores_masks_and_recognizes_linked_units() {
    let home = Home::new();
    let lib = home.0.join("var/lib");
    let units = home.0.join("etc/systemd/system");
    fs::create_dir_all(&units).unwrap();
    let legacy = units.join("self-host-native.service");
    let preferred = units.join("hatago-native.service");
    symlink("/dev/null", &legacy).unwrap();
    symlink("self-host-native.service", &preferred).unwrap();
    assert_eq!(native_root(&lib, &units).unwrap(), lib.join("hatago"));
    fs::remove_file(&legacy).unwrap();
    let linked = home.0.join("self-host-native.service");
    fs::write(&linked, "unit").unwrap();
    symlink(&linked, &legacy).unwrap();
    assert_eq!(native_root(&lib, &units).unwrap(), lib.join("self-host"));
    fs::remove_file(&preferred).unwrap();
    symlink("/dev/null", &preferred).unwrap();
    assert_eq!(native_root(&lib, &units).unwrap(), lib.join("self-host"));
    fs::remove_file(&linked).unwrap();
    assert!(native_root(&lib, &units).is_err());
    assert!(!lib.exists());
}
