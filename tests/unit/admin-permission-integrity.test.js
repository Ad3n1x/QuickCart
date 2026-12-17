import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { permissionsForAdminRole } from "../../server/src/middleware/admin-permissions.js";

/**
 * Permission-name integrity.
 *
 * A permission string is only checked at runtime, where a typo either locks a
 * delegated role out of a feature it was granted or, worse, leaves a route
 * gated by a name nobody holds so that only the owner wildcard can reach it.
 * Nothing in the type system or the test suite catches that today, so this file
 * compares the three sources of truth directly:
 *
 *   1. the permission strings routes actually require,
 *   2. the grants each role holds,
 *   3. the two exceptions we accept: owner-only permissions and reserved grants.
 *
 * Every exception has to be spelled out here. Adding a route with a mistyped
 * permission, granting a role a permission no route enforces, or quietly
 * widening an owner-only permission fails this test.
 */

const ROUTE_DIR = resolve(process.cwd(), "server/src/routes");
const ROLES = ["owner", "security_admin", "operations_admin", "support_agent", "auditor"];

// Held only through the owner role's wildcard grant.
const OWNER_ONLY = new Set(["refunds:manage", "payments:reconcile", "admin:staff:manage"]);

// Granted to a role but not yet enforced by a route. These are reserved for
// features that are scoped down for launch; they are not reachable, so they
// cannot leak anything today. Remove an entry the moment its route exists.
const RESERVED_UNENFORCED = new Map([
  ["audit:read", "security_admin, auditor"],
  ["security:read", "security_admin"],
  ["security:manage", "security_admin"],
  ["accounts:suspend", "security_admin"],
  ["mcp:revoke", "security_admin"],
  ["stores:read", "operations_admin"],
  ["orders:read", "operations_admin"],
  ["orders:manage", "operations_admin"],
  ["sellers:read", "operations_admin"],
  ["buyers:read", "operations_admin"]
]);

function enforcedPermissions() {
  const required = new Map(); // permission -> Set(files)
  for (const file of readdirSync(ROUTE_DIR).filter(name => name.endsWith(".js"))) {
    const source = readFileSync(resolve(ROUTE_DIR, file), "utf8");
    const constants = new Map();
    for (const match of source.matchAll(/const\s+([A-Z0-9_]+)\s*=\s*"([^"]+)"/g)) constants.set(match[1], match[2]);
    // Two guard styles: the route-level factory, and inline scope checks that
    // decide whether a field is projected at all. Both must name a real grant.
    const guardPatterns = [
      /requireAdminPermission\(\s*(?:"([^"]+)"|([A-Z0-9_]+))\s*\)/g,
      /adminHasPermission\(\s*req\.admin\s*,\s*"([^"]+)"\s*\)/g
    ];
    for (const pattern of guardPatterns) {
      for (const match of source.matchAll(pattern)) {
        const permission = match[1] || constants.get(match[2]);
        if (!permission) continue; // the factory definition itself
        if (!required.has(permission)) required.set(permission, new Set());
        required.get(permission).add(file);
      }
    }
  }
  return required;
}

function grantedPermissions() {
  const granted = new Map(); // permission -> Set(roles)
  for (const role of ROLES) {
    for (const permission of permissionsForAdminRole(role)) {
      if (permission === "*") continue;
      if (!granted.has(permission)) granted.set(permission, new Set());
      granted.get(permission).add(role);
    }
  }
  return granted;
}

test("only the owner role holds the wildcard grant", () => {
  assert.deepEqual(permissionsForAdminRole("owner"), ["*"]);
  for (const role of ROLES.filter(name => name !== "owner")) {
    assert.ok(!permissionsForAdminRole(role).includes("*"), `${role} must not hold a wildcard grant`);
  }
});

test("every permission a route requires is granted to at least one role, or declared owner-only", () => {
  const required = enforcedPermissions();
  const granted = grantedPermissions();
  const orphans = [...required.entries()]
    .filter(([permission]) => !OWNER_ONLY.has(permission) && !granted.has(permission))
    .map(([permission, files]) => `${permission} (required by ${[...files].join(", ")})`);
  assert.deepEqual(orphans, [], "a route requires a permission no role holds, so only the owner wildcard can reach it");
});

test("an owner-only permission is required by a route and granted to nobody else", () => {
  const required = enforcedPermissions();
  const granted = grantedPermissions();
  const problems = [];
  for (const permission of OWNER_ONLY) {
    if (!required.has(permission)) problems.push(`${permission} is declared owner-only but no route requires it`);
    if (granted.has(permission)) problems.push(`${permission} is declared owner-only but ${[...granted.get(permission)].join(", ")} holds it`);
  }
  assert.deepEqual(problems, []);
});

test("every delegated grant is either enforced by a route or recorded as reserved", () => {
  const required = enforcedPermissions();
  const granted = grantedPermissions();
  const dead = [...granted.entries()]
    .filter(([permission]) => !required.has(permission) && !OWNER_ONLY.has(permission) && !RESERVED_UNENFORCED.has(permission))
    .map(([permission, roles]) => `${permission} (${[...roles].join(", ")})`);
  assert.deepEqual(dead, [], "a role holds a permission no route enforces; record it as reserved or drop the grant");
});

test("reserved grants are still granted, so the exception list cannot rot", () => {
  const granted = grantedPermissions();
  const stale = [...RESERVED_UNENFORCED.keys()].filter(permission => !granted.has(permission));
  assert.deepEqual(stale, [], "a reserved permission is no longer granted by any role, so remove it from the exception list");
});

test("a reserved grant that a route now enforces must stop being reserved", () => {
  const required = enforcedPermissions();
  const promoted = [...RESERVED_UNENFORCED.keys()].filter(permission => required.has(permission));
  assert.deepEqual(promoted, [], "a reserved permission is now enforced by a route, so remove it from the reserved list");
});

test("delegated roles cannot reach money or administrator management", () => {
  const sensitive = ["refunds:manage", "payments:reconcile", "admin:staff:manage"];
  const leaks = [];
  for (const role of ROLES.filter(name => name !== "owner")) {
    for (const permission of sensitive) {
      if (permissionsForAdminRole(role).includes(permission)) leaks.push(`${role} holds ${permission}`);
    }
  }
  assert.deepEqual(leaks, []);
});
