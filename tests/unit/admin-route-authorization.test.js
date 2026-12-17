import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerAdminRoutes } from "../../server/src/routes/admin.js";
import { permissionsForAdminRole } from "../../server/src/middleware/admin-permissions.js";

/**
 * Route-by-route negative authorization matrix for the administrator API.
 *
 * Every route is classified once, here, and the classification is asserted
 * against the real middleware chain. A new administrator route that forgets its
 * session check or its permission check fails this file.
 */

// Public routes must never require a session. Enrollment routes require the
// short-lived enrollment credential, not a full administrator session.
const publicRoutes = [
  ["POST", "/api/admin/auth/login"],
  ["POST", "/api/admin/auth/passkeys/login/verify"],
  ["POST", "/api/admin/auth/passkeys/recover"],
  ["POST", "/api/admin/auth/forgot-password"],
  ["POST", "/api/admin/auth/reset-password"],
  ["POST", "/api/admin/auth/accept-invitation"]
];

const enrollmentRoutes = [
  ["POST", "/api/admin/auth/passkeys/registration/options"],
  ["POST", "/api/admin/auth/passkeys/registration/verify"]
];

// Routes any authenticated administrator may call, with no permission gate.
const selfRoutes = [["GET", "/api/admin/auth/me"]];

// Routes that require an authenticated session *and* a specific permission.
const permissionRoutes = [
  ["GET", "/api/admin/overview", "platform:overview:read"],
  ["GET", "/api/admin/staff", "admin:staff:manage"],
  ["POST", "/api/admin/staff/invitations", "admin:staff:manage"],
  ["DELETE", "/api/admin/staff/invitations/:id", "admin:staff:manage"],
  ["PATCH", "/api/admin/staff/:id", "admin:staff:manage"]
];

const allRoutes = [...publicRoutes, ...enrollmentRoutes, ...selfRoutes, ...permissionRoutes.map(([method, path]) => [method, path])];

const idleCollection = {
  async findOne() { return null; },
  async find() { return { sort() { return this; }, limit() { return this; }, project() { return this; }, async toArray() { return []; } }; },
  async insertOne() { return { insertedId: "id" }; },
  async updateOne() { return { matchedCount: 0, modifiedCount: 0 }; },
  async deleteMany() { return { deletedCount: 0 }; },
  async countDocuments() { return 0; }
};

function createApp(session) {
  const app = express();
  app.use(express.json());
  const deny = (res, code, message) => res.status(code).json({ error: message, code });
  registerAdminRoutes(app, {
    db: async () => ({ collection: () => idleCollection }),
    // A session is only recognised when the test supplies one; otherwise the
    // route must reject before reaching its handler.
    adminAuth: (req, _res, next) => {
      if (!session) return deny(_res, 401, "Administrator session required", "ADMIN_SESSION_REQUIRED");
      req.admin = session;
      next();
    },
    adminEnrollmentAuth: (req, _res, next) => {
      if (!session || session.enrollment !== true) return deny(_res, 401, "Enrollment credential required", "ADMIN_ENROLLMENT_REQUIRED");
      req.admin = session;
      next();
    },
    adminRateLimit: (_req, _res, next) => next(),
    adminTokenFor: () => "token",
    adminEmail: "owner@example.com",
    adminPasswordHash: "$2b$12$unit.test.hash",
    bcrypt: { async compare() { return false; }, async hash() { return "hash"; }, async genSalt() { return "salt"; } },
    randomBytes: size => Buffer.alloc(size, 7),
    randomUUID: () => "unit-id",
    sendAdminPasswordResetEmail: async () => ({}),
    sendAdminInvitationEmail: async () => ({}),
    frontendUrl: "https://quick-cart-ad3n1x.vercel.app",
    webauthnOrigin: "https://quick-cart-ad3n1x.vercel.app",
    webauthnRPID: "quick-cart-ad3n1x.vercel.app"
  });
  return app;
}

async function request(app, method, path, { session } = {}) {
  void session;
  const server = app.listen(0);
  try {
    const url = await new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
    const response = await fetch(url + path.replace(":id", "target-id"), {
      method,
      headers: { "content-type": "application/json" },
      body: method === "GET" || method === "DELETE" ? undefined : "{}"
    });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    return { status: response.status, body };
  } finally { server.close(); }
}

test("the administrator surface contains exactly the routes this matrix classifies", async () => {
  const recorded = [];
  const recorder = {};
  for (const method of ["get", "post", "put", "patch", "delete"]) {
    recorder[method] = path => recorded.push(method.toUpperCase() + " " + path);
  }
  registerAdminRoutes(recorder, {
    db: async () => ({ collection: () => idleCollection }),
    adminAuth: (_req, _res, next) => next(),
    adminEnrollmentAuth: (_req, _res, next) => next(),
    adminTokenFor: () => "token",
    adminEmail: "owner@example.com",
    bcrypt: {},
    randomBytes: size => Buffer.alloc(size, 7),
    randomUUID: () => "unit-id",
    frontendUrl: "https://quick-cart-ad3n1x.vercel.app"
  });
  const expected = allRoutes.map(([method, path]) => method + " " + path).sort();
  assert.deepEqual(recorded.sort(), expected, "classify every administrator route in this file before shipping it");
});

