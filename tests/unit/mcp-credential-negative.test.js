import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerQuickCartMcp } from "../../server/src/mcp/quickcart-connect.js";
import { registerQuickCartBuyerMcp } from "../../server/src/mcp/quickcart-buyer-mcp.js";
import { registerQuickCartDeveloperMcp } from "../../server/src/mcp/quickcart-developer-mcp.js";

/**
 * Negative credential handling for the three MCP transports.
 *
 * These endpoints are reachable from the public internet, so a missing,
 * malformed, oversized, revoked or wrong-audience credential must all fail
 * closed with 401 before any tenant data is read.
 */

const hashToken = value => "sha256:" + value;

function createDatabase({ tokens = [], buyerTokens = [], developerTokens = [], credentials = [], stores = [], customers = [] } = {}) {
  const collections = {
    mcp_access_tokens: tokens,
    buyer_mcp_access_tokens: buyerTokens,
    admin_developer_mcp_tokens: developerTokens,
    admin_credentials: credentials,
    stores,
    customer_users: customers,
    users: []
  };
  return {
    collection(name) {
      const rows = collections[name] ?? [];
      if (!(name in collections)) throw new Error("Unexpected collection " + name);
      return {
        async findOne(filter) {
          return rows.find(row => Object.entries(filter).every(([key, value]) => {
            if (value && typeof value === "object" && "$exists" in value) return (row[key] !== undefined) === value.$exists;
            return row[key] === value;
          })) || null;
        },
        find() { return { sort() { return this; }, limit() { return this; }, project() { return this; }, async toArray() { return []; } }; },
        async insertOne() { return { insertedId: "id" }; },
        async updateOne() { return { matchedCount: 0, modifiedCount: 0 }; },
        async updateMany() { return { modifiedCount: 0 }; },
        async deleteMany() { return { deletedCount: 0 }; },
        async countDocuments() { return 0; }
      };
    }
  };
}

function buildSeller(database) {
  const app = express();
  app.use(express.json());
  registerQuickCartMcp(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-1", authVersion: 0 }; next(); },
    getUserStore: async () => null,
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 4)
  });
  return app;
}

function buildBuyer(database) {
  const app = express();
  app.use(express.json());
  registerQuickCartBuyerMcp(app, {
    db: async () => database,
    customerAuth: (req, _res, next) => { req.customer = { sub: "customer-1", authVersion: 0 }; next(); },
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 4)
  });
  return app;
}

function buildDeveloper(database) {
  const app = express();
  app.use(express.json());
  registerQuickCartDeveloperMcp(app, {
    db: async () => database,
    adminAuth: (req, _res, next) => { req.admin = { id: "primary-admin", email: "owner@example.com", role: "owner" }; next(); },
    adminEmail: "owner@example.com",
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 4)
  });
  return app;
}

async function post(app, path, { headers = {}, body = "{}" } = {}) {
  const server = app.listen(0);
  try {
    const base = await new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body
    });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    return { status: response.status, body: parsed };
  } finally { server.close(); }
}

test("the seller MCP transport requires a token", async () => {
  const app = buildSeller(createDatabase());
  const result = await post(app, "/mcp");
  assert.equal(result.status, 401);
  assert.equal(result.body?.code, "MCP_AUTH_REQUIRED");
});

