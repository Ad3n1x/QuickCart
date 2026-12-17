#!/usr/bin/env node
/**
 * Scheduled payment reconciliation alert.
 *
 * Reads orders that claim a provider settlement and the provider-verified receipts
 * we hold, runs the same engine the owner-facing report uses, and decides whether
 * the result is worth an issue. Read-only: it performs no provider call and writes
 * nothing to the database, so it is safe to run on a schedule.
 *
 *   MONGODB_URI=... node scripts/reconciliation-alert.mjs [--window-days 90]
 *
 * Exits 1 when the report is at or above the alert threshold, so the workflow fails
 * loudly instead of printing a summary nobody reads.
 */
import { writeFileSync } from "node:fs";
import process from "node:process";
import { MongoClient } from "mongodb";
import { reconcilePayments } from "../server/src/services/reconciliation.js";
import { alertForReport } from "../server/src/services/reconciliation-alert.js";

const argIndex = process.argv.indexOf("--window-days");
const windowDays = (() => {
  const raw = argIndex >= 0 ? Number(process.argv[argIndex + 1]) : Number(process.env.RECONCILIATION_WINDOW_DAYS || 30);
  return Number.isInteger(raw) && raw >= 1 && raw <= 365 ? raw : 30;
})();

const uri = process.env.MONGODB_URI || "";
if (!uri) {
  console.error("::error::MONGODB_URI is not configured, so reconciliation cannot run.");
  process.exit(1);
}

const MAX_ROWS = 5000;
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 20000 });

try {
  await client.connect();
  const database = client.db("quickcart");
  const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();
  const [orders, events] = await Promise.all([
    database.collection("orders")
      .find({ paymentProvider: "alatpay", createdAt: { $gte: cutoff } })
      .project({ _id: 0, id: 1, storeId: 1, total: 1, paymentStatus: 1, paymentProvider: 1, paymentTransactionId: 1, paymentInitializedAt: 1, createdAt: 1 })
      .limit(MAX_ROWS).toArray(),
    database.collection("payment_events")
      .find({ receivedAt: { $gte: cutoff } })
      .project({ _id: 0, orderId: 1, transactionId: 1, verifiedStatus: 1, verifiedAmount: 1, verifiedCurrency: 1, receivedAt: 1 })
      .limit(MAX_ROWS).toArray()
  ]);

  const report = {
    ...reconcilePayments({ orders, events, now: Date.now() }),
    windowDays,
    truncated: orders.length >= MAX_ROWS || events.length >= MAX_ROWS
  };
  const alert = alertForReport(report);

  const lines = [
    "### Payment reconciliation: " + alert.level,
    "",
    "**" + alert.title + "**",
    "",
    alert.summary,
    "",
    "- Paid orders scanned: " + report.scanned.orders,
    "- Verified receipts scanned: " + report.scanned.receipts,
    "- Findings: " + report.totalFindings + " (critical " + (alert.counts.critical || 0) + ", high " + (alert.counts.high || 0) + ", medium " + (alert.counts.medium || 0) + ", low " + (alert.counts.low || 0) + ")",
    ""
  ];
  const top = report.findings.filter(finding => finding.severity === "critical" || finding.severity === "high").slice(0, 10);
  if (top.length) {
    lines.push("| Severity | Finding | Order | Amount |");
    lines.push("| --- | --- | --- | --- |");
    for (const finding of top) {
      lines.push("| " + finding.severity + " | " + finding.type + " | " + finding.orderId + " | " + (finding.amount ?? "") + " |");
    }
    lines.push("");
  }
  lines.push("Run the owner report for the full list: `GET /api/admin/reconciliation/payments?windowDays=" + windowDays + "`.");

  const summary = lines.join("\n") + "\n";
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, summary, { flag: "a" });

  if (alert.shouldAlert && alert.level !== "none") {
    console.error("::error::" + alert.title + " — " + alert.summary);
    if (process.env.ALERT_FILE) writeFileSync(process.env.ALERT_FILE, JSON.stringify({ ...alert, report }, null, 2));
    process.exit(1);
  }
  console.log("No alert: " + alert.title + ".");
} catch (error) {
  console.error("::error::Reconciliation could not run: " + (error?.message || error));
  process.exit(1);
} finally {
  await client.close().catch(() => {});
}
