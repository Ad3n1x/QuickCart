import test from "node:test";
import assert from "node:assert/strict";
import { MAX_PAYMENT_RECEIPT_BYTES, paymentReceiptFileError } from "../../src/lib/payment-receipt.js";
import { classifyPaymentReceiptText } from "../../src/lib/payment-receipt-ocr.js";

test("payment receipt validation allows supported JPG, PNG and WebP images up to 2 MiB", () => {
  for (const type of ["image/jpeg", "image/png", "image/webp"]) {
    assert.equal(paymentReceiptFileError({ type, size: MAX_PAYMENT_RECEIPT_BYTES }), "");
  }
});

test("payment receipt validation rejects missing, empty, unsupported and oversized files", () => {
  assert.match(paymentReceiptFileError(null), /Choose a payment receipt/);
  assert.match(paymentReceiptFileError({ type: "image/gif", size: 100 }), /JPG, PNG or WebP/);
  assert.match(paymentReceiptFileError({ type: "image/png", size: 0 }), /empty/);
  assert.match(paymentReceiptFileError({ type: "image/png", size: MAX_PAYMENT_RECEIPT_BYTES + 1 }), /2 MB or smaller/);
});

test("receipt OCR screening accepts payment or transfer text with an amount or transaction detail", () => {
  const result = classifyPaymentReceiptText(`
    TRANSFER SUCCESSFUL
    Amount: NGN 25,000.00
    Reference: TXN-82471
    Date: 18/12/2026
  `);
  const bankAlert = classifyPaymentReceiptText("You received 5000 from Ada — funds credited");
  assert.equal(result.passed, true);
  assert.equal(result.reason, "likely-receipt");
  assert.equal(result.signals.length, 3);
  assert.equal(bankAlert.passed, true);
});

test("receipt OCR screening rejects unrelated images and non-payment text", () => {
  const unrelated = classifyPaymentReceiptText("A golden retriever running through grass on a sunny day");
  const unrelatedNumbers = classifyPaymentReceiptText("Total 2500.00 due next month for a project");
  assert.equal(unrelated.passed, false);
  assert.equal(unrelated.reason, "not-receipt");
  assert.equal(unrelatedNumbers.passed, false);
});

test("receipt OCR screening identifies images with too little readable text", () => {
  assert.deepEqual(classifyPaymentReceiptText("  "), { passed: false, reason: "unreadable", signals: [] });
});

