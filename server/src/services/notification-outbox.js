const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 60 * 60 * 1000;
const CONFIGURATION_RETRY_BASE_MS = 15 * 60 * 1000;
const CONFIGURATION_RETRY_MAX_MS = 6 * 60 * 60 * 1000;
const SENDING_LEASE_MS = 10 * 60 * 1000;

function safeCode(error) {
  const code = String(error?.code || error?.name || "NOTIFICATION_FAILED");
  return /^[A-Z0-9_-]{1,80}$/i.test(code) ? code : "NOTIFICATION_FAILED";
}

async function claim(database, key, payload, now, { force = false } = {}) {
  const collection = database.collection("notification_outbox");
  const currentTime = new Date(now());
  try {
    await collection.insertOne({
      _id: key,
      ...payload,
      state: "sending",
      attempts: 1,
      lockedAt: currentTime,
      nextAttemptAt: currentTime,
      createdAt: currentTime,
      updatedAt: currentTime
    });
    return true;
  } catch (error) {
    if (error?.code !== 11000) throw error;
  }
  const existing = await collection.findOne({ _id: key });
  if (!existing || ["sent", "skipped"].includes(existing.state)) return false;
  const lockTime = existing.lockedAt ? new Date(existing.lockedAt).getTime() : 0;
  const nextAttempt = existing.nextAttemptAt ? new Date(existing.nextAttemptAt).getTime() : 0;
  if (existing.state === "sending" && lockTime > currentTime.getTime() - SENDING_LEASE_MS) return false;
  if (!force && ["failed", "needs_configuration"].includes(existing.state) && nextAttempt > currentTime.getTime()) return false;
  const result = await collection.updateOne({
    _id: key,
    state: existing.state,
    ...(existing.lockedAt ? { lockedAt: existing.lockedAt } : {})
  }, {
    $set: { ...payload, state: "sending", lockedAt: currentTime, updatedAt: currentTime },
    $inc: { attempts: 1 }
  });
  return Boolean(result.modifiedCount);
}

export async function dispatchNotification(database, { key, payload = {}, now = () => new Date(), send, force = false }) {
  const claimed = await claim(database, key, payload, now, { force });
  if (!claimed) return { sent: false, skipped: true };
  try {
    const result = await send();
    const sentAt = new Date(now());
    await database.collection("notification_outbox").updateOne({ _id: key, state: "sending" }, {
      $set: { state: "sent", result: result || null, sentAt, updatedAt: sentAt },
      $unset: { lastErrorCode: "", deliveryProviderCode: "", configurationReason: "", lockedAt: "", nextAttemptAt: "" }
    });
    return { sent: true, result };
  } catch (error) {
    const failedAt = new Date(now());
    const current = await database.collection("notification_outbox").findOne({ _id: key });
    const attempts = Math.max(1, Number(current?.attempts) || 1);
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * (2 ** Math.min(attempts - 1, 6)));
    await database.collection("notification_outbox").updateOne({ _id: key, state: "sending" }, {
      $set: {
        state: "failed",
        lastErrorCode: safeCode(error),
        failedAt,
        nextAttemptAt: new Date(failedAt.getTime() + delay),
        updatedAt: failedAt
      },
      $unset: { configurationReason: "", lockedAt: "" }
    });
    return { sent: false, failed: true, errorCode: safeCode(error) };
  }
}

export async function markNotificationDeliveryFailed(database, { key, providerCode, now = () => new Date() }) {
  const collection = database.collection("notification_outbox");
  const current = await collection.findOne({ _id: key, state: "sent" });
  const messageId = String(current?.result?.messageId || "");
  if (!messageId) return { skipped: true };
  const timestamp = new Date(now());
  const attempts = Math.max(1, Number(current.attempts) || 1);
  const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * (2 ** Math.min(attempts - 1, 6)));
  const safeProviderCode = /^[A-Z0-9_-]{1,32}$/i.test(String(providerCode || "")) ? String(providerCode) : "";
  const result = await collection.updateOne({ _id: key, state: "sent", "result.messageId": messageId }, {
    $set: {
      state: "failed",
      lastErrorCode: "WHATSAPP_DELIVERY_FAILED",
      ...(safeProviderCode ? { deliveryProviderCode: safeProviderCode } : {}),
      failedAt: timestamp,
      nextAttemptAt: new Date(timestamp.getTime() + delay),
      updatedAt: timestamp
    },
    $unset: { lockedAt: "", configurationReason: "" }
  });
  return result.modifiedCount ? { failed: true, messageId, nextAttemptAt: new Date(timestamp.getTime() + delay) } : { skipped: true };
}

