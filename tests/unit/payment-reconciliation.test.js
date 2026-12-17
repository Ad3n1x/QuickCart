import test from "node:test";
import assert from "node:assert/strict";
import { reconcileAlatPayPayments } from "../../server/src/services/payment-reconciliation.js";

function makeHarness({ orders, transactions }) {
  const storedOrders = orders.map(order => ({ ...order }));
  const events = new Map();
  const updates = [];
  const database = {
    collection(name) {
      if (name === "orders") return {
        find() {
          return {
            sort() { return this; },
            limit() { return this; },
            async toArray() { return storedOrders.map(order => ({ ...order })); }
          };
        },
        async updateOne(filter, update) {
          updates.push({ filter, update });
          const order = storedOrders.find(item => item.id === filter.id &&
            item.storeId === filter.storeId &&
            item.paymentTransactionId === filter.paymentTransactionId &&
            filter.paymentStatus.$in.includes(item.paymentStatus));
          if (!order) return { matchedCount: 0, modifiedCount: 0 };
          Object.assign(order, update.$set);
          return { matchedCount: 1, modifiedCount: 1 };
        }
      };
      if (name === "payment_events") return {
        async updateOne(filter, update, options) {
          assert.equal(options.upsert, true);
          if (!events.has(filter._id)) events.set(filter._id, update.$setOnInsert);
          return { acknowledged: true, upsertedCount: 1 };
        }
      };
      throw new Error("Unexpected collection: " + name);
    }
  };
  return { database, storedOrders, events, updates };
}

const order = {
  id: "qc-order-1",
  storeId: "store-1",
  total: 1500,
  paymentProvider: "alatpay",
  paymentStatus: "awaiting_transfer",
  paymentTransactionId: "alat-tx-1",
  paymentReference: "qc-order-1"
};
const successful = {
  transactionId: "alat-tx-1",
  orderId: "qc-order-1",
  amount: 1500,
  amountSent: 1500,
  currency: "NGN",
  status: "successful",
  isAmountDiscrepant: false
};

test("reconciliation marks a verified paid provider transaction as paid", async () => {
  const harness = makeHarness({ orders: [order], transactions: [successful] });
  const result = await reconcileAlatPayPayments({
    database: harness.database,
    verifyAlatPayTransaction: async id => {
      assert.equal(id, "alat-tx-1");
      return successful;
    },
    now: () => new Date("2026-12-17T10:00:00.000Z")
  });

  assert.equal(result.scanned, 1);
  assert.equal(result.summary.reconciled, 1);
  assert.equal(harness.storedOrders[0].paymentStatus, "paid");
  assert.equal(harness.events.size, 1);
});

test("reconciliation refuses provider amount and order-reference mismatches", async () => {
  const mismatched = { ...successful, amount: 1501, orderId: "another-order" };
  const harness = makeHarness({ orders: [order], transactions: [mismatched] });
  const result = await reconcileAlatPayPayments({
    database: harness.database,
    verifyAlatPayTransaction: async () => mismatched
  });

  assert.equal(result.summary.mismatch, 1);
  assert.equal(harness.storedOrders[0].paymentStatus, "awaiting_transfer");
  assert.equal(harness.updates.length, 0);
  assert.equal(harness.events.size, 0);
});

test("reconciliation defers non-terminal provider statuses", async () => {
  const pending = { ...successful, status: "processing" };
  const harness = makeHarness({ orders: [order], transactions: [pending] });
  const result = await reconcileAlatPayPayments({
    database: harness.database,
    verifyAlatPayTransaction: async () => pending
  });

  assert.equal(result.summary.deferred, 1);
  assert.equal(harness.storedOrders[0].paymentStatus, "awaiting_transfer");
});

test("reconciliation does not overwrite a concurrently settled order", async () => {
  const harness = makeHarness({ orders: [order], transactions: [successful] });
  harness.storedOrders[0].paymentStatus = "paid";
  const result = await reconcileAlatPayPayments({
    database: harness.database,
    verifyAlatPayTransaction: async () => successful
  });

  assert.equal(result.summary.already_settled, 1);
  assert.equal(harness.storedOrders[0].paymentStatus, "paid");
});

test("reconciliation bounds requested batch size to 100", async () => {
  let requestedLimit;
  const database = {
    collection() {
      return {
        find() {
          return {
            sort() { return this; },
            limit(value) { requestedLimit = value; return this; },
            async toArray() { return []; }
          };
        }
      };
    }
  };
  const result = await reconcileAlatPayPayments({
    database,
    verifyAlatPayTransaction: async () => successful,
    limit: 10000
  });
  assert.equal(requestedLimit, 100);
  assert.equal(result.scanned, 0);
});
