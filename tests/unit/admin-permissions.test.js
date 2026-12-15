import test from "node:test";
import assert from "node:assert/strict";
import { adminHasPermission, permissionsForAdminRole, requireAdminPermission } from "../../server/src/middleware/admin-permissions.js";

test("owner receives the complete administrator permission grant", () => {
  assert.deepEqual(permissionsForAdminRole("owner"), ["*"]);
  assert.equal(adminHasPermission({ permissions: ["*"] }, "payments:manage"), true);
});

test("support agent is restricted to case work and limited customer/order reads", () => {
  const permissions = permissionsForAdminRole("support_agent");
  assert.deepEqual(permissions, ["support:cases:read", "support:cases:reply", "buyers:read_limited", "orders:read_limited"]);
  assert.equal(adminHasPermission({ permissions }, "payments:refund"), false);
  assert.equal(adminHasPermission({ permissions }, "accounts:suspend"), false);
});

test("custom grants are intersected with the role ceiling and cannot elevate privileges", () => {
  assert.deepEqual(
    permissionsForAdminRole("support_agent", ["support:cases:read", "payments:refund", "*"]),
    ["support:cases:read"]
  );
  assert.deepEqual(permissionsForAdminRole("unknown_role", ["*"]), []);
});

test("permission middleware denies unauthenticated and underprivileged requests", () => {
  const guard = requireAdminPermission("security:manage");
  function invoke(admin) {
    const result = { status: 200, body: null, next: false };
    const req = { admin };
    const res = {
      status(code) { result.status = code; return this; },
      json(body) { result.body = body; return this; }
    };
    guard(req, res, () => { result.next = true; });
    return result;
  }
  assert.equal(invoke(null).status, 401);
  assert.equal(invoke({ permissions: ["orders:read"] }).status, 403);
  assert.equal(invoke({ permissions: ["security:manage"] }).next, true);
});

test("permission middleware refuses an empty or missing policy", () => {
  assert.throws(() => requireAdminPermission(""), /explicit administrator permission/);
  assert.throws(() => requireAdminPermission(null), /explicit administrator permission/);
});


test("passkey-enrollment-only administrator sessions cannot access privileged routes", () => {
  const guard = requireAdminPermission("platform:overview:read");
  const result = { status: 200, body: null, next: false };
  const req = { admin: { mfaSetupOnly: true, permissions: ["*"] } };
  const res = {
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; }
  };
  guard(req, res, () => { result.next = true; });
  assert.equal(result.status, 403);
  assert.equal(result.body.code, "ADMIN_PASSKEY_SETUP_REQUIRED");
  assert.equal(result.next, false);
});