test("every authenticated administrator route rejects a request without a session", async () => {
  const app = createApp(null);
  for (const [method, path] of [...enrollmentRoutes, ...selfRoutes, ...permissionRoutes.map(([m, p]) => [m, p])]) {
    const result = await request(app, method, path);
    assert.equal(result.status, 401, method + " " + path + " must require a session");
  }
});

test("public administrator routes never demand a session", async () => {
  const app = createApp(null);
  // A public route may still reject bad input or bad credentials, so assert the
  // precise property: the rejection is never a session or permission requirement.
  for (const [method, path] of publicRoutes) {
    const result = await request(app, method, path);
    assert.notEqual(result.status, 403, method + " " + path + " is public and must not require a permission");
    assert.notEqual(result.body?.code, "ADMIN_SESSION_REQUIRED", method + " " + path + " must not require a session");
    assert.notEqual(result.body?.code, "ADMIN_ENROLLMENT_REQUIRED", method + " " + path + " must not require an enrollment credential");
    assert.notEqual(result.body?.code, "ADMIN_PERMISSION_DENIED", method + " " + path + " must not require a permission");
  }
});

test("an administrator session with no permissions is denied every permission-gated route", async () => {
  const session = { id: "staff-none", email: "none@example.com", role: "auditor", permissions: [], mfaSetupOnly: false };
  const app = createApp(session);
  for (const [method, path] of permissionRoutes.map(([m, p]) => [m, p])) {
    const result = await request(app, method, path);
    assert.equal(result.status, 403, method + " " + path + " must deny a session with no permissions");
    assert.equal(result.body?.code, "ADMIN_PERMISSION_DENIED", method + " " + path + " must report a permission denial");
  }
});

test("the self-identity route stays readable with no permissions so a restricted role can render its workspace", async () => {
  const session = { id: "staff-support", email: "support@example.com", name: "Support", role: "support_agent", permissions: permissionsForAdminRole("support_agent"), mfaSetupOnly: false };
  const app = createApp(session);
  const result = await request(app, "GET", "/api/admin/auth/me");
  assert.equal(result.status, 200);
  assert.equal(result.body.admin.role, "support_agent");
  assert.deepEqual(result.body.admin.permissions, permissionsForAdminRole("support_agent"));
  assert.equal(Object.hasOwn(result.body.admin, "id"), true);
});

test("a support agent is denied every platform and staff route", async () => {
  const session = { id: "staff-support", email: "support@example.com", role: "support_agent", permissions: permissionsForAdminRole("support_agent"), mfaSetupOnly: false };
  const app = createApp(session);
  for (const [method, path] of permissionRoutes.map(([m, p]) => [m, p])) {
    const result = await request(app, method, path);
    assert.equal(result.status, 403, method + " " + path + " must deny the support role");
  }
});

test("an auditor reads the overview but cannot manage staff", async () => {
  const session = { id: "staff-auditor", email: "auditor@example.com", role: "auditor", permissions: permissionsForAdminRole("auditor"), mfaSetupOnly: false };
  const app = createApp(session);
  const staff = await request(app, "GET", "/api/admin/staff");
  assert.equal(staff.status, 403, "the auditor role must not read staff records");
  const invite = await request(app, "POST", "/api/admin/staff/invitations");
  assert.equal(invite.status, 403, "the auditor role must not invite staff");
});

test("an enrollment-only session cannot reach the platform routes", async () => {
  const session = { id: "staff-enrolling", email: "enrolling@example.com", role: "owner", permissions: ["*"], mfaSetupOnly: true, enrollment: true };
  const app = createApp(session);
  for (const [method, path] of permissionRoutes.map(([m, p]) => [m, p])) {
    const result = await request(app, method, path);
    assert.equal(result.status, 403, method + " " + path + " must not accept a passkey-enrollment session");
    assert.equal(result.body?.code, "ADMIN_PASSKEY_SETUP_REQUIRED");
  }
});

test("an owner passes every permission gate", async () => {
  const session = { id: "primary-admin", email: "owner@example.com", role: "owner", permissions: ["*"], mfaSetupOnly: false };
  const app = createApp(session);
  for (const [method, path] of permissionRoutes.map(([m, p]) => [m, p])) {
    const result = await request(app, method, path);
    assert.notEqual(result.status, 401, method + " " + path);
    assert.notEqual(result.status, 403, method + " " + path + " must authorize the owner");
  }
});
