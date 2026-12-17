import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { reconcilePayments } from "../../server/src/services/reconciliation.js";
import { registerAdminReconciliationRoutes } from "../../server/src/routes/admin-reconciliation.js";
import { permissionsForAdminRole } from "../../server/src/middleware/admin-permissions.js";

/**
 * Reconciliation exists to answer one question honestly: do our records agree
 * with the money that actually moved? A false negative here means a silent loss,
 * so the tests cover both directions of drift plus the clean case.
 */

const paidOrder = (overrides = {}) => ({
  id: "order-1", storeId: "store-1", total: 5000, paymentStatus: "paid",
  paymentProvider: "alatpay", paymentTransactionId: "txn-1", createdAt: "2026-01-01T00:00:00.000Z", ...overrides
});
const successEvent = (overrides = {}) => ({
  orderId: "order-1", transactionId: "txn-1", verifiedStatus: "successful",
  verifiedAmount: 5000, verifiedCurrency: "NGN", receivedAt: "2026-01-01T00:05:00.000Z", ...overrides
});

test("a paid order backed by a matching verified receipt reconciles clean", () => {
  const report = reconcilePayments({ orders: [paidOrder()], events: [successEvent()], now: Date.parse("2026-01-02T00:00:00Z") });
  assert.equal(report.balanced, true);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.scanned, { orders: 1, receipts: 1 });
});

test("an order marked paid without a verified receipt is critical", () => {
  const report = reconcilePayments({ orders: [paidOrder()], events: [], now: Date.parse("2026-01-02T00:00:00Z") });
  assert.equal(report.balanced, false);
  const finding = report.findings.find(item => item.type === "paid_without_receipt");
  assert.ok(finding, "missing paid_without_receipt");
  assert.equal(finding.severity, "critical");
  assert.equal(finding.orderId, "order-1");
});

test("a failed or non-terminal receipt does not satisfy a paid order", () => {
  const events = [
    successEvent({ verifiedStatus: "failed" }),
    successEvent({ verifiedStatus: "pending" })
  ];
  const report = reconcilePayments({ orders: [paidOrder()], events, now: Date.parse("2026-01-02T00:00:00Z") });
  assert.ok(report.findings.some(item => item.type === "paid_without_receipt"));
});

test("a successful receipt against an unpaid order is high severity", () => {
  const report = reconcilePayments({
    orders: [paidOrder({ paymentStatus: "awaiting_transfer" })],
    events: [successEvent()],
    now: Date.parse("2026-01-02T00:00:00Z")
  });
  const finding = report.findings.find(item => item.type === "receipt_without_paid_order");
  assert.ok(finding, "missing receipt_without_paid_order");
  assert.equal(finding.severity, "high");
  assert.match(finding.detail, /awaiting_transfer/);
});

test("a receipt for an order outside the scanned window is reported as an orphan", () => {
  const report = reconcilePayments({ orders: [], events: [successEvent({ orderId: "order-missing" })], now: Date.parse("2026-01-02T00:00:00Z") });
  const finding = report.findings.find(item => item.type === "orphan_receipt");
  assert.ok(finding, "missing orphan_receipt");
  assert.equal(finding.severity, "high");
  assert.equal(finding.orderId, "order-missing");
});

test("an amount mismatch is reported with both figures", () => {
  const report = reconcilePayments({
    orders: [paidOrder()],
    events: [successEvent({ verifiedAmount: 4500 })],
    now: Date.parse("2026-01-02T00:00:00Z")
  });
  const finding = report.findings.find(item => item.type === "amount_mismatch");
  assert.ok(finding, "missing amount_mismatch");
  assert.equal(finding.amount, 5000);
  assert.equal(finding.receivedAmount, 4500);
});

