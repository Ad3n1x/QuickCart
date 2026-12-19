import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryDatabase } from "../helpers/memory-mongo.js";
import { dispatchNotification, inspectNotificationOutbox, skipNotification } from "../../server/src/services/notification-outbox.js";

function createDb() {
  const { state, collection } = createMemoryDatabase({ notification_outbox: [] });
  return { state, database: { collection } };
}

test("notification outbox sends once and does not repeat an accepted delivery", async () => {
  const { state, database } = createDb();
  let calls = 0;
  const request = { key: "order-status:1:ready:email", payload: { channel: "email", orderId: "1" }, send: async () => { calls++; return { messageId: "mail-1" }; } };
  const first = await dispatchNotification(database, request);
  const replay = await dispatchNotification(database, request);
  assert.equal(first.sent, true);
  assert.equal(replay.skipped, true);
  assert.equal(calls, 1);
  assert.equal(state.notification_outbox[0].state, "sent");
  assert.equal(state.notification_outbox[0].attempts, 1);
});

test("failed delivery is delayed with exponential backoff and can be retried after its due time", async () => {
  const { state, database } = createDb();
  let timestamp = Date.parse("2026-03-01T12:00:00.000Z"), calls = 0;
  const now = () => new Date(timestamp);
  const request = { key: "order-status:2:shipped:sms", payload: { channel: "sms", orderId: "2" }, now, send: async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error("provider unavailable"), { code: "PROVIDER_BUSY" });
    return { providerId: "msg-2" };
  } };
  const failed = await dispatchNotification(database, request);
  assert.equal(failed.failed, true);
  assert.equal(state.notification_outbox[0].state, "failed");
  assert.equal(state.notification_outbox[0].lastErrorCode, "PROVIDER_BUSY");
  const due = new Date(state.notification_outbox[0].nextAttemptAt).getTime();
  assert.equal(due, timestamp + 60_000);
  assert.equal((await dispatchNotification(database, request)).skipped, true);
  assert.equal(calls, 1);
  timestamp = due + 1;
  const retried = await dispatchNotification(database, request);
  assert.equal(retried.sent, true);
  assert.equal(state.notification_outbox[0].state, "sent");
  assert.equal(state.notification_outbox[0].attempts, 2);
  assert.equal(calls, 2);
});

test("a stale sending lease can be reclaimed while a fresh lease blocks duplicate sends", async () => {
  const { state, database } = createDb();
  let timestamp = Date.parse("2026-03-02T12:00:00.000Z"), calls = 0;
  const now = () => new Date(timestamp);
  state.notification_outbox.push({
    _id: "outbox:stale", channel: "email", state: "sending", attempts: 1,
    lockedAt: new Date(timestamp - 11 * 60_000), nextAttemptAt: new Date(timestamp - 11 * 60_000)
  });
  const request = { key: "outbox:stale", now, send: async () => { calls++; return { accepted: true }; } };
  assert.equal((await dispatchNotification(database, request)).sent, true);
  assert.equal(calls, 1);
  assert.equal(state.notification_outbox[0].attempts, 2);
  assert.equal((await dispatchNotification(database, request)).skipped, true);
  assert.equal(calls, 1);
});

test("skip records are idempotent and health inspection identifies stale pending work", async () => {
  const { state, database } = createDb();
  let timestamp = Date.parse("2026-03-03T12:00:00.000Z");
  const now = () => new Date(timestamp);
  await skipNotification(database, { key: "email:none", payload: { channel: "email" }, reason: "no_recipient", now });
  await skipNotification(database, { key: "email:none", payload: { channel: "email" }, reason: "other", now });
  assert.equal(state.notification_outbox.length, 1);
  assert.equal(state.notification_outbox[0].state, "skipped");
  assert.equal(state.notification_outbox[0].skipReason, "no_recipient");

  state.notification_outbox.push({
    _id: "whatsapp:stale", channel: "whatsapp", state: "sending", attempts: 1,
    createdAt: new Date(timestamp - 20 * 60_000), updatedAt: new Date(timestamp - 20 * 60_000)
  });
  const report = await inspectNotificationOutbox(database, { staleAfterMs: 10 * 60_000, now: timestamp, limit: 10 });
  assert.equal(report.scanned, 1);
  assert.equal(report.findings[0].type, "stale_notification_sending");
  assert.equal(report.findings[0].severity, "high");
});
