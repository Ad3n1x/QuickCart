export const MAX_PAYMENT_RECEIPT_BYTES = 2 * 1024 * 1024;

const PAYMENT_RECEIPT_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export function paymentReceiptFileError(file) {
  if (!file) return "Choose a payment receipt image first.";
  if (!PAYMENT_RECEIPT_TYPES.has(String(file.type || "").toLowerCase())) {
    return "Upload a JPG, PNG or WebP receipt image.";
  }
  const size = Number(file.size);
  if (!Number.isFinite(size) || size <= 0) return "The selected receipt image is empty.";
  if (size > MAX_PAYMENT_RECEIPT_BYTES) return "Receipt images must be 2 MB or smaller.";
  return "";
}

export function readPaymentReceiptFile(file) {
  const error = paymentReceiptFileError(file);
  if (error) return Promise.reject(new Error(error));

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read this receipt image."));
    reader.onload = () => {
      const value = String(reader.result || "");
      if (!value.startsWith(`data:${file.type};base64,`)) {
        reject(new Error("Could not read this receipt image."));
        return;
      }
      resolve(value);
    };
    reader.readAsDataURL(file);
  });
}

export async function preparePaymentReceiptFile(file, options = {}) {
  const validationError = paymentReceiptFileError(file);
  if (validationError) throw new Error(validationError);

  const { analyzePaymentReceiptImage } = await import("./payment-receipt-ocr.js");
  const ocr = await analyzePaymentReceiptImage(file, options);
  if (!ocr.passed) {
    throw new Error(ocr.reason === "unreadable"
      ? "OCR could not find enough readable text. Choose a clear screenshot or photo of the payment receipt."
      : "This image does not look like a payment receipt. Choose a transfer or payment confirmation with transaction wording and an amount, reference or date.");
  }

  const imageDataUrl = await readPaymentReceiptFile(file);
  return {
    fileName: file.name,
    imageDataUrl,
    mimeType: file.type,
    sizeBytes: file.size,
    ocr: { passed: true, signals: ocr.signals }
  };
}
