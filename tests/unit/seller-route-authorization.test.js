import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { createAuthServices } from "../../server/src/middleware/auth.js";
import { registerStoreRoutes } from "../../server/src/routes/store.js";
import { registerDiscountRoutes } from "../../server/src/routes/discounts.js";
import { registerOrderRoutes } from "../../server/src/routes/orders.js";
import { registerBusinessOsRoutes } from "../../server/src/routes/business-os.js";

/**
 * Route-by-route negative authorization matrix for the seller and buyer surface.
 *
 * The middleware under test is the production createAuthServices pair, not a
 * stub, so a route that forgets to mount auth fails here for the real reason.
 * Every route is classified explicitly; the structural test at the end fails if
 * a module registers a route this file does not classify.
 */

const sellerSecret = "seller-surface-matrix-secret-value";
const adminSecret = "admin-surface-matrix-secret-value";

// Authenticated seller routes: no credential must mean 401.
const sellerRoutes = [
  ["GET", "/api/me"],
  ["POST", "/api/store"],
  ["PUT", "/api/store"],
  ["DELETE", "/api/store"],
  ["GET", "/api/store/whatsapp-order-alerts"],
  ["POST", "/api/store/whatsapp-order-alerts/retry"],
  ["GET", "/api/products"],
  ["POST", "/api/products"],
  ["PUT", "/api/products/:id"],
  ["DELETE", "/api/products/:id"],
  ["GET", "/api/discounts"],
  ["POST", "/api/discounts"],
  ["DELETE", "/api/discounts/:id"],
  ["GET", "/api/business/expenses"],
  ["POST", "/api/business/expenses"],
  ["GET", "/api/business/invoices"],
  ["POST", "/api/business/invoices"],
  ["PATCH", "/api/business/invoices/:id"],
  ["GET", "/api/business/cashflow"],
  ["GET", "/api/business/suppliers"],
  ["POST", "/api/business/suppliers"],
  ["GET", "/api/business/stock-movements"],
  ["POST", "/api/business/stock-movements/adjust"],
  ["GET", "/api/business/purchase-orders"],
  ["POST", "/api/business/purchase-orders"],
  ["POST", "/api/business/purchase-orders/:id/receive"],
  ["GET", "/api/business/deliveries"],
  ["POST", "/api/business/deliveries"],
  ["PATCH", "/api/business/deliveries/:id"],
  ["GET", "/api/marketing/referrals"],
  ["POST", "/api/marketing/referrals"],
  ["GET", "/api/marketing/abandoned-checkouts"],
  ["POST", "/api/marketing/abandoned-checkouts/:id/prepare-follow-up"],
  ["GET", "/api/business/recommendations"],
  ["POST", "/api/business/recommendations/:id/decision"],
  ["GET", "/api/orders"],
  ["POST", "/api/orders/manual"],
  ["PUT", "/api/orders/:id/status"],
  ["GET", "/api/orders/:id/payment-receipt"],
  ["PUT", "/api/orders/:id/payment-verification"],
  ["DELETE", "/api/orders/:id"]
];

// Buyer routes: a customer credential is required, a seller credential is not enough.
const buyerRoutes = [["GET", "/api/customer/orders"]];
const protectedJobRoutes = [["GET", "/api/jobs/retry-seller-order-alerts"]];

// Genuinely public routes. A shopper or marketing pixel must reach these without an account.
const publicRoutes = [
  ["GET", "/api/marketplace"],
  ["GET", "/api/storefront/:slug"],
  ["POST", "/api/discounts/validate"],
  ["POST", "/api/marketing/attribution"],
  ["POST", "/api/orders"],
  ["POST", "/api/orders/quote"],
  ["POST", "/api/orders/guest-recovery/request"],
  ["POST", "/api/orders/guest-recovery/claim"],
  ["POST", "/api/orders/:id/customer-update"],
  ["POST", "/api/orders/:id/customer-confirm"],
  ["POST", "/api/orders/:id/customer-status"],
  ["POST", "/api/orders/:id/payment-receipt"],
  ["POST", "/api/orders/:id/customer-whatsapp-sent"]
];

const idle = {
  async findOne() { return null; },
  find() { return { sort() { return this; }, limit() { return this; }, project() { return this; }, async toArray() { return []; } }; },
  async insertOne() { return { insertedId: "id" }; },
  async updateOne() { return { matchedCount: 0, modifiedCount: 0 }; },
  async deleteMany() { return { deletedCount: 0 }; },
  async countDocuments() { return 0; },
  async findOneAndUpdate() { return { value: null, count: 0 }; }
};
const database = { collection: () => idle };

function buildApp() {
  const app = express();
  app.use(express.json());
  const auth = createAuthServices(sellerSecret, adminSecret, async () => database);
  const shared = {
    db: async () => database,
    auth: auth.auth,
    customerAuth: auth.customerAuth,
    customerTokenFor: auth.customerTokenFor,
    tokenFor: auth.tokenFor,
    hashToken: auth.hashToken,
    now: () => "2026-01-01T00:00:00.000Z",
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 3),
    getUserStore: async () => null,
    jwt,
    jwtSecret: sellerSecret,
    emailPattern: /^[^@\s]+@[^@\s]+$/,
    sendOrderUpdateEmail: async () => {},
    planFor: () => null,
    planStoreLimit: () => 0,
    slugify: value => String(value || "").toLowerCase(),
    createOtp: () => "000000",
    sendVerificationEmail: async () => ({})
  };
  registerStoreRoutes(app, shared);
  registerDiscountRoutes(app, shared);
  registerOrderRoutes(app, shared);
  registerBusinessOsRoutes(app, shared);
  return { app, auth };
}

