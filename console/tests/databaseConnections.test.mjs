import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { defaultDatabaseName, validDatabaseName } from "../src/lib/databaseName.ts";
import { abortableConnectionStep, closesLoopback, connectionName, connectionOperationLabel, connectionPassword, connectionRequest, consumerErrors, consumerType, databaseUsage, importConsumerName, importDestinationLabel, maskedConnectionUrl, opensLoopback, validHostClientName } from "../src/lib/databaseConnections.ts";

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

test("only the first loopback consumer needs a PostgreSQL restart", () => {
  for (const [connection, type] of [
    [host("a", "agent"), "Host client"],
    [application("b", "worker"), "Native process"],
    [application("c", "web"), "Container"],
  ]) {
    assert.equal(consumerType(connection, apps), type);
    assert.equal(opensLoopback(type, null), type !== "Container");
    assert.equal(opensLoopback(type, 28749), false);
  }
});

test("the URL mask preserves the full role and database and only names known endpoints", () => {
  const role = "role_" + "x".repeat(58);
  const connection = { role, database: "events_archive" };
  const hidden = `postgresql://${role}:••••••••@…/events_archive`;
  for (const type of ["Host client", "Native process"]) {
    assert.equal(maskedConnectionUrl(connection, type, null), hidden);
    assert.equal(maskedConnectionUrl(connection, type, 28749), hidden.replace("…", "127.0.0.1:28749"));
  }
  assert.equal(maskedConnectionUrl(connection, "Container", 28749), hidden);
  assert.equal(maskedConnectionUrl(connection, "Container", null), hidden);
});

test("password copy decodes the URL password exactly once", () => {
  for (const value of ["plain", "a@b:/#%? +", "a%40b", "桜"]) {
    assert.equal(connectionPassword(`postgresql://role:${encodeURIComponent(value)}@localhost:5432/db`), value);
  }
  assert.throws(() => connectionPassword("not a URL"), TypeError);
  assert.throws(() => connectionPassword("postgresql://role:%zz@localhost/db"), URIError);
});

test("cancelling a pending reveal settles before the response and prevents a clipboard write", async () => {
  const controller = new AbortController();
  const { signal } = controller;
  const reveal = Promise.withResolvers();
  const writes = [];
  const copying = abortableConnectionStep(signal, () => reveal.promise)
    .then((url) => writes.push(url));
  controller.abort();
  await assert.rejects(copying, { name: "AbortError" });
  assert.equal(getEventListeners(signal, "abort").length, 0);
  reveal.resolve("late response");
  await assert.rejects(abortableConnectionStep(signal, async () => writes.push("retry")), { name: "AbortError" });
  assert.deepEqual(writes, []);
});

test("cancelling a pending clipboard prompt settles before a late success or denial", async () => {
  for (const outcome of ["resolve", "reject"]) {
    const controller = new AbortController();
    const { signal } = controller;
    const write = Promise.withResolvers();
    const copying = abortableConnectionStep(signal, () => write.promise);
    assert.equal(getEventListeners(signal, "abort").length, 1);
    controller.abort();
    await assert.rejects(copying, { name: "AbortError" });
    assert.equal(getEventListeners(signal, "abort").length, 0);
    write[outcome]();
  }
});

test("a connection step checks cancellation after completion and releases its listener on every exit", async () => {
  const controller = new AbortController();
  const { signal } = controller;
  assert.equal(await abortableConnectionStep(signal, async () => "ready"), "ready");
  assert.equal(getEventListeners(signal, "abort").length, 0);
  await assert.rejects(abortableConnectionStep(signal, async () => { throw new Error("denied"); }), /denied/);
  assert.equal(getEventListeners(signal, "abort").length, 0);
  const completed = abortableConnectionStep(signal, async () => "ready");
  controller.abort();
  await assert.rejects(completed, { name: "AbortError" });
});

const draft = {
  kind: "application", applicationId: "web", variable: "READER_URL", clientName: "reader",
  mode: "new", databaseName: null, existing: "events",
};

test("only the active consumer fields are validated, including duplicate and failed clients", () => {
  const held = host("a", "reader");
  const client = { ...draft, kind: "host_client", applicationId: "", variable: "!" };
  assert.deepEqual(consumerErrors(client, apps, []), {});
  for (const clientName of ["", "Upper", "reader!"]) {
    assert.ok(consumerErrors({ ...client, clientName }, apps, []).client);
  }
  assert.match(consumerErrors(client, apps, [held]).client, /already/);
  assert.match(consumerErrors(client, apps, [{ ...held, status: "failed" }]).client, /Disconnect/);
  assert.ok(consumerErrors({ ...draft, applicationId: "gone" }, apps, []).application);
  for (const variable of ["", "URL NAME", "1url", "name-with-dash"]) {
    assert.ok(consumerErrors({ ...draft, variable }, apps, []).variable);
  }
  assert.ok(!Object.values(consumerErrors({ ...draft, variable: "_URL_2" }, apps, [held])).some(Boolean));
});

test("the request includes only the active consumer and database drafts", () => {
  for (const mode of ["new", "existing"]) {
    const database = mode === "new" ? { new: "custom_name" } : { existing: "events" };
    assert.deepEqual(connectionRequest("pg", { ...draft, mode }, "custom_name"), {
      path: "/databases/pg/connections", body: { consumer_application_id: "web", variable: "READER_URL", database },
    });
    assert.deepEqual(connectionRequest("pg", { ...draft, mode, kind: "host_client" }, "custom_name"), {
      path: "/databases/pg/host-connections", body: { name: "reader", database },
    });
  }
});
