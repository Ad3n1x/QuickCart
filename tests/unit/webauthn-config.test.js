import test from "node:test";
import assert from "node:assert/strict";
import { describeWebAuthnConfig } from "../../server/src/services/webauthn-config.js";

/**
 * The relying party is the one piece of WebAuthn configuration that cannot be
 * proven by a unit test in the browser: it either matches the deployed domain or
 * every administrator enrolment fails there. These tests pin the comparison
 * rules, and the production healthcheck reports the verdict so the uptime probe
 * asserts the real domain on a schedule.
 */

const storefront = "https://quick-cart-ad3n1x.vercel.app";

test("a relying party that matches the storefront is reported as ready", () => {
  const report = describeWebAuthnConfig({ origin: storefront, rpId: "quick-cart-ad3n1x.vercel.app", storefrontUrl: storefront });
  assert.equal(report.ok, true);
  assert.equal(report.configured, true);
  assert.equal(report.secure, true);
  assert.deepEqual(report.problems, []);
  assert.equal(report.rpId, "quick-cart-ad3n1x.vercel.app");
  assert.equal(report.originHost, "quick-cart-ad3n1x.vercel.app");
});

test("a relying party left on localhost is reported as a production mismatch", () => {
  const report = describeWebAuthnConfig({ origin: "http://localhost:5173", rpId: "localhost", storefrontUrl: storefront });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some(problem => problem.includes("does not match the storefront host")));
});

test("an origin on a different host from the relying party is reported", () => {
  const report = describeWebAuthnConfig({ origin: "https://admin.example.com", rpId: "quick-cart-ad3n1x.vercel.app", storefrontUrl: storefront });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some(problem => problem.includes("does not match the origin host")));
});

test("a non-secure non-local origin is rejected", () => {
  const report = describeWebAuthnConfig({ origin: "http://quick-cart-ad3n1x.vercel.app", rpId: "quick-cart-ad3n1x.vercel.app", storefrontUrl: storefront });
  assert.equal(report.ok, false);
  assert.equal(report.secure, false);
  assert.ok(report.problems.some(problem => problem.includes("not HTTPS")));
});

test("an origin carrying a path is reported, because WebAuthn compares origins", () => {
  const report = describeWebAuthnConfig({ origin: storefront + "/admin", rpId: "quick-cart-ad3n1x.vercel.app", storefrontUrl: storefront });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some(problem => problem.includes("must not contain a path")));
});

test("a trailing slash is normalised rather than treated as a mismatch", () => {
  const report = describeWebAuthnConfig({ origin: storefront + "/", rpId: "quick-cart-ad3n1x.vercel.app", storefrontUrl: storefront + "/" });
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  assert.equal(report.origin, storefront);
});

test("a relying party is compared case-insensitively and whitespace-trimmed", () => {
  const report = describeWebAuthnConfig({ origin: storefront, rpId: "  QUICK-CART-AD3N1X.VERCEL.APP ", storefrontUrl: storefront });
  assert.equal(report.ok, true);
  assert.equal(report.rpId, "quick-cart-ad3n1x.vercel.app");
});

test("a missing origin or relying party is unconfigured, not silently fine", () => {
  const report = describeWebAuthnConfig({ origin: "", rpId: "", storefrontUrl: storefront });
  assert.equal(report.configured, false);
  assert.equal(report.ok, false);
  assert.ok(report.problems.length >= 2);
});

test("a garbage storefront URL is reported instead of throwing", () => {
  const report = describeWebAuthnConfig({ origin: storefront, rpId: "quick-cart-ad3n1x.vercel.app", storefrontUrl: "not a url" });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some(problem => problem.includes("storefront URL is not a valid URL")));
});

test("the report carries no secrets, so it is safe to serve from a public healthcheck", () => {
  const report = describeWebAuthnConfig({ origin: storefront, rpId: "quick-cart-ad3n1x.vercel.app", storefrontUrl: storefront });
  assert.deepEqual(Object.keys(report).sort(),
    ["configured", "ok", "origin", "originHost", "problems", "rpId", "secure", "storefrontHost"]);
});
