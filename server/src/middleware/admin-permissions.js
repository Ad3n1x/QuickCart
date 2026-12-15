const ROLE_PERMISSIONS = Object.freeze({
  owner: ["*"],
  security_admin: ["platform:overview:read", "security:read", "security:manage", "audit:read", "accounts:suspend", "mcp:revoke"],
  operations_admin: ["platform:overview:read", "stores:read", "orders:read", "orders:manage", "sellers:read", "buyers:read"],
  support_agent: ["support:cases:read", "support:cases:reply", "buyers:read_limited", "orders:read_limited"],
  auditor: ["platform:overview:read", "audit:read"]
});

export function permissionsForAdminRole(role, grants) {
  const allowed = ROLE_PERMISSIONS[String(role || "").toLowerCase()];
  if (!allowed) return [];
  if (allowed.includes("*")) return ["*"];
  if (!Array.isArray(grants)) return [...allowed];
  const requested = new Set(grants.filter(value => typeof value === "string"));
  return allowed.filter(permission => requested.has(permission));
}

export function adminHasPermission(admin, permission) {
  const permissions = Array.isArray(admin?.permissions) ? admin.permissions : [];
  return permissions.includes("*") || permissions.includes(permission);
}

export function requireAdminPermission(permission) {
  if (typeof permission !== "string" || !permission.trim()) {
    throw new Error("An explicit administrator permission is required.");
  }
  return function adminPermissionGuard(req, res, next) {
    if (!req.admin) return res.status(401).json({ error: "Administrator sign-in required.", code: "ADMIN_AUTH_REQUIRED" });
    if (req.admin.mfaSetupOnly) return res.status(403).json({ error: "Register a passkey before using administrator features.", code: "ADMIN_PASSKEY_SETUP_REQUIRED" });
    if (!adminHasPermission(req.admin, permission)) {
      return res.status(403).json({ error: "Your administrator role does not permit this action.", code: "ADMIN_PERMISSION_DENIED" });
    }
    return next();
  };
}