test("a paid order with no transaction identity cannot be evidenced", () => {
  const report = reconcilePayments({
    orders: [paidOrder({ paymentTransactionId: "" })],
    events: [],
    now: Date.parse("2026-01-02T00:00:00Z")
  });
  assert.ok(report.findings.some(item => item.type === "paid_without_transaction_id" && item.severity === "medium"));
  assert.ok(report.findings.some(item => item.type === "paid_without_receipt"));
});

test("an abandoned transfer is a low-severity operator signal, not a loss", () => {
  const report = reconcilePayments({
    orders: [paidOrder({ paymentStatus: "awaiting_transfer", paymentTransactionId: "txn-9", createdAt: "2026-01-01T00:00:00.000Z" })],
    events: [],
    staleAfterHours: 24,
    now: Date.parse("2026-01-05T00:00:00Z")
  });
  const finding = report.findings.find(item => item.type === "stale_awaiting_transfer");
  assert.ok(finding, "missing stale_awaiting_transfer");
  assert.equal(finding.severity, "low");
  assert.equal(report.balanced, true, "a low-severity signal must not mark the books as unbalanced");
});

test("a recent awaiting transfer is not flagged as stale", () => {
  const report = reconcilePayments({
    orders: [paidOrder({ paymentStatus: "awaiting_transfer", paymentTransactionId: "txn-9", createdAt: "2026-01-04T23:00:00.000Z" })],
    events: [],
    staleAfterHours: 24,
    now: Date.parse("2026-01-05T00:00:00Z")
  });
  assert.equal(report.findings.some(item => item.type === "stale_awaiting_transfer"), false);
});

test("an order awaiting transfer whose transaction already succeeded is caught as drift", () => {
  const report = reconcilePayments({
    orders: [paidOrder({ paymentStatus: "awaiting_transfer", createdAt: "2026-01-01T00:00:00.000Z" })],
    events: [successEvent()],
    now: Date.parse("2026-01-05T00:00:00Z")
  });
  assert.ok(report.findings.some(item => item.type === "receipt_without_paid_order"));
  assert.equal(report.findings.some(item => item.type === "stale_awaiting_transfer"), false, "a settled transaction is not stale");
});

test("findings are ordered deterministically so two runs can be diffed", () => {
  // Distinct transaction identities, otherwise the shared receipt makes the
  // second order look reconciled.
  const report = reconcilePayments({
    orders: [
      paidOrder({ id: "order-b", paymentStatus: "awaiting_transfer", paymentTransactionId: "txn-b" }),
      paidOrder({ id: "order-a", paymentTransactionId: "txn-a" })
    ],
    events: [successEvent({ orderId: "order-b", transactionId: "txn-b" })],
    now: Date.parse("2026-01-02T00:00:00Z")
  });
  assert.equal(report.findings[0].severity, "critical");
  const second = reconcilePayments({
    orders: [
      paidOrder({ id: "order-b", paymentStatus: "awaiting_transfer", paymentTransactionId: "txn-b" }),
      paidOrder({ id: "order-a", paymentTransactionId: "txn-a" })
    ],
    events: [successEvent({ orderId: "order-b", transactionId: "txn-b" })],
    now: Date.parse("2026-01-02T00:00:00Z")
  });
  assert.deepEqual(report.findings.map(f => f.orderId), second.findings.map(f => f.orderId));
});

test("findings are ranked by severity, not by the order they were discovered", () => {
  const report = reconcilePayments({
    orders: [
      // Discovered last, ranked first.
      paidOrder({ id: "order-low", paymentStatus: "awaiting_transfer", paymentTransactionId: "", createdAt: "2025-12-01T00:00:00.000Z" }),
      paidOrder({ id: "order-medium", paymentTransactionId: "" }),
      paidOrder({ id: "order-critical", paymentTransactionId: "txn-missing" })
    ],
    events: [],
    now: Date.parse("2026-01-02T00:00:00Z")
  });
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  const ranks = report.findings.map(finding => rank[finding.severity]);
  assert.ok(ranks.length >= 3, "expected findings across three severities, saw " + JSON.stringify(report.findings.map(f => f.type)));
  assert.deepEqual(ranks, [...ranks].sort((left, right) => left - right), "the report must read worst-first");
  assert.ok(ranks.includes(0) && ranks.includes(2) && ranks.includes(3));
});

