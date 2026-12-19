import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { registerOrderRoutes } from "../../server/src/routes/orders.js";
import { createMemoryDatabase } from "../helpers/memory-mongo.js";

const jwtSecret = "order-session-test-secret";

function customerToken(overrides = {}) {
  return jwt.sign({ sub: "customer-1", email: "customer@example.com", role: "customer", authVersion: 0, ...overrides }, jwtSecret, {
    algorithm: "HS256", issuer: "quickcart", audience: "quickcart-customer", expiresIn: "1h"
  });
}

function createHarness({ customers = [], orders = [], products, inventoryReservations = [], inventoryAdjustments = [], deliveries = [] } = {}) {
  const { state, collection } = createMemoryDatabase({
    products: structuredClone(products || [{ id: "p-1", storeId: "store-1", name: "Classic Tee", price: 2500, stock: 5, active: true }]),
    stores: [{ id: "store-1", deliveryEnabled: true, deliveryFee: 300 }],
    discounts: [], orders: structuredClone(orders), customers: structuredClone(customers),
    customer_users: [{ id: "customer-1", email: "customer@example.com", name: "Ada", emailVerified: true, authVersion: 0 }],
    checkout_attempts: [], inventory_reservations: structuredClone(inventoryReservations), inventory_adjustments: structuredClone(inventoryAdjustments), notification_outbox: [], deliveries: structuredClone(deliveries)
  });
  const database = { collection };
  const app = express();
  app.use(express.json());
  registerOrderRoutes(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-1" }; next(); },
    customerAuth: (_req, _res, next) => next(),
    customerTokenFor: () => "",
    now: () => new Date().toISOString(),
    randomUUID,
    randomBytes: size => Buffer.alloc(size, 1),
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

async function postCheckout(h, request, { authorization = "" } = {}) {
  const payload = { ...request, clientOrderId: request.clientOrderId || randomUUID() };
  if (!authorization && !payload.customerEmail) payload.customerEmail = "guest@example.com";
  const headers = { "content-type": "application/json", ...(authorization ? { authorization } : {}) };
  const quoteResponse = await fetch((await h.url) + "/api/orders/quote", { method: "POST", headers, body: JSON.stringify(payload) });
  const quote = await quoteResponse.json();
  assert.equal(quoteResponse.status, 200, "checkout fixture must first obtain a current server quote: " + JSON.stringify(quote));
  return fetch((await h.url) + "/api/orders", { method: "POST", headers, body: JSON.stringify({ ...payload, quoteVersion: quote.quoteVersion }) });
}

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
    const response = await postCheckout(h, guestOrder, { authorization: "Bearer " + customerToken() });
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

test("buyer cancellation closes at seller processing and rejects all completed orders", async () => {
  const statuses = ["processing", "ready", "shipped", "delivered", "picked_up"];
  const orders = statuses.map(status => {
    const id = "order-" + status;
    const confirmationToken = "cancel-token-" + status;
    return {
      id, storeId: "store-1", status, fulfillment: status === "shipped" || status === "delivered" ? "delivery" : "pickup",
      items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 1 }],
      customerEmail: "customer@example.com", customerConfirmationTokenHash: "hash:" + confirmationToken,
      subtotal: 2500, deliveryFee: 0, discount: 0, total: 2500
    };
  });
  const h = createHarness({ orders });
  try {
    for (const order of orders) {
      const confirmationToken = "cancel-token-" + order.status;
      const response = await fetch((await h.url) + "/api/orders/" + order.id + "/customer-update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirmationToken, action: "cancel", changeId: randomUUID() })
      });
      const data = await response.json();
      assert.equal(response.status, 409, order.status + " must be beyond the self-service cancellation cutoff");
      assert.equal(data.code, ["delivered", "picked_up"].includes(order.status) ? "ORDER_ALREADY_COMPLETED" : "ORDER_CANCELLATION_CLOSED");
      assert.equal(h.state.orders.find(current => current.id === order.id).status, order.status);
    }
  } finally { h.server.close(); }
});

test("buyer cancellation is blocked while payment is verified or an ALATPay transfer is active", async () => {
  const orders = ["paid", "awaiting_transfer"].map(paymentStatus => {
    const id = "order-payment-" + paymentStatus;
    const confirmationToken = "cancel-token-" + paymentStatus;
    return {
      id, storeId: "store-1", status: "new", paymentStatus,
      items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 1 }],
      customerEmail: "customer@example.com", customerConfirmationTokenHash: "hash:" + confirmationToken,
      subtotal: 2500, deliveryFee: 0, discount: 0, total: 2500
    };
  });
  const h = createHarness({ orders });
  try {
    for (const order of orders) {
      const confirmationToken = "cancel-token-" + order.paymentStatus;
      const response = await fetch((await h.url) + "/api/orders/" + order.id + "/customer-update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirmationToken, action: "cancel", changeId: randomUUID() })
      });
      const data = await response.json();
      assert.equal(response.status, 409);
      assert.equal(data.code, "ORDER_CANCELLATION_PAYMENT_LOCKED");
      assert.equal(h.state.orders.find(current => current.id === order.id).status, "new");
    }
  } finally { h.server.close(); }
});

