import test from "node:test";
import assert from "node:assert/strict";
import { createAuthServices } from "../../server/src/middleware/auth.js";

const sellerSecret = "seller-test-secret-that-is-long-enough-for-tests-123456";
const adminSecret = "admin-test-secret-that-is-long-enough-for-tests-123456";

function responseHarness() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("seller, customer and administrator sessions fail closed with 503 when account verification storage is unavailable", async () => {
  const db = async () => { throw new Error("database unavailable"); };
  const services = createAuthServices(sellerSecret, adminSecret, db);
  const sessions = [
    [services.auth, services.tokenFor({ id: "seller-1", email: "seller@example.com", role: "seller" })],
    [services.customerAuth, services.customerTokenFor({ id: "buyer-1", email: "buyer@example.com", role: "customer" })],
    [services.adminAuth, services.adminTokenFor({ id: "primary-admin", email: "admin@example.com", role: "admin" })]
  ];

  for (const [middleware, token] of sessions) {
    const response = responseHarness();
    let nextCalled = false;
    await middleware(
      { headers: { authorization: "Bearer " + token } },
      response,
      () => { nextCalled = true; }
    );
    assert.equal(nextCalled, false);
    assert.equal(response.statusCode, 503);
    assert.equal(response.body.code, "AUTH_SERVICE_UNAVAILABLE");
  }
});
