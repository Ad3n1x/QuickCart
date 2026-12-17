import { MongoClient } from "mongodb";
import { createPaymentServices } from "../server/src/services/payments.js";
import { reconcileAlatPayPayments } from "../server/src/services/payment-reconciliation.js";

const mongoUri = process.env.MONGODB_URI;
const alatPaySecretKey = process.env.ALATPAY_SECRET_KEY;
const alatPayBusinessId = process.env.ALATPAY_BUSINESS_ID;
const alatPayBaseUrl = process.env.ALATPAY_BASE_URL || "https://apibox.alatpay.ng/bank-transfer";

if (!mongoUri || !alatPaySecretKey || !alatPayBusinessId) {
  console.error("Payment reconciliation requires MONGODB_URI, ALATPAY_SECRET_KEY and ALATPAY_BUSINESS_ID.");
  process.exit(1);
}

const requestedBatchSize = Number(process.env.PAYMENT_RECONCILIATION_BATCH_SIZE || 50);
const limit = Number.isInteger(requestedBatchSize) ? Math.min(100, Math.max(1, requestedBatchSize)) : 50;
const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 10000 });
const { verifyAlatPayTransaction } = createPaymentServices({
  secretKey: alatPaySecretKey,
  businessId: alatPayBusinessId,
  baseUrl: alatPayBaseUrl
});

try {
  await client.connect();
  const database = client.db("quickcart");
  const report = await reconcileAlatPayPayments({
    database,
    verifyAlatPayTransaction,
    now: () => new Date(),
    limit
  });
  console.log(JSON.stringify({
    scanned: report.scanned,
    summary: report.summary,
    exceptions: report.results
      .filter(result => ["mismatch", "verification_error"].includes(result.outcome))
      .map(result => ({ orderId: result.orderId, outcome: result.outcome, reason: result.reason }))
  }, null, 2));
  if (report.summary.mismatch || report.summary.verification_error) process.exitCode = 2;
} catch (error) {
  console.error("Payment reconciliation job failed:", error?.name || "ReconciliationError");
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
