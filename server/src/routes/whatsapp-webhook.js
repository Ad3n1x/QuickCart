import { createHmac, timingSafeEqual } from 'node:crypto';

const DECIMAL_DIGITS = Object.freeze(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
const EVENT_RETENTION_DAYS = 30;
const MAX_ENTRIES = 1000;
const MAX_CHANGES_PER_ENTRY = 1000;

function safeEqualText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function boundedString(value, maxLength = 4096) {
  return typeof value === 'string' ? value.slice(0, maxLength) : '';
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
      filename: boundedString(media.filename, 256)
    };
  }
  return content;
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
            if (!change || change.field !== 'messages' || !change.value || typeof change.value !== 'object') {
              ignored += 1;
              continue;
            }
            const value = change.value;
            const phoneNumberId = boundedString(value.metadata?.phone_number_id, 128);
            const messages = Array.isArray(value.messages) ? value.messages : [];
            const statuses = Array.isArray(value.statuses) ? value.statuses : [];

            for (const message of messages) {
              const messageId = boundedString(message?.id, 256);
              const sender = boundedString(message?.from, 64);
              if (!messageId || !sender || !phoneNumberId) {
                ignored += 1;
                continue;
              }
              const eventKey = 'message:' + phoneNumberId + ':' + messageId;
              const phoneVariants = [sender, '+' + sender];
              if (sender.startsWith('234') && sender.length >= 13) phoneVariants.push('0' + sender.slice(3));
              const customers = database.collection('customers');
              const matchingCustomers = await customers
                .find({ phone: { $in: phoneVariants } }, { projection: { storeId: 1, name: 1, phone: 1 } })
                .limit(21).toArray();

              // Storefront checkout includes the order ID in its prefilled WhatsApp
              // message. Match both that order and the sender's verified phone before
              // assigning the shared-number conversation to a seller.
              const inboundBody = message?.type === 'text' ? boundedString(message?.text?.body, 4096) : '';
              const orderIdMatch = inboundBody.match(/\\bOrder ID:\\s*([a-z0-9-]{8,80})/i);
              const matchedOrder = orderIdMatch
                ? await database.collection('orders').findOne({ id: orderIdMatch[1], customerPhone: { $in: phoneVariants } }, { projection: { id: 1, storeId: 1, customerName: 1, customerPhone: 1 } })
                : null;
              const contextMessageId = boundedString(message?.context?.id, 256);
              const repliedToOutbound = contextMessageId ? await events.findOne(
                { eventType: 'outbound', phoneNumberId, messageId: contextMessageId, recipient: sender },
                { projection: { storeId: 1 } }
              ) : null;
              const routes = database.collection('whatsapp_conversation_routes');
              const existingRoute = await routes.findOne(
                { phoneNumberId, sender, updatedAt: { $gte: new Date(receivedAt.getTime() - 30 * 24 * 60 * 60 * 1000) } },
                { projection: { storeId: 1 } }
              );
              const matchingStores = [...new Set(matchingCustomers.map(customer => String(customer.storeId || '')).filter(Boolean))];
              const matchedStoreId = matchedOrder?.storeId
                ? String(matchedOrder.storeId)
                : repliedToOutbound?.storeId
                  ? String(repliedToOutbound.storeId)
                  : existingRoute?.storeId
                    ? String(existingRoute.storeId)
                    : matchingCustomers.length <= 20 && matchingStores.length === 1 ? matchingStores[0] : null;
              let matchedCustomer = matchedStoreId
                ? (matchingCustomers.find(customer => String(customer.storeId) === matchedStoreId)
                  || await customers.findOne({ storeId: matchedStoreId, phone: { $in: phoneVariants } }, { projection: { storeId: 1, name: 1, phone: 1 } }))
                : null;

              if (matchedStoreId) {
                await routes.updateOne(
                  { phoneNumberId, sender },
                  { $set: { phoneNumberId, sender, storeId: matchedStoreId, ...(matchedOrder?.id ? { lastOrderId: matchedOrder.id } : {}), updatedAt: receivedAt } },
                  { upsert: true }
                );
                if (!matchedCustomer) {
                  const customerRecord = { storeId: matchedStoreId, phone: sender, name: boundedString(matchedOrder?.customerName, 160) || 'WhatsApp customer', whatsappOptIn: false, createdAt: receivedAt, updatedAt: receivedAt };
                  await customers.updateOne({ storeId: matchedStoreId, phone: sender }, { $setOnInsert: customerRecord }, { upsert: true });
                  matchedCustomer = customerRecord;
                }
              }
              const inboundText = message?.type === 'text' ? boundedString(message?.text?.body, 128).trim().toUpperCase() : '';
              if (['STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].includes(inboundText)) {
                // A STOP to the shared platform number opts the sender out across every
                // matching store record, including when their number appears in multiple stores.
                await database.collection('customers').updateMany(
                  { phone: { $in: phoneVariants } },
                  { $set: { whatsappOptIn: false, whatsappOptOutAt: receivedAt, whatsappConsentSource: 'whatsapp-keyword', updatedAt: receivedAt } }
                );
              } else if (matchedStoreId && matchedCustomer && inboundText === 'START') {
                await database.collection('customers').updateOne(
                  { storeId: matchedStoreId, phone: matchedCustomer.phone },
                  { $set: { whatsappOptIn: true, whatsappOptInAt: receivedAt, whatsappConsentSource: 'whatsapp-keyword', updatedAt: receivedAt }, $unset: { whatsappOptOutAt: '' } }
                );
              }
              const document = {
                eventKey,
                eventType: 'message',
                phoneNumberId,
                messageId,
                sender,
                ...(matchedStoreId ? { storeId: matchedStoreId } : {}),
                ...(matchedCustomer?.name ? { customerName: boundedString(matchedCustomer.name, 160) } : {}),
                timestamp: boundedString(message.timestamp, 32),
                content: messageContent(message),
                contextMessageId: boundedString(message?.context?.id, 256),
                receivedAt,
                createdAt: receivedAt,
                expiresAt
              };
              await events.updateOne({ eventKey }, { $setOnInsert: document }, { upsert: true });
              processed += 1;
            }

            for (const status of statuses) {
              const messageId = boundedString(status?.id, 256);
              const state = boundedString(status?.status, 32);
              const recipient = boundedString(status?.recipient_id, 64);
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
              const document = {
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
              };
              await events.updateOne({ eventKey }, { $setOnInsert: document }, { upsert: true });
              await events.updateMany(
                { eventType: 'outbound', phoneNumberId, messageId },
                { $set: { deliveryStatus: state, deliveryTimestamp: timestamp, deliveryErrors: errors, deliveryUpdatedAt: receivedAt } }
              );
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
