import test from "node:test";
import assert from "node:assert/strict";
import { registerWhatsAppSettingsRoutes } from "../../server/src/routes/whatsapp-settings.js";
import { encryptWhatsAppAccessToken } from "../../server/src/services/whatsapp-credentials.js";

const store = { id: "store-1", storeName: "Seller One", userId: "seller-user" };
function getPath(object, path) { return path.split(".").reduce((value, key) => value?.[key], object); }
function setPath(object, path, value) {
  const parts = path.split(".");
  let current = object;
  for (const part of parts.slice(0, -1)) current = current[part] ||= {};
  current[parts.at(-1)] = value;
}
function matches(record, filter = {}) {
  return Object.entries(filter).every(([key, expected]) => {
    const actual = getPath(record, key);
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      if ("$ne" in expected) return actual !== expected.$ne;
      if ("$in" in expected) return expected.$in.includes(actual);
    }
    return actual === expected;
  });
}
function fakeDatabase(initialConnections = []) {
  const connections = initialConnections.map(record => structuredClone(record));
  const routes = [{ phoneNumberId: "seller-phone-1", sender: "16505550100", storeId: "store-1" }];
  const contacts = [{ phoneNumberId: "seller-phone-1", storeId: "store-1", phone: "16505550100" }];
  const events = [{ phoneNumberId: "seller-phone-1", storeId: "store-1", eventKey: "message:test" }];
  const numberOwners = [];
  return {
    connections,
    routes,
    contacts,
    events,
    numberOwners,
    async db() {
      return { collection(name) {
        if (name === "whatsapp_connections") return {
          async findOne(filter) { return connections.find(record => matches(record, filter)) || null; },
          async updateOne(filter, update, options = {}) {
            let record = connections.find(item => matches(item, filter));
            const inserting = !record;
            if (!record && options.upsert) {
              record = {};
              for (const [path, value] of Object.entries(update.$setOnInsert || {})) setPath(record, path, value);
              for (const [path, value] of Object.entries(update.$set || {})) setPath(record, path, value);
              connections.push(record);
            } else if (record) {
              for (const [path, value] of Object.entries(update.$set || {})) setPath(record, path, value);
            }
            if (record) for (const path of Object.keys(update.$unset || {})) {
              const parts = path.split(".");
              const parent = parts.slice(0, -1).reduce((object, key) => object?.[key], record);
              if (parent) delete parent[parts.at(-1)];
            }
            return { modifiedCount: record ? 1 : 0, matchedCount: record && !inserting ? 1 : 0, upsertedCount: inserting && record ? 1 : 0 };
          }
        };
        if (name === "whatsapp_phone_number_owners") return {
          async findOne(filter) { return numberOwners.find(record => matches(record, filter)) || null; },
          async updateOne(filter, update, options = {}) {
            let record = numberOwners.find(item => matches(item, filter));
            const inserting = !record;
            if (!record && options.upsert) { record = {}; for (const [path, value] of Object.entries(update.$setOnInsert || {})) setPath(record, path, value); numberOwners.push(record); }
            if (record) {
              for (const [path, value] of Object.entries(update.$set || {})) setPath(record, path, value);
              for (const path of Object.keys(update.$unset || {})) { const parts = path.split("."); const parent = parts.slice(0, -1).reduce((object, key) => object?.[key], record); if (parent) delete parent[parts.at(-1)]; }
            }
            return { modifiedCount: record && !inserting ? 1 : 0, matchedCount: record && !inserting ? 1 : 0, upsertedCount: inserting && record ? 1 : 0 };
          }
        };
        if (name === "whatsapp_conversation_routes") return {
          async deleteMany(filter) {
            const before = routes.length;
            for (let index = routes.length - 1; index >= 0; index -= 1) if (routes[index].phoneNumberId === filter.phoneNumberId) routes.splice(index, 1);
            return { deletedCount: before - routes.length };
          }
        };
        if (name === "whatsapp_contacts" || name === "whatsapp_webhook_events") {
          const rows = name === "whatsapp_contacts" ? contacts : events;
          return { async deleteMany(filter) {
            const before = rows.length;
            for (let index = rows.length - 1; index >= 0; index -= 1) if (rows[index].phoneNumberId === filter.phoneNumberId) rows.splice(index, 1);
            return { deletedCount: before - rows.length };
          } };
        }
        throw new Error("Unexpected collection: " + name);
      } };
    }
  };
}
function register(database, embeddedSignupService, storeForRequest = store, allowNewConnections = true) {
  const routes = new Map();
  const app = { get(path, ...handlers) { routes.set("GET " + path, handlers.at(-1)); }, post(path, ...handlers) { routes.set("POST " + path, handlers.at(-1)); }, delete(path, ...handlers) { routes.set("DELETE " + path, handlers.at(-1)); } };
  registerWhatsAppSettingsRoutes(app, {
    db: database.db,
    auth: (_req, _res, next) => next(),
    getUserStore: async (_db, req) => storeForRequest ? { ...storeForRequest, userId: req.user.sub } : null,
    embeddedSignupService,
    allowNewConnections
  });
  return routes;
}
function response() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
}
async function request(handler, req) { const res = response(); await handler(req, res); return res; }