export async function markNotificationNeedsConfiguration(database, { key, payload = {}, reason, now = () => new Date() }) {
  const collection = database.collection("notification_outbox");
  const timestamp = new Date(now());
  const reasonCode = safeCode({ code: reason || "NOTIFICATION_CONFIGURATION_REQUIRED" });
  const existing = await collection.findOne({ _id: key });
  if (existing && ["sent", "skipped"].includes(existing.state)) return { skipped: true, state: existing.state };
  const lockTime = existing?.lockedAt ? new Date(existing.lockedAt).getTime() : 0;
  if (existing?.state === "sending" && lockTime > timestamp.getTime() - SENDING_LEASE_MS) return { skipped: true, state: "sending" };
  const attempts = Math.max(0, Number(existing?.attempts) || 0);
  const exponent = Math.min(Math.max(attempts - 1, 0), 6);
  const delay = Math.min(CONFIGURATION_RETRY_MAX_MS, CONFIGURATION_RETRY_BASE_MS * (2 ** exponent));
  const nextAttemptAt = new Date(timestamp.getTime() + delay);
  const values = {
    ...payload,
    state: "needs_configuration",
    configurationReason: reasonCode,
    attempts,
    nextAttemptAt,
    updatedAt: timestamp
  };
  if (!existing) {
    try {
      await collection.insertOne({ _id: key, ...values, createdAt: timestamp });
      return { deferred: true, state: "needs_configuration", reason: reasonCode };
    } catch (error) {
      if (error?.code !== 11000) throw error;
      return { deferred: true, state: (await collection.findOne({ _id: key }))?.state || "needs_configuration", reason: reasonCode };
    }
  }
  const result = await collection.updateOne({
    _id: key,
    state: existing.state,
    ...(existing.lockedAt ? { lockedAt: existing.lockedAt } : {})
  }, {
    $set: values,
    $unset: { lockedAt: "", lastErrorCode: "" }
  });
  return result.modifiedCount
    ? { deferred: true, state: "needs_configuration", reason: reasonCode }
    : { skipped: true, state: existing.state };
}

export async function findDueNotifications(database, { notificationType, now = () => new Date(), limit = 100 } = {}) {
  if (!notificationType) return [];
  const currentTime = new Date(typeof now === "function" ? now() : now);
  const staleSendingBefore = new Date(currentTime.getTime() - SENDING_LEASE_MS);
  return database.collection("notification_outbox").find({
    notificationType,
    $or: [
      { state: { $in: ["failed", "needs_configuration"] }, nextAttemptAt: { $lte: currentTime } },
      { state: "sending", $or: [{ lockedAt: { $lte: staleSendingBefore } }, { lockedAt: { $exists: false } }] }
    ]
  }).sort({ nextAttemptAt: 1, createdAt: 1 }).limit(limit).toArray();
}

export async function skipNotification(database, { key, payload = {}, reason, now = () => new Date() }) {
  const collection = database.collection("notification_outbox");
  const timestamp = new Date(now());
  try {
    await collection.insertOne({ _id: key, ...payload, state: "skipped", skipReason: String(reason || "not_applicable").slice(0, 80), attempts: 0, createdAt: timestamp, updatedAt: timestamp });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const existing = await collection.findOne({ _id: key });
    if (!existing || existing.state === "sent" || existing.state === "skipped") return;
    const lockTime = existing.lockedAt ? new Date(existing.lockedAt).getTime() : 0;
    if (existing.state === "sending" && lockTime > timestamp.getTime() - SENDING_LEASE_MS) return;
    await collection.updateOne({ _id: key, state: existing.state, ...(existing.lockedAt ? { lockedAt: existing.lockedAt } : {}) }, {
      $set: { ...payload, state: "skipped", skipReason: String(reason || "not_applicable").slice(0, 80), updatedAt: timestamp },
      $unset: { nextAttemptAt: "", lockedAt: "", lastErrorCode: "", configurationReason: "" }
    });
  }
}

export async function inspectNotificationOutbox(database, { staleAfterMs = SENDING_LEASE_MS, now = Date.now(), limit = 500 } = {}) {
  const records = await database.collection("notification_outbox").find({ state: { $in: ["failed", "sending", "needs_configuration"] } }).limit(limit).toArray();
  return {
    scanned: records.length,
    findings: records.map(record => {
      const age = Math.max(0, now - new Date(record.updatedAt || record.createdAt || 0).getTime());
      return {
        type: record.state === "sending" && age >= staleAfterMs ? "stale_notification_sending" : `notification_${record.state}`,
        severity: record.state === "sending" && age >= staleAfterMs ? "high" : "medium",
        eventKey: record._id,
        channel: record.channel || "unknown",
        state: record.state,
        attempts: Number(record.attempts) || 0,
        ageMs: age
      };
    })
  };
}
