import test from "node:test";
import assert from "node:assert/strict";
import { createPaymentServices } from "../../server/src/services/payments.js";

const secretKey = "test-subscription-key";
const businessId = "business-quickcart-01";

function response(data, { ok = true, status = 200 } = {}) {
  return { ok, status, async json() { return { status: true, data }; } };
}

test("ALATPay verification requires and matches the configured expected business ID", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return response({
      transactionId: "tx-1",
      businessId,
      orderId: "order-1",
      amount: 2500,
      currency: "NGN",
      status: "successful"
    });
  };
  try {
    const payments = createPaymentServices({ secretKey, businessId, baseUrl: "https://alatpay.test" });
    const transaction = await payments.verifyAlatPayTransaction("tx-1", businessId);
    assert.equal(transaction.transactionId, "tx-1");
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/api\/v1\/bankTransfer\/transactions\/tx-1$/);
    assert.equal(calls[0].options.headers["Ocp-Apim-Subscription-Key"], secretKey);
    await assert.rejects(payments.verifyAlatPayTransaction("tx-1", "another-business"), /expected business identity/);
    assert.equal(calls.length, 1, "misconfigured expected IDs must fail before making a provider request");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ALATPay verification rejects provider payloads without the configured business identity", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({ transactionId: "tx-1", orderId: "order-1", amount: 2500, currency: "NGN" });
  try {
    const payments = createPaymentServices({ secretKey, businessId, baseUrl: "https://alatpay.test" });
    await assert.rejects(payments.verifyAlatPayTransaction("tx-1", businessId), /different business/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
