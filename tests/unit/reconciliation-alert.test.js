import test from "node:test";
import assert from "node:assert/strict";
import { alertForReport, isAtLeast } from "../../server/src/services/reconciliation-alert.js";

/**
 * The report only helps if somebody is told. These tests pin the line between
 * "interrupt a human now" and "read this later", because an alert that fires on
 * every abandoned transfer is an alert nobody reads, and one that stays silent on
 * unaccounted money is worse than nothing.
 */

const report = (findings, extra = {}) => ({
  findings,
  windowDays: 30,
  truncated: false,
  ...extra
});

const finding = (type, severity, amount = 0) => ({ type, severity, orderId: "order-" + Math.random().toString(36).slice(2, 7), amount });

test("a paid order with no receipt is a critical alert and names the money at stake", () => {
  const alert = alertForReport(report([finding("paid_without_receipt", "critical", 12500), finding("paid_without_receipt", "critical", 7500)]));
  assert.equal(alert.level, "critical");
  assert.equal(alert.shouldAlert, true);
  assert.match(alert.summary, /2 paid order\(s\) over the last 30 days/);
  assert.match(alert.summary, /NGN 20,000\.00/);
});

test("a receipt that disagrees with the order warns without claiming a loss", () => {
  const alert = alertForReport(report([finding("receipt_without_paid_order", "high")]));
  assert.equal(alert.level, "warn");
  assert.equal(alert.shouldAlert, true);
  assert.match(alert.summary, /No confirmed loss yet/);
});

test("a truncated scan warns even when it found nothing, because part of the period is unchecked", () => {
  const alert = alertForReport(report([], { truncated: true }));
  assert.equal(alert.level, "warn");
  assert.equal(alert.shouldAlert, true);
  assert.match(alert.summary, /part of the period is unchecked/);
});

test("medium and low findings alone never interrupt anyone", () => {
  const alert = alertForReport(report([finding("paid_without_transaction_id", "medium"), finding("stale_awaiting_transfer", "low")]));
  assert.equal(alert.level, "none");
  assert.equal(alert.shouldAlert, false);
  assert.match(alert.summary, /no money is unaccounted for/);
});

test("a clean report is quiet and says what it checked", () => {
  const alert = alertForReport(report([]));
  assert.equal(alert.level, "none");
  assert.equal(alert.shouldAlert, false);
  assert.match(alert.summary, /backed by a matching provider-verified receipt/);
});

test("critical outranks high, so one unaccounted payment is not buried in a warning", () => {
  const alert = alertForReport(report([finding("receipt_without_paid_order", "high"), finding("paid_without_receipt", "critical", 100)]));
  assert.equal(alert.level, "critical");
  assert.equal(alert.counts.critical, 1);
  assert.equal(alert.counts.high, 1);
});

test("a malformed report cannot produce an alert level it never computed", () => {
  const alert = alertForReport({});
  assert.equal(alert.level, "none");
  assert.equal(alert.shouldAlert, false);
  assert.deepEqual(alert.counts, {});
});

test("thresholds compare in severity order, not alphabetically", () => {
  assert.equal(isAtLeast("critical", "warn"), true);
  assert.equal(isAtLeast("warn", "warn"), true);
  assert.equal(isAtLeast("none", "warn"), false);
});
