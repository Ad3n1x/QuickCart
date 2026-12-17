import test from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import express from "express";
import { registerQuickCartMcp, SELLER_MCP_SCOPES, TOOL_SCOPES } from "../../server/src/mcp/quickcart-connect.js";
import { registerQuickCartBuyerMcp } from "../../server/src/mcp/quickcart-buyer-mcp.js";

/**
 * Per-tool scope enforcement for the seller and buyer MCP servers.
 *
 * The servers enforce least privilege at registration time: a tool whose
 * resource/action scope the token does not hold is never registered, so it is
 * absent from tools/list and tools/call rejects it as unknown. These tests drive
 * the real transport over HTTP and prove both halves for every tool, and that a
 * rejected call never reaches its handler.
 */

const sha256 = value => hash("sha256", String(value), "hex");
const TOOL_DENIED = /not found/i;

// A database stub that records every write so a rejected tool call can be shown
// to have had no side effect.
function recordingDatabase(rows) {
  const writes = [];
  const matches = (row, filter) => Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === "object" && !("$in" in value)) {
      if ("$exists" in value) return (row[key] !== undefined) === value.$exists;
      if ("$gt" in value) return String(row[key] ?? "") > String(value.$gt);
      if ("$ne" in value) return row[key] !== value.$ne;
    }
    if (value && typeof value === "object" && "$in" in value) {
      return Array.isArray(row[key]) ? value.$in.some(item => row[key].includes(item)) : value.$in.includes(row[key]);
    }
    return row[key] === value;
  });
  const database = {
    writes,
    collection(name) {
      const records = rows[name] ?? [];
      return {
        async findOne(filter) { return records.find(row => matches(row, filter)) || null; },
        async insertOne(document) { writes.push({ name, op: "insertOne", document }); return { insertedId: "id" }; },
        async updateOne(filter, update) { writes.push({ name, op: "updateOne", filter, update }); return { matchedCount: 1, modifiedCount: 1 }; },
        async deleteOne(filter) { writes.push({ name, op: "deleteOne", filter }); return { deletedCount: 1 }; },
        async countDocuments() { return 0; },
        find() {
          const cursor = { sort() { return cursor; }, limit() { return cursor; }, project() { return cursor; }, async toArray() { return []; } };
          return cursor;
        }
      };
    }
  };
  return database;
}

function sellerRows(token, scopes) {
  return {
    mcp_access_tokens: [{
      id: "token-1", tokenHash: sha256(token), storeId: "store-1", userId: "seller-1",
      expiresAt: "2099-01-01T00:00:00.000Z", scopes, authVersion: 0
    }],
    users: [{ id: "seller-1", emailVerified: true, authVersion: 0 }],
    stores: [{ id: "store-1", userId: "seller-1", storeName: "Ada Store", slug: "ada-store" }],
    products: [], orders: [], discounts: [], suppliers: [], expenses: [], invoices: [], referrals: [], deliveries: [], stock_movements: [], purchase_orders: []
  };
}

function buyerRows(token, scopes) {
  return {
    buyer_mcp_access_tokens: [{
      id: "buyer-token-1", tokenHash: sha256(token), customerId: "customer-1",
      expiresAt: "2099-01-01T00:00:00.000Z", scopes, authVersion: 0
    }],
    customer_users: [{ id: "customer-1", email: "buyer@example.com", name: "Buyer", emailVerified: true, authVersion: 0, isActive: true }],
    orders: [], products: [], stores: []
  };
}

function buildSellerApp(token, scopes) {
  const database = recordingDatabase(sellerRows(token, scopes));
  const app = express();
  app.use(express.json());
  registerQuickCartMcp(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-1", authVersion: 0 }; next(); },
    getUserStore: async () => null,
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 2)
  });
  return { app, database };
}

function buildBuyerApp(token, scopes) {
  const database = recordingDatabase(buyerRows(token, scopes));
  const app = express();
  app.use(express.json());
  registerQuickCartBuyerMcp(app, {
    db: async () => database,
    customerAuth: (req, _res, next) => { req.customer = { sub: "customer-1", email: "buyer@example.com", authVersion: 0 }; next(); },
    randomUUID: () => "unit-id",
    randomBytes: size => Buffer.alloc(size, 2)
  });
  return { app, database };
}

