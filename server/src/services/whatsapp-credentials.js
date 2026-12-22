import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const KEY_ENV = "WHATSAPP_CREDENTIAL_ENCRYPTION_KEY";
const TOKEN_MAX_LENGTH = 8192;

function encryptionKey(value = process.env[KEY_ENV]) {
  const raw = String(value || "").trim();
  let key;
  if (/^[a-f0-9]{64}$/i.test(raw)) key = Buffer.from(raw, "hex");
  else if (/^[A-Za-z0-9+/]{43}=$/.test(raw)) key = Buffer.from(raw, "base64");
  if (!key || key.length !== 32) {
    throw Object.assign(new Error("WhatsApp credential encryption is not configured."), { code: "WHATSAPP_ENCRYPTION_NOT_CONFIGURED" });
  }
  return key;
}

export function encryptWhatsAppAccessToken(value, keyValue) {
  const token = typeof value === "string" ? value.trim() : "";
  if (!token || token.length > TOKEN_MAX_LENGTH || /[\r\n\u0000]/.test(token)) {
    throw Object.assign(new Error("Meta returned an invalid WhatsApp access token."), { code: "WHATSAPP_INVALID_ACCESS_TOKEN" });
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(keyValue), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return {
    accessTokenCiphertext: ciphertext.toString("base64"),
    accessTokenIv: iv.toString("base64"),
    accessTokenTag: cipher.getAuthTag().toString("base64"),
    accessTokenEncryption: "aes-256-gcm-v1"
  };
}

export function decryptWhatsAppAccessToken(record, keyValue) {
  if (record?.accessTokenEncryption !== "aes-256-gcm-v1") {
    throw Object.assign(new Error("The stored WhatsApp credential cannot be decrypted."), { code: "WHATSAPP_CREDENTIAL_DECRYPT_FAILED" });
  }
  try {
    const iv = Buffer.from(String(record.accessTokenIv || ""), "base64");
    const tag = Buffer.from(String(record.accessTokenTag || ""), "base64");
    const ciphertext = Buffer.from(String(record.accessTokenCiphertext || ""), "base64");
    if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length || ciphertext.length > TOKEN_MAX_LENGTH) throw new Error("invalid_ciphertext");
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(keyValue), iv);
    decipher.setAuthTag(tag);
    const token = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    if (!token || token.length > TOKEN_MAX_LENGTH) throw new Error("invalid_token");
    return token;
  } catch {
    throw Object.assign(new Error("The stored WhatsApp credential could not be decrypted."), { code: "WHATSAPP_CREDENTIAL_DECRYPT_FAILED" });
  }
}

export function isWhatsAppCredentialEncryptionConfigured(value = process.env[KEY_ENV]) {
  try { encryptionKey(value); return true; } catch { return false; }
}
