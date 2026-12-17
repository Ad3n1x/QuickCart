const SETTLEABLE_STATUSES = ["awaiting_transfer", "pending", "unpaid"];
const TERMINAL_SUCCESS = new Set(["success", "successful", "completed", "paid"]);
const TERMINAL_FAILURE = new Set(["failed", "failure", "cancelled", "canceled", "expired"]);

function transactionIdentity(transaction) {
  return String(transaction?.transactionId || transaction?.id || transaction?.nipTransaction?.transactionId || "").trim();
}

function transactionOrderReference(transaction) {
  return String(transaction?.orderId || transaction?.virtualAccount?.orderId || "").trim();
}

function validateProviderTransaction(order, transaction, transactionId) {
  if (transactionIdentity(transaction) !== transactionId) return "transaction_id_mismatch";
  if (transactionOrderReference(transaction) !== String(order.paymentReference || order.id)) return "order_reference_mismatch";

  const amount = Number(transaction.amount);
  const expectedAmount = Number(order.total);
  const amountSent = transaction.amountSent == null ? null : Number(transaction.amountSent);
  const currency = String(transaction.currency || transaction.virtualAccount?.currency || "").toUpperCase();

  if (!Number.isFinite(amount) || !Number.isFinite(expectedAmount) || Math.abs(amount - expectedAmount) > 0.01) return "amount_mismatch";
  if (amountSent !== null && (!Number.isFinite(amountSent) || Math.abs(amountSent - expectedAmount) > 0.01)) return "amount_sent_mismatch";
  if (currency !== "NGN" || transaction.isAmountDiscrepant === true) return "currency_or_amount_discrepancy";
  return null;
}

/**
 * Reconcile a bounded batch of unsettled ALATPay orders against fresh provider
 * lookups. Provider data is authoritative; local callback payloads are not.
 * This function never initializes a payment, refunds money, or changes order
 * fulfilment status.
 */
export async function reconcileAlatPayPayments({ database, verifyAlatPayTransaction, now = () => new Date(), limit = 50 }) {
  if (!database || typeof verifyAlatPayTransaction !== "function") {
    throw new TypeError("A database and provider verification function are required.");
  }

  const batchSize = Number.isInteger(limit) ? Math.min(100, Math.max(1, limit)) : 50;
  const orders = await database.collection("orders")
    .find({
      paymentProvider: "alatpay",
      paymentStatus: { $in: SETTLEABLE_STATUSES },
      paymentTransactionId: { $type: "string", $ne: "" }
    })
    .sort({ paymentUpdatedAt: 1, createdAt: 1 })
    .limit(batchSize)
    .toArray();

  const results = [];
  for (const order of orders) {
    const transactionId = String(order.paymentTransactionId || "").trim();
    if (!transactionId) continue;

    try {
      const transaction = await verifyAlatPayTransaction(transactionId);
      const mismatch = validateProviderTransaction(order, transaction, transactionId);
      if (mismatch) {
        results.push({ orderId: order.id, outcome: "mismatch", reason: mismatch });
        continue;
      }

      const providerStatus = String(transaction.status || transaction.nipTransaction?.transactionStatus || "").trim().toLowerCase();
      const isPaid = TERMINAL_SUCCESS.has(providerStatus);
      const isFailed = TERMINAL_FAILURE.has(providerStatus);
      if (!isPaid && !isFailed) {
        results.push({ orderId: order.id, outcome: "deferred", reason: "provider_status_not_terminal" });
        continue;
      }

      const timestamp = now();
      const isoTimestamp = timestamp instanceof Date ? timestamp.toISOString() : String(timestamp);
      const paymentEventKey = `alatpay:${transactionId}:${providerStatus}`;
      await database.collection("payment_events").updateOne(
        { _id: paymentEventKey },
        { $setOnInsert: {
          _id: paymentEventKey,
          provider: "alatpay",
          transactionId,
          orderId: order.id,
          verifiedStatus: providerStatus,
          verifiedAmount: Number(transaction.amount),
          verifiedCurrency: "NGN",
          receivedAt: isoTimestamp,
          source: "scheduled_reconciliation"
        } },
        { upsert: true }
      );

      const nextPaymentStatus = isPaid ? "paid" : providerStatus === "expired" ? "expired" : "failed";
      const updateFields = {
        paymentStatus: nextPaymentStatus,
        paymentUpdatedAt: isoTimestamp,
        paymentProviderStatus: providerStatus
      };
      if (isPaid) updateFields.paymentVerifiedAt = isoTimestamp;

      const transition = await database.collection("orders").updateOne(
        {
          id: order.id,
          storeId: order.storeId,
          paymentProvider: "alatpay",
          paymentTransactionId: transactionId,
          paymentStatus: { $in: SETTLEABLE_STATUSES }
        },
        { $set: updateFields }
      );

      results.push({
        orderId: order.id,
        outcome: transition.modifiedCount ? "reconciled" : "already_settled",
        paymentStatus: transition.modifiedCount ? nextPaymentStatus : undefined
      });
    } catch {
      results.push({ orderId: order.id, outcome: "verification_error" });
    }
  }

  const summary = results.reduce((counts, result) => {
    counts[result.outcome] = (counts[result.outcome] || 0) + 1;
    return counts;
  }, {});
  return { scanned: orders.length, results, summary };
}
