import { createHash } from "node:crypto";
import { normalizeWhatsAppPhone } from "../services/whatsapp.js";
import { getWhatsAppConnection } from "../services/whatsapp-connections.js";

export function registerWhatsAppInboxRoutes(app, {
  db,
  auth,
  getUserStore,
  sendWhatsAppText,
  whatsappMessageRateLimit,
  sharedPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || "",
  sharedSenderConfigured = Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID)
}) {
app.get('/api/whatsapp/conversations', auth, async (req, res) => {
  try {
    const database = await db();
    const store = await getUserStore(database, req);
    if (!store) return res.status(404).json({ error: 'Store not found.' });
    const connectionRecord = await getWhatsAppConnection(database, store.id);
    const senderPhoneNumberIds = [...new Set([sharedPhoneNumberId, connectionRecord?.phoneNumberId].map(value => String(value || "").trim()).filter(Boolean))];
    const eventFilter = { storeId: store.id, eventType: { $in: ['message', 'outbound'] }, notificationType: { $ne: 'seller_new_order' } };
    if (senderPhoneNumberIds.length === 1) eventFilter.phoneNumberId = senderPhoneNumberIds[0];
    else if (senderPhoneNumberIds.length > 1) eventFilter.phoneNumberId = { $in: senderPhoneNumberIds };
    const events = senderPhoneNumberIds.length
      ? await database.collection('whatsapp_webhook_events').find(eventFilter).sort({ createdAt: -1 }).limit(250).toArray()
      : [];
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
      const sourcePhoneNumberId = String(event.phoneNumberId || '');
      const conversationId = userId
        ? 'user:' + createHash('sha256').update(String(store.id) + ':' + sourcePhoneNumberId + ':' + userId).digest('hex')
        : sourcePhoneNumberId + ':' + String(storedConversationId || (phone ? 'phone:' + phone : 'message:' + String(event.messageId || 'unknown')));
      const id = conversationId;
      if (!grouped.has(id)) grouped.set(id, { id, phoneNumberId: sourcePhoneNumberId, phone: '', userId: '', username: '', name: '', messages: [] });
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
        replyable: Boolean(conversation.phone && sharedSenderConfigured && sharedPhoneNumberId && conversation.phoneNumberId === sharedPhoneNumberId && replyWindowOpen),
        messages: conversation.messages.slice(-80),
        sender: sharedPhoneNumberId && conversation.phoneNumberId === sharedPhoneNumberId ? "quickcart_shared" : "legacy_seller_number",
        lastMessageAt: conversation.messages[conversation.messages.length - 1]?.timestamp || null
      });
    }
    conversations.sort((a, b) => new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0));
    return res.json({ conversations, sharedSender: { configured: Boolean(sharedSenderConfigured && sharedPhoneNumberId) } });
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
    if (!sharedSenderConfigured || !sharedPhoneNumberId) return res.status(503).json({ error: 'QuickCart shared WhatsApp sending is not configured.', code: 'WHATSAPP_NOT_CONFIGURED' });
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
      phoneNumberId: sharedPhoneNumberId,
      sender: phone,
      history: { $ne: true },
      messageTimestamp: { $gte: new Date(now.getTime() - 24 * 60 * 60 * 1000), $lte: now }
    }, { projection: { _id: 1 } });
    if (!recentInbound) {
      return res.status(403).json({ error: 'Free-form replies are only available within 24 hours of the customer\'s latest message. Order notifications use the approved order-update template.', code: 'WHATSAPP_SERVICE_WINDOW_CLOSED' });
    }
    const result = await sendWhatsAppText({ to: customer.phone, body: message });
    const senderPhoneNumberId = String(result?.phoneNumberId || sharedPhoneNumberId);
    if (senderPhoneNumberId !== sharedPhoneNumberId) throw Object.assign(new Error('WhatsApp message sender did not match the QuickCart shared number.'), { code: 'WHATSAPP_SHARED_SENDER_MISMATCH' });
    const outboundType = 'text';
    const sentAt = new Date();
    const recipient = normalizeWhatsAppPhone(result?.recipient || phone) || phone;
    const recipientUserId = String(whatsappContact?.userId || '');
    await database.collection('whatsapp_webhook_events').updateOne(
      { eventKey: 'outbound:' + result.messageId },
      { $setOnInsert: {
        eventKey: 'outbound:' + result.messageId,
        eventType: 'outbound',
        source: 'quickcart-shared-cloud-api',
        phoneNumberId: senderPhoneNumberId,
        messageId: result.messageId,
        recipient,
        ...(recipientUserId ? { recipientUserId } : {}),
        ...(whatsappContact?.username ? { recipientUsername: String(whatsappContact.username).slice(0, 160) } : {}),
        conversationId: recipientUserId ? 'user:' + recipientUserId : 'phone:' + recipient,
        storeId: String(store.id),
        content: { type: outboundType, text: message },
        messageTimestamp: sentAt,
        sentAt,
        createdAt: sentAt,
        deliveryStatus: 'sent',
        expiresAt: new Date(sentAt.getTime() + 30 * 24 * 60 * 60 * 1000)
      } },
      { upsert: true }
    );
    await database.collection('whatsapp_conversation_routes').updateOne(
      { phoneNumberId: senderPhoneNumberId, sender: recipient },
      { $set: { phoneNumberId: senderPhoneNumberId, sender: recipient, storeId: String(store.id), updatedAt: sentAt } },
      { upsert: true }
    );
    return res.status(202).json({ sent: true, messageId: result.messageId, sender: 'QuickCart' });
  } catch (error) {
    if (error?.code === 'WHATSAPP_NOT_CONFIGURED') return res.status(503).json({ error: 'QuickCart shared WhatsApp sending is not configured.', code: error.code });
    if (error?.code === 'WHATSAPP_SHARED_SENDER_MISMATCH') return res.status(502).json({ error: 'WhatsApp could not confirm QuickCart as the configured sender.', code: error.code });
    if (error?.code === 'WHATSAPP_PROVIDER_ERROR') return res.status(502).json({ error: 'Meta rejected the WhatsApp message.', providerCode: error.providerCode || undefined });
    console.error('WhatsApp message send failed:', error?.message || error);
    return res.status(502).json({ error: 'Unable to send the WhatsApp message.' });
  }
});

}
