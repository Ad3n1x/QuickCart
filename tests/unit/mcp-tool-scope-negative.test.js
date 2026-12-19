import test from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import express from "express";
import { createMemoryDatabase } from "../helpers/memory-mongo.js";
import { registerQuickCartMcp, SELLER_MCP_SCOPES, TOOL_SCOPES } from "../../server/src/mcp/quickcart-connect.js";
import { registerQuickCartBuyerMcp } from "../../server/src/mcp/quickcart-buyer-mcp.js";

/**
 * Per-tool scope enforcement for the seller and buyer MCP servers.
 *
 * The servers enforce least privilege at registration time: a tool whose
 * resource/action scope the token does not hold is never registered, so it is
 * absent from tools/list and tools/call rejects it as unknown. These tests drive
 * the real transport over HTTP and prove both halves for every tool, and that a
 * rejected call never reaches its handler.
 */

const sha256 = value => hash("sha256", String(value), "hex");
const TOOL_DENIED = /not found/i;

// A database stub that records every write so a rejected tool call can be shown
// to have had no side effect.
function recordingDatabase(rows) {
  const writes = [];
  const matches = (row, filter) => Object.entries(filter).every(([key, value]) => {
    if (key === "$or") return value.some(clause => matches(row, clause));
    if (key === "$and") return value.every(clause => matches(row, clause));
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if ("$exists" in value) return (row[key] !== undefined) === value.$exists;
      if ("$gt" in value) return String(row[key] ?? "") > String(value.$gt);
      if ("$ne" in value) return row[key] !== value.$ne;
      if ("$nin" in value) return !value.$nin.includes(row[key]);
      if ("$in" in value) return Array.isArray(row[key]) ? value.$in.some(item => row[key].includes(item)) : value.$in.includes(row[key]);
    }
    return row[key] === value;
  });
  const database = {
    writes,
    collection(name) {
      const records = rows[name] ?? [];
      return {
        async findOne(filter) { return records.find(row => matches(row, filter)) || null; },
        async insertOne(document) { writes.push({ name, op: "insertOne", document }); return { insertedId: "id" }; },
        async updateOne(filter, update) { writes.push({ name, op: "updateOne", filter, update }); return { matchedCount: 1, modifiedCount: 1 }; },
        async deleteOne(filter) { writes.push({ name, op: "deleteOne", filter }); return { deletedCount: 1 }; },
        async deleteMany(filter) { writes.push({ name, op: "deleteMany", filter }); return { deletedCount: 1 }; },
        async countDocuments() { return 0; },
        find() {
          const cursor = { sort() { return cursor; }, limit() { return cursor; }, project() { return cursor; }, async toArray() { return []; } };
          return cursor;
        }
      };
    }
  };
  return database;
}

function sellerRows(token, scopes) {
  return {
    mcp_access_tokens: [{
      id: "token-1", tokenHash: sha256(token), storeId: "store-1", userId: "seller-1",
      expiresAt: "2099-01-01T00:00:00.000Z", scopes, authVersion: 0
    }],
    users: [{ id: "seller-1", emailVerified: true, authVersion: 0 }],
    stores: [{ id: "store-1", userId: "seller-1", storeName: "Ada Store", slug: "ada-store" }],
    products: [], orders: [], discounts: [], suppliers: [], expenses: [], invoices: [], referrals: [], deliveries: [], stock_movements: [], purchase_orders: []
  };
}

function buyerRows(token, scopes, { orders = [] } = {}) {
  return {
    buyer_mcp_access_tokens: [{
      id: "buyer-token-1", tokenHash: sha256(token), customerId: "customer-1",
      expiresAt: "2099-01-01T00:00:00.000Z", scopes, authVersion: 0
    }],
    customer_users: [{ id: "customer-1", email: "buyer@example.com", name: "Buyer", emailVerified: true, authVersion: 0, isActive: true }],
    orders, products: [], stores: []
  };
}

function buildSellerApp(token, scopes) {
  const database = recordingDatabase(sellerRows(token, scopes));
  const app = express();
  app.use(express.json());
  registerQuickCartMcp(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-1", authVersion: 0 }; next(); },
    getUserStore: async () => null,
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 2)
  });
  return { app, database };
}

