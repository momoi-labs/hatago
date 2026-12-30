use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "self-host-logging-{label}-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn first_stdout_line(args: &[&str], extra_env: &[(&str, &str)]) -> String {
    let dir = TempDir::new("serve");
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_hatago"));
    cmd.arg("-D")
        .arg(&dir.0)
        .args(args)
        .env_remove("RUST_LOG")
        .env_remove("SELF_HOST_LOG_FORMAT")
        .env_remove("HATAGO_LOG_FORMAT")
        .env("HATAGO_LISTEN", "127.0.0.1:0")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }

    let mut child = cmd.spawn().expect("spawn hatago serve");
    let stdout = child.stdout.take().expect("piped stdout");
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        if reader.read_line(&mut line).is_ok() && !line.is_empty() {
            let _ = tx.send(line);
        }
    });

    let line = rx
        .recv_timeout(Duration::from_secs(10))
        .expect("timed out waiting for daemon log line on stdout");

    let _ = child.kill();
    let _ = child.wait();
    line
}

#[test]
fn daemon_defaults_to_flat_json_on_stdout() {
    let line = first_stdout_line(&["serve", "--no-dns"], &[]);
    let parsed: serde_json::Value =
        serde_json::from_str(line.trim()).expect("default daemon log must be valid JSON");
    assert!(parsed.get("timestamp").and_then(|v| v.as_str()).is_some());
    assert!(parsed.get("level").and_then(|v| v.as_str()).is_some());
    assert!(parsed.get("target").and_then(|v| v.as_str()).is_some());
    assert!(parsed.get("message").and_then(|v| v.as_str()).is_some());
    assert!(
        parsed.get("fields").is_none(),
        "JSON log must be flat, not nested under `fields`: {parsed}"
    );
}

#[test]
fn daemon_switches_to_pretty_with_flag_and_env() {
    let flag_line = first_stdout_line(&["serve", "--no-dns", "--log-format=pretty"], &[]);
    assert!(
        serde_json::from_str::<serde_json::Value>(flag_line.trim()).is_err(),
        "expected non-JSON output with --log-format=pretty, got: {flag_line}"
    );
    assert!(
        flag_line.contains("INFO") || flag_line.contains("WARN"),
        "expected compact terminal level in pretty output: {flag_line}"
    );

    let env_line = first_stdout_line(
        &["serve", "--no-dns"],
        &[("SELF_HOST_LOG_FORMAT", "pretty")],
    );
    assert!(
        serde_json::from_str::<serde_json::Value>(env_line.trim()).is_err(),
        "expected non-JSON output with SELF_HOST_LOG_FORMAT=pretty, got: {env_line}"
    );
    assert!(
        env_line.contains("INFO") || env_line.contains("WARN"),
        "expected compact terminal level in pretty output: {env_line}"
    );
}

#[test]
fn cli_subcommand_keeps_stdout_clean_of_tracing_logs() {
    let dir = TempDir::new("cli-stdout");
    let state_dir = dir.0.join("state");
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        use hatago::store::StateStore;
        let store = hatago::file_store::FileStateStore::open(&state_dir).unwrap();
        store
            .store_state("api_key", "clean-stdout-key")
            .await
            .unwrap();
    });

    let started = Instant::now();
    let output = Command::new(env!("CARGO_BIN_EXE_hatago"))
        .arg("-D")
        .arg(&dir.0)
        .args(["init", "--show-key"])
        .env("RUST_LOG", "debug")
        .env_remove("SELF_HOST_LOG_FORMAT")
        .env_remove("HATAGO_LOG_FORMAT")
        .output()
        .expect("run hatago init --show-key");

    assert!(
        output.status.success(),
        "init --show-key failed after {:?}: {}",
        started.elapsed(),
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).trim(),
        "clean-stdout-key"
    );
}

#[test]
fn explicit_log_format_wins_on_either_side_of_serve() {
    for args in [
        ["--log-format=pretty", "serve", "--no-dns"],
        ["serve", "--no-dns", "--log-format=pretty"],
    ] {
        let line = first_stdout_line(
            &args,
            &[
                ("HATAGO_LOG_FORMAT", "json"),
                ("SELF_HOST_LOG_FORMAT", "invalid"),
            ],
        );
        assert!(line.contains("INFO") || line.contains("WARN"));
        assert!(serde_json::from_str::<serde_json::Value>(&line).is_err());
    }
    let line = first_stdout_line(
        &["serve", "--no-dns"],
        &[
            ("RUST_LOG", "off,self_host=info"),
            ("HATAGO_LOG_FORMAT", "json"),
            ("SELF_HOST_LOG_FORMAT", "pretty"),
        ],
    );
    let event: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(event["target"], "hatago");
}

async fn serve_db_api(dir: &TempDir, api: axum::Router) -> tokio::task::JoinHandle<()> {
    use serde_json::json;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = json!({
        "api_base_url": format!("http://{}", listener.local_addr().unwrap()),
        "api_key": "fixture"
    });
    std::fs::write(dir.0.join("config.json"), config.to_string()).unwrap();
    tokio::spawn(async move { axum::serve(listener, api).await.unwrap() })
}

