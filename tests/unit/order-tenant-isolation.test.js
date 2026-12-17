import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { registerOrderRoutes } from "../../server/src/routes/orders.js";

const jwtSecret = "tenant-isolation-test-secret";

const storeOne = { id: "store-1", userId: "seller-1", name: "Ada Store" };
const storeTwo = { id: "store-2", userId: "seller-2", name: "Other Store" };

const orderOne = {
  id: "order-1", storeId: "store-1", customerId: "customer-1", customerEmail: "ada@example.com",
  customerName: "Ada", status: "new", paymentStatus: "pending", items: [{ id: "p-1", name: "Tee", price: 1000, quantity: 1 }],
  subtotal: 1000, deliveryFee: 0, discount: 0, total: 1000, fulfillment: "pickup",
  customerConfirmationTokenHash: "hash:secret-one", createdAt: "2026-01-01T00:00:00.000Z"
};
const orderTwo = {
  id: "order-2", storeId: "store-2", customerId: "customer-2", customerEmail: "other@example.com",
  customerName: "Other", status: "new", paymentStatus: "pending", items: [{ id: "p-2", name: "Cap", price: 2000, quantity: 1 }],
  subtotal: 2000, deliveryFee: 0, discount: 0, total: 2000, fulfillment: "pickup",
  customerConfirmationTokenHash: "hash:secret-two", createdAt: "2026-01-02T00:00:00.000Z"
};

function customerToken(overrides = {}) {
  return jwt.sign({ sub: "customer-1", email: "ada@example.com", role: "customer", authVersion: 0, ...overrides }, jwtSecret, {
    algorithm: "HS256", issuer: "quickcart", audience: "quickcart-customer", expiresIn: "1h"
  });
}

function createHarness({ orders = [orderOne, orderTwo], sellerStore = storeOne, customer = { sub: "customer-1", email: "ada@example.com" } } = {}) {
  const state = { orders: structuredClone(orders), removals: [] };
  const matches = (item, filter) => Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === "object" && Array.isArray(value.$in)) return value.$in.includes(item[key]);
    return item[key] === value;
  });
  const applyProjection = (row, projection) => {
    const copy = structuredClone(row);
    if (!projection) return copy;
    for (const [field, include] of Object.entries(projection)) {
      if (include === 0 || include === false) delete copy[field];
    }
    return copy;
  };
  const orderCollection = {
    find(filter, options) {
      const projection = options?.projection;
      const rows = state.orders.filter(item => matches(item, filter));
      const cursor = {
        sort() { return cursor; },
        project() { return cursor; },
        limit() { return cursor; },
        async toArray() { return rows.map(row => applyProjection(row, projection)); }
      };
      return cursor;
    },
    async findOne(filter) { const row = state.orders.find(item => matches(item, filter)); return row ? structuredClone(row) : null; },
    async updateOne(filter, update) {
      const row = state.orders.find(item => matches(item, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(row, update.$set || {});
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async deleteOne(filter) {
      const index = state.orders.findIndex(item => matches(item, filter));
      if (index === -1) return { deletedCount: 0 };
      state.removals.push(state.orders[index].id);
      state.orders.splice(index, 1);
      return { deletedCount: 1 };
    }
  };
  const database = {
    collection(name) {
      if (name === "orders") return orderCollection;
      if (name === "customer_users") return { async findOne() { return { id: "customer-1", email: "ada@example.com", emailVerified: true, authVersion: 0 }; } };
      if (name === "stores") return { async findOne(filter) { return [storeOne, storeTwo].find(item => matches(item, filter)) || null; } };
      if (name === "products") return { async updateOne() { return { modifiedCount: 1 }; } };
      if (name === "deliveries") return { async deleteMany() { return { deletedCount: 0 }; } };
      throw new Error("Unexpected collection " + name);
    }
  };
  const app = express();
  app.use(express.json());
  registerOrderRoutes(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: sellerStore.userId }; next(); },
    customerAuth: (req, _res, next) => { req.customer = customer; next(); },
    customerTokenFor: () => "",
    now: () => "2026-02-01T00:00:00.000Z",
    randomUUID: () => "generated-id",
    randomBytes: () => Buffer.from("bytes"),
    hashToken: value => "hash:" + value,
    getUserStore: async (_db, req) => (req.user?.sub === storeOne.userId ? storeOne : req.user?.sub === storeTwo.userId ? storeTwo : null),
    jwt,
    jwtSecret,
    emailPattern: /^[^\s@]+@[^\s@]+$/,
    sendOrderUpdateEmail: async () => {}
  });
  const server = app.listen(0);
  const url = new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
  return { state, server, url };
}

test("a seller only lists orders belonging to their own store", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders");
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data.orders.map(order => order.id), ["order-1"]);
  } finally { h.server.close(); }
});

test("a seller cannot delete another store's order", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders/order-2", { method: "DELETE" });
    assert.equal(response.status, 404);
    assert.deepEqual(h.state.removals, []);
    assert.ok(h.state.orders.some(order => order.id === "order-2"));
  } finally { h.server.close(); }
});

test("a seller can delete their own order only once it is cancelled or completed", async () => {
  const locked = createHarness();
  try {
    const refused = await fetch((await locked.url) + "/api/orders/order-1", { method: "DELETE" });
    assert.equal(refused.status, 409, "an active order must be cancelled or completed before deletion");
    assert.deepEqual(locked.state.removals, []);
  } finally { locked.server.close(); }

  const h = createHarness({ orders: [{ ...orderOne, status: "cancelled" }, orderTwo] });
  try {
    const response = await fetch((await h.url) + "/api/orders/order-1", { method: "DELETE" });
    assert.equal(response.status, 200);
    assert.deepEqual(h.state.removals, ["order-1"]);
  } finally { h.server.close(); }
});

test("a seller without an owned store sees no orders at all", async () => {
  const h = createHarness({ sellerStore: { id: "store-unknown", userId: "seller-x" } });
  try {
    const response = await fetch((await h.url) + "/api/orders");
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data.orders, []);
  } finally { h.server.close(); }
});

test("a buyer only lists orders placed with their own verified email", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/customer/orders", { headers: { authorization: "Bearer " + customerToken() } });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data.orders.map(order => order.id), ["order-1"]);
    assert.equal(Object.hasOwn(data.orders[0], "customerConfirmationTokenHash"), false, "the confirmation hash must be excluded from the customer projection");
  } finally { h.server.close(); }
});

test("a buyer cannot read another buyer's order status", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders/order-2/customer-status", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + customerToken() },
      body: JSON.stringify({ confirmationToken: "secret-one" })
    });
    assert.equal(response.status, 403);
  } finally { h.server.close(); }
});

test("a buyer can read their own order status with the confirmation token", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders/order-1/customer-status", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmationToken: "secret-one" })
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.orderId, "order-1");
  } finally { h.server.close(); }
});

test("a buyer cannot confirm another buyer's order", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders/order-2/customer-confirm", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmationToken: "secret-one" })
    });
    assert.equal(response.status, 403);
    assert.equal(h.state.orders.find(order => order.id === "order-2").status, "new");
  } finally { h.server.close(); }
});

test("an unverified email in the customer session is rejected", async () => {
  const h = createHarness({ customer: { sub: "customer-1", email: "" } });
  try {
    const response = await fetch((await h.url) + "/api/customer/orders", { headers: { authorization: "Bearer " + customerToken() } });
    const data = await response.json();
    assert.equal(response.status, 401);
    assert.equal(data.code, "INVALID_CUSTOMER_EMAIL");
  } finally { h.server.close(); }
});
