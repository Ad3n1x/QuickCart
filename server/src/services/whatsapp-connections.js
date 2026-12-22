import { decryptWhatsAppAccessToken } from "./whatsapp-credentials.js";
import { createWhatsAppMessageSender } from "./whatsapp.js";

const SELLER_CONNECTION_TYPE = "whatsapp_business_app_coexistence";
const INACTIVE_STATUSES = new Set(["locally_disconnected", "account_offboarded", "partner_removed", "reauthorization_required"]);

export async function getWhatsAppConnection(database, storeId) {
  if (!database || !storeId) return null;
  return database.collection("whatsapp_connections").findOne({ storeId: String(storeId) });
}

export function publicWhatsAppConnection(connection) {
  if (!connection) {
    return {
      connected: false,
      connectionType: null,
      displayPhoneNumber: "",
      connectedAt: null,
      tokenExpiresAt: null,
      status: "not_connected",
      sync: null
    };
  }
  const expired = Boolean(connection.tokenExpiresAt && new Date(connection.tokenExpiresAt).getTime() <= Date.now());
  const storedStatus = String(connection.status || "connected");
  const status = storedStatus === "connected" && expired ? "reauthorization_required" : storedStatus;
  return {
    connected: status === "connected",
    connectionType: connection.connectionType || SELLER_CONNECTION_TYPE,
    displayPhoneNumber: String(connection.displayPhoneNumber || ""),
    verifiedName: String(connection.verifiedName || ""),
    connectedAt: connection.connectedAt || null,
    tokenExpiresAt: connection.tokenExpiresAt || null,
    status,
    statusReason: String(connection.statusReason || ""),
    historySharingStatus: String(connection.historySharingStatus || ""),
    historyProgress: Number.isFinite(Number(connection.historyProgress)) ? Number(connection.historyProgress) : null,
    sync: connection.dataSync ? {
      contacts: String(connection.dataSync.contacts?.status || "not_requested"),
      history: String(connection.dataSync.history?.status || "not_requested"),
      requestedAt: connection.dataSync.requestedAt || null,
      historyProgress: Number.isFinite(Number(connection.historyProgress)) ? Number(connection.historyProgress) : null
    } : null
  };
}

export function createStoreScopedWhatsAppSender({
  db,
  legacySender,
  requireConnection = false,
  graphApiVersion = process.env.WHATSAPP_GRAPH_API_VERSION || "v27.0",
  fetchImpl = globalThis.fetch,
  encryptionKey
} = {}) {
  if (typeof legacySender !== "function") throw new TypeError("A legacy WhatsApp sender is required.");

  async function resolve(payload) {
    if (payload?.useSharedSender === true || !payload?.storeId) return legacySender;
    if (typeof db !== "function") {
      if (requireConnection) throw Object.assign(new Error("Connect a WhatsApp Business app number in Store settings before replying from the seller inbox."), { code: "WHATSAPP_SELLER_CONNECTION_REQUIRED" });
      return legacySender;
    }
    const database = await db();
    const connection = await getWhatsAppConnection(database, payload.storeId);
    if (!connection) {
      if (requireConnection) throw Object.assign(new Error("Connect a WhatsApp Business app number in Store settings before replying from the seller inbox."), { code: "WHATSAPP_SELLER_CONNECTION_REQUIRED" });
      return legacySender;
    }
    const status = String(connection.status || "connected");
    if (status !== "connected" || INACTIVE_STATUSES.has(status)) {
      if (requireConnection) {
        const code = status === "reauthorization_required" ? "WHATSAPP_CONNECTION_EXPIRED" : "WHATSAPP_SELLER_CONNECTION_REQUIRED";
        throw Object.assign(new Error(status === "locally_disconnected"
          ? "Reconnect this WhatsApp Business number in Store settings before replying from the seller inbox."
          : status === "reauthorization_required"
            ? "This store's WhatsApp connection has expired. Reconnect WhatsApp Business in Store settings."
            : "This store's WhatsApp connection is inactive. Reconnect WhatsApp Business in Store settings."), { code });
      }
      return legacySender;
    }
    if (connection.tokenExpiresAt && new Date(connection.tokenExpiresAt).getTime() <= Date.now()) {
      if (requireConnection) throw Object.assign(new Error("This store's WhatsApp connection has expired. Reconnect WhatsApp Business in Store settings."), { code: "WHATSAPP_CONNECTION_EXPIRED" });
      return legacySender;
    }
    const accessToken = decryptWhatsAppAccessToken(connection, encryptionKey);
    const sender = createWhatsAppMessageSender({ accessToken, phoneNumberId: connection.phoneNumberId, graphVersion: graphApiVersion, fetchImpl });
    return Object.assign(async message => ({ ...await sender(message), phoneNumberId: connection.phoneNumberId, connectionType: connection.connectionType }), {
      sendTemplateMessage: async message => ({ ...await sender.sendTemplateMessage(message), phoneNumberId: connection.phoneNumberId, connectionType: connection.connectionType })
    });
  }

  const sendText = async payload => {
    const sender = await resolve(payload);
    const { useSharedSender, ...message } = payload || {};
    const result = await sender(message);
    if (result.phoneNumberId || !payload?.storeId || payload?.useSharedSender === true) return result;
    return { ...result, phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || "" };
  };
  sendText.sendTemplateMessage = async payload => {
    const sender = await resolve(payload);
    const { useSharedSender, ...message } = payload || {};
    const result = await sender.sendTemplateMessage(message);
    if (result.phoneNumberId || !payload?.storeId || payload?.useSharedSender === true) return result;
    return { ...result, phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || "" };
  };
  return sendText;
}