function buildMutableSellerApp(token, scopes, { order = null, products = [], reservations = [], deliveries = [], purchaseOrders = [], stockMovements = [] } = {}) {
  const { state, collection } = createMemoryDatabase({
    mcp_access_tokens: [{ id: "seller-token-1", tokenHash: sha256(token), userId: "seller-1", storeId: "store-1", expiresAt: "2099-01-01T00:00:00.000Z", scopes, authVersion: 0 }],
    users: [{ id: "seller-1", emailVerified: true, authVersion: 0, isActive: true }],
    stores: [{ id: "store-1", userId: "seller-1", storeName: "Ada Store", slug: "ada-store" }],
    orders: order ? [structuredClone(order)] : [], products: structuredClone(products),
    inventory_reservations: structuredClone(reservations), inventory_adjustments: [], deliveries: structuredClone(deliveries),
    purchaseOrders: structuredClone(purchaseOrders), stockMovements: structuredClone(stockMovements),
    discounts: [], suppliers: [], expenses: [], invoices: [], referrals: [], stock_movements: [], purchase_orders: []
  });
  const database = { state, collection };
  const app = express();
  app.use(express.json());
  registerQuickCartMcp(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-1", authVersion: 0 }; next(); },
    getUserStore: async () => ({ id: "store-1", userId: "seller-1", storeName: "Ada Store" }),
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 2)
  });
  return { app, database, state };
}

function buildBuyerApp(token, scopes, options) {
  const database = recordingDatabase(buyerRows(token, scopes, options));
  const app = express();
  app.use(express.json());
  registerQuickCartBuyerMcp(app, {
    db: async () => database,
    customerAuth: (req, _res, next) => { req.customer = { sub: "customer-1", email: "buyer@example.com", authVersion: 0 }; next(); },
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 2)
  });
  return { app, database };
}

function buildMutableBuyerApp(token, scopes, { order = null, products = [], reservations = [], deliveries = [], failFirstRelease = false } = {}) {
  const { state, collection } = createMemoryDatabase({
    buyer_mcp_access_tokens: [{ id: "buyer-token-1", tokenHash: sha256(token), customerId: "customer-1", expiresAt: "2099-01-01T00:00:00.000Z", scopes, authVersion: 0 }],
    customer_users: [{ id: "customer-1", email: "buyer@example.com", name: "Buyer", emailVerified: true, authVersion: 0, isActive: true }],
    orders: order ? [structuredClone(order)] : [],
    products: structuredClone(products), stores: [], deliveries: structuredClone(deliveries),
    inventory_reservations: structuredClone(reservations), inventory_adjustments: []
  });
  const writes = [];
  let failRelease = failFirstRelease;
  const database = {
    writes,
    state,
    collection(name) {
      const target = collection(name);
      return new Proxy(target, {
        get(targetCollection, property) {
          if (property === "updateOne") return async (filter, update, options) => {
            writes.push({ name, op: "updateOne", filter: structuredClone(filter), update: structuredClone(update) });
            if (name === "products" && failRelease && Number(update?.$inc?.stock) > 0) {
              failRelease = false;
              throw new Error("simulated inventory release outage");
            }
            return targetCollection.updateOne(filter, update, options);
          };
          const value = Reflect.get(targetCollection, property, targetCollection);
          return typeof value === "function" ? value.bind(targetCollection) : value;
        }
      });
    }
  };
  const app = express();
  app.use(express.json());
  registerQuickCartBuyerMcp(app, {
    db: async () => database,
    customerAuth: (req, _res, next) => { req.customer = { sub: "customer-1", email: "buyer@example.com", authVersion: 0 }; next(); },
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 2)
  });
  return { app, database, state };
}

// The transport answers JSON-RPC over server-sent events; unwrap the data frame.
function parseRpc(text) {
  const line = String(text).split("\n").find(entry => entry.startsWith("data: "));
  if (!line) return null;
  try { return JSON.parse(line.slice(6)); } catch { return null; }
}

async function rpc(app, path, token, method, params = {}) {
  const server = app.listen(0);
  try {
    const base = await new Promise(resolveUrl => server.once("listening", () => resolveUrl("http://127.0.0.1:" + server.address().port)));
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    });
    const text = await response.text();
    return { status: response.status, payload: parseRpc(text) };
  } finally { server.close(); }
}

// The transport records lastUsedAt on the token when it authenticates. That is
// authentication bookkeeping, not a tool side effect, so it is excluded here.
const AUTH_BOOKKEEPING = new Set(["mcp_access_tokens", "buyer_mcp_access_tokens"]);
const toolWrites = database => database.writes.filter(write => !AUTH_BOOKKEEPING.has(write.name));

const listTools = async (app, path, token) => {
  const result = await rpc(app, path, token, "tools/list");
  assert.equal(result.status, 200, "tools/list must succeed for a valid token");
  return (result.payload?.result?.tools ?? []).map(tool => tool.name).sort();
};