test("the seller MCP transport rejects an unknown or revoked token", async () => {
  const unknown = buildSeller(createDatabase());
  const first = await post(unknown, "/mcp", { headers: { "x-api-key": "qc_mcp_unknown_token" } });
  assert.equal(first.status, 401);
  assert.equal(first.body?.code, "MCP_INVALID_TOKEN");

  // A record that exists but is revoked must not authenticate either.
  const revoked = buildSeller(createDatabase({
    tokens: [{ id: "t1", tokenHash: hashToken("qc_mcp_revoked"), storeId: "store-1", userId: "seller-1", revokedAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z", scopes: ["quickcart:orders:read"] }]
  }));
  const second = await post(revoked, "/mcp", { headers: { "x-api-key": "qc_mcp_revoked" } });
  assert.equal(second.status, 401);
});

test("the seller MCP transport ignores an oversized credential header instead of trusting it", async () => {
  const app = buildSeller(createDatabase());
  const result = await post(app, "/mcp", { headers: { authorization: "Bearer " + "x".repeat(9000) } });
  assert.equal(result.status, 401);
  assert.ok(result.status < 500);
});

test("the buyer MCP transport requires a buyer token and rejects seller-shaped credentials", async () => {
  const app = buildBuyer(createDatabase());
  const missing = await post(app, "/buyer-mcp");
  assert.equal(missing.status, 401);
  assert.equal(missing.body?.code, "BUYER_MCP_AUTH_REQUIRED");

  const wrongPrefix = await post(app, "/buyer-mcp", { headers: { authorization: "Bearer qc_mcp_seller_token" } });
  assert.equal(wrongPrefix.status, 401);
  assert.equal(wrongPrefix.body?.code, "BUYER_MCP_AUTH_REQUIRED");
});

test("the buyer MCP transport rejects a token whose account auth version moved on", async () => {
  const app = buildBuyer(createDatabase({
    buyerTokens: [{ id: "b1", tokenHash: hashToken("qc_buyer_mcp_stale"), customerId: "customer-1", authVersion: 1, revokedAt: undefined, expiresAt: "2099-01-01T00:00:00.000Z", scopes: ["quickcart:buyer:profile"] }],
    customers: [{ id: "customer-1", emailVerified: true, authVersion: 2, isActive: true }]
  }));
  const result = await post(app, "/buyer-mcp", { headers: { authorization: "Bearer qc_buyer_mcp_stale" } });
  assert.equal(result.status, 401, "a token minted before the account auth version changed must not authenticate");
});

test("the developer MCP transport requires a credential", async () => {
  const app = buildDeveloper(createDatabase());
  const result = await post(app, "/developer-mcp");
  assert.equal(result.status, 401);
});

test("the developer MCP administrator routes reject a request without a session", async () => {
  const database = createDatabase();
  const app = express();
  app.use(express.json());
  registerQuickCartDeveloperMcp(app, {
    db: async () => database,
    adminAuth: (_req, res) => res.status(401).json({ error: "Administrator session required." }),
    adminEmail: "owner@example.com",
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 4)
  });
  const routes = [
    ["GET", "/api/admin/developer-mcp/tokens"],
    ["POST", "/api/admin/developer-mcp/tokens"],
    ["DELETE", "/api/admin/developer-mcp/tokens/test-id"],
    ["POST", "/api/admin/developer-mcp/audit"],
    ["GET", "/api/admin/developer-mcp/qa/status"],
    ["POST", "/api/admin/developer-mcp/qa/run"]
  ];
  for (const [method, path] of routes) {
    const server = app.listen(0);
    try {
      const base = await new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
      const response = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "GET" || method === "DELETE" ? undefined : "{}"
      });
      assert.equal(response.status, 401, method + " " + path + " must require an administrator session");
    } finally { server.close(); }
  }
});

test("the seller MCP token routes reject a request without a seller session", async () => {
  const app = express();
  app.use(express.json());
  registerQuickCartMcp(app, {
    db: async () => createDatabase(),
    auth: (_req, res) => res.status(401).json({ error: "Seller session required." }),
    getUserStore: async () => null,
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 4)
  });
  const result = await post(app, "/api/integrations/mcp-tokens");
  assert.equal(result.status, 401);
});

test("the buyer MCP token routes reject a request without a buyer session", async () => {
  const app = express();
  app.use(express.json());
  registerQuickCartBuyerMcp(app, {
    db: async () => createDatabase(),
    customerAuth: (_req, res) => res.status(401).json({ error: "Buyer session required." }),
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 4)
  });
  const result = await post(app, "/api/customer/integrations/mcp-tokens");
  assert.equal(result.status, 401);
});
