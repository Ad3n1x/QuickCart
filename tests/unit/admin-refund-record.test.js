import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerAdminRefundRoutes } from "../../server/src/routes/admin-refunds.js";
import { permissionsForAdminRole } from "../../server/src/middleware/admin-permissions.js";

/**
 * Refund records: the provider moves the money, QuickCart records it.
 * These tests pin the properties that make the record trustworthy — a paid
 * order is required, the total cannot be over-refunded, duplicates are
 * rejected, concurrent operators cannot both spend the same remainder, and
 * every record is attributable and audited.
 */

const owner = { id: "primary-admin", email: "owner@example.com", role: "owner", permissions: ["*"] };
const operations = { id: "staff-ops", email: "ops@example.com", role: "operations_admin", permissions: permissionsForAdminRole("operations_admin") };
const support = { id: "staff-support", email: "support@example.com", role: "support_agent", permissions: permissionsForAdminRole("support_agent") };

function createApp({ admin = owner, orders = [], refunds = [], conflictOnUpdate = false, duplicateOnInsert = false } = {}) {
  const state = { orders: structuredClone(orders), refunds: [...refunds], audits: [], updates: [] };
  const matches = (row, filter) => Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === "object" && "$exists" in value) return (row[key] !== undefined) === value.$exists;
    return row[key] === value;
  });
  const database = {
    collection(name) {
      if (name === "orders") return {
        async findOne(filter) { const row = state.orders.find(row => matches(row, filter)); return row ? structuredClone(row) : null; },
        async updateOne(filter, update) {
          const row = state.orders.find(row => matches(row, filter));
          state.updates.push({ filter, update });
          if (!row || conflictOnUpdate) return { matchedCount: 0, modifiedCount: 0 };
          Object.assign(row, update.$set || {});
          return { matchedCount: 1, modifiedCount: 1 };
        }
      };
      if (name === "order_refunds") return {
        find(filter) {
          const rows = state.refunds.filter(row => matches(row, filter));
          const cursor = { sort() { return cursor; }, limit() { return cursor; }, project() { return cursor; }, async toArray() { return structuredClone(rows); } };
          return cursor;
        },
        async insertOne(record) {
          if (duplicateOnInsert || state.refunds.some(row => row.orderId === record.orderId && row.providerRefundReference === record.providerRefundReference)) {
            const error = new Error("duplicate key");
            error.code = 11000;
            throw error;
          }
          state.refunds.push(structuredClone(record));
          return { insertedId: record.id };
        },
        async deleteOne(filter) {
          const index = state.refunds.findIndex(row => matches(row, filter));
          if (index === -1) return { deletedCount: 0 };
          state.refunds.splice(index, 1);
          return { deletedCount: 1 };
        }
      };
      if (name === "admin_audit_events") return { async insertOne(event) { state.audits.push(event); return { insertedId: "audit" }; } };
      throw new Error("Unexpected collection " + name);
    }
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.admin = admin; next(); });
  let counter = 0;
  registerAdminRefundRoutes(app, { db: async () => database, adminAuth: (_req, _res, next) => next(), randomUUID: () => "refund-" + (++counter) });
  const server = app.listen(0);
  const url = new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
  return { state, server, url };
}

const paidOrder = { id: "order-1", storeId: "store-1", total: 5000, paymentStatus: "paid", currency: "NGN" };
const pendingOrder = { id: "order-2", storeId: "store-1", total: 3000, paymentStatus: "pending", currency: "NGN" };

const body = overrides => ({ amount: 1000, providerRefundReference: "AP-REF-0001", reason: "Item arrived damaged", ...overrides });

async function post(app, url, path, payload) {
  const response = await fetch((await url) + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
  });
  return { status: response.status, body: await response.json() };
}

test("a refund is recorded against a paid order, audited, and attributed to the operator", async () => {
  const h = createApp({ orders: [paidOrder] });
  try {
    const result = await post(h.app, h.url, "/api/admin/orders/order-1/refunds", body());
    assert.equal(result.status, 201);
    assert.equal(result.body.refund.amount, 1000);
    assert.equal(result.body.refundedTotal, 1000);
    assert.equal(result.body.remaining, 4000);
    assert.equal(result.body.refundStatus, "partial");
    assert.match(result.body.note, /does not move money/i);
    assert.equal(h.state.audits.at(-1).action, "order.refund.recorded");
    assert.equal(h.state.audits.at(-1).actorEmail, "owner@example.com");
    assert.equal(h.state.orders[0].refundedTotal, 1000);
    assert.equal(h.state.orders[0].refundStatus, "partial");
  } finally { h.server.close(); }
});

test("the order payment status is never rewritten by recording a refund", async () => {
  const h = createApp({ orders: [paidOrder] });
  try {
    await post(h.app, h.url, "/api/admin/orders/order-1/refunds", body({ amount: 5000, providerRefundReference: "AP-FULL" }));
    assert.equal(h.state.orders[0].paymentStatus, "paid", "paymentStatus drives the settlement state machine and must not be reused for refunds");
    assert.equal(h.state.orders[0].refundStatus, "full");
  } finally { h.server.close(); }
});

test("an unpaid order cannot be refunded", async () => {
  const h = createApp({ orders: [pendingOrder] });
  try {
    const result = await post(h.app, h.url, "/api/admin/orders/order-2/refunds", body());
    assert.equal(result.status, 409);
    assert.equal(result.body.code, "ORDER_NOT_PAID");
    assert.deepEqual(h.state.refunds, []);
    assert.deepEqual(h.state.audits, []);
  } finally { h.server.close(); }
});