test("seller MCP order cancellation uses the reservation ledger, restores stock once and blocks active payments", async () => {
  const token = "qc_mcp_seller_order_cancel";
  const scope = ["quickcart:orders:write"];
  const order = {
    id: "seller-cancel-order", storeId: "store-1", status: "new", paymentStatus: "pending",
    fulfillment: "pickup", inventoryReservationStatus: "reserved", items: [{ id: "product-1", quantity: 2 }]
  };
  const reservationId = `${order.id}:product-1:initial`;
  const { app, state } = buildMutableSellerApp(token, scope, {
    order,
    products: [{ id: "product-1", storeId: "store-1", stock: 3, active: true, inventoryReservations: [{ reservationId, orderId: order.id, quantity: 2, state: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }] }],
    reservations: [{ _id: reservationId, reservationId, orderId: order.id, storeId: "store-1", productId: "product-1", quantity: 2, status: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }]
  });
  const cancel = () => rpc(app, "/mcp", token, "tools/call", {
    name: "quickcart_update_order_status", arguments: { orderId: order.id, status: "cancelled", confirm: true }
  });
  const first = await cancel();
  assert.equal(first.payload?.error, undefined);
  const firstResult = JSON.parse(first.payload.result.content[0].text);
  assert.equal(firstResult.status, "cancelled");
  assert.equal(firstResult.inventoryPending, false);
  assert.equal(firstResult.replayed, false);
  assert.equal(state.orders[0].inventoryReservationStatus, "released");
  assert.equal(state.products[0].stock, 5);
  assert.deepEqual(state.products[0].inventoryReservations, []);
  assert.equal(state.inventory_reservations[0].status, "released");

  const replay = await cancel();
  assert.equal(replay.payload?.error, undefined);
  assert.equal(JSON.parse(replay.payload.result.content[0].text).replayed, true);
  assert.equal(state.products[0].stock, 5, "same-status replays cannot credit stock again");

  const lockedOrder = {
    id: "seller-cancel-active-payment", storeId: "store-1", status: "new", paymentStatus: "pending",
    paymentProvider: "alatpay", paymentTransactionId: "active-transaction", items: []
  };
  const locked = buildMutableSellerApp(token, scope, { order: lockedOrder });
  const denied = await rpc(locked.app, "/mcp", token, "tools/call", {
    name: "quickcart_update_order_status", arguments: { orderId: lockedOrder.id, status: "cancelled", confirm: true }
  });
  assert.equal(denied.payload?.result?.isError, true);
  assert.match(denied.payload?.result?.content?.[0]?.text || "", /verified or active payment/i);
  assert.equal(locked.state.orders[0].status, "new");
});