// The transport answers JSON-RPC over server-sent events; unwrap the data frame.
function parseRpc(text) {
  const line = String(text).split("\n").find(entry => entry.startsWith("data: "));
  if (!line) return null;
  try { return JSON.parse(line.slice(6)); } catch { return null; }
}

async function rpc(app, path, token, method, params = {}) {
  const server = app.listen(0);
  try {
    const base = await new Promise(resolveUrl => server.once("listening", () => resolveUrl("http://127.0.0.1:" + server.address().port)));
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    });
    const text = await response.text();
    return { status: response.status, payload: parseRpc(text) };
  } finally { server.close(); }
}

// The transport records lastUsedAt on the token when it authenticates. That is
// authentication bookkeeping, not a tool side effect, so it is excluded here.
const AUTH_BOOKKEEPING = new Set(["mcp_access_tokens", "buyer_mcp_access_tokens"]);
const toolWrites = database => database.writes.filter(write => !AUTH_BOOKKEEPING.has(write.name));

const listTools = async (app, path, token) => {
  const result = await rpc(app, path, token, "tools/list");
  assert.equal(result.status, 200, "tools/list must succeed for a valid token");
  return (result.payload?.result?.tools ?? []).map(tool => tool.name).sort();
};

test("every seller scope exposes exactly the tools that require it, and nothing more", async () => {
  const covered = new Set();
  for (const scope of SELLER_MCP_SCOPES) {
    const token = "qc_mcp_scope_" + scope.replaceAll(":", "_");
    const { app } = buildSellerApp(token, [scope]);
    const exposed = await listTools(app, "/mcp", token);
    const expected = Object.keys(TOOL_SCOPES).filter(tool => TOOL_SCOPES[tool] === scope).sort();
    assert.deepEqual(exposed, expected, "scope " + scope + " must expose only its own tools");
    for (const tool of expected) covered.add(tool);
  }
  const unmapped = Object.keys(TOOL_SCOPES).filter(tool => !covered.has(tool));
  assert.deepEqual(unmapped, [], "every mapped tool must belong to a scope that registers it: " + unmapped.join(", "));
});

test("a mutating seller tool never accepts a read-only scope", () => {
  // The dangerous failure is not a missing mapping but an over-permissive one: a
  // tool that changes state while accepting a ":read" grant would let a
  // read-only connection write. Names carry the intent, so assert it directly.
  const readOnlyNames = /_(list|get|summary|profile|search|history|details|read)_?|^quickcart_(list|get|sales)_/;
  const mutatingVerbs = /(create|update|delete|adjust|assign|receive|cancel|prepare|confirm|send|mark|refund)/;
  for (const [tool, scope] of Object.entries(TOOL_SCOPES)) {
    if (mutatingVerbs.test(tool)) {
      assert.match(scope, /:write$/, tool + " mutates state but is mapped to " + scope);
      assert.doesNotMatch(scope, /:read$/, tool + " mutates state but is mapped to a read scope");
    }
    if (readOnlyNames.test(tool) && !mutatingVerbs.test(tool)) {
      assert.match(scope, /:read$/, tool + " only reads but is mapped to " + scope);
    }
  }
});

test("a read-only seller token cannot invoke any mutating tool", async () => {
  const readOnly = [...SELLER_MCP_SCOPES].filter(scope => scope.endsWith(":read"));
  const token = "qc_mcp_read_only_everything";
  const { app } = buildSellerApp(token, readOnly);
  const exposed = await listTools(app, "/mcp", token);
  const mutating = exposed.filter(tool => !/:read$/.test(TOOL_SCOPES[tool]));
  assert.deepEqual(mutating, [], "a token holding every read scope must expose no mutating tool: " + mutating.join(", "));
});

test("a token holding every seller scope sees every mapped tool", async () => {
  const token = "qc_mcp_all_scopes";
  const { app } = buildSellerApp(token, [...SELLER_MCP_SCOPES]);
  const exposed = await listTools(app, "/mcp", token);
  assert.deepEqual(exposed, Object.keys(TOOL_SCOPES).sort());
});

