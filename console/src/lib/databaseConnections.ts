import type { App, ConsumerDatabase, DatabaseConnection } from "./types.js";

type ConsumerRef = Pick<DatabaseConnection, "consumer_application_id" | "kind" | "host_client">;

export function validHostClientName(name: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,62}$/.test(name);
}

export function isHostClient(connection: Pick<DatabaseConnection, "kind">): boolean {
  return connection.kind === "host_client";
}

export function connectionName(connection: ConsumerRef, apps: Pick<App, "id" | "name">[]): string {
  if (isHostClient(connection)) return connection.host_client || "Host client";
  return apps.find((app) => app.id === connection.consumer_application_id)?.name ?? "Removed application";
}

export function importDestinationLabel(connection: ConsumerRef & Pick<DatabaseConnection, "database">, apps: Pick<App, "id" | "name">[]): string {
  return `${connection.database} (${connectionName(connection, apps)}, ${isHostClient(connection) ? "Host client" : "Application"})`;
}

export function importConsumerName(item: { connection_id: string; consumer_application_id: string; consumer_name: string | null }, apps: Pick<App, "id" | "name">[]): string {
  return item.consumer_name
    ?? apps.find((app) => app.id === item.consumer_application_id)?.name
    ?? (item.connection_id ? "Removed consumer" : "No consumer");
}

export function databaseUsage(database: Pick<ConsumerDatabase, "consumers" | "host_clients">, apps: Pick<App, "id" | "name">[]): string {
  const names = [
    ...database.consumers.map((id) => apps.find((app) => app.id === id)?.name ?? "a removed application"),
    ...database.host_clients,
  ];
  return names.length ? `used by ${names.join(", ")}` : "not connected";
}

export function usesLoopback(connection: ConsumerRef, apps: Pick<App, "id" | "runtime">[]): boolean {
  return isHostClient(connection)
    || apps.find((app) => app.id === connection.consumer_application_id)?.runtime?.kind === "native";
}

export function closesLoopback(connection: DatabaseConnection, connections: DatabaseConnection[], apps: Pick<App, "id" | "runtime">[]): boolean {
  return usesLoopback(connection, apps)
    && !connections.some((other) => other.id !== connection.id && ["applying", "ready"].includes(other.status) && usesLoopback(other, apps));
}

export function connectionOperationLabel(path: string, method: string): "Connecting" | "Disconnecting" | null {
  if (!/\/(host-)?connections(\/|$)/.test(path)) return null;
  return method === "DELETE" ? "Disconnecting" : "Connecting";
}