test("seller MCP delivery tracking cannot reopen cancelled orders or bypass payment checks", async () => {
  const token = "qc_mcp_seller_delivery_guard";
  const scope = ["quickcart:deliveries:write"];
  const cancelledOrder = { id: "cancelled-delivery-order", storeId: "store-1", status: "cancelled", fulfillment: "delivery", items: [] };
  const cancelledHarness = buildMutableSellerApp(token, scope, {
    order: cancelledOrder,
    deliveries: [{ id: "delivery-cancelled", storeId: "store-1", orderId: cancelledOrder.id, status: "in_transit", timeline: [{ status: "in_transit" }] }]
  });
  const cancelled = await rpc(cancelledHarness.app, "/mcp", token, "tools/call", {
    name: "quickcart_update_delivery", arguments: { deliveryId: "delivery-cancelled", status: "delivered", confirm: true }
  });
  assert.equal(cancelled.payload?.result?.isError, true);
  assert.match(cancelled.payload?.result?.content?.[0]?.text || "", /cancelled orders cannot be reopened/i);
  assert.equal(cancelledHarness.state.orders[0].status, "cancelled");
  assert.equal(cancelledHarness.state.deliveries[0].status, "in_transit");

  const assignHarness = buildMutableSellerApp(token, scope, { order: cancelledOrder });
  const assignment = await rpc(assignHarness.app, "/mcp", token, "tools/call", {
    name: "quickcart_assign_delivery", arguments: { orderId: cancelledOrder.id, courierName: "Courier", courierPhone: "", trackingReference: "", notes: "", confirm: true }
  });
  assert.equal(assignment.payload?.result?.isError, true);
  assert.equal(assignHarness.state.deliveries.length, 0);

  const unpaidOrder = {
    id: "unpaid-delivery-order", storeId: "store-1", status: "processing", fulfillment: "delivery",
    paymentReceiptRequired: true, paymentStatus: "pending", paymentMethod: "seller_direct", items: []
  };
  const unpaidHarness = buildMutableSellerApp(token, scope, {
    order: unpaidOrder,
    deliveries: [{ id: "delivery-unpaid", storeId: "store-1", orderId: unpaidOrder.id, status: "assigned", timeline: [{ status: "assigned" }] }]
  });
  const unpaid = await rpc(unpaidHarness.app, "/mcp", token, "tools/call", {
    name: "quickcart_update_delivery", arguments: { deliveryId: "delivery-unpaid", status: "in_transit", confirm: true }
  });
  assert.equal(unpaid.payload?.result?.isError, true);
  assert.match(unpaid.payload?.result?.content?.[0]?.text || "", /verify payment before dispatch/i);
  assert.equal(unpaidHarness.state.orders[0].status, "processing");
  assert.equal(unpaidHarness.state.deliveries[0].status, "assigned");

  const initializingOrder = {
    id: "initializing-delivery-order", storeId: "store-1", status: "processing", fulfillment: "delivery",
    paymentStatus: "pending", paymentInitializationLockId: "init-lock",
    paymentInitializationLockExpiresAt: new Date(Date.now() + 120000).toISOString(), items: []
  };
  const initializingHarness = buildMutableSellerApp(token, scope, {
    order: initializingOrder,
    deliveries: [{ id: "delivery-initializing", storeId: "store-1", orderId: initializingOrder.id, status: "assigned", timeline: [{ status: "assigned" }] }]
  });
  const initializing = await rpc(initializingHarness.app, "/mcp", token, "tools/call", {
    name: "quickcart_update_delivery", arguments: { deliveryId: "delivery-initializing", status: "in_transit", confirm: true }
  });
  assert.equal(initializing.payload?.result?.isError, true);
  assert.match(initializing.payload?.result?.content?.[0]?.text || "", /payment initialization is in progress/i);
  assert.equal(initializingHarness.state.orders[0].status, "processing");
  assert.equal(initializingHarness.state.deliveries[0].status, "assigned");
});

test("seller MCP purchase-order receipt records and replays stock movements once", async () => {
  const token = "qc_mcp_seller_po_receipt_once";
  const purchaseOrder = {
    id: "po-once", storeId: "store-1", status: "draft",
    items: [{ productId: "product-po", quantity: 3, unitCost: 50 }]
  };
  const { app, state } = buildMutableSellerApp(token, ["quickcart:purchase-orders:write"], {
    products: [{ id: "product-po", storeId: "store-1", stock: 7 }], purchaseOrders: [purchaseOrder]
  });
  const call = () => rpc(app, "/mcp", token, "tools/call", {
    name: "quickcart_receive_purchase_order", arguments: { purchaseOrderId: purchaseOrder.id, confirm: true }
  });
  const first = await call();
  assert.equal(first.payload?.result?.isError, undefined);
  assert.equal(state.products[0].stock, 10);
  assert.equal(state.stockMovements.length, 1);
  assert.equal(state.stockMovements[0].status, "applied");
  assert.equal(state.purchaseOrders[0].status, "received");
  const replay = await call();
  assert.equal(replay.payload?.result?.isError, undefined);
  assert.equal(state.products[0].stock, 10);
  assert.equal(state.stockMovements.length, 1);
});

test("seller MCP purchase-order receipt blocks ambiguous stock movement replay", async () => {
  const token = "qc_mcp_seller_po_receipt";
  const purchaseOrder = {
    id: "po-pending", storeId: "store-1", status: "draft",
    items: [{ productId: "product-po", quantity: 3, unitCost: 50 }]
  };
  const { app, state } = buildMutableSellerApp(token, ["quickcart:purchase-orders:write"], {
    products: [{ id: "product-po", storeId: "store-1", stock: 7 }],
    purchaseOrders: [purchaseOrder],
    stockMovements: [{ id: "po-pending:0:product-po", storeId: "store-1", productId: "product-po", quantity: 3, reason: "purchase_order_received", reference: "po-pending", status: "pending" }]
  });
  const result = await rpc(app, "/mcp", token, "tools/call", {
    name: "quickcart_receive_purchase_order", arguments: { purchaseOrderId: purchaseOrder.id, confirm: true }
  });
  assert.equal(result.payload?.result?.isError, true);
  assert.match(result.payload?.result?.content?.[0]?.text || "", /already processing|reconciliation/i);
  assert.equal(state.products[0].stock, 7);
  assert.equal(state.purchaseOrders[0].status, "draft");
});

