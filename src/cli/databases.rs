use std::time::Duration;

use clap::{Args, Subcommand};
use reqwest::Method;
use serde_json::{Value, json};

use super::{Api, segment, str};

#[derive(Args)]
pub struct ConnectionArgs {
    #[arg(
        long,
        required_unless_present = "host_client",
        conflicts_with = "host_client",
        help = "The Application that connects"
    )]
    app: Option<String>,
    #[arg(
        long,
        value_name = "CLIENT",
        conflicts_with_all = ["app", "variable"],
        help = "A service on this Host outside Hatago"
    )]
    host_client: Option<String>,
    #[arg(
        long,
        value_name = "VAR",
        help = "Application Variable for the URL (default: DATABASE_URL)"
    )]
    variable: Option<String>,
}

enum Client {
    Application {
        name: String,
        id: String,
        variable: String,
    },
    Host(String),
}

impl ConnectionArgs {
    async fn resolve(self, api: &Api) -> anyhow::Result<Client> {
        if let Some(name) = self.host_client {
            return Ok(Client::Host(name));
        }
        let name = self
            .app
            .ok_or_else(|| anyhow::anyhow!("Choose --app or --host-client"))?;
        let app = api.application(&name).await?;
        Ok(Client::Application {
            name,
            id: str(&app, "id").to_owned(),
            variable: self.variable.unwrap_or_else(|| "DATABASE_URL".into()),
        })
    }
}

#[derive(Subcommand)]
pub enum DbCommand {
    /// List managed PostgreSQL databases
    List,
    /// Show a database and its connections
    Show {
        /// Database name
        name: String,
    },
    /// Create a managed PostgreSQL database and wait until it is ready
    Create {
        /// Database name
        #[arg(long)]
        name: String,
        /// PostgreSQL major version: 16, 17, 18 or 19 (default: 19)
        #[arg(long, default_value_t = 19)]
        major: u16,
        /// Name of a custom image to run instead of the official one, for
        /// example one that installs an extension
        #[arg(long)]
        image: Option<String>,
    },
    /// Recreate the database container; the data stays
    Redeploy {
        /// Database name
        name: String,
    },
    /// Remove a database; its data stays unless --delete-data is given
    Remove {
        /// Database name
        name: String,
        /// Permanently delete the stored data too
        #[arg(long)]
        delete_data: bool,
        /// Do not ask first
        #[arg(long)]
        force: bool,
    },
    #[command(about = "Give an Application or Host client a database login")]
    Connect {
        /// Database name
        name: String,
        #[command(flatten)]
        client: ConnectionArgs,
        /// Name the new database the connection gets (default: generated)
        #[arg(long, value_name = "DB", conflicts_with = "existing")]
        database: Option<String>,
        /// Use a database already on this server instead of a new one
        #[arg(long, value_name = "DB")]
        existing: Option<String>,
    },
    #[command(about = "Revoke an Application or Host client connection")]
    Disconnect {
        /// Database name
        name: String,
        #[command(flatten)]
        client: ConnectionArgs,
    },
    /// Print a ready connection's URL, password included
    Url {
        /// Database name
        name: String,
        #[command(flatten)]
        client: ConnectionArgs,
    },
    /// Back up a server, restore it to a point in time, and verify its backups
    Backup {
        #[command(subcommand)]
        command: super::backups::BackupCommand,
    },
}

