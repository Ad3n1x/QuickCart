import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptWhatsAppCredential, decryptWhatsAppCredential, normalizeWhatsAppConnectionPhone } from '../../server/src/services/whatsapp-credentials.js';

const key = Buffer.alloc(32, 7).toString('base64');

test('encrypts and decrypts WhatsApp credentials without storing plaintext', () => {
  const encrypted = encryptWhatsAppCredential('EAAB-secret-token', key);
  assert.equal(JSON.stringify(encrypted).includes('EAAB-secret-token'), false);
  assert.equal(decryptWhatsAppCredential(encrypted, key), 'EAAB-secret-token');
});

test('authenticated encryption rejects modified credential ciphertext', () => {
  const encrypted = encryptWhatsAppCredential('secret-token', key);
  encrypted.data = Buffer.from('tampered').toString('base64');
  assert.throws(() => decryptWhatsAppCredential(encrypted, key));
});

test('requires a valid 32-byte encryption key', () => {
  assert.throws(() => encryptWhatsAppCredential('secret-token', 'not-a-valid-key'));
});

test('normalizes Nigerian saved store phone numbers to international format', () => {
  assert.equal(normalizeWhatsAppConnectionPhone('08012345678'), '2348012345678');
  assert.equal(normalizeWhatsAppConnectionPhone('+234 801 234 5678'), '2348012345678');
  assert.equal(normalizeWhatsAppConnectionPhone('invalid'), '');
});