async function call(app, method, path, headers = {}) {
  const server = app.listen(0);
  try {
    const base = await new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
    const response = await fetch(base + path.replace(":slug", "test-store").replace(":id", "test-id"), {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: method === "GET" || method === "DELETE" ? undefined : "{}"
    });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    return { status: response.status, body };
  } finally { server.close(); }
}

test("every seller route rejects a request with no credential", async () => {
  const { app } = buildApp();
  for (const [method, path] of sellerRoutes) {
    const result = await call(app, method, path);
    assert.equal(result.status, 401, method + " " + path + " must require a seller session");
  }
});

test("every buyer route rejects a request with no credential", async () => {
  const { app } = buildApp();
  for (const [method, path] of buyerRoutes) {
    const result = await call(app, method, path);
    assert.equal(result.status, 401, method + " " + path + " must require a buyer session");
  }
});

test("scheduled seller-alert retries require the configured cron bearer secret", async () => {
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "seller-alert-cron-test-secret";
  try {
    const { app } = buildApp();
    for (const [method, path] of protectedJobRoutes) {
      const unauthorized = await call(app, method, path);
      assert.equal(unauthorized.status, 401, method + " " + path + " must reject a missing cron secret");
      const authorized = await call(app, method, path, { authorization: "Bearer seller-alert-cron-test-secret" });
      assert.equal(authorized.status, 200, method + " " + path + " must accept the configured cron secret");
    }
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
});

test("an invalid or expired token is rejected as unauthorized, never as a server error", async () => {
  const { app } = buildApp();
  const badTokens = ["Bearer not-a-jwt", "Bearer a.b.c", "Bearer " + jwt.sign({ sub: "seller-1", role: "seller" }, "wrong-secret")];
  for (const authorization of badTokens) {
    const result = await call(app, "GET", "/api/me", { authorization });
    assert.equal(result.status, 401, authorization.slice(0, 24) + " must be rejected");
    assert.ok(result.status < 500, "a bad token must never surface as a server error");
  }
});

test("a seller token cannot authenticate as a buyer and a buyer token cannot authenticate as a seller", async () => {
  const { app } = buildApp();
  const sellerToken = jwt.sign({ sub: "seller-1", email: "seller@example.com", role: "seller", authVersion: 0 }, sellerSecret, {
    algorithm: "HS256", issuer: "quickcart", audience: "quickcart-seller", expiresIn: "1h"
  });
  const customerToken = jwt.sign({ sub: "customer-1", email: "buyer@example.com", role: "customer", authVersion: 0 }, sellerSecret, {
    algorithm: "HS256", issuer: "quickcart", audience: "quickcart-customer", expiresIn: "1h"
  });

  const sellerOnBuyerRoute = await call(app, "GET", "/api/customer/orders", { authorization: "Bearer " + sellerToken });
  assert.equal(sellerOnBuyerRoute.status, 401, "a seller token must not satisfy the buyer audience");

  const buyerOnSellerRoute = await call(app, "GET", "/api/me", { authorization: "Bearer " + customerToken });
  assert.equal(buyerOnSellerRoute.status, 401, "a buyer token must not satisfy the seller audience");
});

test("public storefront and checkout routes stay reachable without a credential", async () => {
  const { app } = buildApp();
  for (const [method, path] of publicRoutes) {
    const result = await call(app, method, path);
    assert.notEqual(result.status, 401, method + " " + path + " is public and must not require a session");
    assert.ok(result.status < 500, method + " " + path + " must fail gracefully without a session");
  }
});

test("the classified route list matches what the modules actually register", async () => {
  const recorded = [];
  const recorder = {
    use() {},
    get(path) { recorded.push("GET " + path); },
    post(path) { recorded.push("POST " + path); },
    put(path) { recorded.push("PUT " + path); },
    patch(path) { recorded.push("PATCH " + path); },
    delete(path) { recorded.push("DELETE " + path); }
  };
  const shared = {
    db: async () => database,
    auth: (_req, _res, next) => next(),
    customerAuth: (_req, _res, next) => next(),
    customerTokenFor: () => "", tokenFor: () => "", hashToken: value => value,
    now: () => "", randomUUID: () => "", randomBytes: size => Buffer.alloc(size, 1),
    getUserStore: async () => null, jwt: {}, jwtSecret: "s",
    emailPattern: /x/, sendOrderUpdateEmail: async () => {},
    planFor: () => null, planStoreLimit: () => 0, slugify: value => value,
    createOtp: () => "", sendVerificationEmail: async () => {}
  };
  registerStoreRoutes(recorder, shared);
  registerDiscountRoutes(recorder, shared);
  registerOrderRoutes(recorder, shared);
  registerBusinessOsRoutes(recorder, shared);

  const classified = [...sellerRoutes, ...buyerRoutes, ...protectedJobRoutes, ...publicRoutes].map(([method, path]) => method + " " + path).sort();
  assert.deepEqual(recorded.sort(), classified, "classify every seller and buyer route in this file before shipping it");
});
