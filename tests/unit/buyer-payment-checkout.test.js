import test from "node:test";
import assert from "node:assert/strict";
import { registerPaymentRoutes } from "../../server/src/routes/payments.js";

const token = "a".repeat(64);

function harness({ paymentOverride } = {}) {
  const routes = new Map();
  const order = {
    id: "buyer-order-1", storeId: "store-1", total: 2400, status: "new",
    paymentStatus: "pending", customerConfirmationTokenHash: "hash:" + token
  };
  let creates = 0;
  const db = async () => ({
    collection(name) {
      if (name === "orders") return {
        async findOne(query) {
          if (query.id && query.id !== order.id) return null;
          if (query.paymentProvider && query.paymentProvider !== order.paymentProvider) return null;
          if (query.paymentTransactionId && query.paymentTransactionId !== order.paymentTransactionId) return null;
          return { ...order };
        },
        async updateOne(filter, update) {
          if (filter.paymentInitializationLockId && order.paymentInitializationLockId !== filter.paymentInitializationLockId) return { matchedCount: 0, modifiedCount: 0 };
          if (filter.$or && order.paymentInitializationLockId && new Date(order.paymentInitializationLockExpiresAt).getTime() > Date.now()) return { matchedCount: 0, modifiedCount: 0 };
          if (filter.paymentStatus?.$nin && filter.paymentStatus.$nin.includes(order.paymentStatus)) return { matchedCount: 0, modifiedCount: 0 };
          Object.assign(order, update.$set || {});
          for (const key of Object.keys(update.$unset || {})) delete order[key];
          return { matchedCount: 1, modifiedCount: 1 };
        }
      };
      if (name === "stores") return { async findOne(query) { return query.id === "store-1" ? { id: "store-1", storeName: "Seller One" } : null; } };
      return { async findOne() { return null; } };
    }
  });
  const app = {
    post(path, ...handlers) { routes.set("POST " + path, handlers.at(-1)); },
    get(path, ...handlers) { routes.set("GET " + path, handlers.at(-1)); }
  };
  registerPaymentRoutes(app, {
    db, auth: (_req, _res, next) => next(),
    hashToken: value => "hash:" + value,
    uniquePaymentReference: async () => "ref",
    createAlatPayVirtualAccount: async current => {
      creates += 1;
      return paymentOverride || { transactionId: "alat-tx-1", businessId: "seller-business-1", orderId: current.id, virtualBankAccountNumber: "0123456789", virtualBankCode: "000", amount: current.total, currency: "NGN", expiredAt: "2099-01-01T00:00:00.000Z" };
    },
    verifyAlatPayTransaction: async () => ({}),
    alatPayWebhookSecret: "unit-test-webhook-secret-with-more-than-32-characters",
    now: () => "2026-12-17T00:00:00.000Z",
    PLAN_CONFIG: { Free: { features: [] } }, planFor: () => "Free", planStoreLimit: () => 1
  });
  const response = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
  return { routes, order, response, get creates() { return creates; } };
}

test("buyer payment initialization requires the per-order confirmation token", async () => {
  const h = harness(), res = h.response();
  await h.routes.get("POST /api/payments/alatpay/buyer")({ body: { orderId: "buyer-order-1", confirmationToken: "b".repeat(64) } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(h.creates, 0);
  assert.equal(h.order.paymentStatus, "pending");
});

test("buyer can initialize an exact-amount ALATPay virtual account", async () => {
  const h = harness(), res = h.response();
  await h.routes.get("POST /api/payments/alatpay/buyer")({ body: { orderId: "buyer-order-1", confirmationToken: token } }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.accountNumber, "0123456789");
  assert.equal(res.body.amount, 2400);
  assert.equal(h.order.paymentStatus, "awaiting_transfer");
  assert.equal(h.order.paymentProvider, "alatpay");
  assert.equal(h.order.paymentBusinessId, "seller-business-1");
  assert.equal(h.order.paymentMethod, "alatpay_bank_transfer");
  assert.equal(h.creates, 1);
});

test("buyer retries reuse the active virtual account instead of creating another", async () => {
  const h = harness();
  const handler = h.routes.get("POST /api/payments/alatpay/buyer");
  const first = h.response();
  await handler({ body: { orderId: "buyer-order-1", confirmationToken: token } }, first);
  const second = h.response();
  await handler({ body: { orderId: "buyer-order-1", confirmationToken: token } }, second);
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.reused, true);
  assert.equal(second.body.transactionId, "alat-tx-1");
  assert.equal(h.creates, 1);
});

test("buyer payment initialization rejects a provider amount mismatch", async () => {
  const h = harness({ paymentOverride: { transactionId: "alat-tx-1", businessId: "seller-business-1", virtualBankAccountNumber: "0123456789", amount: 2401, currency: "NGN" } });
  const res = h.response();
  await h.routes.get("POST /api/payments/alatpay/buyer")({ body: { orderId: "buyer-order-1", confirmationToken: token } }, res);
  assert.equal(res.statusCode, 502);
  assert.equal(h.order.paymentStatus, "pending");
  assert.equal(h.order.paymentProvider, undefined);
});

test("concurrent buyer requests cannot create duplicate virtual accounts", async () => {
  const h = harness();
  const handler = h.routes.get("POST /api/payments/alatpay/buyer");
  const first = h.response(), second = h.response();
  await Promise.all([
    handler({ body: { orderId: "buyer-order-1", confirmationToken: token } }, first),
    handler({ body: { orderId: "buyer-order-1", confirmationToken: token } }, second)
  ]);
  assert.equal([first.statusCode, second.statusCode].filter(code => code === 201).length, 1);
  assert.equal([first.statusCode, second.statusCode].filter(code => code === 409).length, 1);
  assert.equal(h.creates, 1);
  assert.equal(h.order.paymentStatus, "awaiting_transfer");
});


test("buyer checkout refuses incomplete provider details without a seller business ID", async () => {
  const h = harness({ paymentOverride: { transactionId: "alat-tx-1", virtualBankAccountNumber: "0123456789", amount: 2400, currency: "NGN", expiredAt: "2099-01-01T00:00:00.000Z" } });
  const res = h.response();
  await h.routes.get("POST /api/payments/alatpay/buyer")({ body: { orderId: "buyer-order-1", confirmationToken: token } }, res);
  assert.equal(res.statusCode, 502);
  assert.equal(h.order.paymentStatus, "pending");
  assert.equal(h.order.paymentBusinessId, undefined);
});