pub async fn run(command: DbCommand) -> anyhow::Result<()> {
    let api = Api::connect()?;
    match command {
        DbCommand::List => {
            let apps = api.get("/apps", "List failed").await?;
            let databases: Vec<_> = apps
                .as_array()
                .into_iter()
                .flatten()
                .filter(|app| !app["managed_postgres"].is_null())
                .collect();
            if databases.is_empty() {
                println!("No databases.");
                return Ok(());
            }
            println!("{:<24} {:<12} STATUS", "NAME", "POSTGRESQL");
            for app in databases {
                println!(
                    "{:<24} {:<12} {}",
                    str(app, "name"),
                    app["managed_postgres"]["major"].to_string(),
                    str(app, "status")
                );
            }
        }
        DbCommand::Show { name } => {
            let id = database_id(&api, &name).await?;
            let detail = api
                .get(&format!("/databases/{}", segment(&id)), "Show failed")
                .await?;
            let apps = api.get("/apps", "List failed").await?;
            println!("Name:       {name}");
            println!("PostgreSQL: {}", detail["major"]);
            println!(
                "Status:     {} ({})",
                str(&detail, "status"),
                str(&detail, "readiness")
            );
            println!("Volume:     {}", str(&detail, "volume"));
            if let Some(port) = detail["loopback_port"].as_u64() {
                println!("Loopback:   127.0.0.1:{port}");
            }
            let connections: Vec<_> = detail["connections"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|c| c["status"].as_str() != Some("revoked"))
                .collect();
            if connections.is_empty() {
                println!("No connections.");
                return Ok(());
            }
            println!();
            println!(
                "{:<24} {:<20} {:<24} STATUS",
                "CONSUMER", "TARGET", "DATABASE"
            );
            for connection in connections {
                let (consumer, target) = match connection["host_client"].as_str() {
                    Some(name) => (name, "host client"),
                    None => {
                        let id = str(connection, "consumer_application_id");
                        let app = apps
                            .as_array()
                            .into_iter()
                            .flatten()
                            .find(|app| app["id"].as_str() == Some(id))
                            .map_or(id, |app| str(app, "name"));
                        (app, str(connection, "variable"))
                    }
                };
                println!(
                    "{:<24} {:<20} {:<24} {}",
                    consumer,
                    target,
                    str(connection, "database"),
                    str(connection, "status")
                );
            }
        }
        DbCommand::Create { name, major, image } => {
            let custom_image = match &image {
                Some(image) => Some(custom_image_id(&api, image).await?),
                None => None,
            };
            let accepted = api
                .send(
                    Method::POST,
                    "/databases",
                    Some(json!({"name": name, "major": major, "custom_image": custom_image})),
                    "Create failed",
                )
                .await?;
            println!("Creating {name}…");
            super::wait_for_task(&api, &accepted, "Create failed").await?;
            println!("Created database '{name}' (PostgreSQL {major})");
        }
        DbCommand::Redeploy { name } => {
            let id = database_id(&api, &name).await?;
            let accepted = api
                .send(
                    Method::POST,
                    &format!("/databases/{}/redeploy", segment(&id)),
                    None,
                    "Redeploy failed",
                )
                .await?;
            println!("Recreating {name}…");
            super::wait_for_task(&api, &accepted, "Redeploy failed").await?;
            println!("Recreated database '{name}'");
        }
        DbCommand::Remove {
            name,
            delete_data,
            force,
        } => {
            let id = database_id(&api, &name).await?;
            let question = if delete_data {
                format!("Remove {name} and permanently delete its data?")
            } else {
                format!("Remove {name}? Its data stays.")
            };
            if !force && !super::confirm(&question)? {
                println!("Remove cancelled.");
                return Ok(());
            }
            let accepted = api
                .send(
                    Method::DELETE,
                    &format!("/databases/{}", segment(&id)),
                    Some(json!({"confirm_name": name, "delete_data": delete_data})),
                    "Remove failed",
                )
                .await?;
            super::wait_for_task(&api, &accepted, "Remove failed").await?;
            println!("Removed database '{name}'");
        }
        DbCommand::Connect {
            name,
            client,
            database,
            existing,
        } => {
            let id = database_id(&api, &name).await?;
            let client = client.resolve(&api).await?;
            let (route, mut body) = match &client {
                Client::Application { id, variable, .. } => (
                    "connections",
                    json!({
                        "consumer_application_id": id, "variable": variable
                    }),
                ),
                Client::Host(name) => ("host-connections", json!({"name": name})),
            };
            if let Some(database) = database {
                body["database"] = json!({"new": database});
            } else if let Some(existing) = existing {
                body["database"] = json!({"existing": existing});
            }
            let accepted = api
                .send(
                    Method::POST,
                    &format!("/databases/{}/{route}", segment(&id)),
                    Some(body),
                    "Connect failed",
                )
                .await?;
            if let Client::Application { name: app, .. } = &client {
                println!("Connecting {app} to {name}…");
            }
            super::wait_for_task(&api, &accepted, "Connect failed").await?;
            let detail = settle(&api, &id, str(&accepted, "connection_id"), "ready", None).await?;
            match client {
                Client::Application {
                    name: app,
                    variable,
                    ..
                } => println!("Connected '{app}' to '{name}' through {variable}"),
                Client::Host(client) => {
                    let port = detail["loopback_port"].as_u64().ok_or_else(|| {
                        anyhow::anyhow!("Loopback database endpoint is not ready")
                    })?;
                    println!("Connected host client '{client}' to '{name}' on 127.0.0.1:{port}");
                    println!(
                        "Run 'hatago db url {name} --host-client {client}' to reveal the connection URL."
                    );
                }
            }
        }
        DbCommand::Disconnect { name, client } => {
            let client = client.resolve(&api).await?;
            let (id, connection, earlier_task) = connection_id(&api, &name, &client).await?;
            let accepted = api
                .send(
                    Method::DELETE,
                    &format!(
                        "/databases/{}/connections/{}",
                        segment(&id),
                        segment(&connection)
                    ),
                    None,
                    "Disconnect failed",
                )
                .await?;
            super::wait_for_task(&api, &accepted, "Disconnect failed").await?;
            settle(&api, &id, &connection, "revoked", earlier_task.as_deref()).await?;
            match client {
                Client::Application { name: app, .. } => {
                    println!("Disconnected '{app}' from '{name}'")
                }
                Client::Host(client) => {
                    println!("Disconnected host client '{client}' from '{name}'")
                }
            }
        }
        DbCommand::Url { name, client } => {
            let client = client.resolve(&api).await?;
            let (id, connection, _) = connection_id(&api, &name, &client).await?;
            let revealed = api
                .send(
                    Method::POST,
                    &format!(
                        "/databases/{}/connections/{}/reveal",
                        segment(&id),
                        segment(&connection)
                    ),
                    None,
                    "Reveal failed",
                )
                .await?;
            println!("{}", str(&revealed, "url"));
        }
        DbCommand::Backup { command } => super::backups::run(&api, command).await?,
    }
    Ok(())
}

