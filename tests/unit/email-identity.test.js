import test from "node:test";
import assert from "node:assert/strict";
import { findAccountByEmail, normalizeEmail } from "../../server/src/utils/email.js";
import { registerSellerAuthRoutes } from "../../server/src/routes/seller-auth.js";
import { registerCustomerAuthRoutes } from "../../server/src/routes/customer-auth.js";
import { registerAccountPasswordRecoveryRoutes } from "../../server/src/routes/account-password-recovery.js";

function collection(records = []) {
  return {
    records,
    async findOne(query) {
      if (query.email !== undefined) return records.find(record => record.email === query.email) || null;
      if (query.$expr) return records.find(record => normalizeEmail(record.email) === query.$expr.$eq[1]) || null;
      return null;
    },
    async insertOne(record) { records.push(record); return { acknowledged: true }; },
    async deleteOne(query) { const index = records.findIndex(record => record.id === query.id); if (index >= 0) records.splice(index, 1); return { deletedCount: index >= 0 ? 1 : 0 }; },
    async deleteMany(query) { const before = records.length; for (let i = records.length - 1; i >= 0; i--) { if (Object.entries(query).every(([key, value]) => records[i][key] === value)) records.splice(i, 1); } return { deletedCount: before - records.length }; },
    async countDocuments() { return records.length; },
    async findOneAndDelete(query) { const index = records.findIndex(record => Object.entries(query).every(([key, value]) => record[key] === value || (value && value.$gt && new Date(record[key]) > value.$gt))); if (index < 0) return null; return { value: records.splice(index, 1)[0] }; },
    async updateOne(query, update) {
      const record = records.find(item => item.id === query.id);
      if (!record) return { matchedCount: 0 };
      Object.assign(record, update.$set || {});
      for (const key of Object.keys(update.$unset || {})) delete record[key];
      return { matchedCount: 1 };
    }
  };
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader() {}
  };
}

function setupRoutes({ sellerEmailVerified = true, buyerEmailVerified = true } = {}) {
  const users = collection([{ id: "seller-1", name: "Seller", email: "Seller@Example.com", passwordHash: "hash", emailVerified: sellerEmailVerified }]);
  const customers = collection([{ id: "buyer-1", name: "Buyer", email: "Buyer@Example.com", passwordHash: "hash", emailVerified: buyerEmailVerified }]);
  const db = async () => ({ collection(name) { return name === "users" ? users : customers; } });
  const handlers = {};
  const app = {
    post(path, handler) { handlers[path] = handler; },
    put(path, handler) { handlers[path] = handler; },
    get(path, ...args) { handlers[path] = args[args.length - 1]; }
  };
  const common = {
    db, emailPattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    createOtp: () => "123456", hashToken: value => "hashed:" + value,
    sendVerificationEmail: async () => ({ messageId: "test" }),
    tokenFor: () => "seller-token", customerTokenFor: () => "buyer-token",
    bcrypt: { compare: async (password, hash) => password === "CorrectPass1!" && hash === "hash", hash: async () => "new-hash" },
    randomUUID: () => "new-id", now: () => new Date().toISOString(),
    auth: (_req, _res, next) => next(), customerAuth: (_req, _res, next) => next()
  };
  registerSellerAuthRoutes(app, common);
  registerCustomerAuthRoutes(app, common);
  return { handlers, users, customers };
}

test("normalizes case, whitespace, Unicode compatibility forms and invisible formatting", () => {
  assert.equal(normalizeEmail("  Seller@Example.com  "), "seller@example.com");
  assert.equal(normalizeEmail("SELLER\u200B@EXAMPLE.COM"), "seller@example.com");
  assert.equal(normalizeEmail("ＡＤＡ＠ＥＸＡＭＰＬＥ．ＣＯＭ"), "ada@example.com");
});

test("findAccountByEmail falls back to a normalized legacy database lookup", async () => {
  const records = [{ id: "legacy", email: "  Seller@Example.com " }];
  const dbCollection = {
    calls: [],
    async findOne(query) {
      this.calls.push(query);
      if (query.email !== undefined) return records.find(item => item.email === query.email) || null;
      return records.find(item => normalizeEmail(item.email) === query.$expr.$eq[1]) || null;
    }
  };
  const result = await findAccountByEmail(dbCollection, "seller@example.com");
  assert.equal(result.id, "legacy");
  assert.equal(dbCollection.calls.length, 2);
  assert.ok(dbCollection.calls[1].$expr);
});

