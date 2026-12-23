import test from "node:test";
import assert from "node:assert/strict";
import { registerWhatsAppInboxRoutes } from "../../server/src/routes/whatsapp-inbox.js";

const store = { id: "store-seller-1", storeName: "Seller One", userId: "seller-user" };
function fakeResponse() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
function routeHarness(dependencies) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers.at(-1)); },
    post(path, ...handlers) { routes.set("POST " + path, handlers.at(-1)); }
  };
  registerWhatsAppInboxRoutes(app, { auth: (_req, _res, next) => next(), whatsappMessageRateLimit: (_req, _res, next) => next(), ...dependencies });
  return routes;
}
async function call(handler, req) {
  const res = fakeResponse();
  await handler(req, res);
  return res;
}
function baseInbound(overrides = {}) {
  const now = Date.now();
  return {
    eventKey: "message:quickcart-phone:inbound-1",
    eventType: "message",
    storeId: store.id,
    phoneNumberId: "quickcart-phone",
    messageId: "wamid.inbound.1",
    sender: "16505550100",
    conversationId: "phone:16505550100",
    messageTimestamp: new Date(now - 60 * 60 * 1000),
    createdAt: new Date(now),
    receivedAt: new Date(now),
    content: { type: "text", text: "Hi QuickCart" },
    ...overrides
  };
}

