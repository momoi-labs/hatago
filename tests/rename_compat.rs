#[path = "support/home.rs"]
mod home;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::State;
use axum::http::Request;
use hatago::compose_app::ComposeDefinition;
use hatago::file_store::FileStateStore;
use hatago::store::{ApplicationRecord, StateStore, VariableDelivery};
use hatago::{account, apps, compat, docker, logging, native, postgres, tailnet};
use home::Home;
use serde_json::{Value, json};
use std::ffi::OsString;
use std::fs;
use std::os::unix::ffi::OsStringExt;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::sync::Arc;

#[test]
fn argv_zero_selects_only_the_two_public_identities() {
    let home = Home::new();
    for (arg, expected) in [
        ("hatago", "hatago"),
        ("/usr/local/bin/self-host", "self-host"),
        ("self-host-other", "hatago"),
        ("unknown", "hatago"),
    ] {
        for option in ["--version", "--help"] {
            let output = home.cli().arg0(arg).arg(option).output().unwrap();
            assert!(output.status.success());
            let text = String::from_utf8(output.stdout).unwrap();
            if option == "--version" {
                assert_eq!(text, format!("{expected} {}\n", env!("CARGO_PKG_VERSION")));
            } else {
                assert!(text.contains(&format!("Usage: {expected} ")), "{text}");
            }
        }
    }
    assert!(!home.0.join(".config").exists());
}

