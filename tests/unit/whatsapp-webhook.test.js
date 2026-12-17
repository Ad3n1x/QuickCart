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

function fakeDatabase(customerRecords = [], orderRecords = []) {
  const documents = new Map();
  const routeRecords = new Map();
  return {
    documents,
    customerRecords,
    orderRecords,
    routeRecords,
    collection(name) {
      if (name === 'customers') {
        return {
          find(filter) {
            const matches = customerRecords.filter(customer => filter.phone.$in.includes(customer.phone));
            return { limit() { return this; }, async toArray() { return matches; } };
          },
          async findOne(filter) {
            return customerRecords.find(customer => customer.storeId === filter.storeId && filter.phone.$in.includes(customer.phone)) || null;
          },
          async updateOne(filter, update) {
            let customer = customerRecords.find(item => item.storeId === filter.storeId && item.phone === filter.phone);
            if (!customer && update.$setOnInsert) {
              customer = { ...update.$setOnInsert };
              customerRecords.push(customer);
            } else if (customer) Object.assign(customer, update.$set || {});
            return { modifiedCount: customer ? 1 : 0 };
          },
          async updateMany(filter, update) {
            const matches = customerRecords.filter(item => filter.phone.$in.includes(item.phone));
            for (const customer of matches) Object.assign(customer, update.$set || {});
            return { modifiedCount: matches.length };
          }
        };
      }
      if (name === 'orders') {
        return {
          async findOne(filter) {
            return orderRecords.find(order => order.id === filter.id && filter.customerPhone.$in.includes(order.customerPhone)) || null;
          }
        };
      }
      if (name === 'whatsapp_conversation_routes') {
        return {
          async findOne(filter) {
            const route = routeRecords.get(filter.phoneNumberId + ':' + filter.sender);
            return route && route.updatedAt >= filter.updatedAt.$gte ? route : null;
          },
          async updateOne(filter, update) {
            const key = filter.phoneNumberId + ':' + filter.sender;
            const current = routeRecords.get(key) || {};
            routeRecords.set(key, { ...current, ...(update.$set || {}) });
            return { modifiedCount: 1 };
          }
        };
      }
      assert.equal(name, 'whatsapp_webhook_events');
      return {
        async findOne(filter) {
          return [...documents.values()].find(document => Object.entries(filter).every(([key, value]) => document[key] === value)) || null;
        },
        async updateOne(filter, update) {
          if (!documents.has(filter.eventKey)) documents.set(filter.eventKey, update.$setOnInsert);
          return { upsertedCount: documents.has(filter.eventKey) ? 1 : 0 };
        },
        async updateMany(filter, update) {
          for (const document of documents.values()) {
            if (document.eventType === filter.eventType && document.phoneNumberId === filter.phoneNumberId && document.messageId === filter.messageId) Object.assign(document, update.$set || {});
          }
          return { modifiedCount: 0 };
        }
      };
    }
  };
}

function signedRequest(payload, secret = 'test-app-secret') {
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  return { rawBody, body: payload, get: () => signature };
}

test('GET verification returns the exact decimal challenge for a matching token', () => {
  const handlers = createWhatsAppWebhookHandlers({ verifyToken: 'token', appSecret: 'secret' });
  const res = response();
  handlers.verify({ query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'token', 'hub.challenge': '00123456789' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, '00123456789');
  assert.equal(res.headers.type, 'text/plain');
});

test('GET verification rejects unsafe challenges and incorrect tokens', () => {
  const handlers = createWhatsAppWebhookHandlers({ verifyToken: 'token', appSecret: 'secret' });
  const unsafe = response();
  handlers.verify({ query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'token', 'hub.challenge': '<script>alert(1)</script>' } }, unsafe);
  assert.equal(unsafe.statusCode, 403);
  const wrongToken = response();
  handlers.verify({ query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '123' } }, wrongToken);
  assert.equal(wrongToken.statusCode, 403);
});

test('GET verification reports missing token configuration', () => {
  const handlers = createWhatsAppWebhookHandlers({ verifyToken: '', appSecret: 'secret' });
  const res = response();
  handlers.verify({ query: {} }, res);
  assert.equal(res.statusCode, 503);
});

