const PAYMENT_LANGUAGE = /\b(?:payment|receipt|invoice|transfer|transaction|txn|paid|sent|received|debit(?:ed)?|credit(?:ed)?|successful|success|approved|completed|settled|bank|wallet|merchant|beneficiary|deposit|withdrawal|purchase|pos|atm|ussd|cash)\b/i;
const CURRENCY_AMOUNT = /(?:₦|\bNGN\b|\bNaira\b|\bN\s?)[\s:=-]*\d[\d,]*(?:\.\d{1,2})?/i;
const LABELLED_AMOUNT = /\b(?:amount|total|subtotal|paid|debited|credited|balance)\b\s*[:=-]?\s*(?:₦|NGN|Naira|N)?\s*\d[\d,]*(?:\.\d{1,2})?/i;
const TRANSACTION_DETAIL = /\b(?:ref(?:erence)?|txn(?:\s*(?:id|no|number))?|transaction\s*(?:id|no|number)|receipt\s*(?:no|number|#)|date|time|account|sender|beneficiary|from|to|status|auth(?:orization)?\s*code)\b/i;
const DATE_VALUE = /\b(?:\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|\d{4}[/.\-]\d{1,2}[/.\-]\d{1,2})\b/;
const NUMBER_VALUE = /\b\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\b|\b\d+\.\d{2}\b/;
const ACTION_AMOUNT = /\b(?:payment|transfer|transaction|paid|sent|received|debit(?:ed)?|credit(?:ed)?|deposit|withdrawal)\b.{0,30}\b\d{2,}\b/i;

/**
 * A lightweight text-only screen to catch obvious non-receipt images. This is
 * not a fraud check and must never be treated as evidence that funds arrived.
 */
export function classifyPaymentReceiptText(value) {
  const text = String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim();
  const hasPaymentLanguage = PAYMENT_LANGUAGE.test(text);
  const hasAmount = CURRENCY_AMOUNT.test(text) || LABELLED_AMOUNT.test(text) || NUMBER_VALUE.test(text) || ACTION_AMOUNT.test(text);
  const hasTransactionDetail = TRANSACTION_DETAIL.test(text) || DATE_VALUE.test(text);
  const signals = [
    hasPaymentLanguage ? "payment or transaction wording" : "",
    hasAmount ? "an amount or currency" : "",
    hasTransactionDetail ? "a reference, date, or account detail" : ""
  ].filter(Boolean);
  const readableCharacters = (text.match(/[a-z\d₦]/gi) || []).length;
  const passed = readableCharacters >= 8 && hasPaymentLanguage && (hasAmount || hasTransactionDetail);

  return {
    passed,
    reason: passed ? "likely-receipt" : readableCharacters < 8 ? "unreadable" : "not-receipt",
    signals
  };
}

/** Run English OCR locally in the buyer's browser; no OCR text is uploaded. */
export async function analyzePaymentReceiptImage(file, { onProgress } = {}) {
  if (!file) throw new Error("Choose a payment receipt image first.");
  let worker;
  try {
    const { createWorker } = await import("tesseract.js");
    worker = await createWorker("eng", undefined, {
      logger: message => {
        if (message?.status === "recognizing text") onProgress?.(Number(message.progress) || 0);
      }
    });
    const result = await worker.recognize(file);
    return classifyPaymentReceiptText(result?.data?.text || "");
  } catch {
    throw new Error("QuickCart could not read this image with OCR. Check your connection and try a clearer JPG, PNG or WebP receipt.");
  } finally {
    if (worker) try { await worker.terminate(); } catch {}
  }
}
