import test from "node:test";
import assert from "node:assert/strict";
import { createOriginPolicy } from "../../server/src/middleware/origin.js";

/**
 * The CORS allowlist is the only thing deciding which browser origins may read an
 * authenticated response. A lookalike host that merely contains the right text must
 * not pass, and a stale domain left in the list is an origin nobody remembers
 * granting. These tests pin both directions.
 */

const policy = createOriginPolicy({ frontendUrl: "https://quick-cart-ad3n1x.vercel.app" });

test("the production storefront and its aliases are allowed", () => {
  for (const origin of [
    "https://quick-cart-ad3n1x.vercel.app",
    "https://quick-cart-three-chi.vercel.app",
    "https://quick-cart-adeniran-victor-adebowales-projects.vercel.app",
    "https://ad3n1x.github.io"
  ]) {
    assert.equal(policy.isAllowedOrigin(origin), true, origin);
  }
});

test("local development ports are allowed and other local ports are not", () => {
  assert.equal(policy.isAllowedOrigin("http://localhost:5173"), true);
  assert.equal(policy.isAllowedOrigin("http://localhost:4173"), true);
  assert.equal(policy.isAllowedOrigin("http://localhost:3000"), false);
});

test("a preview deployment for this repository is allowed", () => {
  assert.equal(policy.isAllowedOrigin("https://quick-cart-a1b2c3-ad3n1x.vercel.app"), true);
  assert.equal(policy.isAllowedOrigin("https://quick-cart-pr-42-adeniran-victor-adebowales-projects.vercel.app"), true);
});

test("a lookalike host is rejected, because the pattern is anchored", () => {
  for (const origin of [
    "https://quick-cart-ad3n1x.vercel.app.evil.com",
    "https://evil.com/quick-cart-ad3n1x.vercel.app",
    "https://quick-cart-ad3n1x.vercel.app@evil.com",
    "https://notquick-cart-a1b2-ad3n1x.vercel.app"
  ]) {
    assert.equal(policy.isAllowedOrigin(origin), false, origin);
  }
});

test("a preview of somebody else's project is not covered by ours", () => {
  assert.equal(policy.isAllowedOrigin("https://quick-cart-a1b2c3-someone-else.vercel.app"), false);
});

test("the scheme matters: plain HTTP on a production host is rejected", () => {
  assert.equal(policy.isAllowedOrigin("http://quick-cart-ad3n1x.vercel.app"), false);
});

test("a request with no Origin header is not a browser cross-origin request", () => {
  assert.equal(policy.isAllowedOrigin(undefined), true);
  assert.equal(policy.isAllowedOrigin(""), true);
});

test("the frontend URL is normalised, so a trailing slash does not create a dead origin", () => {
  const trailing = createOriginPolicy({ frontendUrl: "https://example.com/" });
  assert.equal(trailing.isAllowedOrigin("https://example.com"), true);
  // Exact membership, not a substring check: an origin list should never be
  // asserted with `includes`, which is how lookalike hosts slip through.
  assert.deepEqual(trailing.allowedOrigins.filter(value => value === "https://example.com"), ["https://example.com"]);
});

test("extra origins are honoured and the list is exposed for review", () => {
  const extended = createOriginPolicy({ frontendUrl: "https://a.example", extraOrigins: ["https://b.example"] });
  assert.equal(extended.isAllowedOrigin("https://b.example"), true);
  assert.deepEqual(extended.allowedOrigins.filter(value => value === "https://a.example"), ["https://a.example"]);
});