test("seller MCP delivery completion commits its reserved inventory exactly once", async () => {
  const token = "qc_mcp_seller_delivery_commit";
  const order = {
    id: "delivery-complete-order", storeId: "store-1", status: "shipped", fulfillment: "delivery",
    paymentReceiptRequired: true, paymentStatus: "paid", inventoryReservationStatus: "reserved", items: [{ id: "product-1", quantity: 1 }]
  };
  const reservationId = `${order.id}:product-1:initial`;
  const { app, state } = buildMutableSellerApp(token, ["quickcart:deliveries:write"], {
    order,
    products: [{ id: "product-1", storeId: "store-1", stock: 4, active: true, inventoryReservations: [{ reservationId, orderId: order.id, quantity: 1, state: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }] }],
    reservations: [{ _id: reservationId, reservationId, orderId: order.id, storeId: "store-1", productId: "product-1", quantity: 1, status: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }],
    deliveries: [{ id: "delivery-complete", storeId: "store-1", orderId: order.id, status: "in_transit", timeline: [{ status: "in_transit" }] }]
  });
  const call = () => rpc(app, "/mcp", token, "tools/call", {
    name: "quickcart_update_delivery", arguments: { deliveryId: "delivery-complete", status: "delivered", confirm: true }
  });
  const result = await call();
  assert.equal(result.payload?.error, undefined);
  assert.equal(JSON.parse(result.payload.result.content[0].text).inventoryPending, false);
  assert.equal(state.orders[0].status, "delivered");
  assert.equal(state.orders[0].inventoryReservationStatus, "committed");
  assert.equal(state.products[0].stock, 4, "committing a sale does not restore stock");
  assert.deepEqual(state.products[0].inventoryReservations, []);
  assert.equal(state.inventory_reservations[0].status, "committed");

  const replay = await call();
  assert.equal(replay.payload?.error, undefined);
  assert.equal(JSON.parse(replay.payload.result.content[0].text).inventoryPending, false);
  assert.equal(state.products[0].stock, 4);
});

test("seller MCP cannot advance an unpaid receipt-required order into fulfilment", async () => {
  const token = "qc_mcp_seller_order_payment_guard";
  const order = {
    id: "seller-unpaid-order", storeId: "store-1", status: "processing", paymentStatus: "pending",
    paymentReceiptRequired: true, paymentMethod: "seller_direct", fulfillment: "delivery", items: []
  };
  const { app, state } = buildMutableSellerApp(token, ["quickcart:orders:write"], { order });
  const result = await rpc(app, "/mcp", token, "tools/call", {
    name: "quickcart_update_order_status", arguments: { orderId: order.id, status: "shipped", confirm: true }
  });
  assert.equal(result.payload?.result?.isError, true);
  assert.match(result.payload?.result?.content?.[0]?.text || "", /verify payment before fulfilment/i);
  assert.equal(state.orders[0].status, "processing");
});

test("every seller scope exposes exactly the tools that require it, and nothing more", async () => {
  const covered = new Set();
  for (const scope of SELLER_MCP_SCOPES) {
    const token = "qc_mcp_scope_" + scope.replaceAll(":", "_");
    const { app } = buildSellerApp(token, [scope]);
    const exposed = await listTools(app, "/mcp", token);
    const expected = Object.keys(TOOL_SCOPES).filter(tool => TOOL_SCOPES[tool] === scope).sort();
    assert.deepEqual(exposed, expected, "scope " + scope + " must expose only its own tools");
    for (const tool of expected) covered.add(tool);
  }
  const unmapped = Object.keys(TOOL_SCOPES).filter(tool => !covered.has(tool));
  assert.deepEqual(unmapped, [], "every mapped tool must belong to a scope that registers it: " + unmapped.join(", "));
});

test("a mutating seller tool never accepts a read-only scope", () => {
  // The dangerous failure is not a missing mapping but an over-permissive one: a
  // tool that changes state while accepting a ":read" grant would let a
  // read-only connection write. Names carry the intent, so assert it directly.
  const readOnlyNames = /_(list|get|summary|profile|search|history|details|read)_?|^quickcart_(list|get|sales)_/;
  const mutatingVerbs = /(create|update|delete|adjust|assign|receive|cancel|prepare|confirm|send|mark|refund)/;
  for (const [tool, scope] of Object.entries(TOOL_SCOPES)) {
    if (mutatingVerbs.test(tool)) {
      assert.match(scope, /:write$/, tool + " mutates state but is mapped to " + scope);
      assert.doesNotMatch(scope, /:read$/, tool + " mutates state but is mapped to a read scope");
    }
    if (readOnlyNames.test(tool) && !mutatingVerbs.test(tool)) {
      assert.match(scope, /:read$/, tool + " only reads but is mapped to " + scope);
    }
  }
});

