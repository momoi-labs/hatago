import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultDatabaseName, validDatabaseName } from "../src/lib/databaseName.ts";
import { closesLoopback, connectionName, connectionOperationLabel, databaseUsage, importConsumerName, importDestinationLabel, validHostClientName } from "../src/lib/databaseConnections.ts";

const apps = [
  { id: "web", name: "mochi-cut", runtime: { kind: "container" } },
  { id: "worker", name: "worker", runtime: { kind: "native" } },
];
const application = (id, consumer) => ({ id, kind: "application", consumer_application_id: consumer, status: "ready" });
const host = (id, name) => ({ id, kind: "host_client", host_client: name, consumer_application_id: "", status: "ready" });

test("a Host client name follows the daemon's rule", () => {
  for (const name of ["sewa-controller", "2048", "a", "a_b-c", "x".repeat(63)]) {
    assert.ok(validHostClientName(name), name);
    assert.ok(validDatabaseName(defaultDatabaseName(name)), name);
  }
  for (const name of ["", "-a", "_a", "Sewa", "sewa.service", "a b", "x".repeat(64)]) {
    assert.equal(validHostClientName(name), false, name);
  }
});

test("a connection is named after its Application or its Host client", () => {
  assert.equal(connectionName(application("1", "web"), apps), "mochi-cut");
  assert.equal(connectionName(application("1", "gone"), apps), "Removed application");
  assert.equal(connectionName(host("2", "sewa-controller"), apps), "sewa-controller");
});

test("import destinations tell an Application from a Host client with the same name and database", () => {
  const named = [{ id: "sewa", name: "sewa-controller" }];
  const database = "sewa_controller";
  assert.equal(importDestinationLabel({ ...application("1", "sewa"), database }, named), "sewa_controller (sewa-controller, Application)");
  assert.equal(importDestinationLabel({ ...host("2", "sewa-controller"), database }, named), "sewa_controller (sewa-controller, Host client)");
});

test("only an import without a connection has no consumer", () => {
  const item = { connection_id: "", consumer_application_id: "", consumer_name: null };
  assert.equal(importConsumerName(item, apps), "No consumer");
  assert.equal(importConsumerName({ ...item, connection_id: "2" }, apps), "Removed consumer");
  assert.equal(importConsumerName({ ...item, connection_id: "2", consumer_name: "sewa-controller" }, apps), "sewa-controller");
});

test("a database lists Applications and Host clients", () => {
  assert.equal(databaseUsage({ consumers: ["web", "gone"], host_clients: ["sewa-controller"] }, apps), "used by mochi-cut, a removed application, sewa-controller");
  assert.equal(databaseUsage({ consumers: [], host_clients: [] }, apps), "not connected");
});

test("the last loopback connection closes the port", () => {
  const client = host("2", "sewa-controller");
  assert.ok(closesLoopback(client, [client, application("1", "web")], apps));
  assert.equal(closesLoopback(client, [client, application("3", "worker")], apps), false);
  assert.equal(closesLoopback(client, [client, host("4", "other")], apps), false);
  assert.equal(closesLoopback(client, [client, { ...host("4", "other"), status: "applying" }], apps), false);
  for (const status of ["revoked", "failed"]) {
    assert.ok(closesLoopback(client, [client, { ...host("4", "other"), status }], apps), status);
  }
  assert.equal(closesLoopback(application("1", "web"), [application("1", "web")], apps), false);
});

test("both connection routes label their operation", () => {
  assert.equal(connectionOperationLabel("/databases/a/host-connections", "POST"), "Connecting");
  assert.equal(connectionOperationLabel("/databases/a/connections", "POST"), "Connecting");
  assert.equal(connectionOperationLabel("/databases/a/connections/b", "DELETE"), "Disconnecting");
  assert.equal(connectionOperationLabel("/databases/a/redeploy", "POST"), null);
});
