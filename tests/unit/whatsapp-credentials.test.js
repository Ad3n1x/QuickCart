import test from "node:test";
import assert from "node:assert/strict";
import {
  decryptWhatsAppAccessToken,
  encryptWhatsAppAccessToken,
  isWhatsAppCredentialEncryptionConfigured
} from "../../server/src/services/whatsapp-credentials.js";

const encryptionKey = "a1".repeat(32);

test("encrypts seller WhatsApp credentials with an authenticated AES-GCM envelope", () => {
  const encrypted = encryptWhatsAppAccessToken("business-access-token", encryptionKey);
  assert.equal(encrypted.accessTokenEncryption, "aes-256-gcm-v1");
  assert.notEqual(encrypted.accessTokenCiphertext, Buffer.from("business-access-token").toString("base64"));
  assert.equal("accessToken" in encrypted, false);
  assert.equal(decryptWhatsAppAccessToken(encrypted, encryptionKey), "business-access-token");
});

test("rejects a wrong encryption key, tampered tag, unsupported format, and invalid key lengths", () => {
  const encrypted = encryptWhatsAppAccessToken("business-access-token", encryptionKey);
  assert.throws(() => decryptWhatsAppAccessToken(encrypted, "b2".repeat(32)), { code: "WHATSAPP_CREDENTIAL_DECRYPT_FAILED" });
  assert.throws(() => decryptWhatsAppAccessToken({ ...encrypted, accessTokenTag: Buffer.alloc(16).toString("base64") }, encryptionKey), { code: "WHATSAPP_CREDENTIAL_DECRYPT_FAILED" });
  assert.throws(() => decryptWhatsAppAccessToken({ ...encrypted, accessTokenEncryption: "plain" }, encryptionKey), { code: "WHATSAPP_CREDENTIAL_DECRYPT_FAILED" });
  assert.throws(() => encryptWhatsAppAccessToken("token", "not-a-32-byte-key"), { code: "WHATSAPP_ENCRYPTION_NOT_CONFIGURED" });
});

test("reports only valid 32-byte hex/base64 encryption key configuration", () => {
  assert.equal(isWhatsAppCredentialEncryptionConfigured(encryptionKey), true);
  assert.equal(isWhatsAppCredentialEncryptionConfigured(Buffer.from(encryptionKey, "hex").toString("base64")), true);
  assert.equal(isWhatsAppCredentialEncryptionConfigured("short"), false);
});