test("a read-only seller token cannot invoke any mutating tool", async () => {
  const readOnly = [...SELLER_MCP_SCOPES].filter(scope => scope.endsWith(":read"));
  const token = "qc_mcp_read_only_everything";
  const { app } = buildSellerApp(token, readOnly);
  const exposed = await listTools(app, "/mcp", token);
  const mutating = exposed.filter(tool => !/:read$/.test(TOOL_SCOPES[tool]));
  assert.deepEqual(mutating, [], "a token holding every read scope must expose no mutating tool: " + mutating.join(", "));
});

test("a token holding every seller scope sees every mapped tool", async () => {
  const token = "qc_mcp_all_scopes";
  const { app } = buildSellerApp(token, [...SELLER_MCP_SCOPES]);
  const exposed = await listTools(app, "/mcp", token);
  assert.deepEqual(exposed, Object.keys(TOOL_SCOPES).sort());
});

test("every seller tool is rejected as unknown for a token without its scope, with no side effect", async () => {
  const tools = Object.keys(TOOL_SCOPES);
  for (const tool of tools) {
    const required = TOOL_SCOPES[tool];
    const wrongScope = SELLER_MCP_SCOPES.find(scope => scope !== required);
    assert.ok(wrongScope, "there must be another scope to hold instead of " + required);
    const token = "qc_mcp_denied_" + tool;
    const { app, database } = buildSellerApp(token, [wrongScope]);
    const result = await rpc(app, "/mcp", token, "tools/call", { name: tool, arguments: { confirm: true, limit: 1, id: "test-id", orderId: "test-id", productId: "test-id" } });
    assert.equal(result.status, 200, tool + " must be answered, not crash the transport");
    assert.ok(result.payload?.error, tool + " must be rejected when its scope is not granted");
    assert.match(String(result.payload.error.message), TOOL_DENIED, tool + " must be reported as an unknown tool");
    assert.deepEqual(toolWrites(database), [], tool + " must not touch the database when its scope is not granted");
  }
});

test("a granted seller tool does reach its handler, so the denial above is meaningful", async () => {
  const token = "qc_mcp_allowed_store_read";
  const { app } = buildSellerApp(token, ["quickcart:store:read"]);
  const result = await rpc(app, "/mcp", token, "tools/call", { name: "quickcart_store_profile", arguments: {} });
  assert.equal(result.status, 200);
  assert.equal(result.payload?.error, undefined, "the permitted tool must not be rejected");
  assert.ok(result.payload?.result, "the permitted tool must return a result");
});

