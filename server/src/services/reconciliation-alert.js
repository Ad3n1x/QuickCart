/**
 * Reconciliation alerting.
 *
 * The reconciliation report answers "do our records match the money that moved?".
 * On its own it answers only when somebody remembers to look, which is the same
 * as not answering: the drift it detects is exactly the kind that stays quiet
 * until a customer disputes an order months later.
 *
 * This module decides whether a report is worth waking someone for, so a
 * scheduled job can alert instead of a human remembering to click. The rule is
 * deliberately blunt: a paid order with no verified receipt means real money is
 * unaccounted for, and that has to interrupt somebody. Everything else waits for
 * the daily digest.
 */

const ALERT_ORDER = ["none", "warn", "critical"];

/**
 * @param {object} report  output of reconcilePayments, plus windowDays/truncated
 * @returns {{level: "none"|"warn"|"critical", title: string, summary: string,
 *            shouldAlert: boolean, counts: Record<string, number>}}
 */
export function alertForReport(report = {}) {
  const findings = Array.isArray(report.findings) ? report.findings : [];
  const counts = findings.reduce((tally, finding) => {
    tally[finding.severity] = (tally[finding.severity] || 0) + 1;
    return tally;
  }, {});
  const critical = counts.critical || 0;
  const high = counts.high || 0;
  const medium = counts.medium || 0;
  const low = counts.low || 0;

  const moneyUnaccounted = findings
    .filter(finding => finding.type === "paid_without_receipt")
    .reduce((sum, finding) => sum + Number(finding.amount || 0), 0);

  const window = Number(report.windowDays || 0);
  const scope = window ? " over the last " + window + " days" : "";

  if (critical) {
    return {
      level: "critical",
      shouldAlert: true,
      title: "Money is missing a receipt",
      summary:
        critical + " paid order(s)" + scope + " have no provider-verified receipt behind them, covering " +
        funds(moneyUnaccounted) + ". Either the provider took money we do not believe we took, or we marked an order paid without verification.",
      counts
    };
  }

  if (high) {
    return {
      level: "warn",
      shouldAlert: true,
      title: "Payment records disagree",
      summary:
        high + " payment record(s)" + scope + " show a provider settlement and an order state that disagree, or a receipt whose order is missing. No confirmed loss yet; reconcile with the provider dashboard.",
      counts
    };
  }

  if (report.truncated) {
    return {
      level: "warn",
      shouldAlert: true,
      title: "Reconciliation window was truncated",
      summary:
        "The scan stopped at the row limit" + scope + ", so part of the period is unchecked. Narrow the window or raise the cap before trusting a clean result.",
      counts
    };
  }

  if (medium || low) {
    return {
      level: "none",
      shouldAlert: false,
      title: "Reconciliation clean, with operator signals",
      summary: (medium ? medium + " medium finding(s). " : "") + (low ? low + " abandoned transfer(s). " : "") +
        "Neither unbalances the records: no money is unaccounted for. Read them in the next working session.",
      counts
    };
  }

  return {
    level: "none",
    shouldAlert: false,
    title: "Payment records agree",
    summary: "Every paid order" + scope + " is backed by a matching provider-verified receipt.",
    counts
  };
}

function funds(value) {
  const amount = Math.round(Number(value || 0) * 100) / 100;
  return "NGN " + amount.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function isAtLeast(level, threshold) {
  return ALERT_ORDER.indexOf(level) >= ALERT_ORDER.indexOf(threshold);
}