/// A database is an Application the Platform manages; it is named the same way.
/// The id of the custom image with this name. The Platform checks the rest.
async fn custom_image_id(api: &Api, name: &str) -> anyhow::Result<String> {
    let images = api.get("/custom-images", "Create failed").await?;
    images
        .as_array()
        .into_iter()
        .flatten()
        .find(|image| str(image, "name") == name)
        .map(|image| str(image, "id").to_owned())
        .ok_or_else(|| anyhow::anyhow!("Custom image '{name}' not found"))
}

pub(super) async fn database_id(api: &Api, name: &str) -> anyhow::Result<String> {
    let app = api.application(name).await.map_err(|error| {
        match error.downcast_ref::<super::NotFound>() {
            Some(_) => anyhow::anyhow!("Database '{name}' not found"),
            None => error,
        }
    })?;
    anyhow::ensure!(
        !app["managed_postgres"].is_null(),
        "'{name}' is an Application, not a database"
    );
    Ok(str(&app, "id").to_owned())
}

async fn settle(
    api: &Api,
    id: &str,
    connection: &str,
    goal: &str,
    earlier_task: Option<&str>,
) -> anyhow::Result<Value> {
    let path = format!("/databases/{}", segment(id));
    let started = tokio::time::Instant::now();
    loop {
        let detail = api.get(&path, "Show failed").await?;
        let current = detail["connections"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|c| c["id"].as_str() == Some(connection))
            .ok_or_else(|| anyhow::anyhow!("Connection not found"))?;
        let status = str(current, "status");
        if status == goal {
            return Ok(detail);
        }
        let child_task = current["task_id"]
            .as_str()
            .filter(|&task| Some(task) != earlier_task);
        if let Some(task) = child_task {
            super::task_outcome(api, task, "Applying the connection Variable failed").await?;
        }
        anyhow::ensure!(
            goal != "ready" || !matches!(status, "revoking" | "revoked"),
            "the connection was revoked before it became ready"
        );
        anyhow::ensure!(
            status != "failed",
            "the connection failed. Check 'hatago db show' and the console's Events"
        );
        anyhow::ensure!(
            child_task.is_some() || started.elapsed() < Duration::from_secs(300),
            "Timed out waiting for the connection to become {goal}"
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

async fn connection_id(
    api: &Api,
    name: &str,
    client: &Client,
) -> anyhow::Result<(String, String, Option<String>)> {
    let id = database_id(api, name).await?;
    let detail = api
        .get(&format!("/databases/{}", segment(&id)), "Show failed")
        .await?;
    let connection = find_connection(&detail, client).ok_or_else(|| match client {
        Client::Application {
            name: app,
            variable,
            ..
        } => anyhow::anyhow!("'{app}' has no connection to '{name}' through {variable}"),
        Client::Host(client) => {
            anyhow::anyhow!("Host client '{client}' has no connection to '{name}'")
        }
    })?;
    Ok((
        id,
        str(connection, "id").to_owned(),
        connection["task_id"].as_str().map(str::to_owned),
    ))
}

fn find_connection<'a>(detail: &'a Value, client: &Client) -> Option<&'a Value> {
    detail["connections"].as_array()?.iter().find(|c| {
        c["status"] != "revoked"
            && match client {
                Client::Application { id, variable, .. } => {
                    c["host_client"].is_null()
                        && c["consumer_application_id"] == *id
                        && c["variable"] == *variable
                }
                Client::Host(name) => c["host_client"] == *name,
            }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connection_commands_require_one_client_and_only_apps_take_variables() {
        use clap::Parser;
        for command in ["connect", "disconnect", "url"] {
            let parse = |args: &[&str]| {
                crate::Cli::try_parse_from(
                    ["hatago", "db", command, "main"]
                        .into_iter()
                        .chain(args.iter().copied()),
                )
            };
            assert!(parse(&["--host-client", "controller"]).is_ok());
            assert!(parse(&["--app", "blog"]).is_ok());
            assert!(parse(&["--app", "blog", "--variable", "CUSTOM_URL"]).is_ok());
            assert!(parse(&[]).is_err());
            assert!(parse(&["--host-client", "a", "--app", "b"]).is_err());
            assert!(parse(&["--host-client", "a", "--variable", "URL"]).is_err());
            assert!(parse(&["--host-client", "a", "--port", "5544"]).is_err());
            if command == "connect" {
                assert!(parse(&["--host-client", "a", "--database", "data"]).is_ok());
                assert!(parse(&["--host-client", "a", "--existing", "data"]).is_ok());
                assert!(
                    parse(&[
                        "--host-client",
                        "a",
                        "--existing",
                        "data",
                        "--database",
                        "data"
                    ])
                    .is_err()
                );
            }
        }
    }

    #[test]
    fn a_revoked_connection_is_not_the_one_found() {
        let detail = json!({"connections": [
            {"id": "old", "consumer_application_id": "a1", "variable": "DATABASE_URL", "status": "revoked"},
            {"id": "new", "consumer_application_id": "a1", "variable": "DATABASE_URL", "status": "ready"},
            {"id": "other", "consumer_application_id": "a2", "variable": "DATABASE_URL", "status": "ready"},
            {"id": "old_host", "host_client": "worker", "status": "revoked"},
            {"id": "host", "host_client": "worker", "status": "failed"},
        ]});
        let app = |variable: &str| Client::Application {
            name: "worker".into(),
            id: "a1".into(),
            variable: variable.into(),
        };
        assert_eq!(
            find_connection(&detail, &app("DATABASE_URL")).map(|c| c["id"].clone()),
            Some(json!("new"))
        );
        assert_eq!(find_connection(&detail, &app("OTHER_URL")), None);
        assert_eq!(
            find_connection(&detail, &Client::Host("worker".into())).unwrap()["id"],
            "host"
        );
        assert_eq!(
            find_connection(&detail, &Client::Host("missing".into())),
            None
        );
    }
}
