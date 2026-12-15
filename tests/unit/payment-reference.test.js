import test from "node:test";
import assert from "node:assert/strict";
import { createPaymentServices } from "../../server/src/services/payments.js";

test("payment references are generated from cryptographically secure random bytes", () => {
  const payments = createPaymentServices({ secretKey: "test-secret", businessId: "test-business" });
  const first = payments.makePaymentReference();
  const second = payments.makePaymentReference();

  assert.match(first, /^[A-F0-9]{24}$/);
  assert.match(second, /^[A-F0-9]{24}$/);
  assert.notEqual(first, second);
});
