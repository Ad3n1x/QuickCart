import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { registerOrderRoutes } from "../../server/src/routes/orders.js";
import { createMemoryDatabase } from "../helpers/memory-mongo.js";

const jwtSecret = "tenant-isolation-test-secret";

const storeOne = { id: "store-1", userId: "seller-1", name: "Ada Store" };
const storeTwo = { id: "store-2", userId: "seller-2", name: "Other Store" };

const orderOne = {
  id: "order-1", storeId: "store-1", customerId: "customer-1", customerEmail: "ada@example.com",
  customerName: "Ada", status: "new", paymentStatus: "pending", items: [{ id: "p-1", name: "Tee", price: 1000, quantity: 1 }],
  subtotal: 1000, deliveryFee: 0, discount: 0, total: 1000, fulfillment: "pickup",
  customerConfirmationTokenHash: "hash:secret-one", whatsappOptIn: true, whatsappSent: true, whatsappSentAt: "2026-01-01T00:01:00.000Z", createdAt: "2026-01-01T00:00:00.000Z"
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
  const { state, collection } = createMemoryDatabase({
    orders: structuredClone(orders),
    stores: [storeOne, storeTwo],
    products: [
      { id: "p-1", storeId: "store-1", active: true, stock: 5 },
      { id: "p-2", storeId: "store-2", active: true, stock: 5 }
    ],
    customer_users: [{ id: "customer-1", email: "ada@example.com", emailVerified: true, authVersion: 0 }],
    customers: [], deliveries: [], inventory_reservations: [], inventory_adjustments: [], notification_outbox: []
  });
  const database = { collection };
  const app = express();
  app.use(express.json());
  registerOrderRoutes(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: sellerStore.userId }; next(); },
    customerAuth: (req, _res, next) => { req.customer = customer; next(); },
    customerTokenFor: () => "",
    now: () => "2026-02-01T00:00:00.000Z",
    randomUUID,
    randomBytes: size => Buffer.alloc(size, 1),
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
    for (const legacyField of ["whatsappOptIn", "whatsappSent", "whatsappSentAt"]) {
      assert.equal(Object.hasOwn(data.orders[0], legacyField), false, `seller history must omit legacy personal field ${legacyField}`);
    }
  } finally { h.server.close(); }
});

test("a seller cannot delete another store's order", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders/order-2", { method: "DELETE" });
    assert.equal(response.status, 404);
    assert.equal(h.state.orders.find(order => order.id === "order-2").archivedAt, undefined);
    assert.ok(h.state.orders.some(order => order.id === "order-2"));
  } finally { h.server.close(); }
});

test("a seller can archive their own order only once it is cancelled or completed, preserving history", async () => {
  const locked = createHarness();
  try {
    const refused = await fetch((await locked.url) + "/api/orders/order-1", { method: "DELETE" });
    assert.equal(refused.status, 409, "an active order must be cancelled or completed before archiving");
    assert.equal(locked.state.orders.find(order => order.id === "order-1").archivedAt, undefined);
  } finally { locked.server.close(); }

  const h = createHarness({ orders: [{ ...orderOne, status: "cancelled" }, orderTwo] });
  try {
    const response = await fetch((await h.url) + "/api/orders/order-1", { method: "DELETE" });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.archived, true);
    assert.equal(data.historyRetained, true);
    assert.ok(h.state.orders.find(order => order.id === "order-1").archivedAt);
    assert.equal(h.state.orders.length, 2, "archiving must retain the order record");
    const queue = await fetch((await h.url) + "/api/orders").then(result => result.json());
    assert.deepEqual(queue.orders, [], "archived seller orders must disappear from the active queue");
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
    for (const legacyField of ["whatsappOptIn", "whatsappSent", "whatsappSentAt"]) {
      assert.equal(Object.hasOwn(data.orders[0], legacyField), false, `legacy personal field ${legacyField} must not be returned`);
    }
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
