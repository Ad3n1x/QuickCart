import test from 'node:test';
import assert from 'node:assert/strict';
import { createWhatsAppMessageSender, normalizeWhatsAppPhone } from '../../server/src/services/whatsapp.js';

test('sends a WhatsApp text message through the Cloud API', async () => {
  let request;
  const send = createWhatsAppMessageSender({
    accessToken: 'test-token',
    phoneNumberId: 'phone-id',
    graphVersion: 'v23.0',
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ messages: [{ id: 'wamid.test' }] }) };
    }
  });
  const result = await send({ to: '+234 703 345 5023', body: 'Hello from QuickCart' });
  assert.equal(result.messageId, 'wamid.test');
  assert.equal(result.recipient, '2347033455023');
  assert.equal(result.phoneNumberId, 'phone-id');
  assert.equal(request.url, 'https://graph.facebook.com/v23.0/phone-id/messages');
  assert.equal(request.options.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(JSON.parse(request.options.body), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: '2347033455023',
    type: 'text',
    text: { preview_url: false, body: 'Hello from QuickCart' }
  });
});

test('rejects invalid recipients and missing credentials before making a request', async () => {
  let calls = 0;
  const send = createWhatsAppMessageSender({ accessToken: '', phoneNumberId: '', fetchImpl: async () => { calls += 1; } });
  await assert.rejects(send({ to: 'not-a-number', body: 'Hello' }), { code: 'WHATSAPP_NOT_CONFIGURED' });
  const configured = createWhatsAppMessageSender({ accessToken: 'token', phoneNumberId: 'id', fetchImpl: async () => { calls += 1; } });
  await assert.rejects(configured({ to: 'not-a-number', body: 'Hello' }), { code: 'INVALID_WHATSAPP_RECIPIENT' });
  assert.equal(calls, 0);
});

test('does not expose provider error details or accept empty messages', async () => {
  const send = createWhatsAppMessageSender({
    accessToken: 'token',
    phoneNumberId: 'id',
    fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 131030, message: 'private provider detail' } }) })
  });
  await assert.rejects(send({ to: '2347033455023', body: 'Hello' }), error => {
    assert.equal(error.code, 'WHATSAPP_PROVIDER_ERROR');
    assert.equal(error.message.includes('private provider detail'), false);
    assert.equal(error.providerCode, '131030');
    return true;
  });
  await assert.rejects(send({ to: '2347033455023', body: '  ' }), { code: 'INVALID_WHATSAPP_MESSAGE' });
});

test('sends approved WhatsApp templates with validated body parameters', async () => {
  let request;
  const send = createWhatsAppMessageSender({
    accessToken: 'test-token',
    phoneNumberId: 'phone-id',
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ messages: [{ id: 'wamid.template' }] }) };
    }
  });
  const result = await send.sendTemplateMessage({
    to: '2347033455023',
    name: 'quickcart_order_update',
    languageCode: 'en_US',
    parameters: ['Adenix', 'order-123', 'confirmed', 'Adenix Store']
  });
  assert.equal(result.messageId, 'wamid.template');
  assert.equal(result.phoneNumberId, 'phone-id');
  const body = JSON.parse(request.options.body);
  assert.equal(body.type, 'template');
  assert.equal(body.template.name, 'quickcart_order_update');
  assert.deepEqual(body.template.components[0].parameters.map(item => item.text), ['Adenix', 'order-123', 'confirmed', 'Adenix Store']);
});

test('rejects invalid template names and parameters', async () => {
  const send = createWhatsAppMessageSender({ accessToken: 'token', phoneNumberId: 'id', fetchImpl: async () => { throw new Error('should not call'); } });
  await assert.rejects(send.sendTemplateMessage({ to: '2347033455023', name: 'Invalid Template!' }), { code: 'INVALID_WHATSAPP_TEMPLATE' });
  await assert.rejects(send.sendTemplateMessage({ to: '2347033455023', name: 'valid_name', parameters: [42] }), { code: 'INVALID_WHATSAPP_TEMPLATE_PARAMETERS' });
});

test('normalizes Nigerian local and international WhatsApp numbers', () => {
  assert.equal(normalizeWhatsAppPhone('0703 345 5023'), '2347033455023');
  assert.equal(normalizeWhatsAppPhone('+234 703 345 5023'), '2347033455023');
  assert.equal(normalizeWhatsAppPhone('00234 703 345 5023'), '2347033455023');
  assert.equal(normalizeWhatsAppPhone('0703'), '');
});
