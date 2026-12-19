import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { registerPaymentRoutes, verifyAlatPayWebhookSignature } from "../../server/src/routes/payments.js";

function createPaymentHarness({ order: initialOrder, verified, verifyError, beforePaymentReturn } = {}) {
  const routes = new Map();
  const updates = [];
  const appliedUpdates = [];
  const paymentEvents = new Set();
  let order = { ...initialOrder };
  let verificationCalls = 0;
  let paymentInitializationCalls = 0;
  const webhookSecret = "unit-test-webhook-secret-with-more-than-32-characters";
  const alatPayBusinessId = "quickcart-test-business";
  const verificationArguments = [];

  const db = async () => ({
    collection(name) {
      if (name === "orders") {
        return {
          async findOne(query) {
            if (query.paymentProvider && order.paymentProvider !== query.paymentProvider) return null;
            if (query.paymentTransactionId && order.paymentTransactionId !== query.paymentTransactionId) return null;
            if (query.id && order.id !== query.id) return null;
            return { ...order };
          },
          async updateOne(filter, update) {
            updates.push({ filter, update });
            if (filter.paymentStatus?.$ne === "paid" && order.paymentStatus === "paid") return { matchedCount: 0, modifiedCount: 0 };
            if (filter.paymentStatus?.$in && !filter.paymentStatus.$in.includes(order.paymentStatus)) return { matchedCount: 0, modifiedCount: 0 };
            if (filter.status?.$ne && order.status === filter.status.$ne) return { matchedCount: 0, modifiedCount: 0 };
            if (filter.status?.$in && !filter.status.$in.includes(order.status)) return { matchedCount: 0, modifiedCount: 0 };
            if (filter.paymentInitializationLockId && order.paymentInitializationLockId !== filter.paymentInitializationLockId) return { matchedCount: 0, modifiedCount: 0 };
            if (filter.$or && order.paymentInitializationLockId && new Date(order.paymentInitializationLockExpiresAt).getTime() > Date.now()) return { modifiedCount: 0 };
            Object.assign(order, update.$set || {});
            for (const key of Object.keys(update.$unset || {})) delete order[key];
            appliedUpdates.push({ filter, update });
            return { matchedCount: 1, modifiedCount: 1 };
          }
        };
      }
      if (name === "payment_events") {
        return {
          async insertOne(document) {
            if (paymentEvents.has(document._id)) {
              const error = new Error("duplicate payment event");
              error.code = 11000;
              throw error;
            }
            paymentEvents.add(document._id);
            return { acknowledged: true, insertedId: document._id };
          }
        };
      }
      if (name === "stores") {
        return {
          async findOne(query) {
            return query.id === order.storeId && query.userId === "seller-1"
              ? { id: order.storeId, userId: "seller-1" }
              : null;
          }
        };
      }
      return { async findOne() { return null; } };
    }
  });

  const app = {
    post(path, ...handlers) {
      const handler = handlers.at(-1);
      routes.set("POST " + path, handler);
      if (path === "/api/payments/alatpay/callback") {
        routes.set("SIGNED POST " + path, (req, res) => {
          const rawBody = Buffer.from(JSON.stringify(req.body || {}));
          const signature = createHmac("sha256", webhookSecret).update(rawBody).digest("base64");
          return handler({ ...req, rawBody, headers: { "x-signature": signature } }, res);
        });
      }
    },
    get(path, ...handlers) { routes.set("GET " + path, handlers.at(-1)); }
  };

  registerPaymentRoutes(app, {
    db,
    auth: (_req, _res, next) => next(),
    uniquePaymentReference: async () => "reference",
    createAlatPayVirtualAccount: async () => {
      paymentInitializationCalls += 1;
      if (beforePaymentReturn) await beforePaymentReturn(order);
      return { transactionId: "tx-created", virtualBankAccountNumber: "0123456789", virtualBankCode: "000", amount: order.total, currency: "NGN" };
    },
    alatPayWebhookSecret: webhookSecret,
    alatPayBusinessId,
    verifyAlatPayTransaction: async (...args) => {
      verificationCalls += 1;
      verificationArguments.push(args);
      if (verifyError) throw verifyError;
      return verified;
    },
    now: () => "2026-12-13T00:00:00.000Z",
    PLAN_CONFIG: { Free: { features: [] } },
    planFor: () => "Free",
    planStoreLimit: () => 1
  });

  function responseHarness() {
    return {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; }
    };
  }

  return {
    routes, updates, appliedUpdates, paymentEvents,
    get order() { return order; },
    get verificationCalls() { return verificationCalls; },
    verificationArguments,
    get paymentInitializationCalls() { return paymentInitializationCalls; },
    responseHarness
  };
}

