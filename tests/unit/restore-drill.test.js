import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRestore, formatDuration, renderRestoreReport } from "../../server/src/services/restore-drill.js";

/**
 * A backup that has never been restored is a hypothesis. These tests pin the
 * judgement the drill applies to what actually arrived, so a half-empty restore
 * cannot be reported as a success — which is the failure that hurts, because a
 * green drill is the evidence the recovery plan works.
 */

const REQUIRED = ["orders", "payment_events", "stores", "customer_users"];

const complete = () => ({
  databases: ["admin", "config", "local", "quickcart"],
  preExisting: [],
  counts: {
    quickcart: { orders: 120, payment_events: 98, stores: 7, customer_users: 54, security_rate_limits: 3 }
  },
  requiredCollections: REQUIRED,
  durationSeconds: 754
});

test("a complete restore passes and reports what it recovered", () => {
  const result = evaluateRestore(complete());
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  assert.deepEqual(result.restored, ["quickcart"]);
  assert.equal(result.totalDocuments, 282);
  assert.equal(result.durationSeconds, 754);
  assert.equal(result.recoveryFloor, "12m 34s");
  assert.deepEqual(result.problems, []);
});

test("an empty required collection fails the drill and names it", () => {
  const input = complete();
  input.counts.quickcart.payment_events = 0;
  const result = evaluateRestore(input);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(problem => problem.includes("payment_events")), JSON.stringify(result.problems));
});

test("a required collection that never arrived fails the drill", () => {
  const input = complete();
  delete input.counts.quickcart.customer_users;
  const result = evaluateRestore(input);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(problem => problem.includes("customer_users")));
});

test("a restore that creates no new database fails instead of passing vacuously", () => {
  const result = evaluateRestore({ ...complete(), databases: ["admin", "config", "local"] });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(problem => problem.includes("created no new database")));
});

test("databases that existed before the restore are not counted as recovered", () => {
  const input = complete();
  input.preExisting = ["quickcart"];
  const result = evaluateRestore(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.restored, []);
  assert.equal(result.totalDocuments, 0);
});

test("a new database holding no documents fails", () => {
  const result = evaluateRestore({
    databases: ["quickcart"],
    preExisting: [],
    counts: { quickcart: {} },
    requiredCollections: [],
    durationSeconds: 3
  });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(problem => problem.includes("no documents")));
});

test("collections are reported in a stable order so two drills can be compared", () => {
  const input = complete();
  input.counts.quickcart = { stores: 7, orders: 120, customer_users: 54, payment_events: 98 };
  const first = evaluateRestore(input).collections.map(entry => entry.collection);
  const second = evaluateRestore(input).collections.map(entry => entry.collection);
  assert.deepEqual(first, second);
  assert.deepEqual(first, [...first].sort());
});

test("a restore with no required collections still has to bring documents", () => {
  const ok = evaluateRestore({
    databases: ["quickcart"], preExisting: [], counts: { quickcart: { anything: 4 } }, requiredCollections: [], durationSeconds: 9
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.totalDocuments, 4);
});

test("durations render in a form an operator can compare", () => {
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(45), "45s");
  assert.equal(formatDuration(60), "1m 00s");
  assert.equal(formatDuration(600), "10m 00s");
  assert.equal(formatDuration(-5), "0s");
});

test("the report leads with the verdict and never prints a credential", () => {
  const result = evaluateRestore(complete());
  const report = renderRestoreReport(result, { archive: "quickcart-20261217T021700Z.gz", finishedAt: "2026-12-17T09:00:00.000Z" });
  assert.match(report, /^### Restore drill passed/);
  assert.match(report, /quickcart-20261217T021700Z\.gz/);
  assert.match(report, /\| quickcart \| orders \| 120 \|/);
  assert.match(report, /12m 34s/);
  assert.doesNotMatch(report, /mongodb\+srv|password|@/i);
});

test("a failed drill renders its problems, not a table pretending success", () => {
  const input = complete();
  input.counts.quickcart.orders = 0;
  const report = renderRestoreReport(evaluateRestore(input));
  assert.match(report, /^### Restore drill FAILED/);
  assert.match(report, /\*\*Problems\*\*/);
  assert.match(report, /orders/);
});
