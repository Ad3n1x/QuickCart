import { encryptWhatsAppCredential, decryptWhatsAppCredential, normalizeWhatsAppConnectionPhone } from '../services/whatsapp-credentials.js';

const GRAPH_VERSION = process.env.WHATSAPP_GRAPH_API_VERSION || 'v23.0';

export function registerWhatsAppConnectionRoutes(app, { db, auth, getUserStore, fetchImpl = globalThis.fetch }) {
  app.get('/api/whatsapp/connection', auth, async (req, res) => {
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: 'Store not found.' });
      const connection = await database.collection('whatsapp_connections').findOne(
        { storeId: store.id, status: 'connected' },
        { projection: { phoneNumberId: 1, displayPhoneNumber: 1, verifiedName: 1, connectedAt: 1, status: 1 } }
      );
      return res.json({
        connection: connection ? {
          status: connection.status,
          phoneNumberId: connection.phoneNumberId,
          displayPhoneNumber: connection.displayPhoneNumber,
          verifiedName: connection.verifiedName || '',
          connectedAt: connection.connectedAt
        } : null,
        savedStorePhone: store.vendorPhone || ''
      });
    } catch (error) {
      console.error('WhatsApp connection lookup failed:', error?.message || error);
      return res.status(500).json({ error: 'Unable to load the WhatsApp connection.' });
    }
  });

  app.post('/api/whatsapp/connection', auth, async (req, res) => {
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: 'Store not found.' });
      const accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
      const phoneNumberId = typeof req.body?.phoneNumberId === 'string' ? req.body.phoneNumberId.trim() : '';
      if (!accessToken || accessToken.length > 4096 || !/^\\d{5,32}$/.test(phoneNumberId)) {
        return res.status(400).json({ error: 'Provide a valid WhatsApp access token and phone number ID.' });
      }
      if (typeof fetchImpl !== 'function') return res.status(503).json({ error: 'WhatsApp verification is unavailable.' });
      const response = await fetchImpl(`https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`, {
        headers: { Authorization: 'Bearer ' + accessToken },
        signal: AbortSignal.timeout(12000)
      });
      const metadata = await response.json().catch(() => null);
      if (!response.ok || !metadata?.display_phone_number) {
        return res.status(422).json({ error: 'Meta could not verify this WhatsApp Business number. Check the token and phone number ID.' });
      }
      const connectedPhone = normalizeWhatsAppConnectionPhone(metadata.display_phone_number);
      const savedPhone = normalizeWhatsAppConnectionPhone(store.vendorPhone);
      if (!savedPhone || !connectedPhone || connectedPhone !== savedPhone) {
        return res.status(409).json({ error: 'The connected WhatsApp number must match this store’s saved phone number.', code: 'WHATSAPP_STORE_PHONE_MISMATCH' });
      }
      const connections = database.collection('whatsapp_connections');
      await connections.createIndex({ phoneNumberId: 1 }, { unique: true, partialFilterExpression: { status: 'connected' }, name: 'uniq_connected_whatsapp_phone_number' });
      await connections.createIndex({ storeId: 1 }, { unique: true, name: 'uniq_whatsapp_connection_store' });
      const existing = await connections.findOne({ phoneNumberId, status: 'connected', storeId: { $ne: store.id } });
      if (existing) return res.status(409).json({ error: 'This WhatsApp Business number is already connected to another store.', code: 'WHATSAPP_NUMBER_ALREADY_ASSIGNED' });
      const encryptedAccessToken = encryptWhatsAppCredential(accessToken);
      const connectedAt = new Date();
      await connections.updateOne(
        { storeId: store.id },
        { $set: {
          storeId: store.id,
          phoneNumberId,
          displayPhoneNumber: metadata.display_phone_number,
          verifiedName: typeof metadata.verified_name === 'string' ? metadata.verified_name.slice(0, 160) : '',
          encryptedAccessToken,
          graphVersion: GRAPH_VERSION,
          status: 'connected',
          connectedAt,
          updatedAt: connectedAt
        } },
        { upsert: true }
      );
      return res.status(200).json({
        connected: true,
        connection: { status: 'connected', phoneNumberId, displayPhoneNumber: metadata.display_phone_number, verifiedName: metadata.verified_name || '', connectedAt }
      });
    } catch (error) {
      if (error?.code === 11000) return res.status(409).json({ error: 'This WhatsApp number or store already has a connection. Refresh and try again.', code: 'WHATSAPP_CONNECTION_CONFLICT' });
      if (error?.code === 'WHATSAPP_ENCRYPTION_NOT_CONFIGURED' || error?.code === 'WHATSAPP_ENCRYPTION_KEY_INVALID') {
        return res.status(503).json({ error: 'WhatsApp credential encryption is not configured on the server.' });
      }
      console.error('WhatsApp connection setup failed:', error?.message || error);
      return res.status(500).json({ error: 'Unable to connect this WhatsApp Business number.' });
    }
  });

  app.delete('/api/whatsapp/connection', auth, async (req, res) => {
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: 'Store not found.' });
      await database.collection('whatsapp_connections').updateOne(
        { storeId: store.id, status: 'connected' },
        { $set: { status: 'disconnected', disconnectedAt: new Date(), updatedAt: new Date() }, $unset: { encryptedAccessToken: '' } }
      );
      return res.json({ disconnected: true });
    } catch (error) {
      console.error('WhatsApp disconnect failed:', error?.message || error);
      return res.status(500).json({ error: 'Unable to disconnect WhatsApp.' });
    }
  });
}

export async function getWhatsAppCredentialsForStore(database, storeId) {
  const connection = await database.collection('whatsapp_connections').findOne({ storeId, status: 'connected' });
  if (connection?.encryptedAccessToken) {
    return {
      accessToken: decryptWhatsAppCredential(connection.encryptedAccessToken),
      phoneNumberId: connection.phoneNumberId,
      graphVersion: connection.graphVersion || GRAPH_VERSION
    };
  }
  if (process.env.WHATSAPP_DEFAULT_STORE_ID === String(storeId) && process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) {
    return { accessToken: process.env.WHATSAPP_ACCESS_TOKEN, phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID, graphVersion: GRAPH_VERSION };
  }
  return null;
}