test("conversations are store- and sender-scoped; hidden phone users are read-only without leaking BSUID", async () => {
  const phoneMessage = baseInbound();
  const privateMessage = baseInbound({
    eventKey: "message:quickcart-phone:private-1",
    messageId: "wamid.private.1",
    sender: undefined,
    senderUserId: "bsuid-private-customer",
    senderUsername: "private_handle",
    conversationId: "user:bsuid-private-customer",
    content: { type: "text", text: "Phone not shared" }
  });
  const numericBsuid = "123456789012345";
  const numericPrivateMessage = baseInbound({
    eventKey: "message:quickcart-phone:numeric-private-1",
    messageId: "wamid.numeric-private.1",
    sender: undefined,
    senderUserId: numericBsuid,
    senderUsername: "numeric_private_handle",
    conversationId: "user:" + numericBsuid,
    content: { type: "text", text: "Numeric BSUID, no phone" }
  });
  const wrongNumberMessage = baseInbound({ phoneNumberId: "another-phone", sender: "16505550101", messageId: "wamid.other-number" });
  const wrongStoreMessage = baseInbound({ storeId: "other-store", sender: "16505550102", messageId: "wamid.other-store" });
  const sellerOrderAlert = baseInbound({
    eventKey: "seller-order-created:order-1",
    eventType: "outbound",
    notificationType: "seller_new_order",
    recipient: "2347033455023",
    sender: undefined,
    messageId: "wamid.seller-alert",
    content: { type: "template", templateName: "quickcart_seller_new_order" }
  });
  const allEvents = [phoneMessage, privateMessage, numericPrivateMessage, wrongNumberMessage, wrongStoreMessage, sellerOrderAlert];
  const legacyConnection = { storeId: store.id, phoneNumberId: "seller-phone", status: "connected", displayPhoneNumber: "+1 234 555 6789" };
  let usedFilter;
  const database = { collection(name) {
    if (name === "whatsapp_connections") return { async findOne(filter) { assert.equal(filter.storeId, store.id); return legacyConnection; } };
    if (name === "whatsapp_webhook_events") return { find(filter) {
      usedFilter = filter;
      const ids = filter.phoneNumberId?.$in || [filter.phoneNumberId];
      const rows = allEvents.filter(event => event.storeId === filter.storeId && ids.includes(event.phoneNumberId) && filter.eventType.$in.includes(event.eventType) && event.notificationType !== filter.notificationType?.$ne);
      return { sort() { return this; }, limit() { return this; }, async toArray() { return rows; } };
    } };
    if (name === "customers") return { async findOne() { return null; } };
    if (name === "whatsapp_contacts") return { async findOne(filter) {
      if (filter.userId === "bsuid-private-customer") return { userId: filter.userId, username: "private_handle" };
      return null;
    } };
    throw new Error("Unexpected collection: " + name);
  } };
  const routes = routeHarness({
    db: async () => database,
    getUserStore: async () => store,
    sharedPhoneNumberId: "quickcart-phone",
    sharedSenderConfigured: true
  });
  const res = await call(routes.get("GET /api/whatsapp/conversations"), { user: { sub: "seller-user" } });
  assert.equal(res.statusCode, 200);
  assert.equal(usedFilter.storeId, store.id);
  assert.equal(usedFilter.notificationType.$ne, "seller_new_order");
  assert.deepEqual(usedFilter.phoneNumberId.$in.sort(), ["quickcart-phone", "seller-phone"]);
  assert.equal(res.body.sharedSender.configured, true);
  assert.equal(res.body.conversations.length, 3);
  const privateConversation = res.body.conversations.find(item => item.username === "private_handle");
  assert.ok(privateConversation);
  assert.equal(privateConversation.phone, "");
  assert.equal(privateConversation.replyWindowOpen, true);
  assert.equal(privateConversation.replyable, false);
  assert.match(privateConversation.id, /^user:[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(res.body).includes("bsuid-private-customer"), false);
  const numericPrivateConversation = res.body.conversations.find(item => item.username === "numeric_private_handle");
  assert.ok(numericPrivateConversation);
  assert.equal(numericPrivateConversation.phone, "");
  assert.equal(numericPrivateConversation.replyable, false);
  assert.equal(JSON.stringify(res.body).includes("123456789012345"), false);
  const phoneConversation = res.body.conversations.find(item => item.phone === "16505550100");
  assert.equal(phoneConversation.replyWindowOpen, true);
  assert.equal(phoneConversation.replyable, true);
  assert.equal(phoneConversation.sender, "quickcart_shared");
});

test("seller inbox reply works without a seller connection and always uses QuickCart's shared number within the live 24-hour window", async () => {
  const now = Date.now();
  const sharedPhoneNumberId = "quickcart-phone";
  let inboundFilter;
  let sentPayload;
  let outboundWrite;
  let routeWrite;
  const database = { collection(name) {
    if (name === "customers") return { async findOne(filter) {
      assert.equal(filter.storeId, store.id);
      assert.ok(filter.phone.$in.includes("16505550100"));
      return { phone: "16505550100", whatsappOptIn: false };
    } };
    if (name === "whatsapp_contacts") return { async findOne() { return { userId: "bsuid-customer", username: "buyer" }; } };
    if (name === "whatsapp_webhook_events") return {
      async findOne(filter) { inboundFilter = filter; return { _id: "live-inbound" }; },
      async updateOne(filter, update, options) { outboundWrite = { filter, update, options }; }
    };
    if (name === "whatsapp_conversation_routes") return {
      async updateOne(filter, update, options) { routeWrite = { filter, update, options }; }
    };
    throw new Error("Unexpected collection: " + name);
  } };
  const routes = routeHarness({
    db: async () => database,
    getUserStore: async () => store,
    sharedPhoneNumberId,
    sharedSenderConfigured: true,
    sendWhatsAppText: async payload => { sentPayload = payload; return { messageId: "wamid.outbound.1", recipient: "16505550100", phoneNumberId: sharedPhoneNumberId }; }
  });
  const res = await call(routes.get("POST /api/whatsapp/messages"), { user: { sub: "seller-user" }, body: { to: "+1 650 555 0100", body: "Hello" } });
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.sender, "QuickCart");
  assert.deepEqual(sentPayload, { to: "16505550100", body: "Hello" });
  assert.equal(inboundFilter.storeId, store.id);
  assert.equal(inboundFilter.phoneNumberId, sharedPhoneNumberId);
  assert.equal(inboundFilter.sender, "16505550100");
  assert.equal(inboundFilter.history.$ne, true);
  assert.ok(inboundFilter.messageTimestamp.$gte instanceof Date);
  assert.ok(inboundFilter.messageTimestamp.$lte instanceof Date);
  assert.equal(inboundFilter.receivedAt, undefined, "the Cloud API window is based on Meta's message timestamp, not delayed webhook receipt time");
  assert.equal(outboundWrite.update.$setOnInsert.phoneNumberId, sharedPhoneNumberId);
  assert.equal(outboundWrite.update.$setOnInsert.source, "quickcart-shared-cloud-api");
  assert.equal(outboundWrite.update.$setOnInsert.storeId, store.id);
  assert.equal(outboundWrite.update.$setOnInsert.conversationId, "user:bsuid-customer");
  assert.equal(outboundWrite.update.$setOnInsert.recipientUserId, "bsuid-customer");
  assert.equal(outboundWrite.update.$setOnInsert.messageTimestamp instanceof Date, true);
  assert.deepEqual(routeWrite.filter, { phoneNumberId: sharedPhoneNumberId, sender: "16505550100" });
  assert.equal(routeWrite.update.$set.storeId, store.id);
  assert.equal(routeWrite.options.upsert, true);
  assert.ok(now - inboundFilter.messageTimestamp.$gte.getTime() <= 24 * 60 * 60 * 1000);
});

