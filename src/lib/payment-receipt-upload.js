import { api } from "./api.js";
import { body } from "./json.js";

/**
 * Attach a buyer-prepared receipt image to an existing order. Creating the
 * order first is required because receipt access is bound to its secure buyer
 * token (or the signed-in customer account).
 */
export async function submitOrderPaymentReceipt(orderId, receipt, { confirmationToken = "", customerToken = "" } = {}) {
  if (!orderId) throw new Error("The order must be created before its payment receipt can be uploaded.");
  if (!receipt?.fileName || !receipt?.imageDataUrl) throw new Error("Choose a payment receipt image first.");
  if (!confirmationToken && !customerToken) {
    throw new Error("Secure order access is unavailable. Use the browser where you placed the order, sign in to its customer account, or recover guest tracking.");
  }

  const result = await api("/api/orders/" + encodeURIComponent(orderId) + "/payment-receipt", {
    method: "POST",
    headers: { Authorization: confirmationToken ? "" : "Bearer " + customerToken },
    body: body({
      ...(confirmationToken ? { confirmationToken } : {}),
      fileName: receipt.fileName,
      imageDataUrl: receipt.imageDataUrl
    })
  });

  if (result?.uploaded !== true || !result.paymentReceipt?.id || !result.paymentReceipt?.uploadedAt) {
    throw new Error("The server did not confirm the receipt upload. Please try again.");
  }
  return result;
}