test("every seller tool is rejected as unknown for a token without its scope, with no side effect", async () => {
  const tools = Object.keys(TOOL_SCOPES);
  for (const tool of tools) {
    const required = TOOL_SCOPES[tool];
    const wrongScope = SELLER_MCP_SCOPES.find(scope => scope !== required);
    assert.ok(wrongScope, "there must be another scope to hold instead of " + required);
    const token = "qc_mcp_denied_" + tool;
    const { app, database } = buildSellerApp(token, [wrongScope]);
    const result = await rpc(app, "/mcp", token, "tools/call", { name: tool, arguments: { confirm: true, limit: 1, id: "test-id", orderId: "test-id", productId: "test-id" } });
    assert.equal(result.status, 200, tool + " must be answered, not crash the transport");
    assert.ok(result.payload?.error, tool + " must be rejected when its scope is not granted");
    assert.match(String(result.payload.error.message), TOOL_DENIED, tool + " must be reported as an unknown tool");
    assert.deepEqual(toolWrites(database), [], tool + " must not touch the database when its scope is not granted");
  }
});

test("a granted seller tool does reach its handler, so the denial above is meaningful", async () => {
  const token = "qc_mcp_allowed_store_read";
  const { app } = buildSellerApp(token, ["quickcart:store:read"]);
  const result = await rpc(app, "/mcp", token, "tools/call", { name: "quickcart_store_profile", arguments: {} });
  assert.equal(result.status, 200);
  assert.equal(result.payload?.error, undefined, "the permitted tool must not be rejected");
  assert.ok(result.payload?.result, "the permitted tool must return a result");
});

test("buyer scope enforcement matches the registration conditions in the source", async () => {
  const source = readFileSync(resolve(process.cwd(), "server/src/mcp/quickcart-buyer-mcp.js"), "utf8");
  const mapping = new Map();
  for (const match of source.matchAll(/if\(\s*allows\("([^"]+)"\)\s*\)\s*server\.registerTool\("([^"]+)"/g)) {
    mapping.set(match[2], match[1]);
  }
  assert.ok(mapping.size >= 5, "the buyer tool scope map must be discoverable from the source");

  const scopes = [...new Set(mapping.values())];
  for (const scope of scopes) {
    const token = "qc_buyer_mcp_scope_" + scope.replaceAll(":", "_");
    const { app } = buildBuyerApp(token, [scope]);
    const exposed = await listTools(app, "/buyer-mcp", token);
    const expected = [...mapping.entries()].filter(([, required]) => required === scope).map(([tool]) => tool).sort();
    assert.deepEqual(exposed, expected, "buyer scope " + scope + " must expose exactly its tools");
  }
});

test("every buyer tool is rejected as unknown for a token without its scope, with no side effect", async () => {
  const source = readFileSync(resolve(process.cwd(), "server/src/mcp/quickcart-buyer-mcp.js"), "utf8");
  const mapping = new Map();
  for (const match of source.matchAll(/if\(\s*allows\("([^"]+)"\)\s*\)\s*server\.registerTool\("([^"]+)"/g)) {
    mapping.set(match[2], match[1]);
  }
  const scopes = [...new Set(mapping.values())];
  for (const [tool, required] of mapping) {
    const wrongScope = scopes.find(scope => scope !== required);
    assert.ok(wrongScope, "there must be another buyer scope to hold instead of " + required);
    const token = "qc_buyer_mcp_denied_" + tool;
    const { app, database } = buildBuyerApp(token, [wrongScope]);
    const result = await rpc(app, "/buyer-mcp", token, "tools/call", { name: tool, arguments: { confirm: true, limit: 1, orderId: "test-id", items: [] } });
    assert.equal(result.status, 200, tool + " must be answered, not crash the transport");
    assert.ok(result.payload?.error, tool + " must be rejected when its scope is not granted");
    assert.match(String(result.payload.error.message), TOOL_DENIED, tool + " must be reported as an unknown tool");
    assert.deepEqual(toolWrites(database), [], tool + " must not touch the database when its scope is not granted");
  }
});
