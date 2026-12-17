import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { registerOrderRoutes } from "../../server/src/routes/orders.js";

const jwtSecret = "order-session-test-secret";

function customerToken(overrides = {}) {
  return jwt.sign({ sub: "customer-1", email: "customer@example.com", role: "customer", authVersion: 0, ...overrides }, jwtSecret, {
    algorithm: "HS256", issuer: "quickcart", audience: "quickcart-customer", expiresIn: "1h"
  });
}

function createHarness({ customers = [], orders = [] } = {}) {
  const state = {
    products: [{ id: "p-1", storeId: "store-1", name: "Classic Tee", price: 2500, stock: 5, active: true }],
    stores: [{ id: "store-1", deliveryEnabled: true, deliveryFee: 300 }],
    discounts: [],
    orders: [...orders],
    customers: [...customers],
    customerUsers: [{ id: "customer-1", email: "customer@example.com", name: "Ada", emailVerified: true, authVersion: 0 }]
  };
  const collection = name => {
    if (name === "products") return {
      find(filter) { return { toArray: async () => state.products.filter(p => p.storeId === filter.storeId && p.active === true) }; },
      async updateOne(filter, update) {
        const product = state.products.find(item => item.id === filter.id && item.storeId === filter.storeId && (filter.stock?.$gte === undefined || item.stock >= filter.stock.$gte));
        if (!product) return { modifiedCount: 0 };
        product.stock += Number(update.$inc?.stock || 0);
        return { modifiedCount: 1 };
      }
    };
    if (name === "orders") {
      const matches = (item, filter) => Object.entries(filter).every(([key, value]) => {
        if (value && typeof value === "object" && Array.isArray(value.$in)) return value.$in.includes(item[key]);
        if (Array.isArray(value)) return JSON.stringify(item[key]) === JSON.stringify(value);
        return item[key] === value;
      });
      return {
        async insertOne(order) { state.orders.push(structuredClone(order)); return { insertedId: order.id }; },
        async findOne(filter) { return state.orders.find(item => matches(item, filter)) || null; },
        async updateOne(filter, update) { const row = state.orders.find(item => matches(item, filter)); if (!row) return { modifiedCount: 0 }; Object.assign(row, update.$set || {}); return { modifiedCount: 1 }; }
      };
    }
    if (name === "customer_users") return { async findOne(filter) { return state.customerUsers.find(item => item.id === filter.id) || null; } };
    if (name === "customers") return { async updateOne() { return { matchedCount: 1, modifiedCount: 1 }; } };
    if (name === "stores") return { async findOne(filter) { return state.stores.find(item => Object.entries(filter).every(([key, value]) => item[key] === value)) || null; } };
    if (name === "discounts") return { async findOne() { return null; } };
    if (name === "deliveries") return { async deleteMany() { return { deletedCount: 0 }; } };
    throw new Error("Unexpected collection " + name);
  };
  const database = { collection };
  const app = express();
  app.use(express.json());
  registerOrderRoutes(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-1" }; next(); },
    customerAuth: (_req, _res, next) => next(),
    customerTokenFor: () => "",
    now: () => new Date().toISOString(),
    randomUUID: () => "order-" + (state.orders.length + 1),
    randomBytes: () => Buffer.from("confirmation-token"),
    hashToken: value => "hash:" + value,
    getUserStore: async () => ({ id: "store-1", deliveryEnabled: true, deliveryFee: 300 }),
    jwt,
    jwtSecret,
    emailPattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
    sendOrderUpdateEmail: async () => {}
  });
  const server = app.listen(0);
  const url = new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
  return { state, server, url };
}

const guestOrder = {
  storeId: "store-1", customerName: "Ada", customerPhone: "08012345678",
  fulfillment: "pickup", paymentMethod: "pay_on_delivery", items: [{ id: "p-1", quantity: 1 }]
};

test("a garbage bearer token on checkout is rejected as an invalid session instead of becoming a guest order", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer not-a-real-token" },
      body: JSON.stringify(guestOrder)
    });
    const data = await response.json();
    assert.equal(response.status, 401);
    assert.equal(data.code, "INVALID_CUSTOMER_SESSION");
    assert.equal(h.state.orders.length, 0);
  } finally { h.server.close(); }
});

test("checkout with a valid customer token records ownership and is not a guest order", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + customerToken() },
      body: JSON.stringify(guestOrder)
    });
    const data = await response.json();
    assert.equal(response.status, 201);
    assert.equal(data.guestCheckout, false);
    assert.equal(h.state.orders[0].customerId, "customer-1");
  } finally { h.server.close(); }
});

test("customer update accepts the original confirmation token even when a stale bearer token is present", async () => {
  const h = createHarness({
    orders: [{
      id: "order-update", storeId: "store-1", status: "new", items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 2 }],
      customerEmail: "customer@example.com", customerConfirmationTokenHash: "hash:valid-confirmation", subtotal: 5000, deliveryFee: 0, discount: 0, total: 5000
    }]
  });
  try {
    const response = await fetch((await h.url) + "/api/orders/order-update/customer-update", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer garbage-token" },
      body: JSON.stringify({ confirmationToken: "valid-confirmation", action: "cancel" })
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.cancelled, true);
  } finally { h.server.close(); }
});

test("customer update rejects a garbage bearer token when no valid confirmation token is supplied", async () => {
  const h = createHarness({
    orders: [{
      id: "order-update", storeId: "store-1", status: "new", items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 2 }],
      customerEmail: "customer@example.com", customerConfirmationTokenHash: "hash:valid-confirmation", subtotal: 5000, deliveryFee: 0, discount: 0, total: 5000
    }]
  });
  try {
    const response = await fetch((await h.url) + "/api/orders/order-update/customer-update", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer garbage-token" },
      body: JSON.stringify({ action: "cancel" })
    });
    assert.equal(response.status, 403);
    assert.equal(h.state.orders[0].status, "new");
  } finally { h.server.close(); }
});

test("customer update accepts a verified customer session for the order email", async () => {
  const h = createHarness({
    orders: [{
      id: "order-update", storeId: "store-1", status: "new", items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 2 }],
      customerEmail: "customer@example.com", customerConfirmationTokenHash: "hash:valid-confirmation", subtotal: 5000, deliveryFee: 0, discount: 0, total: 5000
    }]
  });
  try {
    const response = await fetch((await h.url) + "/api/orders/order-update/customer-update", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + customerToken() },
      body: JSON.stringify({ action: "cancel" })
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.cancelled, true);
  } finally { h.server.close(); }
});

test("manual order phone validation strips non-digits before counting", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders/manual", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ customerName: "Ada", customerPhone: "abcdefgh", items: [{ name: "Custom service", price: 900, quantity: 1 }] })
    });
    assert.equal(response.status, 400);
    assert.equal(h.state.orders.length, 0);
  } finally { h.server.close(); }
});

test("manual order accepts a formatted international phone number", async () => {
  const h = createHarness();
  try {
    const response = await fetch((await h.url) + "/api/orders/manual", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ customerName: "Ada", customerPhone: "+234 801 234 5678", items: [{ name: "Custom service", price: 900, quantity: 1 }] })
    });
    assert.equal(response.status, 201);
    assert.equal(h.state.orders.length, 1);
  } finally { h.server.close(); }
});