const baseOrder = {
  id: "order-1",
  storeId: "store-1",
  total: 1250,
  status: "new",
  paymentProvider: "alatpay",
  paymentStatus: "awaiting_transfer",
  paymentTransactionId: "tx-1",
  paymentReference: "order-1"
};

const successfulVerification = {
  businessId: "quickcart-test-business",
  transactionId: "tx-1",
  orderId: "order-1",
  amount: 1250,
  currency: "NGN",
  status: "successful",
  isAmountDiscrepant: false
};

test("payment callback rejects an invalid ALATPay signature before provider lookup", async () => {
  const harness = createPaymentHarness({ order: baseOrder, verified: successfulVerification });
  const response = harness.responseHarness();
  const rawBody = Buffer.from(JSON.stringify({ data: { transactionId: "tx-1", orderId: "order-1" } }));
  await harness.routes.get("POST /api/payments/alatpay/callback")(
    { body: JSON.parse(rawBody.toString("utf8")), rawBody, headers: { "x-signature": "invalid-signature" } },
    response
  );

  assert.equal(response.statusCode, 401);
  assert.equal(response.body.received, false);
  assert.equal(harness.verificationCalls, 0);
  assert.equal(harness.order.paymentStatus, "awaiting_transfer");
  assert.equal(harness.updates.length, 0);
});

test("payment callback uses the verified provider status and ignores callback status", async () => {
  const harness = createPaymentHarness({
    order: baseOrder,
    verified: { ...successfulVerification, status: "failed" }
  });
  const response = harness.responseHarness();
  await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
    { body: { data: { transactionId: "tx-1", orderId: "order-1", status: "success" } } },
    response
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.verified, true);
  assert.equal(harness.order.paymentStatus, "failed");
  assert.equal(harness.updates.length, 1);
});

test("payment callback rejects provider verification with an amount mismatch", async () => {
  const harness = createPaymentHarness({
    order: baseOrder,
    verified: { ...successfulVerification, amount: 1251 }
  });
  const response = harness.responseHarness();
  await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
    { body: { data: { transactionId: "tx-1", orderId: "order-1", status: "success" } } },
    response
  );

  assert.equal(response.statusCode, 202);
  assert.equal(response.body.verified, false);
  assert.equal(harness.order.paymentStatus, "awaiting_transfer");
  assert.equal(harness.updates.length, 0);
});

test("payment callback marks an order paid only after matching provider verification", async () => {
  const harness = createPaymentHarness({ order: baseOrder, verified: successfulVerification });
  const response = harness.responseHarness();
  await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
    { body: { data: { transactionId: "tx-1", orderId: "order-1", status: "failed" } } },
    response
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.verified, true);
  assert.equal(harness.order.paymentStatus, "paid");
  assert.equal(harness.updates.length, 1);
  assert.deepEqual(harness.updates[0].filter.paymentStatus.$in, ["awaiting_transfer", "pending", "unpaid"]);
  assert.equal(harness.appliedUpdates.length, 1);
});

