import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function encryptionKey(value = process.env.WHATSAPP_CREDENTIALS_ENCRYPTION_KEY) {
  if (typeof value !== 'string' || !value.trim()) {
    throw Object.assign(new Error('WhatsApp credential encryption is not configured.'), { code: 'WHATSAPP_ENCRYPTION_NOT_CONFIGURED' });
  }
  const raw = value.trim();
  const key = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw Object.assign(new Error('WhatsApp credential encryption key must decode to 32 bytes.'), { code: 'WHATSAPP_ENCRYPTION_KEY_INVALID' });
  return key;
}

export function encryptWhatsAppCredential(value, keyValue) {
  if (typeof value !== 'string' || !value) throw new TypeError('A WhatsApp credential is required.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(keyValue), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { version: 1, algorithm: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') };
}

export function decryptWhatsAppCredential(record, keyValue) {
  if (!record || record.version !== 1 || record.algorithm !== 'aes-256-gcm') throw new Error('Unsupported WhatsApp credential format.');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(keyValue), Buffer.from(record.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(record.data, 'base64')), decipher.final()]).toString('utf8');
}

export function normalizeWhatsAppConnectionPhone(value) {
  let digits = String(value || '').replace(/\\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (/^0\\d{10}$/.test(digits)) digits = '234' + digits.slice(1);
  return /^\\d{8,15}$/.test(digits) && !digits.startsWith('0') ? digits : '';
}
