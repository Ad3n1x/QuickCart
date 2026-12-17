import test from "node:test";
import assert from "node:assert/strict";
import { isValidEmail, normalizeEmail } from "../../server/src/utils/email.js";

test("isValidEmail accepts ordinary and minimal addresses", () => {
  for (const email of ["customer@example.com", "a@b.c", "first.last+tag@sub.example.co.uk", "  padded@example.com  ".trim()]) {
    assert.equal(isValidEmail(email), true, email);
  }
});

test("isValidEmail rejects structurally invalid addresses", () => {
  for (const email of ["", "a", "a@b", "@example.com", "a@@b.co", "a@.com", "a@b.", "no-at-sign.example.com", "two words@example.com"]) {
    assert.equal(isValidEmail(email), false, email);
  }
});

test("isValidEmail rejects non-string input without throwing", () => {
  for (const value of [null, undefined, 0, {}, []]) {
    assert.equal(isValidEmail(value), false, String(value));
  }
});

test("isValidEmail stays linear on the dot-heavy input that makes a backtracking pattern quadratic", () => {
  // This is the shape CodeQL reports for /^[^\s@]+@[^\s@]+\.[^\s@]+$/: a domain made of
  // many dot-separated segments forces the overlapping classes to backtrack quadratically.
  const withinLimit = "!@!" + "!.".repeat(120) + "x";
  const overLimit = "!@!." + "!.".repeat(100000);
  const started = process.hrtime.bigint();
  assert.equal(isValidEmail(withinLimit), true, "a max-length dot-heavy address must still validate");
  assert.equal(isValidEmail(overLimit), false, "an oversized address must be rejected by the length ceiling");
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(elapsedMs < 250, "validation must remain linear, took " + elapsedMs.toFixed(1) + "ms");
});

test("isValidEmail enforces the RFC length ceilings", () => {
  assert.equal(isValidEmail("a".repeat(65) + "@example.com"), false);
  assert.equal(isValidEmail("a@" + "b".repeat(254) + ".com"), false);
  assert.equal(isValidEmail("a".repeat(64) + "@example.com"), true);
});

test("normalizeEmail canonicalizes before validation", () => {
  assert.equal(isValidEmail(normalizeEmail("  Customer@Example.COM ")), true);
  assert.equal(isValidEmail(normalizeEmail("customer@exa\u200Bmple.com")), true);
});