test("buyer cancellation is blocked when a provider transaction remains active even if status is stale", async () => {
  const confirmationToken = "stale-active-transaction-token";
  const order = {
    id: "order-pending-provider-transaction", storeId: "store-1", status: "new", paymentStatus: "pending",
    paymentProvider: "alatpay", paymentTransactionId: "active-transaction",
    items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 1 }],
    customerEmail: "customer@example.com", customerConfirmationTokenHash: "hash:" + confirmationToken,
    subtotal: 2500, deliveryFee: 0, discount: 0, total: 2500
  };
  const h = createHarness({ orders: [order] });
  try {
    const response = await fetch((await h.url) + "/api/orders/" + order.id + "/customer-update", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmationToken, action: "cancel", changeId: randomUUID() })
    });
    const data = await response.json();
    assert.equal(response.status, 409);
    assert.equal(data.code, "ORDER_CANCELLATION_PAYMENT_LOCKED");
    assert.equal(h.state.orders[0].status, "new");
    assert.equal(h.state.products[0].stock, 5);
  } finally { h.server.close(); }
});

test("buyer cancellation is blocked while an ALATPay account is being initialized", async () => {
  const confirmationToken = "initializing-payment-cancel-token";
  const order = {
    id: "order-payment-initializing", storeId: "store-1", status: "new", paymentStatus: "pending",
    paymentInitializationLockId: "payment-init-lock",
    paymentInitializationLockExpiresAt: new Date(Date.now() + 120000).toISOString(),
    items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 1 }],
    customerEmail: "customer@example.com", customerConfirmationTokenHash: "hash:" + confirmationToken,
    subtotal: 2500, deliveryFee: 0, discount: 0, total: 2500
  };
  const h = createHarness({ orders: [order] });
  try {
    const response = await fetch((await h.url) + "/api/orders/" + order.id + "/customer-update", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmationToken, action: "cancel", changeId: randomUUID() })
    });
    const data = await response.json();
    assert.equal(response.status, 409);
    assert.equal(data.code, "ORDER_PAYMENT_INITIALIZATION_PENDING");
    assert.equal(h.state.orders[0].status, "new");
    assert.equal(h.state.products[0].stock, 5);
    assert.equal(h.state.inventory_reservations.length, 0, "a rejected cancellation must not alter inventory");
  } finally { h.server.close(); }
});

test("buyer cancellation replay releases a reserved ledger once and completes its change history", async () => {
  const confirmationToken = "cancel-replay-token";
  const order = {
    id: "order-cancel-replay", storeId: "store-1", status: "new", paymentStatus: "pending", inventoryReservationStatus: "reserved",
    fulfillment: "pickup", items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 1 }],
    customerEmail: "customer@example.com", customerConfirmationTokenHash: "hash:" + confirmationToken,
    subtotal: 2500, deliveryFee: 0, discount: 0, total: 2500
  };
  const reservationId = `${order.id}:p-1:initial`;
  const h = createHarness({
    orders: [order],
    products: [{ id: "p-1", storeId: "store-1", name: "Classic Tee", price: 2500, stock: 4, active: true, inventoryReservations: [{ reservationId, orderId: order.id, quantity: 1, state: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }] }],
    inventoryReservations: [{ _id: reservationId, reservationId, orderId: order.id, storeId: "store-1", productId: "p-1", quantity: 1, status: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }],
    deliveries: [{ id: "delivery-1", storeId: "store-1", orderId: order.id }]
  });
  try {
    const changeId = randomUUID();
    const cancel = async () => fetch((await h.url) + "/api/orders/" + order.id + "/customer-update", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmationToken, action: "cancel", changeId })
    });
    const first = await cancel();
    const firstData = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstData.cancelled, true);
    assert.equal(firstData.inventoryReleasePending, false);
    const replay = await cancel();
    const replayData = await replay.json();
    assert.equal(replay.status, 200);
    assert.equal(replayData.replayed, true);
    assert.equal(replayData.inventoryReleasePending, false);
    assert.equal(h.state.orders[0].inventoryReservationStatus, "released");
    assert.equal(h.state.orders[0].changeHistory.length, 1);
    assert.equal(h.state.orders[0].changeHistory[0].inventoryAdjustmentStatus, "completed");
    assert.equal(h.state.products[0].stock, 5, "retrying the same cancellation must not mint stock twice");
    assert.deepEqual(h.state.products[0].inventoryReservations, []);
    assert.equal(h.state.inventory_reservations[0].status, "released");
    assert.equal(h.state.deliveries.length, 0);
  } finally { h.server.close(); }
});