test("a refund may not exceed the remaining refundable amount", async () => {
  const h = createApp({ orders: [paidOrder], refunds: [{ id: "r-existing", orderId: "order-1", amount: 4500, providerRefundReference: "AP-OLD", createdAt: new Date() }] });
  try {
    const result = await post(h.app, h.url, "/api/admin/orders/order-1/refunds", body({ amount: 1000, providerRefundReference: "AP-NEW" }));
    assert.equal(result.status, 409);
    assert.equal(result.body.code, "REFUND_EXCEEDS_TOTAL");
    assert.equal(result.body.remaining, 500);
    assert.equal(h.state.refunds.length, 1, "no partial record may be written on rejection");
  } finally { h.server.close(); }
});

test("a duplicate provider refund reference is rejected", async () => {
  const h = createApp({ orders: [paidOrder] });
  try {
    const first = await post(h.app, h.url, "/api/admin/orders/order-1/refunds", body());
    assert.equal(first.status, 201);
    const second = await post(h.app, h.url, "/api/admin/orders/order-1/refunds", body());
    assert.equal(second.status, 409);
    assert.equal(second.body.code, "REFUND_ALREADY_RECORDED");
    assert.equal(h.state.refunds.length, 1);
  } finally { h.server.close(); }
});

test("a concurrent refund on the same remainder is rolled back rather than double-counted", async () => {
  const h = createApp({ orders: [paidOrder], conflictOnUpdate: true });
  try {
    const result = await post(h.app, h.url, "/api/admin/orders/order-1/refunds", body());
    assert.equal(result.status, 409);
    assert.equal(result.body.code, "REFUND_CONFLICT");
    assert.deepEqual(h.state.refunds, [], "the record must be removed when the order update loses the race");
    assert.deepEqual(h.state.audits, [], "a conflicted refund must not be audited as recorded");
  } finally { h.server.close(); }
});

test("refund input is validated before any write", async () => {
  const h = createApp({ orders: [paidOrder] });
  try {
    const cases = [
      { amount: 0, providerRefundReference: "AP-1", reason: "damaged" },
      { amount: -50, providerRefundReference: "AP-2", reason: "damaged" },
      { amount: 100, providerRefundReference: "A", reason: "damaged" },
      { amount: 100, providerRefundReference: "AP-3", reason: "" }
    ];
    for (const payload of cases) {
      const result = await post(h.app, h.url, "/api/admin/orders/order-1/refunds", payload);
      assert.equal(result.status, 400, JSON.stringify(payload));
    }
    assert.deepEqual(h.state.refunds, []);
  } finally { h.server.close(); }
});

test("a missing order returns 404 and writes nothing", async () => {
  const h = createApp({ orders: [paidOrder] });
  try {
    const result = await post(h.app, h.url, "/api/admin/orders/does-not-exist/refunds", body());
    assert.equal(result.status, 404);
    assert.deepEqual(h.state.refunds, []);
  } finally { h.server.close(); }
});

test("refund history reports totals, remaining balance and status", async () => {
  const h = createApp({
    orders: [paidOrder],
    refunds: [
      { id: "r1", orderId: "order-1", amount: 1000, providerRefundReference: "AP-1", reason: "a", currency: "NGN", createdAt: new Date("2026-01-02T00:00:00Z") },
      { id: "r2", orderId: "order-1", amount: 500, providerRefundReference: "AP-2", reason: "b", currency: "NGN", createdAt: new Date("2026-01-01T00:00:00Z") }
    ]
  });
  try {
    const response = await fetch((await h.url) + "/api/admin/orders/order-1/refunds");
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.refundedTotal, 1500);
    assert.equal(data.remaining, 3500);
    assert.equal(data.refundStatus, "partial");
    assert.equal(data.refunds.length, 2);
    assert.equal(data.refunds[0].recordedBy, null, "records without an operator must not invent one");
  } finally { h.server.close(); }
});

test("only the owner may read or record refunds", async () => {
  for (const admin of [operations, support]) {
    const h = createApp({ admin, orders: [paidOrder], refunds: [{ id: "r1", orderId: "order-1", amount: 100, providerRefundReference: "AP-1", createdAt: new Date() }] });
    try {
      const list = await fetch((await h.url) + "/api/admin/refunds");
      assert.equal(list.status, 403, admin.role + " must not list refunds");
      const record = await post(h.app, h.url, "/api/admin/orders/order-1/refunds", body());
      assert.equal(record.status, 403, admin.role + " must not record refunds");
      assert.equal(record.body.code, "ADMIN_PERMISSION_DENIED");
      assert.deepEqual(h.state.refunds.length, 1);
    } finally { h.server.close(); }
  }
});

test("a passkey-enrollment session cannot record refunds", async () => {
  const enrolling = { id: "admin-enrolling", email: "e@example.com", role: "owner", permissions: ["*"], mfaSetupOnly: true };
  const h = createApp({ admin: enrolling, orders: [paidOrder] });
  try {
    const result = await post(h.app, h.url, "/api/admin/orders/order-1/refunds", body());
    assert.equal(result.status, 403);
    assert.equal(result.body.code, "ADMIN_PASSKEY_SETUP_REQUIRED");
    assert.deepEqual(h.state.refunds, []);
  } finally { h.server.close(); }
});
