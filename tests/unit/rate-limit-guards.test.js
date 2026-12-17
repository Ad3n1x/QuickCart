import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerAdminRoutes } from "../../server/src/routes/admin.js";
import { registerPaymentRoutes } from "../../server/src/routes/payments.js";
import { registerOrderRoutes } from "../../server/src/routes/orders.js";
import { registerQuickCartDeveloperMcp } from "../../server/src/mcp/quickcart-developer-mcp.js";
import { registerQuickCartMcp } from "../../server/src/mcp/quickcart-connect.js";
import { registerQuickCartBuyerMcp } from "../../server/src/mcp/quickcart-buyer-mcp.js";

const isRateLimitGuard = handler => typeof handler === "function" && handler.length === 3 && typeof handler.resetKey === "function";
const passThrough = (_req, _res, next) => next();

function createRecorder() {
  const routes = new Map();
  const app = {
    post(path, ...handlers) { routes.set("POST " + path, handlers); },
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    patch(path, ...handlers) { routes.set("PATCH " + path, handlers); },
    delete(path, ...handlers) { routes.set("DELETE " + path, handlers); },
    all(path, ...handlers) { routes.set("ALL " + path, handlers); }
  };
  return { app, routes };
}

test("every administrator route carries the shared limiter and an explicit express-rate-limit guard before its handler", () => {
  const { app, routes } = createRecorder();
  const adminRateLimit = (req, res, next) => next();
  registerAdminRoutes(app, {
    db: async () => ({ collection: () => ({}) }),
    adminAuth: passThrough,
    adminEnrollmentAuth: passThrough,
    adminRateLimit,
    adminTokenFor: () => "test-token",
    adminEmail: "owner@example.com",
    bcrypt: { async compare() { return false; }, async hash() { return "hash"; } },
    randomBytes: size => Buffer.alloc(size, 1),
    randomUUID: () => "test-id",
    frontendUrl: "https://quick-cart-ad3n1x.vercel.app"
  });
  assert.equal(routes.size, 14);
  for (const [route, handlers] of routes) {
    assert.equal(handlers[0], adminRateLimit, route + " must keep the shared limiter first");
    assert.equal(isRateLimitGuard(handlers[1]), true, route + " must declare an express-rate-limit guard immediately after the shared limiter");
    assert.equal(typeof handlers.at(-1), "function");
    assert.notEqual(handlers[1], handlers.at(-1), route + " guard must be middleware, not the handler");
  }
});

test("administrator identity route is readable by every authenticated role without requiring overview access", () => {
  const { app, routes } = createRecorder();
  registerAdminRoutes(app, {
    db: async () => ({ collection: () => ({}) }),
    adminAuth: passThrough,
    adminTokenFor: () => "test-token",
    adminEmail: "owner@example.com",
    bcrypt: { async compare() { return false; }, async hash() { return "hash"; } },
    randomBytes: size => Buffer.alloc(size, 1),
    randomUUID: () => "test-id",
    frontendUrl: "https://quick-cart-ad3n1x.vercel.app"
  });
  const handlers = routes.get("GET /api/admin/auth/me");
  const guardNames = handlers.slice(0, -1).map(handler => handler.name || "");
  assert.equal(guardNames.includes("adminPermissionGuard"), false, "identity must not require platform:overview:read");
  const result = { status: 200, body: null, headers: {} };
  const res = { setHeader(name, value) { result.headers[name] = value; }, status(code) { result.status = code; return this; }, json(body) { result.body = body; return this; } };
  handlers.at(-1)({ admin: { id: "staff-1", email: "support@example.com", name: "Support", role: "support_agent", permissions: ["support:cases:read"] } }, res);
  assert.equal(result.status, 200);
  assert.equal(result.headers["Cache-Control"], "no-store");
  assert.equal(result.body.admin.role, "support_agent");
  assert.deepEqual(result.body.admin.permissions, ["support:cases:read"]);
});

test("payment initialization and callback routes declare an express-rate-limit guard before authentication", () => {
  const { app, routes } = createRecorder();
  registerPaymentRoutes(app, {
    db: async () => ({ collection: () => ({}) }),
    auth: passThrough,
    uniquePaymentReference: () => "ref",
    createAlatPayVirtualAccount: async () => ({}),
    verifyAlatPayTransaction: async () => ({}),
    alatPayWebhookSecret: "webhook-secret-with-at-least-32-characters",
    now: () => new Date().toISOString(),
    PLAN_CONFIG: {},
    planFor: () => null,
    planStoreLimit: () => 0
  });
  const initHandlers = routes.get("POST /api/payments/alatpay");
  assert.equal(isRateLimitGuard(initHandlers[0]), true, "payment init must be rate limited before authentication");
  assert.equal(initHandlers[1], passThrough);
  const callbackHandlers = routes.get("POST /api/payments/alatpay/callback");
  assert.equal(isRateLimitGuard(callbackHandlers[0]), true, "callback verification work must be rate limited before the handler");
});