test("seller login finds legacy mixed-case email records", async () => {
  const { handlers } = setupRoutes();
  const res = response();
  await handlers["/api/auth/login"]({ body: { email: " seller@example.com ", password: "CorrectPass1!" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.token, "seller-token");
});

test("buyer login finds legacy mixed-case email records", async () => {
  const { handlers } = setupRoutes();
  const res = response();
  await handlers["/api/customer/auth/login"]({ body: { email: " buyer@example.com ", password: "CorrectPass1!" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.token, "buyer-token");
});

test("seller signup rejects a legacy mixed-case duplicate instead of creating another account", async () => {
  const { handlers, users } = setupRoutes();
  const res = response();
  await handlers["/api/auth/signup"]({
    body: { name: "New Seller", email: "SELLER@example.com", phone: "08012345678", password: "CorrectPass1!" }
  }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "EMAIL_EXISTS");
  assert.equal(users.records.length, 1);
});

test("seller signup routes an existing unverified email to verification instead of a dead-end duplicate error", async () => {
  const { handlers, users } = setupRoutes({ sellerEmailVerified: false });
  const res = response();
  await handlers["/api/auth/signup"]({
    body: { name: "New Seller", email: "seller@example.com", phone: "08012345678", password: "CorrectPass1!" }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "EMAIL_NOT_VERIFIED");
  assert.equal(users.records.length, 1);
});

test("buyer signup routes an existing unverified email to verification instead of a dead-end duplicate error", async () => {
  const { handlers, customers } = setupRoutes({ buyerEmailVerified: false });
  const res = response();
  await handlers["/api/customer/auth/signup"]({
    body: { name: "New Buyer", email: "buyer@example.com", phone: "08012345678", password: "CorrectPass1!" }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "CUSTOMER_EMAIL_NOT_VERIFIED");
  assert.equal(customers.records.length, 1);
});

test("buyer signup rejects a legacy mixed-case duplicate instead of creating another account", async () => {
  const { handlers, customers } = setupRoutes();
  const res = response();
  await handlers["/api/customer/auth/signup"]({
    body: { name: "New Buyer", email: "BUYER@example.com", phone: "08012345678", password: "CorrectPass1!" }
  }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "CUSTOMER_EMAIL_EXISTS");
  assert.equal(customers.records.length, 1);
});


test("seller password recovery finds verified legacy mixed-case email records", async () => {
  const users = collection([{ id: "seller-legacy", name: "Seller", email: "Seller@Example.com", emailVerified: true }]);
  const attempts = collection([]);
  const resets = collection([]);
  const database = { collection(name) { return name === "users" ? users : name === "account_password_reset_attempts" ? attempts : resets; } };
  const sent = [];
  const handlers = {};
  const app = { post(path, handler) { handlers[path] = handler; } };
  registerAccountPasswordRecoveryRoutes(app, {
    db: async () => database,
    hashToken: value => "hash:" + value,
    randomBytes: () => ({ toString: () => "a".repeat(64) }),
    bcrypt: { hash: async () => "new-hash" },
    sendAccountPasswordResetEmail: async (...args) => { sent.push(args); return { messageId: "test" }; }
  });
  const res = response();
  await handlers["/api/auth/forgot-password"]({ body: { email: "seller@example.com" }, ip: "127.0.0.1", headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "Seller@Example.com");
  assert.equal(sent[0][3], "seller");
  assert.equal(resets.records.length, 1);
});

test("buyer password recovery finds verified legacy mixed-case email records", async () => {
  const customers = collection([{ id: "buyer-legacy", name: "Buyer", email: "Buyer@Example.com", emailVerified: true }]);
  const attempts = collection([]);
  const resets = collection([]);
  const database = { collection(name) { return name === "customer_users" ? customers : name === "account_password_reset_attempts" ? attempts : resets; } };
  const sent = [];
  const handlers = {};
  const app = { post(path, handler) { handlers[path] = handler; } };
  registerAccountPasswordRecoveryRoutes(app, {
    db: async () => database,
    hashToken: value => "hash:" + value,
    randomBytes: () => ({ toString: () => "b".repeat(64) }),
    bcrypt: { hash: async () => "new-hash" },
    sendAccountPasswordResetEmail: async (...args) => { sent.push(args); return { messageId: "test" }; }
  });
  const res = response();
  await handlers["/api/customer/auth/forgot-password"]({ body: { email: "buyer@example.com" }, ip: "127.0.0.1", headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "Buyer@Example.com");
  assert.equal(sent[0][3], "buyer");
  assert.equal(resets.records.length, 1);
});
