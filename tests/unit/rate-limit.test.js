import test from "node:test";
import assert from "node:assert/strict";
import { createDistributedRateLimiter } from "../../server/src/middleware/rate-limit.js";

function createHarness() {
  const buckets = new Map();
  const db = async () => ({
    collection() {
      return {
        async findOneAndUpdate(filter, update) {
          const key = filter.key + ":" + filter.window;
          const count = (buckets.get(key) || 0) + update.$inc.count;
          buckets.set(key, count);
          return { count };
        }
      };
    }
  });
  return { buckets, limiter: createDistributedRateLimiter({ db, hashSecret: "unit-test-rate-limit-secret-000000000000000000000000", now: () => 1800000000000 }) };
}

async function run(limiter, ip, path, body = {}, authorization = "", method = "GET") {
  const headers = {};
  const response = {
    statusCode: 200,
    body: null,
    setHeader(name, value) { headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  let nextCalled = false;
  await limiter({ ip, path, body, method, headers: { authorization }, socket: {} }, response, () => { nextCalled = true; });
  return { response, headers, nextCalled };
}

test("distributed limiter blocks checkout requests after the shared IP quota", async () => {
  const { limiter } = createHarness();
  for (let i = 0; i < 15; i++) {
    assert.equal((await run(limiter, "203.0.113.10", "/api/orders")).nextCalled, true);
  }
  const blocked = await run(limiter, "203.0.113.10", "/api/orders");
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.response.statusCode, 429);
  assert.equal(blocked.response.body.code, "RATE_LIMITED");
  assert.ok(Number(blocked.headers["Retry-After"]) > 0);
});

test("distributed limiter isolates IPs and ignores routes without a policy", async () => {
  const { limiter } = createHarness();
  for (let i = 0; i < 15; i++) await run(limiter, "203.0.113.10", "/api/orders");
  assert.equal((await run(limiter, "203.0.113.11", "/api/orders")).nextCalled, true);

  const ordinary = await run(limiter, "203.0.113.10", "/api/products");
  assert.equal(ordinary.nextCalled, true);
  assert.equal(ordinary.response.statusCode, 200);
});

test("authentication quotas also apply to a normalized account identifier across IPs", async () => {
  const { limiter } = createHarness();
  for (let i = 0; i < 30; i++) {
    const ip = "login-client-" + Math.floor(i / 10);
    const result = await run(limiter, ip, "/api/login", { email: " Seller@Example.com " });
    assert.equal(result.nextCalled, true);
  }

  const blocked = await run(limiter, "login-client-four", "/api/login", { email: "seller@example.com" });
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.response.statusCode, 429);
  assert.equal(blocked.response.body.code, "RATE_LIMITED");
});

test("MCP credential quota prevents one token being spread across many IPs", async () => {
  const { limiter } = createHarness();
  const token = "Bearer qc_mcp_test_credential_with_enough_entropy";
  for (let i = 0; i < 120; i++) {
    const result = await run(limiter, "mcp-client-" + i, "/mcp", {}, token);
    assert.equal(result.nextCalled, true);
  }

  const blocked = await run(limiter, "mcp-client-new", "/mcp", {}, token);
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.response.statusCode, 429);
});

test("distributed limiter fails closed when its shared store is unavailable", async () => {
  const limiter = createDistributedRateLimiter({ db: async () => { throw new Error("database unavailable"); }, hashSecret: "unit-test-rate-limit-secret-000000000000000000000000" });
  const result = await run(limiter, "203.0.113.12", "/api/orders");
  assert.equal(result.nextCalled, false);
  assert.equal(result.response.statusCode, 503);
  assert.equal(result.response.body.code, "RATE_LIMIT_UNAVAILABLE");
});

test("distributed limiter recovers from a concurrent first-insert duplicate-key race", async () => {
  let calls = 0;
  const limiter = createDistributedRateLimiter({
    hashSecret: "unit-test-rate-limit-secret-000000000000000000000000",
    db: async () => ({
      collection() {
        return {
          async findOneAndUpdate(_filter, _update, options) {
            calls += 1;
            if (options.upsert) {
              const error = new Error("duplicate key");
              error.code = 11000;
              throw error;
            }
            return { count: 2 };
          }
        };
      }
    }),
    now: () => 1800000000000
  });

  const result = await run(limiter, "203.0.113.14", "/api/orders");
  assert.equal(result.nextCalled, true);
  assert.equal(result.response.statusCode, 200);
  assert.equal(calls, 2);
});

test("distributed limiter fails closed when no keyed-hash secret is configured", async () => {
  const { limiter } = createHarness();
  const unconfigured = createDistributedRateLimiter({
    db: async () => ({ collection: () => ({ findOneAndUpdate: async () => ({ count: 1 }) }) }),
    now: () => 1800000000000
  });
  const result = await run(unconfigured, "203.0.113.15", "/api/orders");
  assert.equal(result.nextCalled, false);
  assert.equal(result.response.statusCode, 503);
  assert.equal(result.response.body.code, "RATE_LIMIT_UNAVAILABLE");
  assert.ok(limiter);
});


test("MCP credential parser ignores oversized authorization headers", async () => {
  const { limiter, buckets } = createHarness();
  const oversizedBearer = "Bearer " + "x".repeat(5000);
  const result = await run(limiter, "203.0.113.20", "/mcp", {}, oversizedBearer);

  assert.equal(result.nextCalled, true);
  assert.equal(result.response.statusCode, 200);
  assert.equal(buckets.size, 1, "only the IP bucket should be created for an oversized credential");
});

