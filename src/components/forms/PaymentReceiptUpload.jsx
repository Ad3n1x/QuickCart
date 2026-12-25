import React, { useId, useState } from "react";
import { CheckCircle2, FileImage, Upload, X } from "lucide-react";
import { paymentReceiptFileError, preparePaymentReceiptFile } from "../../lib/payment-receipt.js";
import { useI18n } from "../../lib/i18n.js";
import "../../styles/payment-receipt-upload.css";

export default function PaymentReceiptUpload({
  value = null,
  onChange,
  onPreparingChange,
  disabled = false,
  title = "Buyer payment receipt (optional)",
  hint = "Already paid? Attach your receipt for the seller to review. QuickCart checks the image for payment text on this device before upload. OCR can catch unrelated pictures, but it cannot verify that funds arrived."
}) {
  const {t}=useI18n();
  const inputId = useId();
  const errorId = useId();
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(null);

  const chooseFile = async event => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    const validationError = paymentReceiptFileError(file);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError("");
    setReading(true);
    setOcrProgress(null);
    onPreparingChange?.(true);
    try {
      const prepared = await preparePaymentReceiptFile(file, { onProgress: setOcrProgress });
      onChange?.(prepared);
    } catch (readError) {
      setError(readError?.message || "Could not check this receipt image. Please try again.");
    } finally {
      setReading(false);
      setOcrProgress(null);
      onPreparingChange?.(false);
    }
  };

  const detectedSignals = value?.ocr?.signals?.join(` ${t("and")} `);

  return <section className="payment-receipt-upload" data-no-localize-attributes aria-label={title}>
    <div className="payment-receipt-upload-copy">
      <span className="payment-receipt-upload-icon" aria-hidden="true"><FileImage size={19}/></span>
      <div>
        <strong>{title}</strong>
        <p>{hint}</p>
        <small>JPG, PNG or WebP · 2 MiB maximum · OCR screen and seller review required</small>
      </div>
    </div>
    <div className="payment-receipt-upload-controls">
      <label className="payment-receipt-upload-picker" htmlFor={inputId}>
        <Upload size={16}/>{reading ? "Checking receipt image…" : value?.fileName ? "Replace receipt image" : "Choose receipt image"}
        <input
          id={inputId}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-describedby={error ? errorId : undefined}
          disabled={disabled || reading}
          onChange={chooseFile}
        />
      </label>
      {reading && <span className="payment-receipt-upload-reading" role="status">
        {ocrProgress == null ? t("Checking the image text with OCR on this device…") : t("Scanning receipt text… {progress}%",{progress:Math.round(ocrProgress*100)})}
      </span>}
      {value?.fileName && !reading && <span className="payment-receipt-upload-selected"><CheckCircle2 size={15}/><span data-no-localize>{value.fileName}</span></span>}
      {value?.ocr?.passed && !reading && <p className="payment-receipt-upload-analysis" role="status">
        {t("OCR found {detectedSignals}. This is only a text screen; the seller must still confirm the funds.",{detectedSignals:detectedSignals||t("payment or transaction details")})}
      </p>}
      {value?.fileName && <button className="payment-receipt-upload-remove" type="button" disabled={disabled || reading} onClick={() => { setError(""); onChange?.(null); }}><X size={14}/> Remove</button>}
    </div>
      {error && <p className="payment-receipt-upload-error" id={errorId} role="alert">{t(error)}</p>}
  </section>;
}