test("duplicate payment callbacks cannot downgrade or reapply a paid state", async () => {
  const harness = createPaymentHarness({ order: baseOrder, verified: successfulVerification });
  const handler = harness.routes.get("SIGNED POST /api/payments/alatpay/callback");

  const firstResponse = harness.responseHarness();
  await handler({ body: { data: { transactionId: "tx-1", orderId: "order-1" } } }, firstResponse);
  assert.equal(harness.order.paymentStatus, "paid");

  const secondResponse = harness.responseHarness();
  await handler({ body: { data: { transactionId: "tx-1", orderId: "order-1" } } }, secondResponse);
  assert.equal(secondResponse.statusCode, 200);
  assert.equal(harness.order.paymentStatus, "paid");
  assert.equal(harness.updates.length, 2);
  assert.equal(harness.appliedUpdates.length, 1);
  assert.equal(harness.paymentEvents.size, 1);
});

test("duplicate failed callbacks cannot repeatedly apply a terminal payment state", async () => {
  const harness = createPaymentHarness({ order: baseOrder, verified: { ...successfulVerification, status: "failed" } });
  const handler = harness.routes.get("SIGNED POST /api/payments/alatpay/callback");
  const first = harness.responseHarness();
  await handler({ body: { data: { transactionId: "tx-1", orderId: "order-1" } } }, first);
  assert.equal(harness.order.paymentStatus, "failed");
  const second = harness.responseHarness();
  await handler({ body: { data: { transactionId: "tx-1", orderId: "order-1" } } }, second);
  assert.equal(second.statusCode, 200);
  assert.equal(harness.order.paymentStatus, "failed");
  assert.equal(harness.updates.length, 2);
  assert.equal(harness.appliedUpdates.length, 1);
  assert.equal(harness.paymentEvents.size, 1);
});

test("a later success callback cannot overwrite a previously verified terminal failure", async () => {
  const verified = { ...successfulVerification, status: "failed" };
  const harness = createPaymentHarness({ order: baseOrder, verified });
  const handler = harness.routes.get("SIGNED POST /api/payments/alatpay/callback");
  const failedResponse = harness.responseHarness();
  await handler({ body: { data: { transactionId: "tx-1", orderId: "order-1" } } }, failedResponse);
  assert.equal(harness.order.paymentStatus, "failed");

  verified.status = "successful";
  const staleSuccess = harness.responseHarness();
  await handler({ body: { data: { transactionId: "tx-1", orderId: "order-1" } } }, staleSuccess);
  assert.equal(staleSuccess.statusCode, 200);
  assert.equal(harness.order.paymentStatus, "failed");
  assert.equal(harness.appliedUpdates.length, 1);
  assert.equal(harness.paymentEvents.size, 2, "both independently verified terminal outcomes remain auditable");
});

test("payment callback fails safely when provider verification is unavailable", async () => {
  const harness = createPaymentHarness({ order: baseOrder, verifyError: new Error("provider unavailable") });
  const response = harness.responseHarness();
  await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
    { body: { data: { transactionId: "tx-1", orderId: "order-1" } } },
    response
  );

  assert.equal(response.statusCode, 502);
  assert.equal(response.body.received, false);
  assert.equal(harness.order.paymentStatus, "awaiting_transfer");
  assert.equal(harness.updates.length, 0);
});

test("retries reuse an unexpired virtual account instead of creating another payment", async () => {
  const harness = createPaymentHarness({
    order: {
      ...baseOrder,
      paymentAccountNumber: "0123456789",
      paymentBankCode: "000",
      paymentExpiresAt: "2099-01-01T00:00:00.000Z"
    },
    verified: successfulVerification
  });
  const response = harness.responseHarness();
  await harness.routes.get("POST /api/payments/alatpay")(
    { body: { orderId: "order-1" }, user: { sub: "seller-1" } },
    response
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.reused, true);
  assert.equal(response.body.transactionId, "tx-1");
  assert.equal(harness.paymentInitializationCalls, 0);
});


