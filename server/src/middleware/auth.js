import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";
import { permissionsForAdminRole } from "./admin-permissions.js";

const TOKEN_ISSUER = "quickcart";
const SELLER_AUDIENCE = "quickcart-seller";
const CUSTOMER_AUDIENCE = "quickcart-customer";
const ADMIN_AUDIENCE = "quickcart-admin";

function bearerToken(req) {
  const header = String(req.headers.authorization || "");
  if (header.slice(0, 7).toLowerCase() !== "bearer ") return "";
  return header.slice(7).trim();
}
function accountIsUnavailable(account) {
  return !account || account.isActive === false || account.disabled === true ||
    Boolean(account.suspendedAt) || Boolean(account.deletedAt) ||
    Boolean(account.status && account.status !== "active");
}

function verifyAccessToken(token, secret, audience) {
  return jwt.verify(token, secret, {
    algorithms: ["HS256"],
    issuer: TOKEN_ISSUER,
    audience,
    clockTolerance: 5
  });
}

export function createAuthServices(jwtSecret, adminJwtSecret, db) {
  if (typeof db !== "function") throw new Error("Database access is required for Zero Trust authentication.");

  const hashToken = token => createHash("sha256").update(String(token)).digest("hex");

  function tokenFor(user) {
    if (!jwtSecret) throw new Error("JWT_SECRET is not configured.");
    return jwt.sign({
      sub: user.id, email: user.email, name: user.name, role: "seller",
      authVersion: Number(user.authVersion || 0)
    }, jwtSecret, {
      algorithm: "HS256", issuer: TOKEN_ISSUER, audience: SELLER_AUDIENCE, expiresIn: "7d"
    });
  }

  async function auth(req, res, next) {
    let databaseVerificationStarted = false;
    try {
      const token = bearerToken(req);
      if (!token || !jwtSecret) return res.status(401).json({ error: "Authentication required.", code: "AUTH_REQUIRED" });
      const payload = verifyAccessToken(token, jwtSecret, SELLER_AUDIENCE);
      if (!payload?.sub || payload.role !== "seller") return res.status(401).json({ error: "A seller session is required.", code: "SELLER_AUTH_REQUIRED" });

      databaseVerificationStarted = true;
      const database = await db();
      const user = await database.collection("users").findOne(
        { id: payload.sub },
        { projection: { id: 1, email: 1, name: 1, emailVerified: 1, authVersion: 1, isActive: 1, disabled: 1, suspendedAt: 1, deletedAt: 1, status: 1 } }
      );
      if (accountIsUnavailable(user) || user.emailVerified !== true) {
        return res.status(401).json({ error: "This seller account is unavailable. Sign in again or contact support.", code: "ACCOUNT_UNAVAILABLE" });
      }
      if (Number(payload.authVersion || 0) !== Number(user.authVersion || 0)) {
        return res.status(401).json({ error: "Your session has been revoked. Sign in again.", code: "SESSION_REVOKED" });
      }
      req.user = { ...payload, sub: user.id, email: user.email, name: user.name, role: "seller" };
      return next();
    } catch {
      if (databaseVerificationStarted) {
        return res.status(503).json({ error: "Unable to verify the current seller account. Please retry.", code: "AUTH_SERVICE_UNAVAILABLE" });
      }
      return res.status(401).json({ error: "Invalid or expired session.", code: "INVALID_SESSION" });
    }
  }

  function adminTokenFor(admin) {
    if (!adminJwtSecret) throw new Error("ADMIN_JWT_SECRET is not configured.");
    return jwt.sign({ sub: admin.id, email: admin.email, name: admin.name, role: "admin", authVersion: Number(admin.authVersion || 0), mfaSetupOnly: admin.mfaSetupOnly === true }, adminJwtSecret, {
      algorithm: "HS256", issuer: TOKEN_ISSUER, audience: ADMIN_AUDIENCE, expiresIn: admin.mfaSetupOnly ? "10m" : "4h"
    });
  }

  async function adminAuth(req, res, next) {
    let databaseVerificationStarted = false;
    try {
      const token = bearerToken(req);
      if (!token || !adminJwtSecret) return res.status(401).json({ error: "Administrator sign-in required.", code: "ADMIN_AUTH_REQUIRED" });
      const payload = verifyAccessToken(token, adminJwtSecret, ADMIN_AUDIENCE);
      if (payload?.role !== "admin" || !payload?.sub || !payload?.email) {
        return res.status(401).json({ error: "Invalid administrator session.", code: "INVALID_ADMIN_SESSION" });
      }
      databaseVerificationStarted = true;
      const database = await db();
      const credential = await database.collection("admin_credentials").findOne(
        { id: payload.sub, email: String(payload.email).trim().toLowerCase() },
        { projection: { id: 1, email: 1, name: 1, passwordChangedAt: 1, authVersion: 1, role: 1, permissions: 1, isActive: 1, disabled: 1, suspendedAt: 1, deletedAt: 1, status: 1 } }
      );
      if (accountIsUnavailable(credential)) return res.status(401).json({ error: "Administrator account is unavailable.", code: "ADMIN_ACCOUNT_UNAVAILABLE" });
      const changedAt = credential.passwordChangedAt ? Math.floor(new Date(credential.passwordChangedAt).getTime() / 1000) : 0;
      if (Number(payload.authVersion || 0) !== Number(credential.authVersion || 0) || (changedAt && Number(payload.iat || 0) < changedAt)) {
        return res.status(401).json({ error: "Your administrator session has been revoked. Sign in again.", code: "ADMIN_SESSION_REVOKED" });
      }
      const role = String(credential.role || "owner").toLowerCase();
      req.admin = { ...payload, id: credential.id, email: credential.email, name: credential.name || payload.name || "QuickCart Admin", role, mfaSetupOnly: payload.mfaSetupOnly === true, permissions: permissionsForAdminRole(role, credential.permissions) };
      return next();
    } catch {
      if (databaseVerificationStarted) {
        return res.status(503).json({ error: "Unable to verify the current administrator account. Please retry.", code: "AUTH_SERVICE_UNAVAILABLE" });
      }
      return res.status(401).json({ error: "Administrator session expired. Sign in again.", code: "INVALID_ADMIN_SESSION" });
    }
  }

  function customerTokenFor(customer) {
    if (!jwtSecret) throw new Error("JWT_SECRET is not configured.");
    return jwt.sign({
      sub: customer.id, email: customer.email, name: customer.name, role: "customer",
      authVersion: Number(customer.authVersion || 0)
    }, jwtSecret, {
      algorithm: "HS256", issuer: TOKEN_ISSUER, audience: CUSTOMER_AUDIENCE, expiresIn: "14d"
    });
  }

  async function customerAuth(req, res, next) {
    let databaseVerificationStarted = false;
    try {
      const token = bearerToken(req);
      if (!token || !jwtSecret) return res.status(401).json({ error: "Customer authentication required.", code: "CUSTOMER_AUTH_REQUIRED" });
      const payload = verifyAccessToken(token, jwtSecret, CUSTOMER_AUDIENCE);
      if (payload?.role !== "customer" || !payload?.sub) {
        return res.status(401).json({ error: "Invalid customer session.", code: "INVALID_CUSTOMER_SESSION" });
      }
      databaseVerificationStarted = true;
      const database = await db();
      const customer = await database.collection("customer_users").findOne(
        { id: payload.sub },
        { projection: { id: 1, email: 1, name: 1, emailVerified: 1, authVersion: 1, isActive: 1, disabled: 1, suspendedAt: 1, deletedAt: 1, status: 1 } }
      );
      if (accountIsUnavailable(customer) || customer.emailVerified !== true) {
        return res.status(401).json({ error: "This customer account is unavailable.", code: "CUSTOMER_ACCOUNT_UNAVAILABLE" });
      }
      if (Number(payload.authVersion || 0) !== Number(customer.authVersion || 0)) {
        return res.status(401).json({ error: "Your session has been revoked. Sign in again.", code: "CUSTOMER_SESSION_REVOKED" });
      }
      req.customer = { ...payload, sub: customer.id, email: customer.email, name: customer.name, role: "customer" };
      return next();
    } catch {
      if (databaseVerificationStarted) {
        return res.status(503).json({ error: "Unable to verify the current customer account. Please retry.", code: "AUTH_SERVICE_UNAVAILABLE" });
      }
      return res.status(401).json({ error: "Invalid or expired session.", code: "INVALID_CUSTOMER_SESSION" });
    }
  }

  return { tokenFor, auth, hashToken, customerTokenFor, customerAuth, adminTokenFor, adminAuth };
}
