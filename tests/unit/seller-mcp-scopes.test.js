import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { TOOL_SCOPES, sellerMcpScopeAllowed } from "../../server/src/mcp/quickcart-connect.js";

test("seller MCP tools require their exact resource and action scope", () => {
  assert.equal(sellerMcpScopeAllowed(["quickcart:products:read"], "quickcart_list_products"), true);
  assert.equal(sellerMcpScopeAllowed(["quickcart:products:read"], "quickcart_create_product"), false);
  assert.equal(sellerMcpScopeAllowed(["quickcart:products:write"], "quickcart_list_products"), false);
  assert.equal(sellerMcpScopeAllowed(["quickcart:orders:read"], "quickcart_list_products"), false);
  assert.equal(sellerMcpScopeAllowed(["quickcart:orders:read"], "quickcart_get_order_details"), false);
  assert.equal(sellerMcpScopeAllowed(["quickcart:orders:details:read"], "quickcart_get_order_details"), true);
});

test("retired broad legacy MCP grants no longer authorize any tool", () => {
  assert.equal(sellerMcpScopeAllowed(["quickcart:read"], "quickcart_list_products"), false);
  assert.equal(sellerMcpScopeAllowed(["quickcart:read"], "quickcart_create_product"), false);
  assert.equal(sellerMcpScopeAllowed(["quickcart:write"], "quickcart_create_product"), false);
  assert.equal(sellerMcpScopeAllowed(["quickcart:write"], "quickcart_list_products"), false);
});

test("seller MCP tools fail closed when no explicit scope mapping exists", () => {
  assert.equal(sellerMcpScopeAllowed(["quickcart:read", "quickcart:write"], "quickcart_unknown_tool"), false);
});

test("every registered seller MCP tool has an explicit least-privilege scope mapping", async () => {
  const source = await readFile(new URL("../../server/src/mcp/quickcart-connect.js", import.meta.url), "utf8");
  const registered = [...source.matchAll(/registerTool\(\s*["']([^"']+)/g)].map(match => match[1]);
  assert.equal(registered.length, Object.keys(TOOL_SCOPES).length);
  for (const name of registered) assert.ok(Object.hasOwn(TOOL_SCOPES, name), name + " has no scope mapping");
  for (const [name, scope] of Object.entries(TOOL_SCOPES)) {
    assert.ok(scope.startsWith("quickcart:"), name + " has an invalid scope");
  }
});