const encryptionKey = "d4".repeat(32);
const signupResult = {
  accessToken: "plain-seller-token",
  wabaId: "123456789012345",
  phoneNumberId: "198765432109876",
  businessId: "112233445566778",
  displayPhoneNumber: "+234 801 234 5678",
  verifiedName: "Seller One",
  tokenType: "bearer",
  connectionType: "whatsapp_business_app_coexistence",
  connectedAt: new Date("2026-12-18T00:00:00.000Z"),
  tokenExpiresAt: new Date("2027-02-16T00:00:00.000Z")
};

test("shared-sender-only mode disables seller authorization without touching connection data", async () => {
  const database = fakeDatabase();
  const routes = register(database, null, store, false);
  const config = await request(routes.get("GET /api/whatsapp/embedded-signup/config"), { user: { sub: "seller-user" } });
  const connect = await request(routes.get("POST /api/whatsapp/connection"), { user: { sub: "seller-user" }, body: { code: "should-not-be-used" } });
  assert.equal(config.statusCode, 410);
  assert.equal(config.body.code, "WHATSAPP_SELLER_CONNECTIONS_DISABLED");
  assert.equal(connect.statusCode, 410);
  assert.equal(connect.body.code, "WHATSAPP_SELLER_CONNECTIONS_DISABLED");
  assert.equal(database.connections.length, 0);
});

