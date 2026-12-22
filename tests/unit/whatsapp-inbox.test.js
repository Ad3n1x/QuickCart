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
    eventKey: "message:seller-phone:inbound-1",
    eventType: "message",
    storeId: store.id,
    phoneNumberId: "seller-phone",
    messageId: "wamid.inbound.1",
    sender: "16505550100",
    conversationId: "phone:16505550100",
    messageTimestamp: new Date(now - 60 * 60 * 1000),
    createdAt: new Date(now),
    receivedAt: new Date(now),
    content: { type: "text", text: "Hi seller" },
    ...overrides
  };
}

test("conversations are store- and seller-number-scoped; hidden phone users are returned read-only without leaking BSUID", async () => {
  const phoneMessage = baseInbound();
  const privateMessage = baseInbound({
    eventKey: "message:seller-phone:private-1",
    messageId: "wamid.private.1",
    sender: undefined,
    senderUserId: "bsuid-private-customer",
    senderUsername: "private_handle",
    conversationId: "user:bsuid-private-customer",
    content: { type: "text", text: "Phone not shared" }
  });
  const numericBsuid = "123456789012345";
  const numericPrivateMessage = baseInbound({
    eventKey: "message:seller-phone:numeric-private-1",
    messageId: "wamid.numeric-private.1",
    sender: undefined,
    senderUserId: numericBsuid,
    senderUsername: "numeric_private_handle",
    conversationId: "user:" + numericBsuid,
    content: { type: "text", text: "Numeric BSUID, no phone" }
  });
  const wrongNumberMessage = baseInbound({ phoneNumberId: "another-phone", sender: "16505550101", messageId: "wamid.other-number" });
  const wrongStoreMessage = baseInbound({ storeId: "other-store", sender: "16505550102", messageId: "wamid.other-store" });
  const allEvents = [phoneMessage, privateMessage, numericPrivateMessage, wrongNumberMessage, wrongStoreMessage];
  const connection = { storeId: store.id, phoneNumberId: "seller-phone", status: "connected", displayPhoneNumber: "+1 234 555 6789" };
  let usedFilter;
  const database = { collection(name) {
    if (name === "whatsapp_connections") return { async findOne(filter) { assert.equal(filter.storeId, store.id); return connection; } };
    if (name === "whatsapp_webhook_events") return { find(filter) {
      usedFilter = filter;
      const rows = allEvents.filter(event => event.storeId === filter.storeId && event.phoneNumberId === filter.phoneNumberId && filter.eventType.$in.includes(event.eventType));
      return { sort() { return this; }, limit() { return this; }, async toArray() { return rows; } };
    } };
    if (name === "customers") return { async findOne() { return null; } };
    if (name === "whatsapp_contacts") return { async findOne(filter) {
      if (filter.userId === "bsuid-private-customer") return { userId: filter.userId, username: "private_handle" };
      return null;
    } };
    throw new Error("Unexpected collection: " + name);
  } };
  const routes = routeHarness({ db: async () => database, getUserStore: async () => store });
  const res = await call(routes.get("GET /api/whatsapp/conversations"), { user: { sub: "seller-user" } });
  assert.equal(res.statusCode, 200);
  assert.equal(usedFilter.storeId, store.id);
  assert.equal(usedFilter.phoneNumberId, "seller-phone");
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
});

