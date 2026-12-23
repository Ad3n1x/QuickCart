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

function getPath(object, path) {
  return path.split('.').reduce((value, key) => value?.[key], object);
}
function setPath(object, path, value) {
  const keys = path.split('.');
  let current = object;
  for (const key of keys.slice(0, -1)) current = current[key] ||= {};
  current[keys.at(-1)] = value;
}
function matches(record, filter = {}) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') return expected.some(alternative => matches(record, alternative));
    const actual = getPath(record, key);
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      if ('$in' in expected) return expected.$in.includes(actual);
      if ('$ne' in expected) return actual !== expected.$ne;
      if ('$gte' in expected && !(actual >= expected.$gte)) return false;
      if ('$lte' in expected && !(actual <= expected.$lte)) return false;
      if ('$lt' in expected && !(actual < expected.$lt)) return false;
      if ('$exists' in expected && (actual !== undefined) !== expected.$exists) return false;
      if ('$gte' in expected || '$lte' in expected || '$lt' in expected || '$exists' in expected) return true;
    }
    return actual === expected;
  });
}
function fakeDatabase(customerRecords = [], orderRecords = [], connectionRecords = []) {
  const documents = new Map();
  const routeRecords = new Map();
  const whatsappConnections = new Map(connectionRecords.map(record => [String(record.storeId), { ...record }]));
  const whatsappNumberOwners = new Map();
  const whatsappContacts = [];
  const notificationOutbox = new Map();
  return {
    documents,
    notificationOutbox,
    customerRecords,
    orderRecords,
    routeRecords,
    whatsappConnections,
    whatsappNumberOwners,
    whatsappContacts,
    collection(name) {
      if (name === 'customers') {
        return {
          find(filter) {
            const matchesFilter = customerRecords.filter(customer => matches(customer, filter));
            return { limit() { return this; }, async toArray() { return matchesFilter; } };
          },
          async findOne(filter) { return customerRecords.find(customer => matches(customer, filter)) || null; },
          async updateOne(filter, update) {
            let customer = customerRecords.find(item => matches(item, filter));
            if (!customer && update.$setOnInsert) {
              customer = { ...update.$setOnInsert };
              customerRecords.push(customer);
            }
            if (customer) Object.assign(customer, update.$set || {});
            return { modifiedCount: customer ? 1 : 0, matchedCount: customer ? 1 : 0 };
          },
          async updateMany(filter, update) {
            const matched = customerRecords.filter(item => matches(item, filter));
            for (const customer of matched) Object.assign(customer, update.$set || {});
            return { modifiedCount: matched.length, matchedCount: matched.length };
          }
        };
      }
      if (name === 'orders') {
        return { async findOne(filter) { return orderRecords.find(order => matches(order, filter)) || null; } };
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
            return { modifiedCount: 1, matchedCount: 1 };
          },
          async deleteMany(filter) {
            let deletedCount = 0;
            for (const [key, route] of routeRecords) if (route.phoneNumberId === filter.phoneNumberId) { routeRecords.delete(key); deletedCount += 1; }
            return { deletedCount };
          }
        };
      }
      if (name === 'whatsapp_connections') {
        const list = () => [...whatsappConnections.values()];
        return {
          async findOne(filter) { return list().find(record => matches(record, filter)) || null; },
          async updateOne(filter, update) {
            let record = list().find(item => matches(item, filter));
            const inserting = !record;
            if (!record && update.$setOnInsert) {
              record = { ...update.$setOnInsert, ...(update.$set || {}) };
              whatsappConnections.set(String(record.storeId), record);
            }
            if (record && !inserting) {
              for (const [key, value] of Object.entries(update.$set || {})) setPath(record, key, value);
              for (const [key, value] of Object.entries(update.$max || {})) if (getPath(record, key) == null || getPath(record, key) < value) setPath(record, key, value);
              for (const key of Object.keys(update.$unset || {})) { const parts = key.split('.'); const parent = parts.slice(0, -1).reduce((obj, part) => obj?.[part], record); if (parent) delete parent[parts.at(-1)]; }
            }
            return { modifiedCount: record ? 1 : 0, matchedCount: record ? 1 : 0, upsertedCount: inserting && record ? 1 : 0 };
          },
          async updateMany(filter, update) {
            const found = list().filter(record => matches(record, filter));
            for (const record of found) {
              for (const [key, value] of Object.entries(update.$set || {})) setPath(record, key, value);
              for (const key of Object.keys(update.$unset || {})) { const parts = key.split('.'); const parent = parts.slice(0, -1).reduce((obj, part) => obj?.[part], record); if (parent) delete parent[parts.at(-1)]; }
            }
            return { modifiedCount: found.length, matchedCount: found.length };
          }
        };
      }
      if (name === 'whatsapp_phone_number_owners') {
        const list = () => [...whatsappNumberOwners.values()];
        return {
          async findOne(filter) { return list().find(record => matches(record, filter)) || null; },
          async updateOne(filter, update, options = {}) {
            let record = list().find(item => matches(item, filter));
            const inserting = !record;
            if (!record && options.upsert) {
              record = { ...(update.$setOnInsert || {}), ...(update.$set || {}) };
              whatsappNumberOwners.set(String(record.phoneNumberId), record);
            } else if (record) {
              for (const [key, value] of Object.entries(update.$set || {})) setPath(record, key, value);
            }
            return { modifiedCount: record && !inserting ? 1 : 0, matchedCount: record && !inserting ? 1 : 0, upsertedCount: inserting && record ? 1 : 0 };
          },
          async updateMany(filter, update) {
            const found = list().filter(record => matches(record, filter));
            for (const record of found) {
              for (const [key, value] of Object.entries(update.$set || {})) setPath(record, key, value);
              for (const key of Object.keys(update.$unset || {})) { const parts = key.split('.'); const parent = parts.slice(0, -1).reduce((obj, part) => obj?.[part], record); if (parent) delete parent[parts.at(-1)]; }
            }
            return { modifiedCount: found.length, matchedCount: found.length };
          }
        };
      }
      if (name === 'whatsapp_contacts') {
        return {
          async findOne(filter) { return whatsappContacts.find(item => matches(item, filter)) || null; },
          async updateOne(filter, update) {
            let contact = whatsappContacts.find(item => matches(item, filter));
            if (!contact && update.$setOnInsert) { contact = { ...update.$setOnInsert }; whatsappContacts.push(contact); }
            if (contact) Object.assign(contact, update.$set || {});
            return { modifiedCount: contact ? 1 : 0, matchedCount: contact ? 1 : 0 };
          },
          async deleteOne(filter) {
            const index = whatsappContacts.findIndex(item => matches(item, filter));
            if (index < 0) return { deletedCount: 0 };
            whatsappContacts.splice(index, 1); return { deletedCount: 1 };
          }
        };
      }
      if (name === 'notification_outbox') {
        return {
          async findOne(filter) { return [...notificationOutbox.values()].find(document => matches(document, filter)) || null; },
          async updateOne(filter, update) {
            const document = [...notificationOutbox.values()].find(item => matches(item, filter));
            if (document) {
              Object.assign(document, update.$set || {});
              for (const key of Object.keys(update.$unset || {})) { const parent = key.split('.').slice(0, -1).reduce((value, part) => value?.[part], document); if (parent) delete parent[key.split('.').at(-1)]; }
            }
            return { modifiedCount: document ? 1 : 0, matchedCount: document ? 1 : 0 };
          }
        };
      }
      assert.equal(name, 'whatsapp_webhook_events');
      return {
        async findOne(filter) { return [...documents.values()].find(document => matches(document, filter)) || null; },
        async updateOne(filter, update) {
          let document = documents.get(filter.eventKey);
          if (!document) { document = { ...(update.$setOnInsert || {}) }; documents.set(filter.eventKey, document); }
          Object.assign(document, update.$set || {});
          return { upsertedCount: document ? 1 : 0, modifiedCount: 1 };
        },
        async updateMany(filter, update) {
          const matched = [...documents.values()].filter(document => matches(document, filter));
          for (const document of matched) Object.assign(document, update.$set || {});
          return { modifiedCount: matched.length };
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

test('WhatsApp delivery failure requeues a seller new-order outbox alert with backoff', async () => {
  const database = fakeDatabase();
  const eventKey = 'seller-order-created:order-alert-1';
  database.documents.set(eventKey, { eventKey, eventType: 'outbound', notificationType: 'seller_new_order', phoneNumberId: 'phone-123', messageId: 'wamid.seller-alert', deliveryStatus: 'sent' });
  const outbox = { _id: eventKey, notificationType: 'seller_new_order', state: 'sent', attempts: 1, result: { messageId: 'wamid.seller-alert' } };
  database.notificationOutbox.set(eventKey, outbox);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'phone-123' },
    statuses: [{ id: 'wamid.seller-alert', recipient_id: '2347033455023', status: 'failed', timestamp: '1766000002', errors: [{ code: 131026, title: 'Message undeliverable' }] }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(outbox.state, 'failed');
  assert.equal(outbox.lastErrorCode, 'WHATSAPP_DELIVERY_FAILED');
  assert.equal(outbox.deliveryProviderCode, '131026');
  assert.ok(new Date(outbox.nextAttemptAt).getTime() > new Date(outbox.failedAt).getTime());
  assert.equal(database.documents.get(eventKey).deliveryStatus, 'failed');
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
        : name === 'whatsapp_connections'
          ? { findOne: async () => null }
          : { updateOne: async () => { throw new Error('database unavailable'); }, updateMany: async () => ({ modifiedCount: 0 }), findOne: async () => null }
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
    messages: [{ id: 'wamid.order.route', from: '2348012345678', type: 'text', text: { body: 'New order from QuickCart\nOrder ID: order-12345' } }]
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

test('seller phone-number ID is authoritative even when the sender matches other stores and a stale order', async () => {
  const connection = { storeId: 'store-2', phoneNumberId: 'seller-number-2', wabaId: 'waba-12345', displayPhoneNumber: '+2348012345678', status: 'connected' };
  const database = fakeDatabase([
    { storeId: 'store-1', phone: '2348012345678', name: 'Other Store Buyer' },
    { storeId: 'store-2', phone: '2348012345678', name: 'Seller Buyer' }
  ], [
    { id: 'order-12345', storeId: 'store-1', customerPhone: '2348012345678', customerName: 'Stale Order Buyer' }
  ], [connection]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'seller-number-2' },
    messages: [{ id: 'wamid.seller.inbound', from: '2348012345678', type: 'text', text: { body: 'QuickCart Order Reference: order-12345' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(database.documents.get('message:seller-number-2:wamid.seller.inbound').storeId, 'store-2');
  assert.equal(database.routeRecords.get('seller-number-2:2348012345678').storeId, 'store-2');
});

test('does not fall back to shared-number routing for a locally disconnected seller number', async () => {
  const database = fakeDatabase([{ storeId: 'store-1', phone: '2348012345678', name: 'Shared Route Customer' }], [], [
    { storeId: 'store-2', phoneNumberId: 'seller-number-2', wabaId: 'waba-12345', displayPhoneNumber: '+2348012345678', status: 'locally_disconnected' }
  ]);
  database.routeRecords.set('seller-number-2:2348012345678', { phoneNumberId: 'seller-number-2', sender: '2348012345678', storeId: 'store-1', updatedAt: new Date() });
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'seller-number-2' },
    messages: [{ id: 'wamid.inactive.inbound', from: '2348012345678', type: 'text', text: { body: 'STOP' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(database.documents.get('message:seller-number-2:wamid.inactive.inbound').storeId, undefined);
  assert.equal(database.customerRecords[0].whatsappOptIn, undefined);
});

test('ingests Business app contacts, history and message echoes without implying customer opt-in', async () => {
  const connection = { storeId: 'store-1', phoneNumberId: 'seller-number-1', wabaId: 'waba-12345', displayPhoneNumber: '+234 801 234 5678', status: 'connected' };
  const database = fakeDatabase([], [], [connection]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ id: 'waba-12345', changes: [
    { field: 'smb_app_state_sync', value: { metadata: { phone_number_id: 'seller-number-1' }, state_sync: [{ type: 'contact', action: 'add', contact: { full_name: 'Buyer Contact', phone_number: '16505550100', user_id: 'bsuid-1' } }] } },
    { field: 'smb_message_echoes', value: { metadata: { phone_number_id: 'seller-number-1' }, message_echoes: [{ id: 'wamid.app.echo', from: '2348012345678', to: '16505550100', timestamp: '1766000000', type: 'text', text: { body: 'Sent from the Business app' } }] } },
    { field: 'history', value: { metadata: { phone_number_id: 'seller-number-1' }, history: [{ metadata: { phase: 1, chunk_order: 2, progress: 55 }, threads: [{ id: '16505550100', messages: [
      { id: 'wamid.history.out', from: '2348012345678', to: '16505550100', timestamp: '1765900000', type: 'text', text: { body: 'Old seller message' }, history_context: { status: 'read' } },
      { id: 'wamid.history.in', from: '16505550100', timestamp: '1765900100', type: 'text', text: { body: 'Old buyer message' }, history_context: { status: 'delivered' } }
    ] }] }] } }
  ] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(database.whatsappContacts[0].name, 'Buyer Contact');
  assert.equal(database.whatsappContacts[0].phone, '16505550100');
  assert.equal(database.customerRecords.length, 0, 'synced contacts do not create customer consent records');
  assert.equal(database.documents.get('outbound:wamid.app.echo').source, 'whatsapp-business-app');
  assert.equal(database.documents.get('outbound:wamid.app.echo').customerName, 'Buyer Contact');
  assert.equal(database.documents.get('outbound:wamid.history.out').history, true);
  assert.equal(database.documents.get('outbound:wamid.history.out').recipient, '16505550100');
  assert.equal(database.documents.get('message:seller-number-1:wamid.history.in').history, true);
  assert.equal(database.whatsappConnections.get('store-1').historyProgress, 55);
});

test('account_update partner removal disables the sender and erases the encrypted credential', async () => {
  const database = fakeDatabase([], [], [{
    storeId: 'store-1', phoneNumberId: 'seller-number-1', wabaId: 'waba-12345', status: 'connected',
    accessTokenEncryption: 'aes-256-gcm-v1', accessTokenCiphertext: 'ciphertext', accessTokenIv: 'iv', accessTokenTag: 'tag'
  }]);
  database.whatsappNumberOwners.set('seller-number-1', { phoneNumberId: 'seller-number-1', storeId: 'store-1', wabaId: 'waba-12345', status: 'connected' });
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ id: 'partner-business', changes: [{ field: 'account_update', value: {
    event: 'PARTNER_REMOVED', waba_info: { waba_id: 'waba-12345', owner_business_id: 'seller-business' },
    disconnection_info: { reason: 'ACCOUNT_DISCONNECTED', initiated_by: 'USER' }
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  const connection = database.whatsappConnections.get('store-1');
  assert.equal(res.statusCode, 200);
  assert.equal(connection.status, 'partner_removed');
  assert.equal(connection.accountUpdateInitiatedBy, 'USER');
  assert.equal('accessTokenCiphertext' in connection, false);
  assert.equal(database.whatsappNumberOwners.get('seller-number-1').status, 'partner_removed');
});

test('uses the locale-independent order marker on legacy shared-number checkouts', async () => {
  const database = fakeDatabase([], [{ id: 'order-12345', storeId: 'store-2', customerPhone: '2348012345678', customerName: 'Buyer Two' }]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'phone-shared' },
    messages: [{ id: 'wamid.order.marker', from: '2348012345678', type: 'text', text: { body: 'Referencia QuickCart\nQuickCart Order Reference: order-12345' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  assert.equal(res.statusCode, 200);
  assert.equal(database.documents.get('message:phone-shared:wamid.order.marker').storeId, 'store-2');
});

test('routes coexistence messages to the seller inbox when Meta exposes only business-scoped user IDs', async () => {
  const connection = { storeId: 'store-1', phoneNumberId: 'seller-number-1', wabaId: 'waba-12345', displayPhoneNumber: '+234 801 234 5678', status: 'connected' };
  const database = fakeDatabase([], [], [connection]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ id: 'waba-12345', changes: [{
    field: 'messages', value: {
      metadata: { phone_number_id: 'seller-number-1' },
      contacts: [{ profile: { username: 'buyer_handle' }, user_id: 'bsuid-buyer-1' }],
      messages: [{ id: 'wamid.bsuid.inbound', from_user_id: 'bsuid-buyer-1', timestamp: '1766000000', type: 'text', text: { body: 'Hello from a private number' } }]
    }
  }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  const event = database.documents.get('message:seller-number-1:wamid.bsuid.inbound');
  assert.equal(res.statusCode, 200);
  assert.equal(event.storeId, 'store-1');
  assert.equal(event.senderUserId, 'bsuid-buyer-1');
  assert.equal(event.sender, undefined);
  assert.equal(event.conversationId, 'user:bsuid-buyer-1');
  assert.equal(event.senderUsername, 'buyer_handle');
  assert.equal(event.messageTimestamp instanceof Date, true);
  assert.equal(database.customerRecords.length, 0, 'a hidden phone number does not create a fake customer record');
  assert.equal(database.whatsappContacts[0].userId, 'bsuid-buyer-1');
  assert.equal(database.whatsappContacts[0].phone, undefined);
});

test('routes private-number Business app echoes and history to read-only seller conversations', async () => {
  const connection = { storeId: 'store-1', phoneNumberId: 'seller-number-1', wabaId: 'waba-12345', displayPhoneNumber: '+234 801 234 5678', status: 'connected' };
  const database = fakeDatabase([], [], [connection]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ id: 'waba-12345', changes: [
    { field: 'smb_message_echoes', value: {
      metadata: { phone_number_id: 'seller-number-1' },
      contacts: [{ profile: { username: 'buyer_handle' }, user_id: 'bsuid-buyer-1' }],
      message_echoes: [{ id: 'wamid.bsuid.echo', to_user_id: 'bsuid-buyer-1', timestamp: '1766000000', type: 'text', text: { body: 'Sent in the Business app' } }]
    } },
    { field: 'history', value: {
      metadata: { phone_number_id: 'seller-number-1' },
      message_echoes: [{ id: 'wamid.bsuid.history-media', to_user_id: 'bsuid-buyer-1', timestamp: '1765900000', type: 'image', image: { id: 'media-123', mime_type: 'image/jpeg' } }],
      history: [{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads: [{
        context: { user_id: 'bsuid-private-history', username: 'private_history' },
        messages: [{ id: 'wamid.bsuid.history-in', from_user_id: 'bsuid-private-history', timestamp: '1739230955', type: 'text', text: { body: 'Historical message without a phone number' }, history_context: { status: 'read' } }]
      }] }]
    } },
    { field: 'smb_app_state_sync', value: {
      metadata: { phone_number_id: 'seller-number-1' },
      state_sync: [{ type: 'contact', action: 'add', contact: { user_id: 'bsuid-contact-only', username: 'contact_handle' } }]
    } }
  ] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  const echo = database.documents.get('outbound:wamid.bsuid.echo');
  const historicalEcho = database.documents.get('outbound:wamid.bsuid.history-media');
  const historicalInbound = database.documents.get('message:seller-number-1:wamid.bsuid.history-in');
  const storedConnection = database.whatsappConnections.get('store-1');
  assert.equal(res.statusCode, 200);
  assert.equal(echo.storeId, 'store-1');
  assert.equal(echo.recipientUserId, 'bsuid-buyer-1');
  assert.equal(echo.recipient, undefined);
  assert.equal(echo.conversationId, 'user:bsuid-buyer-1');
  assert.equal(echo.source, 'whatsapp-business-app');
  assert.equal(historicalEcho.history, true);
  assert.equal(historicalEcho.source, 'whatsapp-business-app-history');
  assert.equal(historicalEcho.recipientUserId, 'bsuid-buyer-1');
  assert.equal(historicalInbound.storeId, 'store-1');
  assert.equal(historicalInbound.senderUserId, 'bsuid-private-history');
  assert.equal(historicalInbound.sender, undefined);
  assert.equal(historicalInbound.history, true);
  assert.equal(historicalInbound.conversationId, 'user:bsuid-private-history');
  assert.equal(storedConnection.historyProgress, 100);
  assert.equal(storedConnection.dataSync.history.status, 'completed');
  assert.equal(storedConnection.dataSync.contacts.status, 'received');
  assert.equal(database.customerRecords.length, 0, 'Business app contacts/history do not imply customer consent');
});

test('marks declined history sharing and sync state without opening a replyable conversation', async () => {
  const connection = { storeId: 'store-1', phoneNumberId: 'seller-number-1', wabaId: 'waba-12345', displayPhoneNumber: '+234 801 234 5678', status: 'connected', dataSync: { history: { status: 'requested' } } };
  const database = fakeDatabase([], [], [connection]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ id: 'waba-12345', changes: [{ field: 'history', value: {
    metadata: { phone_number_id: 'seller-number-1' },
    history: [{ errors: [{ code: 2593109, title: 'History sync is turned off by the business from the WhatsApp Business App' }] }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  const saved = database.whatsappConnections.get('store-1');
  assert.equal(res.statusCode, 200);
  assert.equal(saved.historySharingStatus, 'declined');
  assert.equal(saved.dataSync.history.status, 'declined');
  assert.equal(database.documents.size, 0);
});

test('a superseded seller number remains a no-fallback routing tombstone after the store connects a new number', async () => {
  const database = fakeDatabase([{ storeId: 'store-2', phone: '16505550100', name: 'Other Store Buyer' }], [], [
    { storeId: 'store-1', phoneNumberId: 'seller-phone-new', wabaId: 'waba-new', displayPhoneNumber: '+2348012345678', status: 'connected' }
  ]);
  database.whatsappNumberOwners.set('seller-phone-old', {
    phoneNumberId: 'seller-phone-old', storeId: 'store-1', wabaId: 'waba-old', status: 'superseded'
  });
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ id: 'waba-old', changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'seller-phone-old' },
    messages: [{ id: 'wamid.old-number.message', from: '16505550100', type: 'text', text: { body: 'Message sent to the previous seller number' } }]
  } }] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  const event = database.documents.get('message:seller-phone-old:wamid.old-number.message');
  assert.equal(res.statusCode, 200);
  assert.equal(event.storeId, undefined, 'a superseded number is not assigned through shared-number matching');
  assert.equal(database.routeRecords.has('seller-phone-old:16505550100'), false);
});

test('numeric BSUIDs in history thread IDs are never persisted or promoted to phone numbers', async () => {
  const userId = '123456789012345';
  const connection = { storeId: 'store-1', phoneNumberId: 'seller-number-1', wabaId: 'waba-12345', displayPhoneNumber: '+234 801 234 5678', status: 'connected' };
  const database = fakeDatabase([], [], [connection]);
  const handlers = createWhatsAppWebhookHandlers({ appSecret: 'test-app-secret', db: async () => database });
  const payload = { object: 'whatsapp_business_account', entry: [{ id: 'waba-12345', changes: [
    { field: 'history', value: {
      metadata: { phone_number_id: 'seller-number-1' },
      history: [{ metadata: { progress: 100 }, threads: [{
        id: userId,
        context: { user_id: userId, username: 'private_numeric_id' },
        messages: [{ id: 'wamid.numeric.history', from_user_id: userId, timestamp: '1739230955', type: 'text', text: { body: 'Historical message' } }]
      }] }]
    } },
    { field: 'smb_message_echoes', value: {
      metadata: { phone_number_id: 'seller-number-1' },
      contacts: [{ user_id: userId, wa_id: userId, profile: { username: 'private_numeric_id' } }],
      message_echoes: [{ id: 'wamid.numeric.echo', to: userId, to_user_id: userId, timestamp: '1739230960', type: 'text', text: { body: 'Business app echo' } }]
    } },
    { field: 'smb_app_state_sync', value: {
      metadata: { phone_number_id: 'seller-number-1' },
      state_sync: [
        { type: 'contact', action: 'add', contact: { user_id: userId, phone_number: userId, username: 'private_numeric_id' } },
        { type: 'contact', action: 'add', contact: { user_id: 'bsuid-contact-12345678', phone_number: 'bsuid-contact-12345678', username: 'private_alphanumeric_id' } }
      ]
    } },
    { field: 'messages', value: {
      metadata: { phone_number_id: 'seller-number-1' },
      contacts: [{ user_id: userId, wa_id: userId, profile: { username: 'private_numeric_id' } }],
      messages: [
        { id: 'wamid.numeric.live', from_user_id: userId, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'A live message with a private number' } },
        { id: 'wamid.numeric.raw-id', from: userId, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'A private identifier in the legacy sender field' } }
      ]
    } }
  ] }] };
  const res = response();
  await handlers.receive(signedRequest(payload), res);
  const history = database.documents.get('message:seller-number-1:wamid.numeric.history');
  const echo = database.documents.get('outbound:wamid.numeric.echo');
  const live = database.documents.get('message:seller-number-1:wamid.numeric.live');
  const legacyField = database.documents.get('message:seller-number-1:wamid.numeric.raw-id');
  assert.equal(res.statusCode, 200);
  assert.equal(history.senderUserId, userId);
  assert.equal(history.sender, undefined);
  assert.equal(echo.recipientUserId, userId);
  assert.equal(echo.recipient, undefined);
  assert.equal(live.senderUserId, userId);
  assert.equal(live.sender, undefined);
  assert.equal(legacyField.senderUserId, userId);
  assert.equal(legacyField.sender, undefined);
  assert.equal(legacyField.conversationId, 'user:' + userId);
  assert.equal(database.customerRecords.length, 0, 'a numeric BSUID must not create a customer with a fabricated phone');
  assert.equal(database.whatsappContacts.some(contact => contact.phone === userId), false);
  assert.equal(database.whatsappContacts.find(contact => contact.userId === userId)?.phone, undefined, 'contact sync fields that repeat the numeric BSUID are not phone numbers');
  assert.equal(database.whatsappContacts.find(contact => contact.userId === 'bsuid-contact-12345678')?.phone, undefined, 'alphanumeric BSUIDs are not stripped into fake phone numbers');
});