#[test]
fn log_format_uses_presence_before_parsing_and_flags_override_both_names() {
    let home = Home::new();
    for (new, old, flag, valid) in [
        (None, None, None, true),
        (None, Some("bogus"), None, false),
        (None, Some("pretty"), None, true),
        (Some("json"), Some("bogus"), None, true),
        (Some(""), Some("json"), None, false),
        (Some("bogus"), Some("pretty"), Some("json"), true),
        (Some("pretty"), Some("json"), Some("bogus"), false),
    ] {
        let mut cli = home.cli();
        if let Some(value) = new {
            cli.env("HATAGO_LOG_FORMAT", value);
        }
        if let Some(value) = old {
            cli.env("SELF_HOST_LOG_FORMAT", value);
        }
        if let Some(value) = flag {
            cli.args(["--log-format", value]);
        }
        let output = cli.args(["init", "--show-key"]).output().unwrap();
        assert_eq!(
            output.status.code(),
            Some(if valid { 1 } else { 2 }),
            "{new:?} {old:?} {flag:?} {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn bare_and_explicit_serve_select_trust_inputs_before_reading_secrets() {
    let home = Home::new();
    for args in [vec![], vec!["serve"]] {
        for (suffix, valid) in [
            ("TRUST_CLOUDFLARE", "false"),
            ("TRUSTED_PROXY_CIDRS", "10.0.0.0/8,192.168.0.0/16"),
        ] {
            for (new, old, expected) in [
                (None, "invalid", suffix),
                (Some("invalid"), valid, suffix),
                (Some(valid), "invalid", "API_KEY"),
            ] {
                let mut cmd = home.cli();
                cmd.args(&args)
                    .env(format!("SELF_HOST_{suffix}"), old)
                    .env("HATAGO_API_KEY", OsString::from_vec(vec![0xff]))
                    .env("SELF_HOST_API_KEY", "do-not-use")
                    .env("HATAGO_LISTEN", "invalid");
                if let Some(value) = new {
                    cmd.env(format!("HATAGO_{suffix}"), value);
                }
                let out = cmd.output().unwrap();
                let stderr = String::from_utf8_lossy(&out.stderr);
                assert_eq!(out.status.code(), Some(2), "{stderr}");
                assert!(!stderr.contains("do-not-use"));
                assert_eq!(
                    stderr.contains("API_KEY"),
                    expected == "API_KEY",
                    "{args:?} {suffix} {stderr}"
                );
            }
        }
    }
    assert!(!home.0.join(".config").exists());
}

#[test]
fn log_filter_translates_only_legacy_targets_and_preserves_explicit_directives() {
    for (filter, expected) in [
        ("self_host", "hatago"),
        ("info,self_host::proxy=debug", "info,hatago::proxy=debug"),
        ("self_host=debug,hatago=warn", "hatago=warn"),
        (
            "hatago::proxy=warn,self_host::proxy=trace,self_host::dns=debug",
            "hatago::proxy=warn,hatago::dns=debug",
        ),
        (
            "self_hosting=debug,other[span{field=self_host}]=trace",
            "self_hosting=debug,other[span{field=self_host}]=trace",
        ),
        (
            "self_host[span{field=self_host}]=debug",
            "hatago[span{field=self_host}]=debug",
        ),
    ] {
        assert_eq!(logging::translate_filter(filter), expected);
    }
    assert_eq!(logging::SERVICE_NAME, "self-host");
}

#[test]
fn generated_names_are_reserved_for_new_writes_and_only_git_metadata_is_public() {
    for prefix in ["SELF_HOST", "HATAGO"] {
        for suffix in [
            "PROXY_IP",
            "GIT_COMMIT",
            "GIT_BRANCH",
            "GIT_TAG",
            "SLOT",
            "REPLICA_INDEX",
            "REPLICAS",
            "SLOT_DIR",
        ] {
            let key = format!("{prefix}_{suffix}");
            let vars = [(key.clone(), "saved".to_owned())];
            assert!(compat::generated(&key));
            native::lifecycle::validate_environment(&vars).unwrap();
            assert!(native::lifecycle::validate_new_environment(&vars).is_err());
            if suffix.starts_with("GIT_") {
                assert!(!hatago::redaction::sensitive_build_arg(
                    &key,
                    "public-value"
                ));
            }
        }
        for suffix in [
            "GIT_TOKEN",
            "GIT_PRIVATE_KEY",
            "GIT_COMMIT_SECRET",
            "GIT_TAG_PASSWORD",
        ] {
            assert!(hatago::redaction::sensitive_build_arg(
                &format!("{prefix}_{suffix}"),
                "sensitive-value"
            ));
        }
    }
}

#[tokio::test]
async fn state_files_schema_and_verbatim_compose_survive_the_rename() {
    use sha2::{Digest, Sha256};
    let home = Home::new();
    let state = home.0.join("state");
    let store = FileStateStore::open(&state).unwrap();
    assert_eq!(hatago::schema::CURRENT, 3);
    assert!(state.join("platform.db").is_file());
    assert!(state.join("platform.lock").is_file());
    let yaml =
        "services:\n  web:\n    image: nginx\n    environment:\n      IP: ${SELF_HOST_PROXY_IP}\n";
    let record: ApplicationRecord = serde_json::from_value(json!({
        "id":"k3n8qz4v2x1p", "name":"blog", "hostname":"blog.home.lan", "aliases":[],
        "image":"nginx", "status":"running", "source":"compose", "compose":yaml
    }))
    .unwrap();
    store.insert_application(&record).await.unwrap();
    let digest = format!("{:x}", Sha256::digest(yaml));
    let sidecar = state.join(format!(
        "applications/k3n8qz4v2x1p/compose-{}.yaml",
        &digest[..32]
    ));
    assert_eq!(fs::read_to_string(sidecar).unwrap(), yaml);
    drop(store);
    let legacy = home.0.join("legacy/state");
    fs::create_dir_all(&legacy).unwrap();
    fs::write(legacy.join("platform.json"), "{}").unwrap();
    assert!(
        matches!(FileStateStore::open(&legacy), Err(hatago::store::StoreError::PreviousFormat(path)) if path == legacy.join("platform.json"))
    );
    assert_eq!(
        fs::read_to_string(legacy.join("platform.json")).unwrap(),
        "{}"
    );
}

#[test]
fn docker_and_native_identities_keep_existing_resources_reachable() {
    let project = apps::project_name_for("blog");
    assert_eq!(project, "sf-app-blog");
    assert_eq!(apps::container_name_for("blog"), "sf-app-blog");
    assert_eq!(apps::system_container_name("db"), "sf-system-db");
    assert_eq!(
        hatago::connectivity::provider_network("blog"),
        "sf-private-blog"
    );
    assert_eq!(docker::APP_NETWORK, "sf-apps");
    assert_eq!(hatago::source::image_repository("blog"), "sf-source-blog");
    for image in [
        "sf-source-blog:v1",
        "sf-img-blog:v1",
        "self-host-dev-blog:v1",
    ] {
        assert!(docker::built_on_host(image));
    }
    let yaml =
        "services:\n  web:\n    image: nginx\n    volumes: [data:/data]\nvolumes:\n  data: {}\n";
    let rendered = ComposeDefinition::parse(yaml).unwrap().render(
        &project,
        Path::new("/srv/blog"),
        &apps::identity_labels("blog", "Blog"),
        &[],
        VariableDelivery::Referenced,
        None,
    );
    assert_eq!(rendered.containers[0].1, "sf-app-blog-web");
    let doc: serde_yaml::Value = serde_yaml::from_str(&rendered.yaml).unwrap();
    let labels = &doc["services"]["web"]["labels"];
    assert_eq!(labels["sf.app.name"], "Blog");
    assert_eq!(labels["sf.app.id"], "blog");
    assert_eq!(labels["sf.app.service"], "web");
    assert!(doc["volumes"].get("data").is_some());
    assert_eq!(format!("{}_data", rendered.name), "sf-app-blog_data");
    assert_eq!(
        native::identity::account_name_for("blog").unwrap().as_str(),
        "sf-app-blog"
    );
    assert_eq!(
        native::supervision::slot_service_id("blog", Some(1)),
        "blog"
    );
    assert_eq!(
        native::supervision::slot_service_id("blog", Some(2)),
        "blog-2"
    );
}

#[test]
fn managed_postgres_keeps_credentials_service_and_data_mount() {
    let template = postgres::template(17).unwrap();
    let doc: serde_yaml::Value = serde_yaml::from_str(&template).unwrap();
    let db = &doc["services"]["database"];
    assert_eq!(db["environment"]["POSTGRES_USER"], "sf_admin");
    assert!(
        db["environment"]["POSTGRES_PASSWORD"]
            .as_str()
            .unwrap()
            .starts_with("${SF_POSTGRES_PASSWORD:?")
    );
    assert_eq!(db["volumes"][0], "data:/var/lib/postgresql/data");
    assert!(doc["volumes"].get("data").is_some());
}

#[test]
fn private_storage_and_protocol_markers_are_frozen() {
    fn contains(source: &str, markers: &[&str]) {
        for marker in markers {
            assert!(source.contains(marker), "missing {marker}");
        }
    }
    contains(
        include_str!("../src/native/macos.rs"),
        &[
            "/Library/PrivilegedHelperTools/dev.momoi.self-host",
            "/Library/Application Support/self-host/native-data",
            "/Library/PrivilegedHelperTools/dev.momoi.self-host.s6",
        ],
    );
    contains(
        include_str!("../src/source_build_guard.rs"),
        &["/usr/libexec/self-host/s6/source-build-guard"],
    );
    contains(
        include_str!("../src/native/lifecycle.rs"),
        &["/usr/libexec/self-host/native-source-build"],
    );
    contains(
        include_str!("../src/native/identity.rs"),
        &[
            "\"self-host Application \"",
            "\"self-host retired Application \"",
        ],
    );
    contains(
        include_str!("../src/native/mise.rs"),
        &["\".self-host/mise\""],
    );
    contains(
        include_str!("../src/native/git.rs"),
        &["\".self-host/releases\"", "\".self-host-worker\""],
    );
    contains(
        include_str!("../src/native/terminal.rs"),
        &["SF_TERMINAL_SESSION="],
    );
    contains(
        include_str!("../src/terminal.rs"),
        &["SF_TERMINAL_SESSION="],
    );
    contains(
        include_str!("../src/vms.rs"),
        &[
            "\"sf-dev-\"",
            "/var/run/self-host-vmnet.sock",
            "\"/etc/self-host-environment\"",
            "\"SF_STEP \"",
        ],
    );
    contains(
        include_str!("../src/vms/bootstrap.sh"),
        &[
            "/etc/self-host-environment",
            "self-host-environment.service",
            "SF_STEP ",
        ],
    );
    contains(
        include_str!("../src/apps.rs"),
        &["\"sf.source\".into(), \"git\".into()"],
    );
    contains(
        include_str!("../src/custom_images.rs"),
        &[
            "/usr/local/bin/self-host-custom-image-entrypoint",
            "/usr/local/lib/self-host-build-checks.py",
        ],
    );
    contains(
        include_str!("../src/custom_images/entrypoint.sh"),
        &["/data/.self-host-dev-ownership-v1"],
    );
    contains(
        include_str!("../src/custom_images/check.py"),
        &[".self-host-build-check"],
    );
    contains(
        include_str!("../src/postgres/mod.rs"),
        &[
            "\"managed-postgres\"",
            "\"postgres-connection\"",
            "\"postgres-import\"",
            "\"postgres-standalone-database\"",
        ],
    );
    contains(
        include_str!("../src/postgres/storage.rs"),
        &[
            "\"pgbackrest.conf\"",
            "\"/etc/pgbackrest\"",
            "STANZA: &str = \"main\"",
        ],
    );
    contains(
        include_str!("../src/postgres/backups.rs"),
        &[
            "--stanza={}",
            "\"postgres-backup-settings\"",
            "\"postgres-backup-repository\"",
        ],
    );
    contains(include_str!("../src/account.rs"), &["\"setup-\""]);
    contains(
        include_str!("../src/deployments/triggers.rs"),
        &["\"deploy_{"],
    );
    contains(
        include_str!("../src/lib.rs"),
        &[
            "\"sk-{}",
            "\"api_key_digest:{id}\"",
            "\"self-host-git-callback\"",
        ],
    );
}

#[test]
fn ca_and_login_identity_stay_stable() {
    let home = Home::new();
    let certs = home.0.join("certs");
    hatago::tls::generate_certificates_in(&certs, "home.lan").unwrap();
    for file in ["ca.pem", "ca-key.pem", "cert.pem", "key.pem"] {
        assert!(certs.join(file).is_file());
    }
    let pem = pem::parse(fs::read(certs.join("ca.pem")).unwrap()).unwrap();
    let (_, cert) = x509_parser::parse_x509_certificate(pem.contents()).unwrap();
    assert_eq!(
        cert.subject()
            .iter_common_name()
            .next()
            .unwrap()
            .as_str()
            .unwrap(),
        "Self-Host LAN CA"
    );
    assert_eq!(
        account::canonical_for("home.lan", 443).unwrap().rp_id,
        "console.home.lan"
    );
    assert_eq!(account::SESSION_COOKIE, "__Host-self-host-session");
    assert_eq!(account::RECOVERY_HEADER, "x-self-host-recovery");
}

async fn rpc(method: &str) -> Value {
    let mut request = Request::post("/mcp")
        .header("host", "host.tail1.ts.net")
        .body(Body::from(
            json!({"jsonrpc":"2.0","method":method,"id":1}).to_string(),
        ))
        .unwrap();
    request.extensions_mut().insert(tailnet::Arrival {
        name: "host.tail1.ts.net".into(),
        peer: "100.64.0.1".parse().unwrap(),
        nodes: Arc::new(tailnet::WhoIs::default()),
    });
    let response = hatago::mcp::handle(State(Router::new()), request).await;
    assert!(response.status().is_success());
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    serde_json::from_slice::<Value>(&bytes).unwrap()["result"].take()
}

#[tokio::test]
async fn mcp_clients_keep_the_same_server_and_all_29_tools() {
    let init = rpc("initialize").await;
    assert_eq!(init["serverInfo"]["name"], "self-host");
    assert!(init["instructions"].as_str().unwrap().contains("hatago"));
    let result = rpc("tools/list").await;
    let tools: Vec<_> = result["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        tools,
        [
            "list_apps",
            "get_app",
            "list_databases",
            "get_database",
            "list_dns_records",
            "list_vms",
            "host_status",
            "list_events",
            "app_logs",
            "list_env_names",
            "wait_for_task",
            "deploy_app",
            "update_app",
            "update_source",
            "start_app",
            "stop_app",
            "restart_app",
            "set_env",
            "set_routes",
            "create_dns_record",
            "update_dns_record",
            "create_database",
            "connect_database",
            "disconnect_database",
            "backup_now",
            "backup_settings",
            "delete_app",
            "delete_database",
            "delete_dns_record"
        ]
    );
}

#[test]
fn http_routes_keep_their_methods_and_scopes() {
    let actual: String = hatago::auth::ROUTES
        .iter()
        .map(|(method, path, scope)| format!("{method} {path} {scope:?}\n"))
        .collect();
    assert_eq!(actual, include_str!("support/routes.txt"));
}

#[test]
fn launching_with_aliases_does_not_change_the_saved_slot_definition() {
    use native::supervision::{ServiceDefinition, slot_environment};
    let saved = ServiceDefinition {
        application_id: "blog".into(),
        account: "sf-app-blog".into(),
        command: vec!["server".into()],
        working_dir: "/var/lib/self-host/native-data/blog".into(),
        environment: vec![("SELF_HOST_SLOT".into(), "legacy".into())],
        limits: native::ResourceLimits::NONE,
        recipe: Default::default(),
        git_build: None,
        build_binary: None,
        readiness: None,
        startup_timeout_ms: 15000,
        stop_grace_ms: 1000,
        slot: None,
        replicas: None,
        slot_dir: None,
    };
    let serialized = serde_json::to_vec(&saved).unwrap();
    let loaded: ServiceDefinition = serde_json::from_slice(&serialized).unwrap();
    let generated = slot_environment(
        loaded.effective_slot(),
        loaded.effective_replicas(),
        loaded.effective_slot_dir(),
    );
    assert_eq!(generated.len(), 8);
    let plan =
        native::lifecycle::plan_reconcile(&[None], &[None], |_| saved.config_matches(&loaded));
    assert_eq!(plan.keep_in_place, [None]);
    assert!(plan.replace.is_empty() && plan.prepare.is_empty() && plan.remove.is_empty());
    assert_eq!(serde_json::to_vec(&loaded).unwrap(), serialized);
}