test("seller inbox free-form send requires the connected store, a live 24-hour inbound and the seller sender", async () => {
  const now = Date.now();
  const connection = { storeId: store.id, phoneNumberId: "seller-phone", status: "connected", displayPhoneNumber: "+1 234 555 6789" };
  let inboundFilter;
  let sentPayload;
  let outboundWrite;
  const database = { collection(name) {
    if (name === "whatsapp_connections") return { async findOne() { return connection; } };
    if (name === "customers") return { async findOne() { return { phone: "16505550100", whatsappOptIn: false }; } };
    if (name === "whatsapp_contacts") return { async findOne() { return { userId: "bsuid-customer", username: "buyer" }; } };
    if (name === "whatsapp_webhook_events") return {
      async findOne(filter) { inboundFilter = filter; return { _id: "live-inbound" }; },
      async updateOne(filter, update, options) { outboundWrite = { filter, update, options }; }
    };
    throw new Error("Unexpected collection: " + name);
  } };
  const routes = routeHarness({
    db: async () => database,
    getUserStore: async () => store,
    sendWhatsAppText: async payload => { sentPayload = payload; return { messageId: "wamid.outbound.1", recipient: "16505550100", phoneNumberId: "seller-phone" }; }
  });
  const res = await call(routes.get("POST /api/whatsapp/messages"), { user: { sub: "seller-user" }, body: { to: "+1 650 555 0100", body: "Hello" } });
  assert.equal(res.statusCode, 202);
  assert.equal(sentPayload.storeId, store.id);
  assert.equal(sentPayload.to, "16505550100");
  assert.equal(inboundFilter.phoneNumberId, "seller-phone");
  assert.equal(inboundFilter.sender, "16505550100");
  assert.equal(inboundFilter.history.$ne, true);
  assert.ok(inboundFilter.messageTimestamp.$gte instanceof Date);
  assert.ok(inboundFilter.messageTimestamp.$lte instanceof Date);
  assert.equal(inboundFilter.receivedAt, undefined, "the Cloud API window is based on Meta's message timestamp, not delayed webhook receipt time");
  assert.equal(outboundWrite.update.$setOnInsert.phoneNumberId, "seller-phone");
  assert.equal(outboundWrite.update.$setOnInsert.conversationId, "user:bsuid-customer");
  assert.equal(outboundWrite.update.$setOnInsert.recipientUserId, "bsuid-customer");
  assert.equal(outboundWrite.update.$setOnInsert.messageTimestamp instanceof Date, true);
  assert.ok(now - inboundFilter.messageTimestamp.$gte.getTime() <= 24 * 60 * 60 * 1000);
});

test("seller inbox refuses history-only or out-of-window messages and never falls back to the shared sender", async () => {
  const connection = { storeId: store.id, phoneNumberId: "seller-phone", status: "connected", displayPhoneNumber: "+1 234 555 6789" };
  let sendCalls = 0;
  let resultFromQuery = null;
  const database = { collection(name) {
    if (name === "whatsapp_connections") return { async findOne() { return connection; } };
    if (name === "customers") return { async findOne() { return { phone: "16505550100" }; } };
    if (name === "whatsapp_contacts") return { async findOne() { return null; } };
    if (name === "whatsapp_webhook_events") return {
      async findOne(filter) { assert.equal(filter.history.$ne, true); return resultFromQuery; },
      async updateOne() { throw new Error("Must not persist a send that was rejected"); }
    };
    throw new Error("Unexpected collection: " + name);
  } };
  const routes = routeHarness({
    db: async () => database,
    getUserStore: async () => store,
    sendWhatsAppText: async () => { sendCalls += 1; return { messageId: "unexpected" }; }
  });
  const handler = routes.get("POST /api/whatsapp/messages");
  resultFromQuery = null;
  const noWindow = await call(handler, { user: { sub: "seller-user" }, body: { to: "16505550100", body: "Hello" } });
  assert.equal(noWindow.statusCode, 403);
  assert.equal(noWindow.body.code, "WHATSAPP_SERVICE_WINDOW_CLOSED");
  assert.equal(sendCalls, 0);

  const disconnectedDatabase = { collection(name) {
    if (name === "whatsapp_connections") return { async findOne() { return { ...connection, status: "partner_removed" }; } };
    throw new Error("No other collection should be queried without an active connection: " + name);
  } };
  const disconnectedRoutes = routeHarness({ db: async () => disconnectedDatabase, getUserStore: async () => store, sendWhatsAppText: async () => { sendCalls += 1; } });
  const disconnected = await call(disconnectedRoutes.get("POST /api/whatsapp/messages"), { user: { sub: "seller-user" }, body: { to: "16505550100", body: "Hello" } });
  assert.equal(disconnected.statusCode, 409);
  assert.equal(sendCalls, 0);
});
