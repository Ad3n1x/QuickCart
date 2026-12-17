import { createHmac } from "node:crypto";

function credentialFingerprint(value, secret) {
  // API credentials are random high-entropy tokens, not human passwords.
  // HMAC creates a stable, secret-keyed pseudonym without storing the credential.
  return createHmac("sha256", Buffer.from(secret, "utf8"))
    .update("quickcart-rate-limit:v1:", "utf8")
    .update(String(value), "utf8")
    .digest("hex");
}

const POLICIES = [
  // Signup is included deliberately: mass account creation is the cheapest way to
  // exhaust storage, email quota and marketplace noise, and it is the obvious target
  // for automated abuse. It shares the strict authentication quota.
  { name: "auth", appliesTo: path => path.split("/").some(segment => ["login", "register", "signup", "verify", "resend", "otp"].includes(segment.toLowerCase())), limit: 10, accountLimit: 30, windowMs: 600000 },
  { name: "recovery", appliesTo: path => ["forgot", "password-reset", "reset-password", "account-password-recovery"].some(segment => path.toLowerCase().includes(segment)), limit: 5, accountLimit: 10, windowMs: 900000 },
  { name: "checkout", appliesTo: path => path === "/api/orders", limit: 15, windowMs: 600000 },
  { name: "payment-init", appliesTo: path => path === "/api/payments/alatpay", limit: 8, windowMs: 600000 },
  // Signed provider callbacks can still be replayed; cap verification work before provider lookups.
  { name: "payment-webhook", appliesTo: path => path === "/api/payments/alatpay/callback", limit: 300, windowMs: 60000 },
  { name: "customer-order-actions", appliesTo: path => {
    const segments = path.split("/");
    return segments.length === 5 && segments[1] === "api" && segments[2] === "orders" &&
      Boolean(segments[3]) && ["customer-update", "customer-confirm", "customer-status", "customer-whatsapp-sent"].includes(segments[4].toLowerCase());
  }, limit: 20, windowMs: 600000 },
  { name: "admin-passkey-recovery", appliesTo: path => path === "/api/admin/auth/passkeys/recover", limit: 5, windowMs: 900000 },
  { name: "admin-passkeys", appliesTo: path => path.startsWith("/api/admin/auth/passkeys/"), limit: 8, windowMs: 600000 },
  { name: "admin-invitations", appliesTo: path => path === "/api/admin/auth/accept-invitation", limit: 5, windowMs: 900000 },
  { name: "admin-staff", appliesTo: path => path.startsWith("/api/admin/staff"), limit: 20, windowMs: 60000 },
  { name: "admin-api", appliesTo: path => path.startsWith("/api/admin/"), limit: 120, credentialLimit: 240, windowMs: 60000 },
  { name: "mcp", appliesTo: path => ["/mcp", "/buyer-mcp", "/developer-mcp"].includes(path), limit: 60, credentialLimit: 120, windowMs: 60000 },
  // Catch-all for authenticated seller writes — products, stores, discounts,
  // inventory, business-OS actions. It is deliberately last, so every specific
  // policy above wins, and deliberately limited to writes: a seller dashboard
  // polls reads constantly, and throttling those would punish normal use while
  // doing nothing about the cost of abuse. Writes change state, fan out email and
  // touch stock, which is where a runaway client or a stolen token actually hurts.
  { name: "seller-writes", appliesTo: (path, req) => path.startsWith("/api/") && !path.startsWith("/api/admin/") && ["POST", "PUT", "PATCH", "DELETE"].includes(String(req?.method || "").toUpperCase()), limit: 120, credentialLimit: 240, windowMs: 60000 }
];

function requestAccountIdentifier(body = {}) {
  const candidates = [body.email, body.identifier, body.phone, body.username];
  const value = candidates.find(candidate => typeof candidate === "string" && candidate.trim().length >= 5);
  return value ? value.trim().toLowerCase().slice(0, 254) : "";
}