test("concurrent payment initialization requests create only one provider account", async () => {
  const harness = createPaymentHarness({
    order: { ...baseOrder, paymentProvider: "", paymentStatus: "unpaid", paymentTransactionId: "" }
  });
  const handler = harness.routes.get("POST /api/payments/alatpay");
  const firstResponse = harness.responseHarness();
  const secondResponse = harness.responseHarness();

  await Promise.all([
    handler({ body: { orderId: "order-1" }, user: { sub: "seller-1" } }, firstResponse),
    handler({ body: { orderId: "order-1" }, user: { sub: "seller-1" } }, secondResponse)
  ]);

  assert.equal([firstResponse.statusCode, secondResponse.statusCode].filter(code => code === 201).length, 1);
  assert.equal([firstResponse.statusCode, secondResponse.statusCode].filter(code => code === 409).length, 1);
  assert.equal(harness.paymentInitializationCalls, 1);
  assert.equal(harness.order.paymentStatus, "awaiting_transfer");
  assert.equal(harness.order.paymentInitializationLockId, undefined);
});


test("ALATPay initialization is limited to pre-fulfilment order statuses", async () => {
  for (const status of ["ready", "shipped", "delivered", "picked_up"]) {
    const harness = createPaymentHarness({
      order: { ...baseOrder, status, paymentProvider: "", paymentStatus: "unpaid", paymentTransactionId: "" }
    });
    const response = harness.responseHarness();
    await harness.routes.get("POST /api/payments/alatpay")(
      { body: { orderId: "order-1" }, user: { sub: "seller-1" } }, response
    );
    assert.equal(response.statusCode, 409, `${status} orders must not initialize a new provider payment`);
    assert.equal(harness.paymentInitializationCalls, 0);
    assert.equal(harness.order.paymentInitializationLockId, undefined);
  }
});

test("payment initialization cannot attach a provider account after a concurrent order cancellation", async () => {
  const harness = createPaymentHarness({
    order: { ...baseOrder, paymentProvider: "", paymentStatus: "unpaid", paymentTransactionId: "" },
    beforePaymentReturn: order => { order.status = "cancelled"; }
  });
  const response = harness.responseHarness();
  await harness.routes.get("POST /api/payments/alatpay")(
    { body: { orderId: "order-1" }, user: { sub: "seller-1" } }, response
  );

  assert.equal(response.statusCode, 409);
  assert.equal(harness.paymentInitializationCalls, 1);
  assert.equal(harness.order.status, "cancelled");
  assert.equal(harness.order.paymentProvider, "");
  assert.equal(harness.order.paymentTransactionId, "");
  assert.equal(harness.order.paymentInitializationLockId, undefined);
});

test("payment initialization cannot attach after an order enters fulfilment concurrently", async () => {
  const harness = createPaymentHarness({
    order: { ...baseOrder, paymentProvider: "", paymentStatus: "unpaid", paymentTransactionId: "" },
    beforePaymentReturn: order => { order.status = "shipped"; }
  });
  const response = harness.responseHarness();
  await harness.routes.get("POST /api/payments/alatpay")(
    { body: { orderId: "order-1" }, user: { sub: "seller-1" } }, response
  );

  assert.equal(response.statusCode, 409);
  assert.equal(harness.paymentInitializationCalls, 1);
  assert.equal(harness.order.status, "shipped");
  assert.equal(harness.order.paymentProvider, "");
  assert.equal(harness.order.paymentTransactionId, "");
  assert.equal(harness.order.paymentInitializationLockId, undefined);
});

test("ALATPay webhook signature verifier requires canonical Base64 HMAC and the exact raw body", () => {
  const secret = "unit-test-webhook-secret-with-more-than-32-characters";
  const rawBody = Buffer.from('{"data":{"transactionId":"tx-1"}}');
  const signature = createHmac("sha256", secret).update(rawBody).digest("base64");

  assert.equal(verifyAlatPayWebhookSignature(rawBody, signature, secret), true);
  assert.equal(verifyAlatPayWebhookSignature(Buffer.from(rawBody.toString() + " "), signature, secret), false);
  assert.equal(verifyAlatPayWebhookSignature(rawBody, "not-canonical-base64", secret), false);
  assert.equal(verifyAlatPayWebhookSignature(rawBody, signature, "short"), false);
  assert.equal(verifyAlatPayWebhookSignature(null, signature, secret), false);
});

