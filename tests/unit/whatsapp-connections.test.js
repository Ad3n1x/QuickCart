import test from "node:test";
import assert from "node:assert/strict";
import { encryptWhatsAppAccessToken } from "../../server/src/services/whatsapp-credentials.js";
import { createStoreScopedWhatsAppSender, publicWhatsAppConnection } from "../../server/src/services/whatsapp-connections.js";

const key = "c3".repeat(32);
const validConnection = (overrides = {}) => ({
  storeId: "store-seller-1",
  phoneNumberId: "123456789012345",
  wabaId: "123456789012346",
  displayPhoneNumber: "+234 801 234 5678",
  connectionType: "whatsapp_business_app_coexistence",
  status: "connected",
  ...encryptWhatsAppAccessToken("seller-token", key),
  ...overrides
});
function databaseFor(record) {
  return async () => ({ collection: name => {
    assert.equal(name, "whatsapp_connections");
    return { async findOne(filter) { return record && record.storeId === filter.storeId ? record : null; } };
  } });
}

test("public status never exposes ciphertext or access tokens and reports inactive states", () => {
  const connection = validConnection({ tokenExpiresAt: new Date(Date.now() - 1000) });
  const exposed = publicWhatsAppConnection(connection);
  assert.equal(exposed.connected, false);
  assert.equal(exposed.status, "reauthorization_required");
  assert.equal("accessTokenCiphertext" in exposed, false);
  assert.equal("accessTokenIv" in exposed, false);
  assert.equal("accessTokenTag" in exposed, false);
});

test("seller inbox sender uses only the connected store token and phone-number ID", async () => {
  const requests = [];
  let legacyCalls = 0;
  const legacy = async () => { legacyCalls += 1; return { messageId: "legacy-id" }; };
  legacy.sendTemplateMessage = async () => { legacyCalls += 1; return { messageId: "legacy-template" }; };
  const sender = createStoreScopedWhatsAppSender({
    db: databaseFor(validConnection()),
    legacySender: legacy,
    requireConnection: true,
    encryptionKey: key,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return { ok: true, status: 200, async json() { return { messages: [{ id: "wamid.seller.1" }] }; } };
    }
  });
  const result = await sender({ storeId: "store-seller-1", to: "+2348012345678", body: "Hello" });
  assert.equal(result.messageId, "wamid.seller.1");
  assert.equal(result.phoneNumberId, "123456789012345");
  assert.equal(requests[0].url, "https://graph.facebook.com/v27.0/123456789012345/messages");
  assert.equal(requests[0].options.headers.Authorization, "Bearer seller-token");
  assert.equal(legacyCalls, 0);
});

test("seller inbox sender refuses to use the shared fallback without an active connection", async () => {
  let legacyCalls = 0;
  const legacy = async () => { legacyCalls += 1; return { messageId: "legacy" }; };
  legacy.sendTemplateMessage = async () => ({ messageId: "template" });
  const sender = createStoreScopedWhatsAppSender({ db: databaseFor(null), legacySender: legacy, requireConnection: true });
  await assert.rejects(sender({ storeId: "store-seller-1", to: "2348012345678", body: "Hello" }), { code: "WHATSAPP_SELLER_CONNECTION_REQUIRED" });
  assert.equal(legacyCalls, 0);
});

test("legacy template workflows can fall back to the platform sender while seller alerts can force it", async () => {
  const calls = [];
  const legacy = async payload => { calls.push(["text", payload]); return { messageId: "legacy-text" }; };
  legacy.sendTemplateMessage = async payload => { calls.push(["template", payload]); return { messageId: "legacy-template" }; };
  const sender = createStoreScopedWhatsAppSender({ db: databaseFor(null), legacySender: legacy });
  const result = await sender.sendTemplateMessage({ storeId: "store-seller-1", to: "2348012345678", name: "order_update", useSharedSender: true });
  assert.equal(result.messageId, "legacy-template");
  assert.equal(calls[0][0], "template");
  assert.equal("useSharedSender" in calls[0][1], false);
});

test("inactive and expired seller numbers are not used as reply senders", async () => {
  const legacy = async () => ({ messageId: "legacy" });
  legacy.sendTemplateMessage = async () => ({ messageId: "legacy" });
  const inactive = createStoreScopedWhatsAppSender({ db: databaseFor(validConnection({ status: "locally_disconnected" })), legacySender: legacy, requireConnection: true, encryptionKey: key });
  await assert.rejects(inactive({ storeId: "store-seller-1", to: "2348012345678", body: "Hello" }), { code: "WHATSAPP_SELLER_CONNECTION_REQUIRED" });
  const expired = createStoreScopedWhatsAppSender({ db: databaseFor(validConnection({ tokenExpiresAt: new Date(Date.now() - 1000) })), legacySender: legacy, requireConnection: true, encryptionKey: key });
  await assert.rejects(expired({ storeId: "store-seller-1", to: "2348012345678", body: "Hello" }), { code: "WHATSAPP_CONNECTION_EXPIRED" });
});

test("seller order templates use the connected seller token and number when available", async () => {
  const requests = [];
  const legacy = async () => ({ messageId: "legacy-text" });
  legacy.sendTemplateMessage = async () => ({ messageId: "legacy-template" });
  const sender = createStoreScopedWhatsAppSender({
    db: databaseFor(validConnection()),
    legacySender: legacy,
    encryptionKey: key,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return { ok: true, status: 200, async json() { return { messages: [{ id: "wamid.seller.template.1" }] }; } };
    }
  });
  const result = await sender.sendTemplateMessage({ storeId: "store-seller-1", to: "+2348012345678", name: "order_update", parameters: ["Ready"] });
  assert.equal(result.messageId, "wamid.seller.template.1");
  assert.equal(result.phoneNumberId, "123456789012345");
  assert.equal(requests[0].url, "https://graph.facebook.com/v27.0/123456789012345/messages");
  assert.equal(requests[0].options.headers.Authorization, "Bearer seller-token");
  assert.equal(JSON.parse(requests[0].options.body).template.name, "order_update");
});
