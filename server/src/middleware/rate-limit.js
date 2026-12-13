import { createHash } from "node:crypto";

const hash = value => createHash("sha256").update(String(value)).digest("hex");

const POLICIES = [
  { name: "auth", match: path => /\/(?:login|register|verify|resend|otp)(?:\/|$)/i.test(path), limit: 10, accountLimit: 30, windowMs: 600000 },
  { name: "recovery", match: path => /(?:forgot|password-reset|reset-password|account-password-recovery)/i.test(path), limit: 5, accountLimit: 10, windowMs: 900000 },
  { name: "checkout", match: path => path === "/api/orders", limit: 15, windowMs: 600000 },
  { name: "payment-init", match: path => path === "/api/payments/alatpay", limit: 8, windowMs: 600000 },
  { name: "customer-order-actions", match: path => /^\/api\/orders\/[^/]+\/customer-(?:update|confirm|status|whatsapp-sent)$/i.test(path), limit: 20, windowMs: 600000 },
  { name: "mcp", match: path => ["/mcp", "/buyer-mcp", "/developer-mcp"].includes(path), limit: 60, credentialLimit: 120, windowMs: 60000 }
];

function requestAccountIdentifier(body = {}) {
  const candidates = [body.email, body.identifier, body.phone, body.username];
  const value = candidates.find(candidate => typeof candidate === "string" && candidate.trim().length >= 5);
  return value ? value.trim().toLowerCase().slice(0, 254) : "";
}

function requestCredential(req) {
  const authorization = String(req.headers?.authorization || "");
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  const credential = bearer || req.headers?.["x-api-key"];
  return typeof credential === "string" && credential.length >= 16 ? credential : "";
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

export function createDistributedRateLimiter({ db, now = () => Date.now() }) {
  if (typeof db !== "function") throw new Error("Database access is required for distributed rate limiting.");

  return async function distributedRateLimiter(req, res, next) {
    const policy = POLICIES.find(item => item.match(req.path));
    if (!policy) return next();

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
        const key = hash(policy.name + ":" + check.identity + ":" + check.value);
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