test("payment callback rejects a provider transaction identity mismatch", async () => {
  const harness = createPaymentHarness({
    order: baseOrder,
    verified: { ...successfulVerification, transactionId: "another-transaction" }
  });
  const response = harness.responseHarness();
  await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
    { body: { data: { transactionId: "tx-1", orderId: "order-1" } } },
    response
  );

  assert.equal(response.statusCode, 202);
  assert.equal(response.body.verified, false);
  assert.equal(harness.order.paymentStatus, "awaiting_transfer");
  assert.equal(harness.updates.length, 0);
  assert.equal(harness.paymentEvents.size, 0);
});

test("payment callback rejects a verified transaction whose provider order reference belongs elsewhere", async () => {
  const harness = createPaymentHarness({
    order: baseOrder,
    verified: { ...successfulVerification, orderId: "order-2" }
  });
  const response = harness.responseHarness();
  await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
    { body: { data: { transactionId: "tx-1", orderId: "order-2" } } }, response
  );

  assert.equal(response.statusCode, 202);
  assert.equal(response.body.verified, false);
  assert.equal(harness.order.paymentStatus, "awaiting_transfer");
  assert.equal(harness.updates.length, 0);
  assert.equal(harness.paymentEvents.size, 0);
});

test("a stale callback for a replaced transaction cannot change the current order payment", async () => {
  const harness = createPaymentHarness({
    order: { ...baseOrder, paymentTransactionId: "tx-current" },
    verified: successfulVerification
  });
  const response = harness.responseHarness();
  await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
    { body: { data: { transactionId: "tx-1", orderId: "order-1" } } }, response
  );

  assert.equal(response.statusCode, 202);
  assert.equal(response.body.verified, false);
  assert.equal(harness.verificationCalls, 0, "unknown old transaction IDs must not be sent to provider verification");
  assert.equal(harness.order.paymentStatus, "awaiting_transfer");
  assert.equal(harness.order.paymentTransactionId, "tx-current");
  assert.equal(harness.updates.length, 0);
});

test("payment callback passes the configured business ID to provider verification", async () => {
  const harness = createPaymentHarness({ order: baseOrder, verified: successfulVerification });
  const response = harness.responseHarness();
  await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
    { body: { data: { transactionId: "tx-1", orderId: "order-1" } } }, response
  );
  assert.equal(response.statusCode, 200);
  assert.deepEqual(harness.verificationArguments, [["tx-1", "quickcart-test-business"]]);
});

test("payment callback refuses a verified transaction with the wrong or missing business identity", async () => {
  for (const businessFields of [{ businessId: "another-business" }, { businessId: undefined, virtualAccount: undefined }]) {
    const harness = createPaymentHarness({
      order: baseOrder,
      verified: { ...successfulVerification, ...businessFields }
    });
    const response = harness.responseHarness();
    await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
      { body: { data: { transactionId: "tx-1", orderId: "order-1" } } }, response
    );
    assert.equal(response.statusCode, 202);
    assert.equal(response.body.verified, false);
    assert.equal(harness.order.paymentStatus, "awaiting_transfer");
    assert.equal(harness.updates.length, 0);
  }
});

test("payment callback defers non-terminal provider statuses without recording a settlement event", async () => {
  const harness = createPaymentHarness({
    order: baseOrder,
    verified: { ...successfulVerification, status: "pending" }
  });
  const response = harness.responseHarness();
  await harness.routes.get("SIGNED POST /api/payments/alatpay/callback")(
    { body: { data: { transactionId: "tx-1", orderId: "order-1" } } },
    response
  );

  assert.equal(response.statusCode, 202);
  assert.equal(response.body.verified, false);
  assert.equal(harness.order.paymentStatus, "awaiting_transfer");
  assert.equal(harness.updates.length, 0);
  assert.equal(harness.paymentEvents.size, 0);
});
