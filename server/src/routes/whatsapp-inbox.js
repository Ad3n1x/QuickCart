import { createHash } from "node:crypto";
import { normalizeWhatsAppPhone } from "../services/whatsapp.js";
import { getWhatsAppConnection, publicWhatsAppConnection } from "../services/whatsapp-connections.js";

export function registerWhatsAppInboxRoutes(app, { db, auth, getUserStore, sendWhatsAppText, whatsappMessageRateLimit }) {
app.get('/api/whatsapp/conversations', auth, async (req, res) => {
  try {
    const database = await db();
    const store = await getUserStore(database, req);
    if (!store) return res.status(404).json({ error: 'Store not found.' });
    const connectionRecord = await getWhatsAppConnection(database, store.id);
    const eventFilter = { storeId: store.id, eventType: { $in: ['message', 'outbound'] } };
    if (connectionRecord?.phoneNumberId) eventFilter.phoneNumberId = connectionRecord.phoneNumberId;
    const events = await database.collection('whatsapp_webhook_events')
      .find(eventFilter).sort({ createdAt: -1 }).limit(250).toArray();
    const grouped = new Map();
    const eventTime = event => {
      if (event?.messageTimestamp) {
        const date = new Date(event.messageTimestamp);
        if (Number.isFinite(date.getTime())) return date;
      }
      const stamp = String(event?.timestamp || '');
      if (/^\d{10,13}$/.test(stamp)) {
        const date = new Date(stamp.length === 10 ? Number(stamp) * 1000 : Number(stamp));
        if (Number.isFinite(date.getTime())) return date;
      }
      return new Date(event.createdAt || event.receivedAt || event.sentAt || 0);
    };
    for (const event of events) {
      const inbound = event.eventType === 'message';
      const phone = String(inbound ? event.sender || '' : event.recipient || '').replace(/\D/g, '');
      const eventUserId = String(inbound ? event.senderUserId || '' : event.recipientUserId || '');
      const storedConversationId = String(event.conversationId || '');
      const userId = eventUserId || (storedConversationId.startsWith('user:') ? storedConversationId.slice(5) : '');
      const id = userId
        ? 'user:' + createHash('sha256').update(String(store.id) + ':' + userId).digest('hex')
        : String(storedConversationId || (phone ? 'phone:' + phone : 'message:' + String(event.messageId || 'unknown')));
      if (!grouped.has(id)) grouped.set(id, { id, phone: '', userId: '', username: '', name: '', messages: [] });
      const conversation = grouped.get(id);
      if (phone) conversation.phone = phone;
      if (userId) conversation.userId = userId;
      const username = String(inbound ? event.senderUsername || '' : event.recipientUsername || '');
      if (username) conversation.username = username;
      if (event.customerName && (!conversation.name || event.customerName !== 'WhatsApp customer')) conversation.name = String(event.customerName).slice(0, 160);
      conversation.messages.push({
        id: event.messageId,
        direction: inbound ? 'inbound' : 'outbound',
        body: typeof event.content?.text === 'string' ? event.content.text : event.content?.type === 'interactive' ? (event.content.interactiveReply?.title || 'Interactive message') : '[' + String(event.content?.type || 'message') + ']',
        type: event.content?.type || 'text',
        timestamp: eventTime(event),
        deliveryStatus: event.deliveryStatus || (inbound ? 'received' : 'sent'),
        history: event.history === true,
        errors: event.deliveryErrors || []
      });
    }
    const conversations = [];
    for (const conversation of grouped.values()) {
      const variants = conversation.phone ? [conversation.phone, '+' + conversation.phone] : [];
      if (conversation.phone.startsWith('234') && conversation.phone.length >= 13) variants.push('0' + conversation.phone.slice(3));
      const [customer, whatsappContact] = await Promise.all([
        variants.length ? database.collection('customers').findOne({ storeId: store.id, phone: { $in: variants } }, { projection: { name: 1, whatsappOptIn: 1 } }) : null,
        conversation.userId
          ? database.collection('whatsapp_contacts').findOne({ storeId: String(store.id), userId: conversation.userId }, { projection: { name: 1, username: 1, phone: 1 } })
          : variants.length ? database.collection('whatsapp_contacts').findOne({ storeId: String(store.id), phone: conversation.phone }, { projection: { name: 1, username: 1, phone: 1 } }) : null
      ]);
      if (!conversation.phone && whatsappContact?.phone) conversation.phone = String(whatsappContact.phone).replace(/\D/g, '');
      if (!conversation.username) conversation.username = String(whatsappContact?.username || '');
      conversation.name = customer?.name || whatsappContact?.name || conversation.name || conversation.username || 'WhatsApp customer';
      conversation.messages.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
      const lastInbound = [...conversation.messages].reverse().find(message => message.direction === 'inbound' && message.history !== true);
      const age = lastInbound ? Date.now() - new Date(lastInbound.timestamp).getTime() : Number.POSITIVE_INFINITY;
      const replyWindowOpen = Boolean(lastInbound && age >= 0 && age < 24 * 60 * 60 * 1000);
      conversations.push({
        id: conversation.id,
        phone: conversation.phone,
        username: conversation.username,
        name: conversation.name,
        whatsappOptIn: customer?.whatsappOptIn === true,
        replyWindowOpen,
        replyable: Boolean(conversation.phone && publicWhatsAppConnection(connectionRecord).connected && replyWindowOpen),
        messages: conversation.messages.slice(-80),
        lastMessageAt: conversation.messages[conversation.messages.length - 1]?.timestamp || null
      });
    }
    conversations.sort((a, b) => new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0));
    return res.json({ conversations, connection: publicWhatsAppConnection(connectionRecord) });
  } catch (error) {
    console.error('WhatsApp inbox load failed:', error?.message || error);
    return res.status(500).json({ error: 'Unable to load WhatsApp conversations.' });
  }
});