function requestCredential(req) {
  const rawAuthorization = req.headers?.authorization;
  const authorization = typeof rawAuthorization === "string" && rawAuthorization.length <= 4096
    ? rawAuthorization
    : "";
  const hasBearerPrefix = authorization.length >= 7 && authorization.slice(0, 7).toLowerCase() === "bearer ";
  const bearer = hasBearerPrefix ? authorization.slice(7).trim() : "";
  const rawApiKey = req.headers?.["x-api-key"];
  const credential = bearer || rawApiKey;
  return typeof credential === "string" && credential.length >= 16 && credential.length <= 4096
    ? credential
    : "";
}
function readCount(result) {
  return Number(result?.value?.count ?? result?.count ?? 0);
}

async function incrementCounter(counters, key, window, expireAt, policy, timestamp) {
  const filter = { key, window };
  try {
    return await counters.findOneAndUpdate(
      filter,
      {
        $inc: { count: 1 },
        $setOnInsert: { expireAt, policy, createdAt: new Date(timestamp) }
      },
      { upsert: true, returnDocument: "after", projection: { count: 1 } }
    );
  } catch (error) {
    // Two instances can attempt the first upsert for the same unique bucket.
    // A duplicate-key race is normal; retry against the bucket that won.
    if (error?.code !== 11000) throw error;
    const result = await counters.findOneAndUpdate(
      filter,
      { $inc: { count: 1 } },
      { upsert: false, returnDocument: "after", projection: { count: 1 } }
    );
    if (!result) throw error;
    return result;
  }
}

export function createDistributedRateLimiter({ db, hashSecret, now = () => Date.now() }) {
  if (typeof db !== "function") throw new Error("Database access is required for distributed rate limiting.");

  return async function distributedRateLimiter(req, res, next) {
    const policy = POLICIES.find(item => item.appliesTo(req.path, req));
    if (!policy) return next();
    if (typeof hashSecret !== "string" || hashSecret.length < 32) {
      return res.status(503).json({
        error: "Security controls are temporarily unavailable. Please retry.",
        code: "RATE_LIMIT_UNAVAILABLE"
      });
    }

    try {
      const timestamp = now();
      const database = await db();
      const counters = database.collection("security_rate_limits");
      const clientIp = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 160);
      const checks = [
        { identity: "ip", value: clientIp, limit: policy.limit }
      ];

      if (policy.accountLimit) {
        const accountIdentifier = requestAccountIdentifier(req.body);
        if (accountIdentifier) checks.push({ identity: "account", value: accountIdentifier, limit: policy.accountLimit });
      }

      if (policy.credentialLimit) {
        const credential = requestCredential(req);
        if (credential) checks.push({ identity: "credential", value: credential, limit: policy.credentialLimit });
      }

      let ipCount = 0;
      for (const check of checks) {
        const window = Math.floor(timestamp / policy.windowMs);
        const expireAt = new Date((window + 3) * policy.windowMs);
        const key = credentialFingerprint(policy.name + ":" + check.identity + ":" + check.value, hashSecret);
        const result = await incrementCounter(counters, key, window, expireAt, policy.name, timestamp);
        const count = readCount(result);

        if (check.identity === "ip") ipCount = count;
        if (count > check.limit) {
          const retryAfter = Math.max(1, Math.ceil(((window + 1) * policy.windowMs - timestamp) / 1000));
          res.setHeader("Retry-After", String(retryAfter));
          res.setHeader("RateLimit-Limit", String(check.limit));
          res.setHeader("RateLimit-Remaining", "0");
          return res.status(429).json({
            error: "Too many requests. Please try again shortly.",
            code: "RATE_LIMITED",
            retryAfter
          });
        }
      }

      res.setHeader("RateLimit-Limit", String(policy.limit));
      res.setHeader("RateLimit-Remaining", String(Math.max(0, policy.limit - ipCount)));
      return next();
    } catch (error) {
      console.error("Distributed rate limiter unavailable:", error?.message || error);
      return res.status(503).json({
        error: "Security controls are temporarily unavailable. Please retry.",
        code: "RATE_LIMIT_UNAVAILABLE"
      });
    }
  };
}
