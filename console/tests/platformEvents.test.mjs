import assert from "node:assert/strict";
import { test } from "node:test";
import { eventActionLabel, eventSource, eventSubjectHref, filterEvents, eventUpdatedAt, matchesEventDateRange, pageItems } from "../src/lib/platformEvents.ts";

test("resource links target existing console pages by stable ID", () => {
  assert.equal(eventSubjectHref({ kind: "application", id: "app-123", name: "renamed" }), "/console/#app-app-123");
  assert.equal(eventSubjectHref({ kind: "virtual-machine", id: "env-123", name: "vm" }), "/console/#virtual-machine-env-123");
  assert.equal(eventSubjectHref({ kind: "custom-image", id: "image-123", name: "image" }), "/console/#custom-image-image-123");
  assert.equal(eventSubjectHref({ kind: "application", id: "old-id", name: "removed", available: false }), null);
  assert.equal(eventSubjectHref({ kind: "application", id: "", name: "failed creation" }), null);
});

test("a DNS record event is labelled but has no screen to link to yet", () => {
  const subject = { kind: "dns-record", id: "nas/A", name: "nas", available: true };
  assert.equal(eventSubjectHref(subject), null);
  assert.equal(eventActionLabel({ action: "create", subject }), "Create DNS record");
  assert.equal(eventActionLabel({ action: "configure", subject }), "Configure DNS record");
});

test("filters by resource or service and status, then orders newest first", () => {
  const events = [
    { id: "older", occurredAt: "2026-09-13T11:00:00Z", status: "completed", subject: { name: "photos", service: "database" } },
    { id: "newer", occurredAt: "2026-09-13T12:00:00Z", status: "failed", subject: { name: "photos", service: "server" } },
  ];
  assert.deepEqual(filterEvents(events, " PHOTOS ", "all").map(event => event.id), ["newer", "older"]);
  assert.deepEqual(filterEvents(events, "database", "completed").map(event => event.id), ["older"]);
  assert.deepEqual(filterEvents(events, "database", "failed"), []);
  assert.deepEqual(events.map(event => event.id), ["older", "newer"]);
});

test("the table orders and displays the last update while keeping start and finish", () => {
  const finished = { id: "finished", occurredAt: "2026-09-14T08:00:00Z", startedAt: "2026-09-14T08:00:00Z", finishedAt: "2026-09-14T08:05:00Z", updatedAt: "2026-09-14T08:05:00Z", status: "completed", subject: { name: "vm" } };
  const running = { id: "running", occurredAt: "2026-09-14T08:03:00Z", status: "running", subject: { name: "other" } };
  assert.equal(eventUpdatedAt(finished), finished.finishedAt);
  assert.deepEqual(filterEvents([running, finished], "", "all").map(event => event.id), ["finished", "running"]);
  assert.equal(finished.startedAt, "2026-09-14T08:00:00Z");
});

test("the pager keeps the ends and the current page's neighbours, with one gap per skip", () => {
  assert.deepEqual(pageItems(1, 1), [1]);
  assert.deepEqual(pageItems(1, 4), [1, 2, "gap", 4]);
  assert.deepEqual(pageItems(5, 9), [1, "gap", 4, 5, 6, "gap", 9]);
  assert.deepEqual(pageItems(9, 9), [1, "gap", 8, 9]);
});

test("platform work reads as what it does, and an unknown action never as undefined", () => {
  const platform = { kind: "platform", id: "prune", name: "Unused data" };
  assert.equal(eventActionLabel({ action: "prune", subject: platform }), "Remove unused data");
  assert.equal(eventSubjectHref(platform), "/console/#settings/backups/scheduled-tasks");
  assert.equal(eventActionLabel({ action: "archive", subject: { kind: "gadget", id: "g", name: "g" } }), "Archive gadget");
});

test("an event names MCP or an agent key as its source, and nothing for a person or the system", () => {
  assert.equal(eventSource({ actorKind: "agent", via: "mcp" }), "MCP");
  assert.equal(eventSource({ actorKind: "agent", via: "api" }), "Agent");
  assert.equal(eventSource({ actorKind: "person", via: "api" }), null);
  assert.equal(eventSource({ actorKind: "system" }), null);
  assert.equal(eventSource({}), null);
});

test("date ranges partition events into today, last 3 days, last 7 days, and older", () => {
  const now = new Date(2026, 11, 28, 15, 0, 0);
  const ts = (daysAgo, hour = 10) => new Date(2026, 11, 28 - daysAgo, hour, 0, 0).toISOString();

  assert.equal(matchesEventDateRange(ts(0), "today", now), true);
  assert.equal(matchesEventDateRange(ts(1), "today", now), false);

  assert.equal(matchesEventDateRange(ts(0), "3d", now), true);
  assert.equal(matchesEventDateRange(ts(2), "3d", now), true);
  assert.equal(matchesEventDateRange(ts(3), "3d", now), false);

  assert.equal(matchesEventDateRange(ts(6), "7d", now), true);
  assert.equal(matchesEventDateRange(ts(7), "7d", now), false);

  assert.equal(matchesEventDateRange(ts(6), "older", now), false);
  assert.equal(matchesEventDateRange(ts(7), "older", now), true);
  assert.equal(matchesEventDateRange(ts(30), "older", now), true);
});

test("date ranges use local calendar days across daylight-saving transitions", () => {
  const springNow = new Date(2026, 2, 9, 12, 0, 0);
  const mar6Late = new Date(2026, 2, 6, 23, 30, 0).toISOString();
  const mar7Early = new Date(2026, 2, 7, 0, 30, 0).toISOString();
  assert.equal(matchesEventDateRange(mar6Late, "3d", springNow), false);
  assert.equal(matchesEventDateRange(mar7Early, "3d", springNow), true);

  const fallNow = new Date(2026, 10, 2, 12, 0, 0);
  const oct30Late = new Date(2026, 9, 30, 23, 30, 0).toISOString();
  const oct31Early = new Date(2026, 9, 31, 0, 30, 0).toISOString();
  assert.equal(matchesEventDateRange(oct30Late, "3d", fallNow), false);
  assert.equal(matchesEventDateRange(oct31Early, "3d", fallNow), true);
});