test("connect route stores an encrypted tenant connection and requests one-time app-data sync", async t => {
  const previousKey = process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY;
  process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = encryptionKey;
  t.after(() => { if (previousKey === undefined) delete process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY; else process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = previousKey; });
  const database = fakeDatabase();
  const syncCalls = [];
  const service = {
    publicConfig: () => ({ configured: true, appId: "meta-app", configId: "config", graphApiVersion: "v27.0", embeddedSignupVersion: "v5" }),
    async complete(input) { assert.equal(input.isOnBizApp, true); assert.equal(input.signupEvent, "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING"); return signupResult; },
    async requestCoexistenceSync(input) { syncCalls.push(input.syncType); return { requestId: "request-" + input.syncType }; }
  };
  const routes = register(database, service);
  const res = await request(routes.get("POST /api/whatsapp/connection"), {
    user: { sub: "seller-user" },
    body: { code: "authorization-code-abcdefghijklmnopqrstuvwxyz", signupEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", isOnBizApp: true, phoneNumberId: signupResult.phoneNumberId, wabaId: signupResult.wabaId, businessId: signupResult.businessId }
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.connected, true);
  assert.equal(res.body.displayPhoneNumber, signupResult.displayPhoneNumber);
  assert.deepEqual(syncCalls.sort(), ["history", "smb_app_state_sync"]);
  assert.equal(res.body.sync.contacts, "requested");
  assert.equal(res.body.sync.history, "requested");
  assert.equal("accessTokenCiphertext" in res.body, false);
  const saved = database.connections[0];
  assert.equal(saved.storeId, "store-1");
  assert.equal(saved.status, "connected");
  assert.notEqual(saved.accessTokenCiphertext, Buffer.from("plain-seller-token").toString("base64"));
  assert.equal(saved.accessTokenEncryption, "aes-256-gcm-v1");
  assert.equal(database.numberOwners[0].phoneNumberId, signupResult.phoneNumberId);
  assert.equal(database.numberOwners[0].storeId, "store-1");
  assert.equal(database.numberOwners[0].status, "connected");
});

test("connection uniqueness rejects another store before Meta onboarding", async t => {
  const previousKey = process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY;
  process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = encryptionKey;
  t.after(() => { if (previousKey === undefined) delete process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY; else process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = previousKey; });
  const database = fakeDatabase([{ storeId: "other-store", phoneNumberId: signupResult.phoneNumberId, wabaId: signupResult.wabaId }]);
  let completeCalls = 0;
  const service = { publicConfig: () => ({ configured: true }), async complete() { completeCalls += 1; return signupResult; }, async requestCoexistenceSync() { return { requestId: "x" }; } };
  const routes = register(database, service);
  const res = await request(routes.get("POST /api/whatsapp/connection"), {
    user: { sub: "seller-user" }, body: { code: "authorization-code-abcdefghijklmnopqrstuvwxyz", phoneNumberId: signupResult.phoneNumberId, wabaId: signupResult.wabaId, isOnBizApp: true, signupEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" }
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "WHATSAPP_CONNECTION_ALREADY_USED");
  assert.equal(completeCalls, 0);
});

test("local removal erases QuickCart credentials without pretending to offboard Meta", async () => {
  const encrypted = encryptWhatsAppAccessToken("seller-token", encryptionKey);
  const database = fakeDatabase([{ storeId: "store-1", phoneNumberId: "seller-phone-1", status: "connected", ...encrypted }]);
  const routes = register(database, { publicConfig: () => ({ configured: false }), async complete() {} });
  const res = await request(routes.get("DELETE /api/whatsapp/connection"), { user: { sub: "seller-user" } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { disconnected: true, metaAccountDisconnected: false });
  assert.equal(database.connections[0].status, "locally_disconnected");
  assert.equal("accessTokenCiphertext" in database.connections[0], false);
  assert.equal(database.routes.length, 0);
  assert.equal(database.contacts.length, 0);
  assert.equal(database.events.length, 0);
});

test("a Meta-offboarded connection resets one-time sync state on a new verified onboarding", async t => {
  const previousKey = process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY;
  process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = encryptionKey;
  t.after(() => { if (previousKey === undefined) delete process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY; else process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = previousKey; });
  const database = fakeDatabase([{
    storeId: "store-1", phoneNumberId: signupResult.phoneNumberId, wabaId: signupResult.wabaId, status: "account_offboarded",
    dataSync: { contacts: { status: "requested" }, history: { status: "requested" } }
  }]);
  const syncCalls = [];
  const service = {
    publicConfig: () => ({ configured: true }),
    async complete() { return signupResult; },
    async requestCoexistenceSync(input) { syncCalls.push(input.syncType); return { requestId: "new-" + input.syncType }; }
  };
  const routes = register(database, service);
  const res = await request(routes.get("POST /api/whatsapp/connection"), {
    user: { sub: "seller-user" },
    body: { code: "authorization-code-abcdefghijklmnopqrstuvwxyz", signupEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", isOnBizApp: true, phoneNumberId: signupResult.phoneNumberId, wabaId: signupResult.wabaId }
  });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(syncCalls.sort(), ["history", "smb_app_state_sync"]);
  assert.equal(res.body.sync.contacts, "requested");
  assert.equal(res.body.sync.history, "requested");
});

test("changing the seller number preserves a superseded-number owner tombstone", async t => {
  const previousKey = process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY;
  process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = encryptionKey;
  t.after(() => { if (previousKey === undefined) delete process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY; else process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = previousKey; });
  const database = fakeDatabase([{ storeId: "store-1", phoneNumberId: "old-phone-id", wabaId: "old-waba-id", displayPhoneNumber: "+234 800 000 0001", status: "connected", connectedAt: new Date("2026-01-01T00:00:00Z") }]);
  const replacement = { ...signupResult, phoneNumberId: "198765432109877", wabaId: "123456789012347", displayPhoneNumber: "+234 800 000 0002" };
  const service = { publicConfig: () => ({ configured: true }), async complete() { return replacement; }, async requestCoexistenceSync() { return { requestId: "request" }; } };
  const routes = register(database, service);
  const res = await request(routes.get("POST /api/whatsapp/connection"), {
    user: { sub: "seller-user" },
    body: { code: "authorization-code-abcdefghijklmnopqrstuvwxyz", signupEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", isOnBizApp: true, phoneNumberId: replacement.phoneNumberId, wabaId: replacement.wabaId }
  });
  assert.equal(res.statusCode, 201);
  assert.equal(database.connections[0].phoneNumberId, replacement.phoneNumberId);
  assert.deepEqual(database.numberOwners.map(owner => [owner.phoneNumberId, owner.storeId, owner.status]).sort(), [
    ["198765432109877", "store-1", "connected"],
    ["old-phone-id", "store-1", "superseded"]
  ]);
});

test("a superseded phone number cannot be claimed by another seller store", async t => {
  const previousKey = process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY;
  process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = encryptionKey;
  t.after(() => { if (previousKey === undefined) delete process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY; else process.env.WHATSAPP_CREDENTIAL_ENCRYPTION_KEY = previousKey; });
  const database = fakeDatabase();
  database.numberOwners.push({ phoneNumberId: signupResult.phoneNumberId, storeId: "old-owner-store", wabaId: signupResult.wabaId, status: "superseded" });
  let completeCalls = 0;
  const service = { publicConfig: () => ({ configured: true }), async complete() { completeCalls += 1; return signupResult; }, async requestCoexistenceSync() { return { requestId: "unused" }; } };
  const routes = register(database, service);
  const res = await request(routes.get("POST /api/whatsapp/connection"), {
    user: { sub: "seller-user" },
    body: { code: "authorization-code-abcdefghijklmnopqrstuvwxyz", signupEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", isOnBizApp: true, phoneNumberId: signupResult.phoneNumberId, wabaId: signupResult.wabaId }
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "WHATSAPP_CONNECTION_ALREADY_USED");
  assert.equal(completeCalls, 0);
});
