import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createWhatsAppWebhookHandlers } from '../../server/src/routes/whatsapp-webhook.js';

function response() {
  return {
    statusCode: 200,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    type(value) { this.headers.type = value; return this; },
    send(value) { this.body = value; return this; },
    json(value) { this.body = value; return this; }
  };
}

test('GET verification returns a decimal challenge for matching subscription token', () => {
  const handlers = createWhatsAppWebhookHandlers({ verifyToken: 'token', appSecret: 'secret' });
  const res = response();
  handlers.verify({ query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'token', 'hub.challenge': '123456789' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, '123456789');
  assert.equal(res.headers.type, 'text/plain');
});

test('GET verification rejects an unsafe challenge value', () => {
  const handlers = createWhatsAppWebhookHandlers({ verifyToken: 'token', appSecret: 'secret' });
  const res = response();
  handlers.verify({ query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'token', 'hub.challenge': '<script>alert(1)</script>' } }, res);
  assert.equal(res.statusCode, 403);
});

test('GET verification rejects an incorrect token', () => {
  const handlers = createWhatsAppWebhookHandlers({ verifyToken: 'token', appSecret: 'secret' });
  const res = response();
  handlers.verify({ query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '123456789' } }, res);
  assert.equal(res.statusCode, 403);
});

test('GET verification reports missing token configuration', () => {
  const handlers = createWhatsAppWebhookHandlers({ verifyToken: '', appSecret: 'secret' });
  const res = response();
  handlers.verify({ query: {} }, res);
  assert.equal(res.statusCode, 503);
});

test('POST accepts a valid Meta HMAC signature', () => {
  const secret = 'test-app-secret';
  const rawBody = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account', entry: [] }));
  const signature = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  const handlers = createWhatsAppWebhookHandlers({ verifyToken: 'token', appSecret: secret });
  const res = response();
  handlers.receive({ rawBody, get: () => signature }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: true });
});

test('POST rejects invalid signatures and missing raw bodies', () => {
  const handlers = createWhatsAppWebhookHandlers({ verifyToken: 'token', appSecret: 'secret' });
  const invalid = response();
  handlers.receive({ rawBody: Buffer.from('{}'), get: () => 'sha256=' + '0'.repeat(64) }, invalid);
  assert.equal(invalid.statusCode, 401);
  const missing = response();
  handlers.receive({ get: () => undefined }, missing);
  assert.equal(missing.statusCode, 401);
});
