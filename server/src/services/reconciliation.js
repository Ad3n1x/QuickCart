/**
 * Payment reconciliation.
 *
 * Every settled payment must leave two records behind: a verified receipt in
 * `payment_events` (written only after the provider's own transaction lookup
 * confirms the amount, currency and reference) and a `paymentStatus` of "paid"
 * on the order. When those two disagree, money has moved somewhere the
 * application does not believe it has, or the application believes it has money
 * it cannot evidence.
 *
 * This module compares the two records. It is deliberately offline: it reasons
 * about receipts we already verified rather than re-querying the provider, so it
 * is safe to run as often as you like and cannot be rate-limited into silence.
 * Re-verifying a specific transaction against the provider is a separate,
 * operator-initiated action.
 */

const SUCCESSFUL_STATUSES = new Set(["success", "successful", "completed", "paid"]);
const FAILED_STATUSES = new Set(["failed", "failure", "cancelled", "canceled", "expired"]);
const DAY_MS = 24 * 60 * 60 * 1000;
const SEVERITY_RANK = Object.freeze({ critical: 0, high: 1, medium: 2, low: 3 });

const money = value => Math.round(Number(value || 0) * 100) / 100;
const isSuccessful = event => SUCCESSFUL_STATUSES.has(String(event?.verifiedStatus || "").trim().toLowerCase());
const isFailed = event => FAILED_STATUSES.has(String(event?.verifiedStatus || "").trim().toLowerCase());
const timestamp = value => {
  if (!value) return 0;
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

export const FINDING_SEVERITIES = Object.freeze({
  paid_without_receipt: "critical",
  receipt_without_paid_order: "high",
  orphan_receipt: "high",
  amount_mismatch: "high",
  paid_without_transaction_id: "medium",
  stale_awaiting_transfer: "low"
});

export const FINDING_DESCRIPTIONS = Object.freeze({
  paid_without_receipt: "The order is marked paid but no provider-verified receipt exists for its transaction.",
  receipt_without_paid_order: "The provider confirmed successful payment but the order is not marked paid.",
  orphan_receipt: "A provider-verified receipt references an order that does not exist.",
  amount_mismatch: "The verified receipt amount does not match the order total.",
  paid_without_transaction_id: "The order is marked paid but carries no provider transaction identity, so it cannot be reconciled.",
  stale_awaiting_transfer: "The order has been awaiting transfer for longer than the stale threshold with no terminal provider outcome."
});

/**
 * @param {object} input
 * @param {Array} input.orders  Order documents (at minimum id, total, paymentStatus, paymentProvider, paymentTransactionId, createdAt, updatedAt)
 * @param {Array} input.events  payment_events documents (at minimum orderId, transactionId, verifiedStatus, verifiedAmount, receivedAt)
 * @param {number} [input.staleAfterHours] How long an awaiting transfer may sit before it is flagged
 * @param {number|Date} [input.now] Injectable clock
 */
export function reconcilePayments({ orders = [], events = [], staleAfterHours = 24, now = Date.now() } = {}) {
  const currentTime = timestamp(now instanceof Date ? now : new Date(now));
  const findings = [];
  const push = (type, details) => findings.push({
    type,
    severity: FINDING_SEVERITIES[type] || "low",
    description: FINDING_DESCRIPTIONS[type] || "",
    ...details
  });

  const ordersById = new Map();
  for (const order of orders) {
    if (order?.id) ordersById.set(String(order.id), order);
  }

  // Index the strongest receipt per transaction so a later failure cannot mask
  // an earlier success (and vice versa).
  const successfulByTransaction = new Map();
  const anyOutcomeByTransaction = new Map();
  const successfulByOrder = new Map();
  for (const event of events) {
    const transactionId = String(event?.transactionId || "");
    const orderId = String(event?.orderId || "");
    if (transactionId) {
      if (!anyOutcomeByTransaction.has(transactionId)) anyOutcomeByTransaction.set(transactionId, []);
      anyOutcomeByTransaction.get(transactionId).push(event);
      if (isSuccessful(event) && !successfulByTransaction.has(transactionId)) {
        successfulByTransaction.set(transactionId, event);
      }
    }
    if (isSuccessful(event) && orderId) {
      if (!successfulByOrder.has(orderId)) successfulByOrder.set(orderId, []);
      successfulByOrder.get(orderId).push(event);
    }
  }

  // 1. Orders that claim to be paid. Each must be backed by a verified receipt.
  for (const order of orders) {
    if (String(order?.paymentStatus || "") !== "paid") continue;
    const orderId = String(order.id);
    const transactionId = String(order.paymentTransactionId || "");
    const receipts = successfulByOrder.get(orderId) || [];
    const receipt = transactionId ? successfulByTransaction.get(transactionId) : receipts[0];

    if (!transactionId) {
      push("paid_without_transaction_id", {
        orderId, transactionId: null, storeId: order.storeId || null,
        amount: money(order.total), paymentProvider: order.paymentProvider || null
      });
    }
    if (!receipt) {
      push("paid_without_receipt", {
        orderId, transactionId: transactionId || null, storeId: order.storeId || null,
        amount: money(order.total), paymentProvider: order.paymentProvider || null,
        detail: transactionId
          ? "No receipt with a successful status exists for transaction " + transactionId + "."
          : "The order has no transaction identity and no receipt."
      });
      continue;
    }
    if (Math.abs(money(receipt.verifiedAmount) - money(order.total)) > 0.01) {
      push("amount_mismatch", {
        orderId, transactionId: receipt.transactionId || transactionId || null, storeId: order.storeId || null,
        amount: money(order.total), receivedAmount: money(receipt.verifiedAmount),
        detail: "Order total " + money(order.total) + " but the provider verified " + money(receipt.verifiedAmount) + "."
      });
    }
  }

  // 2. Verified successful receipts whose order is missing or not marked paid.
  for (const [orderId, receipts] of successfulByOrder) {
    const receipt = receipts[0];
    const order = ordersById.get(orderId);
    if (!order) {
      push("orphan_receipt", {
        orderId, transactionId: receipt.transactionId || null, storeId: null,
        amount: money(receipt.verifiedAmount),
        detail: receipts.length + " successful receipt(s) reference an order that is not in the scanned window."
      });
      continue;
    }
    if (String(order.paymentStatus || "") !== "paid") {
      push("receipt_without_paid_order", {
        orderId, transactionId: receipt.transactionId || null, storeId: order.storeId || null,
        amount: money(order.total), receivedAmount: money(receipt.verifiedAmount),
        detail: "The provider confirmed " + money(receipt.verifiedAmount) + " but the order payment status is \"" + (order.paymentStatus || "pending") + "\"."
      });
    }
  }

  // 3. Abandoned transfers: an operator signal, not a loss.
  const staleCutoff = currentTime - Number(staleAfterHours || 24) * 60 * 60 * 1000;
  for (const order of orders) {
    const status = String(order?.paymentStatus || "");
    if (status !== "awaiting_transfer" && status !== "pending") continue;
    if (String(order.paymentProvider || "") !== "alatpay") continue;
    const transactionId = String(order.paymentTransactionId || "");
    const outcomes = transactionId ? anyOutcomeByTransaction.get(transactionId) || [] : [];
    if (outcomes.some(isSuccessful) || outcomes.some(isFailed)) continue;
    const openedAt = timestamp(order.paymentInitializedAt || order.createdAt);
    if (!openedAt || openedAt > staleCutoff) continue;
    push("stale_awaiting_transfer", {
      orderId: String(order.id), transactionId: transactionId || null, storeId: order.storeId || null,
      amount: money(order.total),
      detail: "Awaiting transfer since " + new Date(openedAt).toISOString() + " with no terminal provider outcome."
    });
  }

  const bySeverity = findings.reduce((counts, finding) => {
    counts[finding.severity] = (counts[finding.severity] || 0) + 1;
    return counts;
  }, {});

  return {
    generatedAt: new Date(currentTime).toISOString(),
    scanned: { orders: orders.length, receipts: events.length },
    balanced: findings.filter(finding => finding.severity !== "low").length === 0,
    totalFindings: findings.length,
    bySeverity,
    // Strict severity rank first, then stable identity keys, so an operator reads
    // the worst drift first and two runs can still be diffed line by line.
    findings: findings.sort((left, right) =>
      SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity] ||
      String(left.orderId).localeCompare(String(right.orderId)) || left.type.localeCompare(right.type))
  };
}
