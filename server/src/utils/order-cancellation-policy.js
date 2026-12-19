// Shared buyer self-service cancellation policy for regular API and MCP flows.
export const CUSTOMER_CANCELABLE_ORDER_STATUSES = Object.freeze(["new", "confirmed"]);
export const CUSTOMER_CANCELLATION_LOCKED_PAYMENT_STATUSES = Object.freeze(["paid", "awaiting_transfer"]);

export function hasActiveCustomerPaymentInitialization(order, now = Date.now()) {
  if (!String(order?.paymentInitializationLockId || "").trim()) return false;
  const expiresAt = Date.parse(String(order?.paymentInitializationLockExpiresAt || ""));
  const currentTime = now instanceof Date ? now.getTime() : typeof now === "number" ? now : Date.parse(String(now));
  return !Number.isFinite(expiresAt) || !Number.isFinite(currentTime) || expiresAt > currentTime;
}

export function isCustomerCancellationPaymentLocked(order) {
  const paymentStatus = String(order?.paymentStatus || "").toLowerCase();
  if (CUSTOMER_CANCELLATION_LOCKED_PAYMENT_STATUSES.includes(paymentStatus)) return true;
  const hasActiveAlatPayTransaction = String(order?.paymentProvider || "").toLowerCase() === "alatpay" &&
    Boolean(String(order?.paymentTransactionId || "").trim()) &&
    !["failed", "failure", "expired", "cancelled", "canceled"].includes(paymentStatus);
  return hasActiveAlatPayTransaction;
}

export function isCustomerOrderCancellationEligible(order, now = Date.now()) {
  return CUSTOMER_CANCELABLE_ORDER_STATUSES.includes(String(order?.status || "")) &&
    !isCustomerCancellationPaymentLocked(order) &&
    !hasActiveCustomerPaymentInitialization(order, now);
}