async fn run_db(dir: &TempDir, args: &[&str]) -> std::process::Output {
    let mut cmd = tokio::process::Command::new(env!("CARGO_BIN_EXE_hatago"));
    cmd.arg("-D")
        .arg(&dir.0)
        .arg("db")
        .args(args)
        .kill_on_drop(true)
        .env("RUST_LOG", "debug")
        .env("NO_PROXY", "*");
    tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn postgres_app_connect_reports_the_failed_variable_task() {
    use axum::{
        Json, Router,
        routing::{get, post},
    };
    use serde_json::json;

    let dir = TempDir::new("app-connect");
    let api = Router::new()
        .route(
            "/apps",
            get(async || {
                Json(json!([
                    {"id": "db1", "name": "main", "managed_postgres": {"major": 18}},
                    {"id": "app1", "name": "worker"}
                ]))
            }),
        )
        .route(
            "/databases/db1/connections",
            post(async || Json(json!({"connection_id": "current", "task_id": "connect"}))),
        )
        .route(
            "/events",
            get(async || {
                Json(json!([
                    {"id": "connect", "status": "completed"},
                    {"id": "apply", "status": "failed", "error": {"error": "DATABASE_URL already exists"}}
                ]))
            }),
        )
        .route(
            "/databases/db1",
            get(async || {
                Json(json!({"connections": [{
                    "id": "current", "kind": "application", "consumer_application_id": "app1",
                    "variable": "DATABASE_URL", "status": "failed", "task_id": "apply"
                }]}))
            }),
        );
    let server = serve_db_api(&dir, api).await;
    let output = run_db(&dir, &["connect", "main", "--app", "worker"]).await;
    server.abort();

    assert!(!output.status.success());
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(stderr.contains("DATABASE_URL already exists"), "{stderr}");
}

#[tokio::test]
async fn postgres_host_client_stdout_only_reveals_the_url_on_request() {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };

    use axum::{
        Json, Router,
        extract::State,
        routing::{delete, get, post},
    };
    use serde_json::{Value, json};

    let dir = TempDir::new("host-client");
    let db = async |args: &[&str]| {
        let output = run_db(&dir, args).await;
        assert!(output.status.success(), "db {args:?} failed");
        String::from_utf8(output.stdout).unwrap()
    };

    let api = Router::new()
        .route(
            "/apps",
            get(async || {
                Json(json!([{
                    "id": "db1", "name": "main", "managed_postgres": {"major": 18}
                }]))
            }),
        )
        .route(
            "/databases/db1/host-connections",
            post(async |Json(body): Json<Value>| {
                assert_eq!(
                    body,
                    json!({"name": "worker", "database": {"existing": "jobs"}})
                );
                Json(json!({"connection_id": "current", "task_id": "connect"}))
            }),
        )
        .route(
            "/events",
            get(async || {
                Json(json!([
                    {"id": "connect", "status": "completed"},
                    {"id": "disconnect", "status": "completed"}
                ]))
            }),
        )
        .route(
            "/databases/db1",
            get(async |State(revoked): State<Arc<AtomicBool>>| {
                let status = if revoked.load(Ordering::Relaxed) {
                    "revoked"
                } else {
                    "ready"
                };
                Json(json!({
                    "major": 18, "volume": "data", "status": "running", "readiness": "healthy",
                    "loopback_port": 29543,
                    "connections": [
                        {"id": "previous", "host_client": "worker", "status": "revoked"},
                        {
                            "id": "current", "kind": "host_client", "host_client": "worker",
                            "consumer_application_id": "", "variable": "", "database": "jobs",
                            "status": status, "task_id": null
                        }
                    ]
                }))
            }),
        )
        .route(
            "/databases/db1/connections/current/reveal",
            post(async || Json(json!({"url": "postgresql://worker@127.0.0.1:29543/jobs"}))),
        )
        .route(
            "/databases/db1/connections/current",
            delete(async |State(revoked): State<Arc<AtomicBool>>| {
                revoked.store(true, Ordering::Relaxed);
                Json(json!({"task_id": "disconnect"}))
            }),
        )
        .with_state(Arc::new(AtomicBool::new(false)));
    let server = serve_db_api(&dir, api).await;

    let connected = db(&[
        "connect",
        "main",
        "--host-client",
        "worker",
        "--existing",
        "jobs",
    ])
    .await;
    assert!(connected.contains("Connected host client 'worker' to 'main' on 127.0.0.1:29543"));
    assert!(connected.contains("hatago db url main --host-client worker"));
    let shown = db(&["show", "main"]).await;
    assert!(shown.contains("Volume:     data\nLoopback:   127.0.0.1:29543"));
    assert!(shown.split_whitespace().collect::<Vec<_>>().ends_with(&[
        "CONSUMER", "TARGET", "DATABASE", "STATUS", "worker", "host", "client", "jobs", "ready"
    ]));
    let url = db(&["url", "main", "--host-client", "worker"]).await;
    assert!(url == "postgresql://worker@127.0.0.1:29543/jobs\n");
    let disconnected = db(&["disconnect", "main", "--host-client", "worker"]).await;
    assert!(disconnected.contains("Disconnected host client 'worker' from 'main'"));
    for output in [connected, shown, disconnected] {
        assert!(!output.contains("postgresql://"));
    }
    server.abort();
}