test("buyer scope enforcement matches the registration conditions in the source", async () => {
  const source = readFileSync(resolve(process.cwd(), "server/src/mcp/quickcart-buyer-mcp.js"), "utf8");
  const mapping = new Map();
  for (const match of source.matchAll(/if\(\s*allows\("([^"]+)"\)\s*\)\s*server\.registerTool\("([^"]+)"/g)) {
    mapping.set(match[2], match[1]);
  }
  assert.ok(mapping.size >= 5, "the buyer tool scope map must be discoverable from the source");

  const scopes = [...new Set(mapping.values())];
  for (const scope of scopes) {
    const token = "qc_buyer_mcp_scope_" + scope.replaceAll(":", "_");
    const { app } = buildBuyerApp(token, [scope]);
    const exposed = await listTools(app, "/buyer-mcp", token);
    const expected = [...mapping.entries()].filter(([, required]) => required === scope).map(([tool]) => tool).sort();
    assert.deepEqual(exposed, expected, "buyer scope " + scope + " must expose exactly its tools");
  }
});

test("every buyer tool is rejected as unknown for a token without its scope, with no side effect", async () => {
  const source = readFileSync(resolve(process.cwd(), "server/src/mcp/quickcart-buyer-mcp.js"), "utf8");
  const mapping = new Map();
  for (const match of source.matchAll(/if\(\s*allows\("([^"]+)"\)\s*\)\s*server\.registerTool\("([^"]+)"/g)) {
    mapping.set(match[2], match[1]);
  }
  const scopes = [...new Set(mapping.values())];
  for (const [tool, required] of mapping) {
    const wrongScope = scopes.find(scope => scope !== required);
    assert.ok(wrongScope, "there must be another buyer scope to hold instead of " + required);
    const token = "qc_buyer_mcp_denied_" + tool;
    const { app, database } = buildBuyerApp(token, [wrongScope]);
    const result = await rpc(app, "/buyer-mcp", token, "tools/call", { name: tool, arguments: { confirm: true, limit: 1, orderId: "test-id", items: [] } });
    assert.equal(result.status, 200, tool + " must be answered, not crash the transport");
    assert.ok(result.payload?.error, tool + " must be rejected when its scope is not granted");
    assert.match(String(result.payload.error.message), TOOL_DENIED, tool + " must be reported as an unknown tool");
    assert.deepEqual(toolWrites(database), [], tool + " must not touch the database when its scope is not granted");
  }
});

test("buyer MCP cancellation blocks active provider payments and atomically guards eligible updates", async () => {
  const token = "qc_buyer_mcp_cancel_order";
  const scope = ["quickcart:buyer:orders:write"];
  const lockedPayments = [
    { paymentStatus: "paid" },
    { paymentStatus: "awaiting_transfer" },
    { paymentStatus: "pending", paymentProvider: "alatpay", paymentTransactionId: "active-transaction" }
  ];
  for (const payment of lockedPayments) {
    const paymentStatus = payment.paymentStatus;
    const order = {
      id: "order-" + paymentStatus + (payment.paymentTransactionId ? "-with-transaction" : ""), customerId: "customer-1", customerEmail: "buyer@example.com",
      status: "new", ...payment, items: [{ id: "product-1", quantity: 1 }]
    };
    const { app, database } = buildBuyerApp(token, scope, { orders: [order] });
    const result = await rpc(app, "/buyer-mcp", token, "tools/call", {
      name: "quickcart_cancel_order", arguments: { orderId: order.id, confirm: true }
    });
    assert.equal(result.status, 200);
    assert.equal(result.payload?.result?.isError, true, paymentStatus + " orders must be blocked");
    assert.match(result.payload?.result?.content?.[0]?.text || "", /can no longer be cancelled/i);
    assert.deepEqual(toolWrites(database).filter(write => write.name === "orders"), [], "locked orders must not be updated");
  }

  const order = {
    id: "order-pending", storeId: "store-1", customerId: "customer-1", customerEmail: "buyer@example.com",
    status: "new", paymentStatus: "pending", inventoryReservationStatus: "reserved", items: [{ id: "product-1", quantity: 1 }]
  };
  const reservationId = `${order.id}:product-1:initial`;
  const { app, database, state } = buildMutableBuyerApp(token, scope, {
    order,
    products: [{ id: "product-1", storeId: "store-1", stock: 4, active: true, inventoryReservations: [{ reservationId, orderId: order.id, quantity: 1, state: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }] }],
    reservations: [{ _id: reservationId, reservationId, orderId: order.id, storeId: "store-1", productId: "product-1", quantity: 1, status: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }],
    deliveries: [{ id: "delivery-1", storeId: "store-1", orderId: order.id }]
  });
  let cancelled;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await rpc(app, "/buyer-mcp", token, "tools/call", {
      name: "quickcart_cancel_order", arguments: { orderId: order.id, confirm: true }
    });
    assert.equal(result.status, 200);
    assert.equal(result.payload?.error, undefined);
    assert.ok(result.payload?.result, "eligible orders must reach the cancellation handler");
    cancelled = JSON.parse(result.payload.result.content[0].text);
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.stockRestored, true);
    assert.equal(cancelled.inventoryReleasePending, false);
    assert.equal(cancelled.replayed, attempt === 1);
  }
  const update = database.writes.find(write => write.name === "orders" && write.op === "updateOne" && write.filter.status?.$in);
  assert.ok(update, "the eligible order must have a conditional status update");
  assert.deepEqual(update.filter.status, { $in: ["new", "confirmed"] });
  assert.deepEqual(update.filter.items, order.items);
  assert.deepEqual(update.filter.paymentStatus, { $nin: ["paid", "awaiting_transfer"] });
  assert.equal(state.orders[0].status, "cancelled");
  assert.equal(state.orders[0].inventoryReservationStatus, "released");
  assert.equal(state.products[0].stock, 5, "a replay must not restore reserved stock twice");
  assert.deepEqual(state.products[0].inventoryReservations, []);
  assert.equal(state.inventory_reservations[0].status, "released");
  assert.equal(state.deliveries.length, 0);
});

test("buyer MCP cancellation retries a failed inventory release without losing the pending state", async () => {
  const token = "qc_buyer_mcp_cancel_retry";
  const order = {
    id: "order-retry", storeId: "store-1", customerId: "customer-1", customerEmail: "buyer@example.com",
    status: "new", paymentStatus: "pending", inventoryReservationStatus: "reserved", items: [{ id: "product-1", quantity: 2 }]
  };
  const reservationId = `${order.id}:product-1:initial`;
  const { app, state } = buildMutableBuyerApp(token, ["quickcart:buyer:orders:write"], {
    order,
    products: [{ id: "product-1", storeId: "store-1", stock: 3, active: true, inventoryReservations: [{ reservationId, orderId: order.id, quantity: 2, state: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }] }],
    reservations: [{ _id: reservationId, reservationId, orderId: order.id, storeId: "store-1", productId: "product-1", quantity: 2, status: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }],
    failFirstRelease: true
  });
  const call = () => rpc(app, "/buyer-mcp", token, "tools/call", {
    name: "quickcart_cancel_order", arguments: { orderId: order.id, confirm: true }
  });
  const first = await call();
  assert.equal(first.payload?.error, undefined);
  const pending = JSON.parse(first.payload.result.content[0].text);
  assert.equal(pending.cancelled, true);
  assert.equal(pending.inventoryReleasePending, true);
  assert.equal(state.orders[0].inventoryReservationStatus, "release_pending");
  assert.equal(state.products[0].stock, 3, "a failed release must not partially increase stock");

  const retry = await call();
  assert.equal(retry.payload?.error, undefined);
  const recovered = JSON.parse(retry.payload.result.content[0].text);
  assert.equal(recovered.cancelled, true);
  assert.equal(recovered.inventoryReleasePending, false);
  assert.equal(recovered.stockRestored, true);
  assert.equal(state.orders[0].inventoryReservationStatus, "released");
  assert.equal(state.products[0].stock, 5);
  assert.equal(state.inventory_reservations[0].status, "released");
});

test("buyer MCP cancellation refuses an order with a live payment initialization lock", async () => {
  const token = "qc_buyer_mcp_cancel_payment_lock";
  const order = {
    id: "order-payment-lock", storeId: "store-1", customerId: "customer-1", customerEmail: "buyer@example.com",
    status: "new", paymentStatus: "pending", paymentInitializationLockId: "payment-init-lock",
    paymentInitializationLockExpiresAt: new Date(Date.now() + 120000).toISOString(), items: [{ id: "product-1", quantity: 1 }]
  };
  const { app, state } = buildMutableBuyerApp(token, ["quickcart:buyer:orders:write"], {
    order,
    products: [{ id: "product-1", storeId: "store-1", stock: 5, active: true, inventoryReservations: [] }]
  });
  const result = await rpc(app, "/buyer-mcp", token, "tools/call", {
    name: "quickcart_cancel_order", arguments: { orderId: order.id, confirm: true }
  });
  assert.equal(result.payload?.result?.isError, true);
  assert.match(result.payload?.result?.content?.[0]?.text || "", /can no longer be cancelled/i);
  assert.equal(state.orders[0].status, "new");
  assert.equal(state.products[0].stock, 5);
  assert.equal(state.inventory_reservations.length, 0, "a refused cancellation must not change inventory");
});

test("legacy cancelled buyer orders without a release marker are not blindly credited again", async () => {
  const token = "qc_buyer_mcp_cancel_legacy_replay";
  const order = {
    id: "order-legacy-cancelled", storeId: "store-1", customerId: "customer-1", customerEmail: "buyer@example.com",
    status: "cancelled", paymentStatus: "pending", items: [{ id: "product-1", quantity: 1 }]
  };
  const reservationId = `${order.id}:product-1:initial`;
  const { app, state } = buildMutableBuyerApp(token, ["quickcart:buyer:orders:write"], {
    order,
    products: [{ id: "product-1", storeId: "store-1", stock: 5, active: true, inventoryReservations: [{ reservationId, orderId: order.id, quantity: 1, state: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }] }],
    reservations: [{ _id: reservationId, reservationId, orderId: order.id, storeId: "store-1", productId: "product-1", quantity: 1, status: "reserved", adjustmentIds: [], releasedAdjustmentIds: [] }]
  });
  const result = await rpc(app, "/buyer-mcp", token, "tools/call", {
    name: "quickcart_cancel_order", arguments: { orderId: order.id, confirm: true }
  });
  assert.equal(result.payload?.error, undefined);
  const payload = JSON.parse(result.payload.result.content[0].text);
  assert.equal(payload.cancelled, true);
  assert.equal(payload.inventoryReconciliationRequired, true);
  assert.equal(payload.stockRestored, false);
  assert.equal(state.products[0].stock, 5, "ambiguous legacy state must not mint additional stock");
  assert.equal(state.inventory_reservations[0].status, "reserved");
});
