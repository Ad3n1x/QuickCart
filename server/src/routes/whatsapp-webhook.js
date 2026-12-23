import { createHmac, timingSafeEqual } from 'node:crypto';
import { markNotificationDeliveryFailed } from '../services/notification-outbox.js';

const DECIMAL_DIGITS = Object.freeze(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
const EVENT_RETENTION_DAYS = 30;
const MAX_ENTRIES = 1000;
const MAX_CHANGES_PER_ENTRY = 1000;
const MAX_MESSAGES_PER_CHANGE = 20000;

function safeEqualText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function boundedString(value, maxLength = 4096) {
  return typeof value === 'string' ? value.slice(0, maxLength) : '';
}

function digitsPhone(value) {
  const raw = String(value || '').trim();
  if (!/^\+?[\d ()]{8,32}$/.test(raw)) return '';
  const digits = raw.replace(/\D/g, '');
  return /^\d{8,15}$/.test(digits) ? digits : '';
}

function phoneForIdentity(value, userId = '') {
  const phone = digitsPhone(value);
  const userIdentity = String(userId || '').trim();
  const userDigits = /^\+?[\d ()]+$/.test(userIdentity) ? userIdentity.replace(/\D/g, '') : '';
  return phone && (!userDigits || phone !== userDigits) ? phone : '';
}

function phoneForContact(contact, userId = "") {
  const scopedUserId = businessScopedId(userId) || businessScopedId(contact?.user_id);
  return phoneForIdentity(contact?.phone_number, scopedUserId) || phoneForIdentity(contact?.wa_id, scopedUserId);
}

function phoneVariants(value) {
  const phone = digitsPhone(value);
  if (!phone) return [];
  const variants = [phone, '+' + phone];
  if (phone.startsWith('234') && phone.length >= 13) variants.push('0' + phone.slice(3));
  return variants;
}

function timestampDate(value, fallback) {
  const text = String(value || '').trim();
  if (/^\d{10,13}$/.test(text)) {
    const numeric = Number(text);
    const date = new Date(text.length === 10 ? numeric * 1000 : numeric);
    if (Number.isFinite(date.getTime())) return date;
  }
  const date = new Date(text);
  return Number.isFinite(date.getTime()) ? date : fallback;
}

function messageContent(message) {
  const type = boundedString(message?.type, 32) || 'unknown';
  const content = { type };
  if (type === 'text') content.text = boundedString(message?.text?.body);
  if (type === 'button') content.button = {
    text: boundedString(message?.button?.text, 1024),
    payload: boundedString(message?.button?.payload, 1024)
  };
  if (type === 'interactive') {
    const reply = message?.interactive?.button_reply || message?.interactive?.list_reply;
    if (reply && typeof reply === 'object') content.interactiveReply = {
      id: boundedString(reply.id, 512),
      title: boundedString(reply.title, 1024)
    };
  }
  if (['image', 'audio', 'video', 'document', 'sticker'].includes(type)) {
    const media = message?.[type];
    if (media && typeof media === 'object') content.media = {
      id: boundedString(media.id, 256),
      mimeType: boundedString(media.mime_type, 128),
      sha256: boundedString(media.sha256, 128),
      filename: boundedString(media.filename, 256),
      caption: boundedString(media.caption, 1024)
    };
  }
  return content;
}

function connectionIsActive(connection) {
  return Boolean(connection && (!connection.status || connection.status === 'connected'));
}

async function findConnection(database, phoneNumberId) {
  if (!phoneNumberId) return null;
  const projection = { storeId: 1, wabaId: 1, status: 1, displayPhoneNumber: 1, connectionType: 1, phoneNumberId: 1 };
  const current = await database.collection('whatsapp_connections').findOne({ phoneNumberId }, { projection });
  if (current) return current;
  const owner = await database.collection('whatsapp_phone_number_owners').findOne({ phoneNumberId }, { projection });
  return owner ? { ...owner, status: owner.status === 'connected' ? 'superseded' : owner.status } : null;
}

function businessScopedId(value) {
  const id = boundedString(value, 256).trim();
  return id && !/[\u0000-\u001f\u007f]/.test(id) ? id : '';
}

function conversationIdFor({ phone, userId, messageId }) {
  if (userId) return 'user:' + userId;
  if (phone) return 'phone:' + phone;
  return messageId ? 'message:' + messageId : '';
}

function matchingWebhookContact(contacts, userId, phone) {
  if (!Array.isArray(contacts)) return null;
  if (userId) {
    const byUserId = contacts.find(contact => businessScopedId(contact?.user_id) === userId);
    if (byUserId) return byUserId;
  }
  if (phone) {
    const byUserIdentity = contacts.find(contact => businessScopedId(contact?.user_id) === phone);
    if (byUserIdentity) return byUserIdentity;
    return contacts.find(contact => phoneForContact(contact, userId) === phone) || null;
  }
  return contacts.length === 1 ? contacts[0] : null;
}

function contactDisplayName(contact) {
  return boundedString(contact?.profile?.name || contact?.full_name || contact?.first_name || contact?.profile?.username || contact?.username, 160).trim();
}

async function contactForStore(database, storeId, { phone = '', userId = '' } = {}) {
  if (!storeId || (!phone && !userId)) return null;
  const collection = database.collection('whatsapp_contacts');
  let contact = userId ? await collection.findOne({ storeId: String(storeId), userId }) : null;
  if (!contact && phone) contact = await collection.findOne({ storeId: String(storeId), phone });
  return contact;
}

async function upsertWhatsAppContact(database, { storeId, phoneNumberId, phone, userId, parentUserId, name, username, receivedAt }) {
  if (!storeId || (!phone && !userId)) return;
  const identity = userId ? { storeId: String(storeId), userId } : { storeId: String(storeId), phone };
  await database.collection('whatsapp_contacts').updateOne(identity, { $set: {
    ...identity,
    ...(phone ? { phone } : {}),
    ...(phoneNumberId ? { phoneNumberId } : {}),
    ...(parentUserId ? { parentUserId } : {}),
    ...(name ? { name: boundedString(name, 160) } : {}),
    ...(username ? { username: boundedString(username, 160) } : {}),
    updatedAt: receivedAt
  }, $setOnInsert: { createdAt: receivedAt } }, { upsert: true });
}

async function writeCollectionBatch(collection, operations, options = {}) {
  if (!operations.length) return;
  if (typeof collection.bulkWrite === 'function') {
    await collection.bulkWrite(operations, { ordered: options.ordered === true });
    return;
  }
  for (const operation of operations) {
    if (operation.updateOne) {
      const update = operation.updateOne;
      await collection.updateOne(update.filter, update.update, { upsert: update.upsert === true });
    } else if (operation.deleteOne) {
      await collection.deleteOne(operation.deleteOne.filter);
    }
  }
}

async function routeInboundMessage(database, events, message, phoneNumberId, receivedAt, connection, valueContacts = []) {
  const messageUserId = businessScopedId(message?.from_user_id);
  const valueContact = matchingWebhookContact(valueContacts, messageUserId, phoneForIdentity(message?.from, messageUserId));
  const senderUserId = messageUserId || businessScopedId(valueContact?.user_id);
  const senderFromPayload = phoneForIdentity(message?.from, senderUserId) || phoneForContact(valueContact, senderUserId);
  const knownSellerNumber = Boolean(connection);
  const activeSellerConnection = connectionIsActive(connection);
  const syncedContact = knownSellerNumber && activeSellerConnection && connection.storeId
    ? await contactForStore(database, connection.storeId, { phone: senderFromPayload, userId: senderUserId })
    : null;
  const sender = senderFromPayload || phoneForIdentity(syncedContact?.phone, senderUserId);
  if (!sender && !senderUserId && !knownSellerNumber) return { storeId: null, customer: null, contact: null, phone: '' };
  const variants = phoneVariants(sender);
  const customers = database.collection('customers');
  let matchingCustomers = [];

  if (!knownSellerNumber && sender) {
    matchingCustomers = await customers.find({ phone: { $in: variants } }, { projection: { storeId: 1, name: 1, phone: 1 } }).limit(21).toArray();
  } else if (activeSellerConnection && connection.storeId && sender) {
    matchingCustomers = await customers.find({ storeId: String(connection.storeId), phone: { $in: variants } }, { projection: { storeId: 1, name: 1, phone: 1 } }).limit(21).toArray();
  }

  let matchedOrder = null;
  const inboundBody = message?.type === 'text' ? boundedString(message?.text?.body, 4096) : '';
  const orderIdMatch = inboundBody.match(/\bQuickCart Order Reference:\s*([a-z0-9-]{8,80})/i)
    || inboundBody.match(/\bOrder ID:\s*([a-z0-9-]{8,80})/i);
  if (!knownSellerNumber && sender && orderIdMatch) {
    matchedOrder = await database.collection('orders').findOne(
      { id: orderIdMatch[1], customerPhone: { $in: variants } },
      { projection: { id: 1, storeId: 1, customerName: 1, customerPhone: 1 } }
    );
  }

  let repliedToOutbound = null;
  let existingRoute = null;
  if (!knownSellerNumber && sender) {
    const contextMessageId = boundedString(message?.context?.id, 256);
    repliedToOutbound = contextMessageId ? await events.findOne(
      { eventType: 'outbound', phoneNumberId, messageId: contextMessageId, recipient: sender },
      { projection: { storeId: 1 } }
    ) : null;
    existingRoute = await database.collection('whatsapp_conversation_routes').findOne(
      { phoneNumberId, sender, updatedAt: { $gte: new Date(receivedAt.getTime() - 30 * 24 * 60 * 60 * 1000) } },
      { projection: { storeId: 1 } }
    );
  }

  const matchingStores = [...new Set(matchingCustomers.map(customer => String(customer.storeId || '')).filter(Boolean))];
  // A known seller number is authoritative. If it has been removed/disabled, do not
  // fall back to a shared-number route or a customer match from another tenant.
  const storeId = knownSellerNumber
    ? (activeSellerConnection && connection.storeId ? String(connection.storeId) : null)
    : (matchedOrder?.storeId
      ? String(matchedOrder.storeId)
      : repliedToOutbound?.storeId
        ? String(repliedToOutbound.storeId)
        : existingRoute?.storeId
          ? String(existingRoute.storeId)
          : matchingCustomers.length <= 20 && matchingStores.length === 1 ? matchingStores[0] : null);
  if (!storeId) return { storeId: null, customer: null, contact: null, phone: sender };

  const matchedOrderForStore = matchedOrder && String(matchedOrder.storeId) === storeId ? matchedOrder : null;
  let customer = sender ? (matchingCustomers.find(item => String(item.storeId) === storeId)
    || await customers.findOne({ storeId, phone: { $in: variants } }, { projection: { storeId: 1, name: 1, phone: 1 } })) : null;
  const storedContact = knownSellerNumber && activeSellerConnection
    ? (syncedContact || await contactForStore(database, storeId, { phone: sender, userId: senderUserId }))
    : null;
  if (knownSellerNumber && activeSellerConnection) {
    await upsertWhatsAppContact(database, {
      storeId,
      phoneNumberId,
      phone: sender,
      userId: senderUserId,
      parentUserId: businessScopedId(valueContact?.parent_user_id),
      name: contactDisplayName(valueContact) || storedContact?.name,
      username: valueContact?.profile?.username || valueContact?.username || storedContact?.username,
      receivedAt
    });
  }
  if (sender) {
    await database.collection('whatsapp_conversation_routes').updateOne(
      { phoneNumberId, sender },
      { $set: { phoneNumberId, sender, storeId, ...(matchedOrderForStore?.id ? { lastOrderId: matchedOrderForStore.id } : {}), updatedAt: receivedAt } },
      { upsert: true }
    );
  }
  if (!customer && sender) {
    const record = {
      storeId,
      phone: sender,
      name: boundedString(matchedOrderForStore?.customerName, 160) || contactDisplayName(valueContact) || storedContact?.name || storedContact?.username || 'WhatsApp customer',
      whatsappOptIn: false,
      createdAt: receivedAt,
      updatedAt: receivedAt
    };
    await customers.updateOne({ storeId, phone: sender }, { $setOnInsert: record }, { upsert: true });
    customer = record;
  }
  return { storeId, customer, contact: valueContact || storedContact, phone: sender };
}

async function persistLiveMessage(database, events, message, phoneNumberId, connection, receivedAt, expiresAt, valueContacts = []) {
  const messageId = boundedString(message?.id, 256);
  const messageUserId = businessScopedId(message?.from_user_id);
  const valueContact = matchingWebhookContact(valueContacts, messageUserId, phoneForIdentity(message?.from, messageUserId));
  const senderUserId = messageUserId || businessScopedId(valueContact?.user_id);
  const sender = phoneForIdentity(message?.from, senderUserId) || phoneForContact(valueContact, senderUserId);
  if (!messageId || (!sender && !senderUserId && !connection) || !phoneNumberId) return false;
  const routed = await routeInboundMessage(database, events, message, phoneNumberId, receivedAt, connection, valueContacts);
  const eventKey = 'message:' + phoneNumberId + ':' + messageId;
  const name = contactDisplayName(routed.contact) || boundedString(routed.customer?.name, 160);
  const document = {
    eventKey,
    eventType: 'message',
    phoneNumberId,
    messageId,
    ...(routed.phone ? { sender: routed.phone } : {}),
    ...(senderUserId ? { senderUserId } : {}),
    ...(routed.storeId ? { storeId: routed.storeId } : {}),
    ...(name ? { customerName: name } : {}),
    ...(routed.contact?.username || routed.contact?.profile?.username ? { senderUsername: boundedString(routed.contact.username || routed.contact.profile.username, 160) } : {}),
    conversationId: conversationIdFor({ phone: routed.phone, userId: senderUserId, messageId }),
    timestamp: boundedString(message.timestamp, 32),
    messageTimestamp: timestampDate(message?.timestamp, receivedAt),
    content: messageContent(message),
    contextMessageId: boundedString(message?.context?.id, 256),
    receivedAt,
    createdAt: receivedAt,
    expiresAt
  };
  const inboundText = message?.type === 'text' ? boundedString(message?.text?.body, 128).trim().toUpperCase() : '';
  if (['STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].includes(inboundText)) {
    let optOutFilter = null;
    if (connection && routed.storeId && routed.phone) optOutFilter = { storeId: routed.storeId, phone: { $in: phoneVariants(routed.phone) } };
    else if (connection && routed.storeId && senderUserId) optOutFilter = { storeId: routed.storeId, whatsappUserId: senderUserId };
    else if (!connection && routed.phone) optOutFilter = { phone: { $in: phoneVariants(routed.phone) } };
    if (optOutFilter) await database.collection('customers').updateMany(
      optOutFilter,
      { $set: { whatsappOptIn: false, whatsappOptOutAt: receivedAt, whatsappConsentSource: 'whatsapp-keyword', updatedAt: receivedAt } }
    );
  } else if (routed.storeId && routed.customer && routed.phone && inboundText === 'START') {
    await database.collection('customers').updateOne(
      { storeId: routed.storeId, phone: routed.customer.phone },
      { $set: { whatsappOptIn: true, whatsappOptInAt: receivedAt, whatsappConsentSource: 'whatsapp-keyword', updatedAt: receivedAt }, $unset: { whatsappOptOutAt: '' } }
    );
  }
  await events.updateOne(
    { eventKey },
    { $setOnInsert: document, $set: { history: false, lastReceivedAt: receivedAt } },
    { upsert: true }
  );
  return true;
}

async function persistAppEcho(database, events, message, phoneNumberId, connection, receivedAt, expiresAt, valueContacts = [], { history = false } = {}) {
  const messageId = boundedString(message?.id, 256);
  const recipientUserId = businessScopedId(message?.to_user_id);
  if (!messageId || !phoneNumberId || !connectionIsActive(connection) || !connection?.storeId) return false;
  const payloadPhone = phoneForIdentity(message?.to, recipientUserId);
  const webhookContact = matchingWebhookContact(valueContacts, recipientUserId, payloadPhone);
  const initialUserId = recipientUserId || businessScopedId(webhookContact?.user_id);
  const contactPhone = phoneForContact(webhookContact, initialUserId);
  const syncedContact = await contactForStore(database, connection.storeId, { phone: phoneForIdentity(message?.to, initialUserId) || contactPhone, userId: initialUserId });
  const userId = initialUserId || businessScopedId(syncedContact?.userId);
  const recipient = phoneForIdentity(message?.to, userId) || contactPhone || phoneForIdentity(syncedContact?.phone, userId);
  if (!recipient && !userId) return false;
  const name = contactDisplayName(webhookContact) || syncedContact?.name || syncedContact?.username || '';
  await upsertWhatsAppContact(database, {
    storeId: connection.storeId,
    phoneNumberId,
    phone: recipient,
    userId,
    parentUserId: businessScopedId(webhookContact?.parent_user_id) || businessScopedId(syncedContact?.parentUserId),
    name,
    username: webhookContact?.profile?.username || webhookContact?.username || syncedContact?.username,
    receivedAt
  });
  const eventKey = 'outbound:' + messageId;
  const sentAt = timestampDate(message?.timestamp, receivedAt);
  await events.updateOne({ eventKey }, { $setOnInsert: {
    eventKey,
    eventType: 'outbound',
    source: history ? 'whatsapp-business-app-history' : 'whatsapp-business-app',
    phoneNumberId,
    messageId,
    ...(recipient ? { recipient } : {}),
    ...(userId ? { recipientUserId: userId } : {}),
    storeId: String(connection.storeId),
    ...(name ? { customerName: boundedString(name, 160) } : {}),
    ...(syncedContact?.username || webhookContact?.profile?.username ? { recipientUsername: boundedString(syncedContact?.username || webhookContact.profile.username, 160) } : {}),
    conversationId: conversationIdFor({ phone: recipient, userId, messageId }),
    content: messageContent(message),
    timestamp: boundedString(message?.timestamp, 32),
    messageTimestamp: sentAt,
    sentAt,
    createdAt: sentAt,
    deliveryStatus: 'sent',
    history,
    expiresAt
  } }, { upsert: true });
  return true;
}

async function persistHistory(database, events, value, phoneNumberId, connection, receivedAt, expiresAt) {
  if (!phoneNumberId || !connectionIsActive(connection) || !connection?.storeId) return { processed: 0, ignored: 0 };
  const ownNumber = digitsPhone(connection.displayPhoneNumber);
  let processed = 0;
  let ignored = 0;
  let operations = [];
  const contactCache = new Map();
  const cachedContact = async (phone, userId) => {
    const userKey = userId ? 'user:' + userId : '';
    const phoneKey = phone ? 'phone:' + phone : '';
    let contact;
    let cached = false;
    if (userKey && contactCache.has(userKey)) { contact = contactCache.get(userKey); cached = true; }
    if (!cached && phoneKey && contactCache.has(phoneKey)) { contact = contactCache.get(phoneKey); cached = true; }
    if (!cached) contact = await contactForStore(database, connection.storeId, { phone, userId });
    if (userKey) contactCache.set(userKey, contact || null);
    if (phoneKey) contactCache.set(phoneKey, contact || null);
    return contact;
  };
  const flush = async () => {
    await writeCollectionBatch(events, operations);
    operations = [];
  };
  const historyEchoes = Array.isArray(value?.message_echoes) ? value.message_echoes.slice(0, MAX_MESSAGES_PER_CHANGE) : [];
  for (const echo of historyEchoes) {
    const messageId = boundedString(echo?.id, 256);
    if (!messageId) { ignored += 1; continue; }
    const requestedUserId = businessScopedId(echo?.to_user_id);
    const phoneFromPayload = phoneForIdentity(echo?.to, requestedUserId);
    const webhookContact = matchingWebhookContact(value?.contacts, requestedUserId, phoneFromPayload);
    const resolvedUserId = requestedUserId || businessScopedId(webhookContact?.user_id);
    const explicitContactPhone = phoneForContact(webhookContact, resolvedUserId);
    const contact = await cachedContact(phoneForIdentity(echo?.to, resolvedUserId) || explicitContactPhone, resolvedUserId);
    const recipient = phoneForIdentity(echo?.to, resolvedUserId) || explicitContactPhone || phoneForIdentity(contact?.phone, resolvedUserId);
    const recipientUserId = resolvedUserId || businessScopedId(contact?.userId);
    if (!recipient && !recipientUserId) { ignored += 1; continue; }
    const sentAt = timestampDate(echo?.timestamp, receivedAt);
    const name = contactDisplayName(webhookContact) || contact?.name || contact?.username || '';
    const eventKey = 'outbound:' + messageId;
    operations.push({ updateOne: { filter: { eventKey }, update: { $setOnInsert: {
      eventKey,
      eventType: 'outbound',
      source: 'whatsapp-business-app-history',
      phoneNumberId,
      messageId,
      ...(recipient ? { recipient } : {}),
      ...(recipientUserId ? { recipientUserId } : {}),
      storeId: String(connection.storeId),
      ...(name ? { customerName: boundedString(name, 160) } : {}),
      ...(contact?.username || webhookContact?.profile?.username ? { recipientUsername: boundedString(contact?.username || webhookContact.profile.username, 160) } : {}),
      conversationId: conversationIdFor({ phone: recipient, userId: recipientUserId, messageId }),
      content: messageContent(echo),
      timestamp: boundedString(echo?.timestamp, 32),
      messageTimestamp: sentAt,
      sentAt,
      createdAt: sentAt,
      deliveryStatus: 'sent',
      history: true,
      expiresAt
    } }, upsert: true } });
    processed += 1;
    if (operations.length >= 500) await flush();
  }

  const chunks = Array.isArray(value?.history) ? value.history.slice(0, 100) : [];
  for (const chunk of chunks) {
    const metadata = chunk?.metadata || {};
    const progress = Number(metadata.progress);
    if (Number.isFinite(progress)) {
      const safeProgress = Math.max(0, Math.min(100, progress));
      const connections = database.collection('whatsapp_connections');
      if (safeProgress >= 100) {
        await connections.updateOne(
          { phoneNumberId, storeId: String(connection.storeId) },
          { $max: { historyProgress: safeProgress }, $set: { historyUpdatedAt: receivedAt, 'dataSync.history.status': 'completed', 'dataSync.history.completedAt': receivedAt } }
        );
      } else {
        await connections.updateOne(
          { phoneNumberId, storeId: String(connection.storeId), $or: [{ historyProgress: { $lt: 100 } }, { historyProgress: { $exists: false } }] },
          { $max: { historyProgress: safeProgress }, $set: { historyUpdatedAt: receivedAt, 'dataSync.history.status': 'syncing' } }
        );
      }
    }
    if (Array.isArray(chunk?.errors) && chunk.errors.some(error => Number(error?.code) === 2593109)) {
      await database.collection('whatsapp_connections').updateOne(
        { phoneNumberId, storeId: String(connection.storeId) },
        { $set: { historySharingStatus: 'declined', historyUpdatedAt: receivedAt, 'dataSync.history.status': 'declined', 'dataSync.history.declinedAt': receivedAt } }
      );
    }
    const threads = Array.isArray(chunk?.threads) ? chunk.threads.slice(0, MAX_MESSAGES_PER_CHANGE) : [];
    for (const thread of threads) {
      const threadUsername = boundedString(thread?.context?.username, 160);
      const messages = Array.isArray(thread?.messages) ? thread.messages.slice(0, MAX_MESSAGES_PER_CHANGE) : [];
      const threadUserId = businessScopedId(thread?.context?.user_id)
        || businessScopedId(messages.find(message => message?.from_user_id)?.from_user_id)
        || businessScopedId(messages.find(message => message?.to_user_id)?.to_user_id);
      const explicitThreadPhone = phoneForIdentity(thread?.context?.wa_id, threadUserId)
        || phoneForIdentity(thread?.context?.phone_number, threadUserId);
      // `thread.id` may itself be a numeric BSUID. Only interpret it as a phone when
      // Meta supplied no business-scoped user identity for the thread.
      const threadPhone = explicitThreadPhone || (!threadUserId ? digitsPhone(thread?.id) : '');
      for (const message of messages) {
        const messageId = boundedString(message?.id, 256);
        if (!messageId) { ignored += 1; continue; }
        const senderUserId = businessScopedId(message?.from_user_id) || threadUserId;
        const recipientUserId = businessScopedId(message?.to_user_id) || threadUserId;
        const from = phoneForIdentity(message?.from, senderUserId);
        const to = phoneForIdentity(message?.to, recipientUserId);
        const inboundFromUser = Boolean(message?.from_user_id);
        const outbound = Boolean((ownNumber && from === ownNumber) || (!from && !inboundFromUser && (to || recipientUserId)));
        let userId = outbound ? recipientUserId : senderUserId;
        const candidatePhone = threadPhone || phoneForIdentity(outbound ? to : from, userId);
        const contact = await cachedContact(candidatePhone, userId);
        const phone = candidatePhone || phoneForIdentity(contact?.phone, userId);
        userId = userId || businessScopedId(contact?.userId);
        if (!phone && !userId) { ignored += 1; continue; }
        const customerName = contact?.name || contact?.username || threadUsername;
        const createdAt = timestampDate(message?.timestamp, receivedAt);
        const eventType = outbound ? 'outbound' : 'message';
        const eventKey = outbound ? 'outbound:' + messageId : 'message:' + phoneNumberId + ':' + messageId;
        const document = {
          eventKey,
          eventType,
          source: 'whatsapp-business-app-history',
          phoneNumberId,
          messageId,
          ...(outbound ? (phone ? { recipient: phone } : {}) : (phone ? { sender: phone } : {})),
          ...(outbound ? (userId ? { recipientUserId: userId } : {}) : (userId ? { senderUserId: userId } : {})),
          storeId: String(connection.storeId),
          ...(customerName ? { customerName: boundedString(customerName, 160) } : {}),
          ...(threadUsername ? (outbound ? { recipientUsername: threadUsername } : { senderUsername: threadUsername }) : {}),
          conversationId: conversationIdFor({ phone, userId, messageId }),
          timestamp: boundedString(message?.timestamp, 32),
          messageTimestamp: createdAt,
          content: messageContent(message),
          history: true,
          historyContext: {
            status: boundedString(message?.history_context?.status, 32),
            phase: Number.isFinite(Number(metadata.phase)) ? Number(metadata.phase) : null,
            chunkOrder: Number.isFinite(Number(metadata.chunk_order)) ? Number(metadata.chunk_order) : null
          },
          ...(outbound ? { sentAt: createdAt } : { receivedAt }),
          createdAt,
          deliveryStatus: boundedString(message?.history_context?.status, 32) || (outbound ? 'sent' : 'received'),
          expiresAt
        };
        operations.push({ updateOne: { filter: { eventKey }, update: { $setOnInsert: document }, upsert: true } });
        processed += 1;
        if (operations.length >= 500) await flush();
      }
    }
  }
  await flush();
  return { processed, ignored };
}

async function persistContactSync(database, value, phoneNumberId, connection, receivedAt) {
  if (!phoneNumberId || !connectionIsActive(connection) || !connection?.storeId) return { processed: 0, ignored: 0 };
  const contacts = Array.isArray(value?.state_sync) ? value.state_sync.slice(0, MAX_MESSAGES_PER_CHANGE) : [];
  let processed = 0;
  let ignored = 0;
  let operations = [];
  const collection = database.collection('whatsapp_contacts');
  const flush = async () => {
    await writeCollectionBatch(collection, operations, { ordered: true });
    operations = [];
  };
  for (const item of contacts) {
    const contact = item?.contact || {};
    const userId = businessScopedId(contact.user_id);
    const phone = phoneForIdentity(contact.phone_number, userId);
    const action = boundedString(item?.action, 32).toLowerCase();
    if (!phone && !userId) { ignored += 1; continue; }
    const identity = userId ? { storeId: String(connection.storeId), userId } : { storeId: String(connection.storeId), phone };
    if (action === 'remove' || action === 'deleted') {
      operations.push({ deleteOne: { filter: identity } });
    } else {
      const name = boundedString(contact.full_name, 160).trim()
        || boundedString(contact.first_name, 160).trim()
        || boundedString(contact.username, 160).trim();
      operations.push({ updateOne: { filter: identity, update: { $set: {
        ...identity,
        ...(phone ? { phone } : {}),
        phoneNumberId,
        ...(userId ? { userId } : {}),
        ...(contact.parent_user_id ? { parentUserId: businessScopedId(contact.parent_user_id) } : {}),
        ...(name ? { name } : {}),
        ...(contact.username ? { username: boundedString(contact.username, 160) } : {}),
        updatedAt: receivedAt
      }, $setOnInsert: { createdAt: receivedAt } }, upsert: true } });
    }
    processed += 1;
    if (operations.length >= 500) await flush();
  }
  await flush();
  await database.collection('whatsapp_connections').updateOne(
    { phoneNumberId, storeId: String(connection.storeId) },
    { $set: { 'dataSync.contacts.status': 'received', 'dataSync.contacts.lastReceivedAt': receivedAt, contactsUpdatedAt: receivedAt } }
  );
  return { processed, ignored };
}

async function processAccountUpdate(database, entry, value, receivedAt) {
  const wabaId = boundedString(value?.waba_info?.waba_id || entry?.id, 128);
  const event = boundedString(value?.event, 64).toUpperCase();
  if (!wabaId || !event) return false;
  const connections = database.collection('whatsapp_connections');
  const numberOwners = database.collection('whatsapp_phone_number_owners');
  const reason = boundedString(value?.disconnection_info?.reason, 128);
  const initiatedBy = boundedString(value?.disconnection_info?.initiated_by, 32);
  if (event === 'PARTNER_REMOVED' || event === 'ACCOUNT_OFFBOARDED') {
    const update = {
      $set: {
        status: event === 'PARTNER_REMOVED' ? 'partner_removed' : 'account_offboarded',
        statusReason: reason || event,
        accountUpdateEvent: event,
        accountUpdateAt: receivedAt,
        accountUpdateInitiatedBy: initiatedBy,
        updatedAt: receivedAt
      },
      ...(event === 'PARTNER_REMOVED' ? { $unset: { accessTokenCiphertext: '', accessTokenIv: '', accessTokenTag: '', accessTokenEncryption: '' } } : {})
    };
    await Promise.all([
      connections.updateMany({ wabaId }, update),
      numberOwners.updateMany({ wabaId }, { $set: {
        status: event === 'PARTNER_REMOVED' ? 'partner_removed' : 'account_offboarded',
        statusReason: reason || event,
        accountUpdateEvent: event,
        accountUpdateAt: receivedAt,
        accountUpdateInitiatedBy: initiatedBy,
        updatedAt: receivedAt
      } })
    ]);
  } else if (event === 'ACCOUNT_RECONNECTED') {
    await connections.updateMany(
      { wabaId, accessTokenEncryption: 'aes-256-gcm-v1' },
      { $set: { status: 'connected', statusReason: '', accountUpdateEvent: event, accountUpdateAt: receivedAt, updatedAt: receivedAt } }
    );
    await connections.updateMany(
      { wabaId, accessTokenEncryption: { $ne: 'aes-256-gcm-v1' } },
      { $set: { status: 'reauthorization_required', statusReason: 'Reconnect the number in QuickCart Store settings', accountUpdateEvent: event, accountUpdateAt: receivedAt, updatedAt: receivedAt } }
    );
    await numberOwners.updateMany({ wabaId, status: { $in: ['account_offboarded', 'partner_removed'] } }, { $set: { status: 'reauthorization_required', statusReason: 'Reconnect the number in QuickCart Store settings', accountUpdateEvent: event, accountUpdateAt: receivedAt, updatedAt: receivedAt } });
  } else {
    const update = { $set: { accountUpdateEvent: event, accountUpdateAt: receivedAt, updatedAt: receivedAt } };
    await Promise.all([connections.updateMany({ wabaId }, update), numberOwners.updateMany({ wabaId }, update)]);
  }
  return true;
}

export function createWhatsAppWebhookHandlers({
  verifyToken = process.env.META_WHATSAPP_VERIFY_TOKEN || process.env.WHATSAPP_VERIFY_TOKEN,
  appSecret = process.env.META_APP_SECRET || process.env.WHATSAPP_APP_SECRET,
  db
} = {}) {
  return {
    verify(req, res) {
      const mode = req.query?.['hub.mode'];
      const token = req.query?.['hub.verify_token'];
      const challenge = req.query?.['hub.challenge'];
      if (!verifyToken) return res.status(503).type('text/plain').send('Webhook verification is not configured.');
      const validChallenge = typeof challenge === 'string' && /^[0-9]{1,512}$/.test(challenge);
      if (mode === 'subscribe' && safeEqualText(token, verifyToken) && validChallenge) {
        const safeChallenge = Array.from(challenge, digit => DECIMAL_DIGITS[digit.charCodeAt(0) - 48]).join('');
        return res.status(200).type('text/plain').send(safeChallenge);
      }
      return res.status(403).type('text/plain').send('Forbidden');
    },

    async receive(req, res) {
      if (!appSecret) return res.status(503).json({ error: 'Webhook signature verification is not configured.' });
      const rawBody = req.rawBody;
      const signature = req.get('x-hub-signature-256');
      if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(signature)) {
        return res.status(401).json({ error: 'Invalid webhook signature.' });
      }
      const expected = 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex');
      if (!safeEqualText(signature.toLowerCase(), expected)) return res.status(401).json({ error: 'Invalid webhook signature.' });

      if (typeof db !== 'function') return res.status(503).json({ error: 'Webhook event storage is not configured.' });
      const payload = req.body;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry) || payload.entry.length > MAX_ENTRIES) {
        return res.status(400).json({ error: 'Invalid WhatsApp webhook payload.' });
      }

      try {
        const database = await db();
        const events = database.collection('whatsapp_webhook_events');
        const receivedAt = new Date();
        const expiresAt = new Date(receivedAt.getTime() + EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
        let processed = 0;
        let ignored = 0;

        for (const entry of payload.entry) {
          if (!entry || typeof entry !== 'object' || !Array.isArray(entry.changes)) {
            ignored += 1;
            continue;
          }
          if (entry.changes.length > MAX_CHANGES_PER_ENTRY) return res.status(400).json({ error: 'Too many changes in a WhatsApp webhook entry.' });

          for (const change of entry.changes) {
            if (!change || !change.field || !change.value || typeof change.value !== 'object') {
              ignored += 1;
              continue;
            }
            const value = change.value;
            if (change.field === 'account_update') {
              if (await processAccountUpdate(database, entry, value, receivedAt)) processed += 1;
              else ignored += 1;
              continue;
            }

            const phoneNumberId = boundedString(value.metadata?.phone_number_id, 128);
            if (change.field === 'smb_app_state_sync') {
              const connection = await findConnection(database, phoneNumberId);
              const result = await persistContactSync(database, value, phoneNumberId, connection, receivedAt);
              processed += result.processed;
              ignored += result.ignored;
              continue;
            }
            if (change.field === 'history') {
              const connection = await findConnection(database, phoneNumberId);
              const result = await persistHistory(database, events, value, phoneNumberId, connection, receivedAt, expiresAt);
              processed += result.processed;
              ignored += result.ignored;
              continue;
            }
            if (change.field === 'smb_message_echoes') {
              const connection = await findConnection(database, phoneNumberId);
              const echoes = Array.isArray(value.message_echoes) ? value.message_echoes.slice(0, MAX_MESSAGES_PER_CHANGE) : [];
              for (const echo of echoes) {
                if (await persistAppEcho(database, events, echo, phoneNumberId, connection, receivedAt, expiresAt, value.contacts)) processed += 1;
                else ignored += 1;
              }
              continue;
            }
            if (change.field !== 'messages') {
              ignored += 1;
              continue;
            }
            const connection = await findConnection(database, phoneNumberId);
            const messages = Array.isArray(value.messages) ? value.messages.slice(0, MAX_MESSAGES_PER_CHANGE) : [];
            const statuses = Array.isArray(value.statuses) ? value.statuses.slice(0, MAX_MESSAGES_PER_CHANGE) : [];

            for (const message of messages) {
              if (await persistLiveMessage(database, events, message, phoneNumberId, connection, receivedAt, expiresAt, value.contacts)) processed += 1;
              else ignored += 1;
            }

            for (const status of statuses) {
              const messageId = boundedString(status?.id, 256);
              const state = boundedString(status?.status, 32);
              const recipient = digitsPhone(status?.recipient_id);
              const timestamp = boundedString(status?.timestamp, 32);
              if (!messageId || !state || !phoneNumberId) {
                ignored += 1;
                continue;
              }
              const eventKey = ['status', phoneNumberId, messageId, state, timestamp].join(':');
              const errors = Array.isArray(status.errors) ? status.errors.slice(0, 5).map(error => ({
                code: boundedString(String(error?.code ?? ''), 32),
                title: boundedString(error?.title, 256),
                message: boundedString(error?.message, 512)
              })) : [];
              await events.updateOne({ eventKey }, { $setOnInsert: {
                eventKey,
                eventType: 'status',
                phoneNumberId,
                messageId,
                recipient,
                status: state,
                timestamp,
                errors,
                receivedAt,
                expiresAt
              } }, { upsert: true });
              await events.updateMany(
                { eventType: 'outbound', phoneNumberId, messageId },
                { $set: { deliveryStatus: state, deliveryTimestamp: timestamp, deliveryErrors: errors, deliveryUpdatedAt: receivedAt } }
              );
              if (state === 'failed') {
                const outbound = await events.findOne({ eventType: 'outbound', phoneNumberId, messageId }, { projection: { eventKey: 1, notificationType: 1 } });
                if (outbound?.notificationType === 'seller_new_order' || String(outbound?.eventKey || '').startsWith('seller-order-created:')) {
                  const providerCode = String(errors[0]?.code || '').match(/^[A-Z0-9_-]{1,32}$/i)?.[0] || '';
                  await markNotificationDeliveryFailed(database, { key: outbound.eventKey, providerCode, now: () => receivedAt });
                }
              }
              processed += 1;
            }
          }
        }

        return res.status(200).json({ received: true, processed, ignored });
      } catch (error) {
        // Return a retryable response when durable storage fails; never acknowledge data
        // that has not been persisted. Do not log message bodies or webhook payloads.
        console.error('WhatsApp webhook event persistence failed:', error?.message || error);
        return res.status(500).json({ error: 'Unable to persist WhatsApp webhook events.' });
      }
    }
  };
}