test('POST persists incoming WhatsApp messages and status updates after valid HMAC verification', async () => {
  const database = fakeDatabase();
  database.documents.set('outbound:wamid.out.1', { eventType: 'outbound', phoneNumberId: 'phone-123', messageId: 'wamid.out.1', deliveryStatus: 'sent' });
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: 'phone-123' },
          messages: [
            { id: 'wamid.in.1', from: '2348012345678', timestamp: '1766000000', type: 'text', text: { body: 'Hello QuickCart' } },
            { id: 'wamid.in.2', from: '2348012345678', timestamp: '1766000001', type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg' } }
          ],
          statuses: [{ id: 'wamid.out.1', recipient_id: '2348012345678', status: 'delivered', timestamp: '1766000002' }]
        }
      }]
    }]
  };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: true, processed: 3, ignored: 0 });
  assert.equal(database.documents.size, 4);
  assert.equal(database.documents.get('message:phone-123:wamid.in.1').content.text, 'Hello QuickCart');
  assert.equal(database.documents.get('message:phone-123:wamid.in.2').content.media.id, 'media-1');
  assert.equal(database.documents.get('status:phone-123:wamid.out.1:delivered:1766000002').status, 'delivered');
  assert.equal(database.documents.get('outbound:wamid.out.1').deliveryStatus, 'delivered');
});

test('POST deduplicates repeated message and status deliveries', async () => {
  const database = fakeDatabase();
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: 'phone-123' },
      messages: [{ id: 'wamid.same', from: '2348012345678', type: 'text', text: { body: 'Hello' } }],
      statuses: [{ id: 'wamid.same', recipient_id: '2348012345678', status: 'read', timestamp: '1766000002' }]
    } }] }]
  };
  const req = signedRequest(payload);
  const first = response();
  const second = response();
  await handlers.receive(req, first);
  await handlers.receive(req, second);
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(database.documents.size, 2);
});

test('POST rejects invalid signatures before accessing storage', async () => {
  let databaseCalls = 0;
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => { databaseCalls += 1; return fakeDatabase(); } });
  const req = signedRequest({ object: 'whatsapp_business_account', entry: [] });
  req.get = () => 'sha256=' + '0'.repeat(64);
  const res = response();
  await handlers.receive(req, res);
  assert.equal(res.statusCode, 401);
  assert.equal(databaseCalls, 0);
});

test('POST rejects malformed payloads and reports missing storage configuration', async () => {
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => fakeDatabase() });
  const malformed = response();
  await handlers.receive(signedRequest({ object: 'user', entry: [] }), malformed);
  assert.equal(malformed.statusCode, 400);
  const unavailable = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret' });
  const unavailableResponse = response();
  await unavailable.receive(signedRequest({ object: 'whatsapp_business_account', entry: [] }), unavailableResponse);
  assert.equal(unavailableResponse.statusCode, 503);
});