test("shared-number free-form replies reject closed or history-only service windows", async () => {
  const sharedPhoneNumberId = "quickcart-phone";
  let sendCalls = 0;
  let resultFromQuery = null;
  const database = { collection(name) {
    if (name === "customers") return { async findOne() { return { phone: "16505550100" }; } };
    if (name === "whatsapp_contacts") return { async findOne() { return null; } };
    if (name === "whatsapp_webhook_events") return {
      async findOne(filter) {
        assert.equal(filter.phoneNumberId, sharedPhoneNumberId);
        assert.equal(filter.storeId, store.id);
        assert.equal(filter.history.$ne, true);
        return resultFromQuery?.history === true ? null : resultFromQuery;
      },
      async updateOne() { throw new Error("Must not persist a send that was rejected"); }
    };
    throw new Error("Unexpected collection: " + name);
  } };
  const routes = routeHarness({
    db: async () => database,
    getUserStore: async () => store,
    sharedPhoneNumberId,
    sharedSenderConfigured: true,
    sendWhatsAppText: async () => { sendCalls += 1; return { messageId: "unexpected", phoneNumberId: sharedPhoneNumberId }; }
  });
  const handler = routes.get("POST /api/whatsapp/messages");
  resultFromQuery = null;
  const noWindow = await call(handler, { user: { sub: "seller-user" }, body: { to: "16505550100", body: "Hello" } });
  assert.equal(noWindow.statusCode, 403);
  assert.equal(noWindow.body.code, "WHATSAPP_SERVICE_WINDOW_CLOSED");
  assert.equal(sendCalls, 0);

  resultFromQuery = { _id: "history-only", history: true };
  const historyOnly = await call(handler, { user: { sub: "seller-user" }, body: { to: "16505550100", body: "Hello" } });
  assert.equal(historyOnly.statusCode, 403);
  assert.equal(historyOnly.body.code, "WHATSAPP_SERVICE_WINDOW_CLOSED");
  assert.equal(sendCalls, 0);
});

test("seller inbox replies fail closed when QuickCart's shared sender is not configured", async () => {
  const routes = routeHarness({
    db: async () => ({ collection() { throw new Error("Database collections should not be queried"); } }),
    getUserStore: async () => store,
    sharedPhoneNumberId: "",
    sharedSenderConfigured: false,
    sendWhatsAppText: async () => { throw new Error("Sender should not be called"); }
  });
  const res = await call(routes.get("POST /api/whatsapp/messages"), { user: { sub: "seller-user" }, body: { to: "16505550100", body: "Hello" } });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "WHATSAPP_NOT_CONFIGURED");
});
