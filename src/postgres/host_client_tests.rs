use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::{
    progress_tests::{call, connect, finished, fixture_with_router, operation, sql_sent},
    test_runtime::PausedRemoval,
    *,
};
use crate::store::FakeStateStore;

const HOST_CONNECTIONS: &str = "/databases/provider/host-connections";

struct Server {
    router: Router,
    state: AppState<FakeStateStore>,
    docker: Arc<PausedRemoval>,
}

impl Server {
    async fn running() -> Self {
        let docker = Arc::new(PausedRemoval {
            postgres_ready: true,
            ..Default::default()
        });
        let (router, state) = fixture_with_router(docker.clone()).await;
        let event = operation(
            &state,
            Operation::Provision {
                id: "provider".into(),
                recreate: false,
            },
        )
        .await;
        assert_eq!(event.status, "completed");
        Self {
            router,
            state,
            docker,
        }
    }

    async fn task(&self, method: &str, path: &str, body: Option<Value>, expected: &str) -> Value {
        let (status, accepted) = call(&self.router, method, path, body).await;
        assert_eq!(status, StatusCode::ACCEPTED, "{accepted}");
        let event = finished(&self.state, accepted["task_id"].as_str().unwrap()).await;
        assert_eq!(event.status, expected, "{:?}", event.error);
        accepted
    }

    async fn connect(&self, body: Value) -> Connection {
        let accepted = self
            .task("POST", HOST_CONNECTIONS, Some(body), "completed")
            .await;
        let c = self.get(accepted["connection_id"].as_str().unwrap()).await;
        assert_eq!(c.status, "ready");
        assert!(c.task_id.is_none());
        c
    }

    async fn get(&self, id: &str) -> Connection {
        connection(&self.state.store, "provider", id).await.unwrap()
    }

    async fn disconnect(&self, id: &str, expected: &str) -> Connection {
        self.task(
            "DELETE",
            &format!("/databases/provider/connections/{id}"),
            None,
            expected,
        )
        .await;
        self.get(id).await
    }

    async fn port(&self) -> Option<u16> {
        database(&self.state.store, "provider")
            .await
            .unwrap()
            .0
            .native_port
    }

    fn ports(&self) -> serde_yaml::Value {
        let projects = self.docker.inner.projects.lock().unwrap();
        let doc: serde_yaml::Value = serde_yaml::from_str(&projects[0].yaml).unwrap();
        doc["services"]["database"]["ports"].clone()
    }
}