test('POST returns a retryable error when persistence fails', async () => {
  const handlers = createWhatsAppWebhookHandlers({
    appSecret: 'test-app-secret',
    db: async () => ({
      collection: name => name === 'customers'
        ? { find: () => ({ limit() { return this; }, async toArray() { return []; } }) }
        : { updateOne: async () => { throw new Error('database unavailable'); }, updateMany: async () => ({ modifiedCount: 0 }) }
    })
  });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'phone-123' },
    messages: [{ id: 'wamid.1', from: '2348012345678', type: 'text', text: { body: 'Hi' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 500);
});

test('uses both supported Render naming conventions for webhook secrets', async () => {
  const previousVerify = process.env.META_WHATSAPP_VERIFY_TOKEN;
  const previousVerifyAlias = process.env.WHATSAPP_VERIFY_TOKEN;
  const previousSecret = process.env.META_APP_SECRET;
  const previousSecretAlias = process.env.WHATSAPP_APP_SECRET;
  try {
    delete process.env.META_WHATSAPP_VERIFY_TOKEN;
    delete process.env.META_APP_SECRET;
    process.env.WHATSAPP_VERIFY_TOKEN = 'render-verify-token';
    process.env.WHATSAPP_APP_SECRET = 'render-app-secret';
    const handlers = createWhatsAppWebhookHandlers();
    const res = response();
    handlers.verify({ query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'render-verify-token', 'hub.challenge': '12345' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, '12345');
    const database = fakeDatabase();
    const aliasHandlers = createWhatsAppWebhookHandlers({ db: async () => database });
    const signed = signedRequest({ object: 'whatsapp_business_account', entry: [] }, 'render-app-secret');
    const webhookResponse = response();
    await aliasHandlers.receive(signed, webhookResponse);
    assert.equal(webhookResponse.statusCode, 200);
  } finally {
    if (previousVerify === undefined) delete process.env.META_WHATSAPP_VERIFY_TOKEN; else process.env.META_WHATSAPP_VERIFY_TOKEN = previousVerify;
    if (previousVerifyAlias === undefined) delete process.env.WHATSAPP_VERIFY_TOKEN; else process.env.WHATSAPP_VERIFY_TOKEN = previousVerifyAlias;
    if (previousSecret === undefined) delete process.env.META_APP_SECRET; else process.env.META_APP_SECRET = previousSecret;
    if (previousSecretAlias === undefined) delete process.env.WHATSAPP_APP_SECRET; else process.env.WHATSAPP_APP_SECRET = previousSecretAlias;
  }
});

test('maps an inbound customer conversation to one store and processes STOP consent', async () => {
  const database = fakeDatabase([{ storeId: 'store-1', phone: '2348012345678', name: 'Customer One', whatsappOptIn: true }]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'phone-123' },
    messages: [{ id: 'wamid.stop', from: '2348012345678', type: 'text', text: { body: 'STOP' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  const event = database.documents.get('message:phone-123:wamid.stop');
  assert.equal(event.storeId, 'store-1');
  assert.equal(event.customerName, 'Customer One');
  assert.equal(database.customerRecords[0].whatsappOptIn, false);
});

test('does not assign a shared WhatsApp conversation when the sender belongs to multiple stores', async () => {
  const database = fakeDatabase([
    { storeId: 'store-1', phone: '2348012345678', name: 'Customer One' },
    { storeId: 'store-2', phone: '2348012345678', name: 'Customer One' }
  ]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'phone-123' },
    messages: [{ id: 'wamid.ambiguous', from: '2348012345678', type: 'text', text: { body: 'STOP' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(database.documents.get('message:phone-123:wamid.ambiguous').storeId, undefined);
  assert.equal(database.customerRecords.every(customer => customer.whatsappOptIn === false), true);
});

test('START restores WhatsApp consent for a uniquely matched store customer', async () => {
  const database = fakeDatabase([{ storeId: 'store-1', phone: '2348012345678', name: 'Customer One', whatsappOptIn: false }]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'phone-123' },
    messages: [{ id: 'wamid.start', from: '2348012345678', type: 'text', text: { body: 'START' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(database.customerRecords[0].whatsappOptIn, true);
});

test('routes a shared-number order message to the store after verifying the sender phone', async () => {
  const database = fakeDatabase([], [{ id: 'order-12345', storeId: 'store-2', customerPhone: '2348012345678', customerName: 'Buyer Two' }]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'phone-123' },
    messages: [{ id: 'wamid.order.route', from: '2348012345678', type: 'text', text: { body: 'New order from QuickCart\\nOrder ID: order-12345' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(database.documents.get('message:phone-123:wamid.order.route').storeId, 'store-2');
  assert.equal(database.routeRecords.get('phone-123:2348012345678').storeId, 'store-2');
  assert.equal(database.customerRecords[0].storeId, 'store-2');
});

test('routes a reply to the store of the original outbound WhatsApp message', async () => {
  const database = fakeDatabase([
    { storeId: 'store-1', phone: '2348012345678', name: 'Buyer One' },
    { storeId: 'store-2', phone: '2348012345678', name: 'Buyer One' }
  ]);
  database.documents.set('outbound:wamid.order.notice', {
    eventType: 'outbound',
    phoneNumberId: 'phone-123',
    messageId: 'wamid.order.notice',
    recipient: '2348012345678',
    storeId: 'store-2'
  });
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'phone-123' },
    messages: [{ id: 'wamid.reply', from: '2348012345678', type: 'text', text: { body: 'Thanks' }, context: { id: 'wamid.order.notice' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(database.documents.get('message:phone-123:wamid.reply').storeId, 'store-2');
});