app.post('/api/whatsapp/messages', auth, whatsappMessageRateLimit, async (req, res) => {
  try {
    const database = await db();
    const store = await getUserStore(database, req);
    if (!store) return res.status(404).json({ error: 'Store not found.' });
    const sellerConnection = await getWhatsAppConnection(database, store.id);
    const sellerConnectionStatus = publicWhatsAppConnection(sellerConnection);
    if (!sellerConnectionStatus.connected) return res.status(409).json({ error: 'Connect or reconnect a WhatsApp Business app number in Store settings before replying from the seller inbox.', code: 'WHATSAPP_SELLER_CONNECTION_REQUIRED' });
    const rawPhone = String(req.body?.to || '').trim();
    const phone = normalizeWhatsAppPhone(rawPhone);
    const message = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (!/^\d{8,15}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid international WhatsApp number.' });
    if (!message || message.length > 4096) return res.status(400).json({ error: 'Message text must contain between 1 and 4096 characters.' });

    const variants = [phone, '+' + phone];
    if (phone.startsWith('234') && phone.length === 13) variants.push('0' + phone.slice(3));
    const customer = await database.collection('customers').findOne({ storeId: store.id, phone: { $in: variants } }, { projection: { phone: 1, whatsappOptIn: 1 } });
    if (!customer) return res.status(404).json({ error: 'Customer not found in this store.' });
    const whatsappContact = await database.collection('whatsapp_contacts').findOne({ storeId: String(store.id), phone: { $in: variants } }, { projection: { userId: 1, username: 1 } });
    const now = new Date();
    const recentInbound = await database.collection('whatsapp_webhook_events').findOne({
      storeId: store.id,
      eventType: 'message',
      phoneNumberId: sellerConnection.phoneNumberId,
      sender: phone,
      history: { $ne: true },
      messageTimestamp: { $gte: new Date(now.getTime() - 24 * 60 * 60 * 1000), $lte: now }
    }, { projection: { _id: 1 } });
    if (!recentInbound) {
      return res.status(403).json({ error: 'Free-form replies are only available within 24 hours of the customer\'s latest message. Order notifications use the approved order-update template.', code: 'WHATSAPP_SERVICE_WINDOW_CLOSED' });
    }
    const result = await sendWhatsAppText({ storeId: store.id, to: customer.phone, body: message });
    const outboundType = 'text';
    const sentAt = new Date();
    const recipient = result.recipient || phone;
    const recipientUserId = String(whatsappContact?.userId || '');
    await database.collection('whatsapp_webhook_events').updateOne(
      { eventKey: 'outbound:' + result.messageId },
      { $setOnInsert: {
        eventKey: 'outbound:' + result.messageId,
        eventType: 'outbound',
        source: 'quickcart-cloud-api',
        phoneNumberId: result.phoneNumberId || '',
        messageId: result.messageId,
        recipient,
        ...(recipientUserId ? { recipientUserId } : {}),
        ...(whatsappContact?.username ? { recipientUsername: String(whatsappContact.username).slice(0, 160) } : {}),
        conversationId: recipientUserId ? 'user:' + recipientUserId : 'phone:' + recipient,
        storeId: store.id,
        content: { type: outboundType, text: message },
        messageTimestamp: sentAt,
        sentAt,
        createdAt: sentAt,
        deliveryStatus: 'sent',
        expiresAt: new Date(sentAt.getTime() + 30 * 24 * 60 * 60 * 1000)
      } },
      { upsert: true }
    );
    return res.status(202).json({ sent: true, messageId: result.messageId });
  } catch (error) {
    if (error?.code === 'WHATSAPP_NOT_CONFIGURED') return res.status(503).json({ error: 'WhatsApp Cloud API credentials are not configured.' });
    if (error?.code === 'WHATSAPP_SELLER_CONNECTION_REQUIRED') return res.status(409).json({ error: error.message, code: error.code });
    if (error?.code === 'WHATSAPP_CONNECTION_EXPIRED') return res.status(503).json({ error: error.message, code: error.code });
    if (error?.code === 'WHATSAPP_CREDENTIAL_DECRYPT_FAILED' || error?.code === 'WHATSAPP_ENCRYPTION_NOT_CONFIGURED') return res.status(503).json({ error: 'WhatsApp connection needs to be reset in Store settings.', code: error.code });
    if (error?.code === 'WHATSAPP_PROVIDER_ERROR') return res.status(502).json({ error: 'Meta rejected the WhatsApp message.', providerCode: error.providerCode || undefined });
    console.error('WhatsApp message send failed:', error?.message || error);
    return res.status(502).json({ error: 'Unable to send the WhatsApp message.' });
  }
});

}