test("order routes install the express-rate-limit guard for checkout and customer order paths", () => {
  const app = express();
  app.use(express.json());
  registerOrderRoutes(app, {
    db: async () => ({ collection: () => ({}) }),
    auth: passThrough,
    customerAuth: passThrough,
    customerTokenFor: () => "",
    now: () => new Date().toISOString(),
    randomUUID: () => "id",
    randomBytes: () => Buffer.from("token"),
    hashToken: value => "hash:" + value,
    getUserStore: async () => null,
    jwt: { verify: () => ({}) },
    jwtSecret: "test-secret",
    emailPattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
    sendOrderUpdateEmail: async () => {}
  });
  const guardedPaths = app.router.stack
    .filter(layer => !layer.route && isRateLimitGuard(layer.handle))
    .map(layer => layer.rawPath || layer.name);
  assert.ok(guardedPaths.includes("/api/orders"), "checkout path must be guarded: " + JSON.stringify(guardedPaths));
  assert.ok(guardedPaths.includes("/api/customer/orders"), "customer order path must be guarded: " + JSON.stringify(guardedPaths));
});

test("developer MCP administrator routes keep the shared limiter and express-rate-limit guard before adminAuth", () => {
  const { app, routes } = createRecorder();
  const adminAuth = (req, res, next) => next();
  const adminRateLimit = (req, res, next) => next();
  registerQuickCartDeveloperMcp(app, {
    db: async () => ({ collection: () => ({}) }),
    adminAuth,
    adminRateLimit,
    adminEmail: "owner@example.com",
    randomUUID: () => "id",
    randomBytes: () => Buffer.alloc(32)
  });
  const adminRoutes = [...routes.entries()].filter(([route]) => route.includes("/api/admin/developer-mcp/"));
  assert.equal(adminRoutes.length, 6);
  for (const [route, handlers] of adminRoutes) {
    assert.equal(handlers[0], adminRateLimit, route + " must keep the shared limiter first");
    assert.equal(isRateLimitGuard(handlers[1]), true, route + " must guard before adminAuth");
    assert.equal(handlers[2], adminAuth, route + " adminAuth must follow the guard");
  }
  const mcpHandlers = routes.get("ALL /developer-mcp");
  assert.equal(isRateLimitGuard(mcpHandlers[0]), true, "/developer-mcp must be guarded before authentication");
  assert.equal(typeof mcpHandlers[1], "function");
});

test("seller and buyer MCP token routes and transports are rate limited before authentication", () => {
  const seller = createRecorder();
  registerQuickCartMcp(seller.app, {
    db: async () => ({ collection: () => ({}) }),
    auth: passThrough,
    getUserStore: async () => null,
    randomUUID: () => "id",
    randomBytes: () => Buffer.alloc(32)
  });
  for (const route of ["POST /api/integrations/mcp-tokens", "GET /api/integrations/mcp-tokens", "DELETE /api/integrations/mcp-tokens/:id"]) {
    const handlers = seller.routes.get(route);
    assert.equal(isRateLimitGuard(handlers[0]), true, route + " must be guarded first");
    assert.equal(handlers[1], passThrough);
  }
  const sellerMcp = seller.routes.get("ALL /mcp");
  assert.equal(isRateLimitGuard(sellerMcp[0]), true, "/mcp must be guarded before authentication");

  const buyer = createRecorder();
  registerQuickCartBuyerMcp(buyer.app, {
    db: async () => ({ collection: () => ({}) }),
    customerAuth: passThrough,
    randomUUID: () => "id",
    randomBytes: () => Buffer.alloc(32)
  });
  for (const route of ["POST /api/customer/integrations/mcp-tokens", "GET /api/customer/integrations/mcp-tokens", "DELETE /api/customer/integrations/mcp-tokens/:id"]) {
    const handlers = buyer.routes.get(route);
    assert.equal(isRateLimitGuard(handlers[0]), true, route + " must be guarded first");
    assert.equal(handlers[1], passThrough);
  }
  const buyerMcp = buyer.routes.get("ALL /buyer-mcp");
  assert.equal(isRateLimitGuard(buyerMcp[0]), true, "/buyer-mcp must be guarded before authentication");
});