#[tokio::test]
async fn host_client_gets_only_a_restricted_loopback_login() {
    let server = Server::running().await;
    let c = server
        .connect(json!({"name": "sewa-controller", "database": {"new": "sewa_controller"}}))
        .await;
    let store = &server.state.store;
    assert!(c.consumer_application_id.is_empty() && c.variable.is_empty() && !c.native);
    assert!(c.application_id().is_none() && c.uses_loopback());
    assert!(!active_reference(store, "").await.unwrap());
    assert!(!managed_variable(store, "", "").await.unwrap());
    let (definition, app) = database(store, "provider").await.unwrap();
    assert_eq!(app.network_policy, NetworkPolicy::private());
    let port = definition.native_port.unwrap();
    assert_eq!(reserved_ports(store).await.unwrap(), [port]);
    assert_eq!(
        server.ports(),
        serde_yaml::to_value([format!("127.0.0.1:{port}:5432")]).unwrap()
    );
    let sent = sql_sent(&server.docker);
    assert!(sent.iter().any(|sql| sql.contains(&format!(
        "CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION",
        c.role
    ))));
    assert!(
        sent.iter()
            .any(|sql| sql.contains(r#"REVOKE ALL ON DATABASE "sewa_controller" FROM PUBLIC"#))
    );

    let (_, detail) = call(&server.router, "GET", "/databases/provider", None).await;
    assert_eq!(detail["loopback_port"], port);
    let view = &detail["connections"][0];
    assert_eq!(view["kind"], "host_client");
    assert_eq!(view["host_client"], "sewa-controller");
    assert_eq!(view["consumer_application_id"], "");
    assert_eq!(view["variable"], "");
    assert!(!detail.to_string().contains(&c.password));
    let request = Request::post(format!("/databases/provider/connections/{}/reveal", c.id))
        .header("authorization", "Bearer fixture-key")
        .body(Body::empty())
        .unwrap();
    let response = server.router.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 1 << 20).await.unwrap()).unwrap();
    assert!(
        body["url"]
            == format!(
                "postgresql://{}:{}@127.0.0.1:{port}/sewa_controller",
                c.role, c.password
            )
    );
    let unbound = Database {
        native_port: None,
        ..definition
    };
    assert!(matches!(
        url(&c, &unbound),
        Err(Error::Conflict(message)) if message == "Loopback database endpoint is not ready"
    ));
    let (status, _) = call(
        &server.router,
        "DELETE",
        "/databases/provider",
        Some(json!({"confirm_name": "provider"})),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    let revoked = server.disconnect(&c.id, "completed").await;
    assert_eq!(revoked.status, "revoked");
    assert!(revoked.sql_revoked && revoked.task_id.is_none());
    assert!(sql_sent(&server.docker).iter().any(|sql| {
        sql.contains(&format!("ALTER ROLE {} NOLOGIN PASSWORD NULL", c.role))
            && sql.contains("pg_terminate_backend")
    }));
    assert!(server.ports().is_null());
    assert_eq!(server.port().await, None);
    assert!(!active_reference(store, "provider").await.unwrap());
    let next = server.connect(json!({"name": "sewa-controller"})).await;
    assert_eq!(next.database, format!("db_{}", next.id));
    assert_ne!(next.role, c.role);
}

#[tokio::test]
async fn loopback_port_survives_lifecycle_and_other_connections() {
    let server = Server::running().await;
    let first = server.connect(json!({"name": "first"})).await;
    let port = server.port().await.unwrap();
    let second = server.connect(json!({"name": "second"})).await;
    assert_eq!(server.port().await, Some(port));
    server.disconnect(&first.id, "completed").await;
    for action in ["stop", "start", "restart"] {
        operate(&server.state, "provider", action, false)
            .await
            .unwrap();
        assert_eq!(server.port().await, Some(port));
    }
    server
        .task("POST", "/databases/provider/redeploy", None, "completed")
        .await;
    let (status, _) = call(
        &server.router,
        "PUT",
        "/databases/provider/backups/settings",
        Some(json!({"keep_days": 11})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(server.port().await, Some(port));
    assert_eq!(server.ports()[0], format!("127.0.0.1:{port}:5432"));

    let mut native = tests::reference("ready");
    native.native = true;
    CONNECTIONS
        .upsert(&server.state.store, &native)
        .await
        .unwrap();
    server.disconnect(&second.id, "completed").await;
    assert_eq!(server.port().await, Some(port));
    assert_eq!(server.ports()[0], format!("127.0.0.1:{port}:5432"));
}

#[tokio::test]
async fn host_client_joins_an_application_database_through_the_shared_owner() {
    let server = Server::running().await;
    let app = connect(
        &server.router,
        &server.state,
        "consumer",
        json!({"new": "shared"}),
    )
    .await;
    server.docker.answers.lock().unwrap().push((
        "SELECT r.rolname, r.rolsuper".into(),
        format!("{}|f", app.role),
    ));
    let host = server
        .connect(json!({"name": "worker", "database": {"existing": "shared"}}))
        .await;
    let owner = host.owner.unwrap();
    assert!(
        sql_sent(&server.docker)
            .iter()
            .any(|sql| sql.contains(&format!("GRANT {owner} TO {}", host.role)))
    );
    server.docker.answers.lock().unwrap().push((
        "SELECT d.datname, r.rolname".into(),
        format!("shared|{owner}"),
    ));
    let (_, list) = call(&server.router, "GET", "/databases/provider/databases", None).await;
    assert_eq!(
        list,
        json!([{"name": "shared", "standalone": false, "consumers": ["consumer"], "host_clients": ["worker"]}])
    );
    let (_, provider) = database(&server.state.store, "provider").await.unwrap();
    assert_eq!(
        provider.network_policy,
        NetworkPolicy::Private {
            consumers: vec!["consumer".into()]
        }
    );
    server.disconnect(&host.id, "completed").await;
    assert_eq!(server.port().await, None);
    assert_eq!(server.get(&app.id).await.status, "ready");
}

#[tokio::test]
async fn host_client_names_are_strict_and_reserved_until_revoked() {
    let server = Server::running().await;
    for name in [
        "",
        " ",
        " app",
        "app ",
        ".svc",
        "a.b",
        "-svc",
        "_svc",
        "A",
        "é",
        &"a".repeat(64),
    ] {
        let (status, _) = call(
            &server.router,
            "POST",
            HOST_CONNECTIONS,
            Some(json!({"name": name})),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{name}");
    }
    for body in [
        json!({"name": "app", "port": 5432}),
        json!({"name": "app", "variable": "URL"}),
    ] {
        let (status, _) = call(&server.router, "POST", HOST_CONNECTIONS, Some(body)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    }
    let name = format!("1-_{}", "x".repeat(60));
    let mut c = server.connect(json!({"name": name})).await;
    for status in ["connecting", "applying", "ready", "failed", "revoking"] {
        c.status = status.into();
        CONNECTIONS.upsert(&server.state.store, &c).await.unwrap();
        let (code, _) = call(
            &server.router,
            "POST",
            HOST_CONNECTIONS,
            Some(json!({"name": name})),
        )
        .await;
        assert_eq!(code, StatusCode::CONFLICT, "{status}");
    }
}

#[tokio::test]
async fn failed_loopback_deploy_releases_the_port_and_allows_disconnect() {
    let server = Server::running().await;
    server
        .docker
        .fail_next_deploy
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let request = json!({"name": "controller", "database": {"new": "events"}});
    let accepted = server
        .task("POST", HOST_CONNECTIONS, Some(request.clone()), "failed")
        .await;
    let id = accepted["connection_id"].as_str().unwrap();
    let c = server.get(id).await;
    assert_eq!(c.status, "failed");
    assert!(c.has_database());
    assert_eq!(server.port().await, None);
    assert!(server.ports().is_null());
    let (code, error) = call(&server.router, "POST", HOST_CONNECTIONS, Some(request)).await;
    assert_eq!(code, StatusCode::CONFLICT);
    let message = error["error"].as_str().unwrap();
    assert!(message.contains("Disconnect") && message.contains("--existing events"));
    assert_eq!(server.disconnect(id, "completed").await.status, "revoked");
    server.docker.answers.lock().unwrap().push((
        "SELECT r.rolname, r.rolsuper".into(),
        format!("{}|f", c.role),
    ));
    let retry = server
        .connect(json!({"name": "controller", "database": {"existing": "events"}}))
        .await;
    assert_ne!(retry.role, c.role);
}

#[tokio::test]
async fn stopped_provider_keeps_the_revocation_guard_until_sql_succeeds() {
    let server = Server::running().await;
    let c = server.connect(json!({"name": "controller"})).await;
    let port = server.port().await;
    operate(&server.state, "provider", "stop", false)
        .await
        .unwrap();
    let pending = server.disconnect(&c.id, "failed").await;
    assert_eq!(pending.status, "revoking");
    assert!(!pending.sql_revoked);
    let store = &server.state.store;
    finish_connection(store, &c.id, true).await.unwrap();
    finish_connection(store, &c.id, false).await.unwrap();
    assert_eq!(server.get(&c.id).await.status, "revoking");
    assert!(active_reference(store, "provider").await.unwrap());
    assert_eq!(server.port().await, port);
    operate(&server.state, "provider", "start", false)
        .await
        .unwrap();
    assert_eq!(
        server.disconnect(&c.id, "completed").await.status,
        "revoked"
    );
    finish_connection(store, &c.id, true).await.unwrap();
    assert_eq!(server.get(&c.id).await.status, "revoked");
    assert_eq!(server.port().await, None);
}

#[tokio::test]
async fn imports_use_the_host_login_and_keep_the_client_name_after_disconnect() {
    let server = Server::running().await;
    let c = server.connect(json!({"name": "controller"})).await;
    let path = format!("/databases/provider/connections/{}/import", c.id);
    let dump = std::env::temp_dir().join(format!("{}.dump", c.id));
    std::fs::write(&dump, b"PGDMP fixture").unwrap();
    server
        .task(
            "POST",
            &format!("{path}-path"),
            Some(json!({"path": dump})),
            "completed",
        )
        .await;
    std::fs::remove_file(dump).unwrap();
    let request = Request::post(path)
        .header("authorization", "Bearer fixture-key")
        .header("content-type", "application/octet-stream")
        .body(Body::from("PGDMP fixture"))
        .unwrap();
    let response = server.router.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let accepted: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 1 << 20).await.unwrap()).unwrap();
    let event = finished(&server.state, accepted["task_id"].as_str().unwrap()).await;
    assert_eq!(event.status, "completed");
    let restored = server
        .docker
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|request| {
            matches!(request, runtime::Request::Restore { role, database, .. }
            if role == &c.role && database == &c.database)
        })
        .count();
    assert_eq!(restored, 2);
    server.disconnect(&c.id, "completed").await;
    let (_, imports) = call(&server.router, "GET", "/databases/provider/imports", None).await;
    assert_eq!(imports.as_array().unwrap().len(), 2);
    for import in imports.as_array().unwrap() {
        assert_eq!(import["consumer_application_id"], "");
        assert_eq!(import["connection_id"], c.id);
        assert_eq!(import["consumer_name"], "controller");
        assert_eq!(import["imported_objects"], 3);
    }
}

#[tokio::test]
async fn mcp_lists_and_inspects_a_server_with_a_host_client() {
    use crate::agent_tests::{host_agent_key, rpc};
    let server = Server::running().await;
    let c = server.connect(json!({"name": "controller"})).await;
    let key = host_agent_key(&server.state.store).await;
    for (name, args) in [
        ("list_databases", json!({})),
        ("get_database", json!({"id": "provider"})),
    ] {
        let (_, reply) = rpc(
            &server.router,
            &key,
            "tools/call",
            json!({"name": name, "arguments": args}),
        )
        .await;
        assert_eq!(reply["result"]["isError"], false);
        let content = reply["result"]["content"][0]["text"].as_str().unwrap();
        assert!(!content.contains(&c.password));
        let value: Value = serde_json::from_str(content).unwrap();
        if name == "get_database" {
            assert_eq!(value["connections"][0]["consumer_application_id"], "");
            assert_eq!(value["connections"][0]["host_client"], "controller");
        } else {
            assert_eq!(value[0]["id"], "provider");
        }
    }
}