test("administrator invitation acceptance has a strict shared IP quota",async()=>{
  const {limiter}=createHarness();
  for(let i=0;i<5;i++){
    const result=await run(limiter,"admin-invite-client","/api/admin/auth/accept-invitation");
    assert.equal(result.nextCalled,true);
  }
  const blocked=await run(limiter,"admin-invite-client","/api/admin/auth/accept-invitation");
  assert.equal(blocked.nextCalled,false);
  assert.equal(blocked.response.statusCode,429);
});

test("administrator read and management APIs have a shared general IP quota",async()=>{
  const {limiter}=createHarness();
  const token="Bearer quickcart_admin_session_with_sufficient_entropy";
  for(let i=0;i<120;i++){
    const result=await run(limiter,"admin-api-client","/api/admin/overview",{},token);
    assert.equal(result.nextCalled,true);
  }
  const blocked=await run(limiter,"admin-api-client","/api/admin/overview",{},token);
  assert.equal(blocked.nextCalled,false);
  assert.equal(blocked.response.statusCode,429);
});

test("administrator read and management APIs have a shared credential quota across IPs",async()=>{
  const {limiter}=createHarness();
  const token="Bearer quickcart_admin_session_with_sufficient_entropy";
  for(let i=0;i<240;i++){
    const result=await run(limiter,"admin-api-client-"+i,"/api/admin/overview",{},token);
    assert.equal(result.nextCalled,true);
  }
  const blocked=await run(limiter,"admin-api-new-client","/api/admin/overview",{},token);
  assert.equal(blocked.nextCalled,false);
  assert.equal(blocked.response.statusCode,429);
});

test("signed payment webhook callbacks have a shared IP quota to bound replay and provider-lookup work", async () => {
  const { limiter } = createHarness();
  for (let i = 0; i < 300; i++) {
    const result = await run(limiter, "payment-provider-client", "/api/payments/alatpay/callback");
    assert.equal(result.nextCalled, true);
  }

  const blocked = await run(limiter, "payment-provider-client", "/api/payments/alatpay/callback");
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.response.statusCode, 429);
  assert.equal(blocked.response.body.code, "RATE_LIMITED");
});

test("account signup shares the strict authentication quota", async () => {
  const { limiter } = createHarness();
  for (let i = 0; i < 10; i++) {
    const result = await run(limiter, "signup-client", "/api/auth/signup");
    assert.equal(result.nextCalled, true, "signup attempt " + i + " must be allowed");
  }
  const blockedAuth = await run(limiter, "signup-client", "/api/auth/signup");
  assert.equal(blockedAuth.nextCalled, false, "signup must be throttled after the auth quota is spent");
  assert.equal(blockedAuth.response.statusCode, 429);

  const { limiter: buyerLimiter } = createHarness();
  for (let i = 0; i < 10; i++) await run(buyerLimiter, "buyer-signup-client", "/api/customer/auth/signup");
  const blockedBuyer = await run(buyerLimiter, "buyer-signup-client", "/api/customer/auth/signup");
  assert.equal(blockedBuyer.nextCalled, false, "buyer signup must be throttled by the same policy");
  assert.equal(blockedBuyer.response.statusCode, 429);
});

test("a seller write is counted by the shared limiter, not just the in-process ceiling", async () => {
  const { limiter } = createHarness();
  for (let i = 0; i < 120; i++) {
    assert.equal((await run(limiter, "203.0.113.20", "/api/products", {}, "", "POST")).nextCalled, true);
  }
  const blocked = await run(limiter, "203.0.113.20", "/api/products", {}, "", "POST");
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.response.body.code, "RATE_LIMITED");
});

test("a seller read is not throttled by the write policy, because dashboards poll", async () => {
  const { limiter } = createHarness();
  for (let i = 0; i < 400; i++) {
    assert.equal((await run(limiter, "203.0.113.21", "/api/products", {}, "", "GET")).nextCalled, true);
  }
});

test("the tighter checkout quota still wins over the seller-write catch-all", async () => {
  const { limiter } = createHarness();
  for (let i = 0; i < 15; i++) {
    assert.equal((await run(limiter, "203.0.113.22", "/api/orders", {}, "", "POST")).nextCalled, true);
  }
  const blocked = await run(limiter, "203.0.113.22", "/api/orders", {}, "", "POST");
  assert.equal(blocked.nextCalled, false, "checkout must stay on its 15-per-10-minutes quota");
});

test("the catch-all never replaces the dedicated administrator quotas", async () => {
  const { limiter } = createHarness();
  for (let i = 0; i < 120; i++) {
    assert.equal((await run(limiter, "203.0.113.23", "/api/admin/orders/x", {}, "", "PATCH")).nextCalled, true);
  }
  const blocked = await run(limiter, "203.0.113.23", "/api/admin/orders/x", {}, "", "PATCH");
  assert.equal(blocked.nextCalled, false, "administrator routes use the admin-api quota (120/min)");
});

test("parallel requests cannot slip past a quota between reads", async () => {
  // A quota that increments atomically is the whole point of the distributed
  // limiter: if ten simultaneous requests could each read the same count, an
  // attacker would only have to be fast. Fire them together and count.
  const { limiter } = createHarness();
  const results = await Promise.all(
    Array.from({ length: 20 }, () => run(limiter, "203.0.113.30", "/api/auth/login", { email: "seller@example.com" }))
  );
  const allowed = results.filter(result => result.nextCalled).length;
  assert.equal(allowed, 10, "the auth quota of 10 per window must hold under concurrency");
  assert.equal(results.filter(result => !result.nextCalled && result.response.statusCode === 429).length, 10);
});