test("legacy cancelled orders without an explicit pending release are not blindly restocked", async () => {
  const confirmationToken = "legacy-cancel-token";
  const order = {
    id: "order-legacy-cancelled", storeId: "store-1", status: "cancelled", paymentStatus: "pending",
    fulfillment: "pickup", items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 1 }],
    customerEmail: "customer@example.com", customerConfirmationTokenHash: "hash:" + confirmationToken,
    subtotal: 2500, deliveryFee: 0, discount: 0, total: 2500
  };
  const reservationId = `${order.id}:p-1:initial`;
  const h = createHarness({
    orders: [order],
    products: [{ id: "p-1", storeId: "store-1", name: "Classic Tee", price: 2500, stock: 5, active: true, inventoryReservations: [{ reservationId, orderId: order.id, quantity: 1, state: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }] }],
    inventoryReservations: [{ _id: reservationId, reservationId, orderId: order.id, storeId: "store-1", productId: "p-1", quantity: 1, status: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }]
  });
  try {
    const response = await fetch((await h.url) + "/api/orders/" + order.id + "/customer-update", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmationToken, action: "cancel", changeId: randomUUID() })
    });
    const data = await response.json();
    assert.equal(response.status, 202);
    assert.equal(data.cancelled, true);
    assert.equal(data.inventoryReleasePending, true);
    assert.equal(data.inventoryReconciliationRequired, true);
    assert.equal(h.state.products[0].stock, 5, "an ambiguous legacy reservation must not be credited again");
    assert.equal(h.state.inventory_reservations[0].status, "reserved");
  } finally { h.server.close(); }
});

test("seller order cancellation is blocked during payment setup or while a provider transaction is active", async () => {
  const orders = [
    {
      id: "seller-payment-initializing", storeId: "store-1", status: "new", paymentStatus: "pending",
      paymentInitializationLockId: "init-lock", paymentInitializationLockExpiresAt: new Date(Date.now() + 120000).toISOString(), items: []
    },
    {
      id: "seller-active-provider-payment", storeId: "store-1", status: "new", paymentStatus: "pending",
      paymentProvider: "alatpay", paymentTransactionId: "active-transaction", items: []
    }
  ];
  const h = createHarness({ orders });
  try {
    for (const order of orders) {
      const response = await fetch((await h.url) + "/api/orders/" + order.id + "/status", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "cancelled" })
      });
      const data = await response.json();
      assert.equal(response.status, 409);
      assert.ok(data.code === "ORDER_PAYMENT_INITIALIZATION_PENDING" || /active provider payment/i.test(data.error));
      assert.equal(h.state.orders.find(row => row.id === order.id).status, "new");
    }
  } finally { h.server.close(); }
});

test("seller cancellation replay does not credit ambiguous legacy inventory twice", async () => {
  const order = {
    id: "seller-order-legacy-cancelled", storeId: "store-1", status: "cancelled", fulfillment: "pickup",
    items: [{ id: "p-1", name: "Classic Tee", price: 2500, quantity: 1 }]
  };
  const reservationId = `${order.id}:p-1:initial`;
  const h = createHarness({
    orders: [order],
    products: [{ id: "p-1", storeId: "store-1", name: "Classic Tee", price: 2500, stock: 5, active: true, inventoryReservations: [{ reservationId, orderId: order.id, quantity: 1, state: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }] }],
    inventoryReservations: [{ _id: reservationId, reservationId, orderId: order.id, storeId: "store-1", productId: "p-1", quantity: 1, status: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }]
  });
  try {
    const response = await fetch((await h.url) + "/api/orders/" + order.id + "/status", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "cancelled" })
    });
    const data = await response.json();
    assert.equal(response.status, 202);
    assert.equal(data.inventoryPending, true);
    assert.equal(data.inventoryReconciliationRequired, true);
    assert.equal(h.state.products[0].stock, 5, "ambiguous legacy state must not receive a second stock credit");
    assert.equal(h.state.inventory_reservations[0].status, "reserved");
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
      body: JSON.stringify({ clientOrderId: randomUUID(), customerName: "Ada", customerPhone: "+234 801 234 5678", items: [{ name: "Custom service", price: 900, quantity: 1 }] })
    });
    assert.equal(response.status, 201);
    assert.equal(h.state.orders.length, 1);
  } finally { h.server.close(); }
});
