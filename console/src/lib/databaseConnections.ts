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

type ConsumerType = "Host client" | "Native process" | "Container";

export function consumerType(connection: ConsumerRef, apps: Pick<App, "id" | "runtime">[]): ConsumerType {
  if (isHostClient(connection)) return "Host client";
  return usesLoopback(connection, apps) ? "Native process" : "Container";
}

export function opensLoopback(type: ConsumerType, port: number | null): boolean {
  return port === null && type !== "Container";
}

export function maskedConnectionUrl(connection: Pick<DatabaseConnection, "role" | "database">, type: ConsumerType, port: number | null): string {
  const endpoint = type !== "Container" && port !== null ? `127.0.0.1:${port}` : "…";
  return `postgresql://${connection.role}:••••••••@${endpoint}/${connection.database}`;
}

export function connectionPassword(url: string): string {
  return decodeURIComponent(new URL(url).password);
}

export async function abortableConnectionStep<T>(signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
  });
  signal.addEventListener("abort", abort, { once: true });
  try {
    const result = await Promise.race([start(), cancelled]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export type ConnectionDraft = {
  kind: DatabaseConnection["kind"];
  applicationId: string;
  variable: string;
  clientName: string;
  mode: "new" | "existing";
  databaseName: string | null;
  existing: string;
};

export function consumerErrors(draft: ConnectionDraft, apps: Pick<App, "id">[], connections: DatabaseConnection[]) {
  if (draft.kind === "application") {
    return {
      application: apps.some((app) => app.id === draft.applicationId) ? undefined : "Choose an application.",
      variable: /^[A-Za-z_][A-Za-z0-9_]*$/.test(draft.variable) ? undefined
        : "Start with a letter or underscore. Use letters, digits and underscores.",
    };
  }
  const name = draft.clientName;
  const holder = connections.find((connection) => isHostClient(connection) && connection.host_client === name);
  if (!name) return { client: "Enter a client name." };
  if (!validHostClientName(name)) return { client: "Start with a lowercase letter or digit. Use up to 63 lowercase letters, digits, hyphens or underscores." };
  if (holder?.status === "failed") return { client: `A failed connection holds ${name}. Disconnect it first.` };
  if (holder) return { client: `${name} already has a connection on this server. Choose another name.` };
  return {};
}

export function connectionRequest(serverId: string, draft: ConnectionDraft, newName: string) {
  const database = draft.mode === "new" ? { new: newName } : { existing: draft.existing };
  return draft.kind === "host_client"
    ? { path: `/databases/${serverId}/host-connections`, body: { name: draft.clientName, database } }
    : { path: `/databases/${serverId}/connections`, body: { consumer_application_id: draft.applicationId, variable: draft.variable, database } };
}