test("counts by severity are reported for the operator summary", () => {
  const report = reconcilePayments({
    orders: [
      paidOrder({ id: "order-a", paymentTransactionId: "txn-a" }),
      paidOrder({ id: "order-b", paymentStatus: "awaiting_transfer", paymentTransactionId: "txn-b" })
    ],
    events: [successEvent({ orderId: "order-b", transactionId: "txn-b" }), successEvent({ orderId: "order-ghost", transactionId: "txn-g" })],
    now: Date.parse("2026-01-02T00:00:00Z")
  });
  assert.equal(report.bySeverity.critical, 1);
  assert.equal(report.bySeverity.high, 2);
  assert.equal(report.totalFindings, 3);
});

// --- route authorization -----------------------------------------------------

function createRouteApp({ admin, orders = [], events = [] } = {}) {
  const database = {
    collection(name) {
      const rows = name === "orders" ? orders : name === "payment_events" ? events : [];
      return {
        find() {
          const cursor = { limit() { return cursor; }, sort() { return cursor; }, project() { return cursor; }, async toArray() { return structuredClone(rows); } };
          return cursor;
        }
      };
    }
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.admin = admin; next(); });
  registerAdminReconciliationRoutes(app, { db: async () => database, adminAuth: (_req, _res, next) => next() });
  const server = app.listen(0);
  const url = new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
  return { server, url };
}

test("the reconciliation report is readable by an operator with the payment permission", async () => {
  const owner = { id: "primary-admin", email: "owner@example.com", role: "owner", permissions: ["*"] };
  const h = createRouteApp({ admin: owner, orders: [paidOrder()], events: [successEvent()] });
  try {
    const response = await fetch((await h.url) + "/api/admin/reconciliation/payments");
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.balanced, true);
    assert.equal(data.windowDays, 90);
    assert.equal(response.headers.get("cache-control"), "no-store");
  } finally { h.server.close(); }
});

test("the window is bounded and clamped", async () => {
  const owner = { id: "primary-admin", email: "owner@example.com", role: "owner", permissions: ["*"] };
  const h = createRouteApp({ admin: owner });
  try {
    const tooWide = await fetch((await h.url) + "/api/admin/reconciliation/payments?windowDays=99999");
    assert.equal((await tooWide.json()).windowDays, 90, "an out-of-range window must fall back to the default");
    const valid = await fetch((await h.url) + "/api/admin/reconciliation/payments?windowDays=7");
    assert.equal((await valid.json()).windowDays, 7);
  } finally { h.server.close(); }
});

test("operations, support and auditor roles cannot read payment reconciliation", async () => {
  for (const role of ["operations_admin", "support_agent", "auditor", "security_admin"]) {
    const admin = { id: "staff-" + role, email: role + "@example.com", role, permissions: permissionsForAdminRole(role) };
    const h = createRouteApp({ admin });
    try {
      const response = await fetch((await h.url) + "/api/admin/reconciliation/payments");
      assert.equal(response.status, 403, role + " must not read payment reconciliation");
      assert.equal((await response.json()).code, "ADMIN_PERMISSION_DENIED");
    } finally { h.server.close(); }
  }
});

test("a passkey-enrollment session cannot read payment reconciliation", async () => {
  const enrolling = { id: "admin-enrolling", email: "e@example.com", role: "owner", permissions: ["*"], mfaSetupOnly: true };
  const h = createRouteApp({ admin: enrolling });
  try {
    const response = await fetch((await h.url) + "/api/admin/reconciliation/payments");
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "ADMIN_PASSKEY_SETUP_REQUIRED");
  } finally { h.server.close(); }
});
