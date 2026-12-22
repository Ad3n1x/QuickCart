import { isWhatsAppCredentialEncryptionConfigured, encryptWhatsAppAccessToken } from "../services/whatsapp-credentials.js";
import { publicWhatsAppConnection } from "../services/whatsapp-connections.js";

const ID_PATTERN = /^[1-9][0-9]{4,31}$/;
const COEXISTENCE_SETUP_CODES = new Set([
  "WHATSAPP_INVALID_SIGNUP_CODE",
  "WHATSAPP_INVALID_SIGNUP_DATA",
  "WHATSAPP_INVALID_ACCESS_TOKEN",
  "WHATSAPP_PHONE_VERIFICATION_FAILED",
  "WHATSAPP_PHONE_ACCOUNT_MISMATCH",
  "WHATSAPP_COEXISTENCE_REQUIRED",
  "WHATSAPP_COEXISTENCE_NOT_CONFIRMED"
]);

function sendSetupError(res, error) {
  const code = String(error?.code || "");
  if (code === "WHATSAPP_ENCRYPTION_NOT_CONFIGURED") return res.status(503).json({ error: "WhatsApp credential encryption is not configured on the API service.", code });
  if (code === "WHATSAPP_EMBEDDED_SIGNUP_NOT_CONFIGURED") return res.status(503).json({ error: "The WhatsApp sender setup service is unavailable. Contact QuickCart support.", code });
  if (COEXISTENCE_SETUP_CODES.has(code)) return res.status(400).json({ error: error.message || "WhatsApp setup details could not be verified.", code });
  if (code === "WHATSAPP_CONNECTION_ALREADY_USED") return res.status(409).json({ error: "This WhatsApp number is already connected to another QuickCart store.", code });
  if (code === "WHATSAPP_CONNECTION_EXPIRED") return res.status(409).json({ error: error.message, code });
  if (code.startsWith("WHATSAPP_META") || code.startsWith("WHATSAPP_WEBHOOK") || code.startsWith("WHATSAPP_SYNC") || code === "WHATSAPP_GRAPH_VERSION_INVALID") {
    return res.status(502).json({ error: error.message || "Meta could not finish WhatsApp setup. Check the Meta app and webhook permissions, then try again.", code: code || "WHATSAPP_META_ONBOARDING_FAILED" });
  }
  console.error("WhatsApp seller connection failed:", code || error?.name || "REQUEST_FAILED");
  return res.status(503).json({ error: "WhatsApp could not be connected right now. Try again later.", code: "WHATSAPP_CONNECTION_FAILED" });
}

function initialSyncState() {
  return {
    requestedAt: null,
    contacts: { status: "not_requested" },
    history: { status: "not_requested" }
  };
}

async function requestInitialSync({ database, connections, connection, embeddedSignupService, accessToken, syncType }) {
  const path = "dataSync." + (syncType === "smb_app_state_sync" ? "contacts" : "history");
  const claimedAt = new Date();
  const claim = await connections.updateOne(
    { storeId: connection.storeId, phoneNumberId: connection.phoneNumberId, [path + ".status"]: "not_requested" },
    { $set: { [path + ".status"]: "requesting", [path + ".attemptedAt"]: claimedAt, "dataSync.requestedAt": connection.dataSync?.requestedAt || claimedAt } }
  );
  if (claim?.modifiedCount !== 1) return;
  try {
    const result = await embeddedSignupService.requestCoexistenceSync({ phoneNumberId: connection.phoneNumberId, accessToken, syncType });
    await connections.updateOne(
      { storeId: connection.storeId, phoneNumberId: connection.phoneNumberId, [path + ".status"]: "requesting" },
      { $set: { [path + ".status"]: "requested", [path + ".requestId"]: result.requestId, [path + ".requestedAt"]: new Date() } }
    );
  } catch (error) {
    const code = String(error?.code || "WHATSAPP_SYNC_FAILED").slice(0, 80);
    await connections.updateOne(
      { storeId: connection.storeId, phoneNumberId: connection.phoneNumberId, [path + ".status"]: "requesting" },
      { $set: { [path + ".status"]: "failed", [path + ".failureCode"]: code, [path + ".failedAt"]: new Date() } }
    );
    console.error("WhatsApp coexistence " + syncType + " sync request failed:", code);
  }
}

async function initiateInitialSync({ database, connections, connection, embeddedSignupService, accessToken }) {
  await Promise.all(["smb_app_state_sync", "history"].map(syncType => requestInitialSync({
    database,
    connections,
    connection,
    embeddedSignupService,
    accessToken,
    syncType
  })));
}

export function registerWhatsAppSettingsRoutes(app, { db, auth, getUserStore, embeddedSignupService, allowNewConnections = false }) {
  if (allowNewConnections && !embeddedSignupService) throw new TypeError("WhatsApp Embedded Signup service is required when seller connections are enabled.");

  app.get("/api/whatsapp/embedded-signup/config", auth, async (req, res) => {
    if (!allowNewConnections) return res.status(410).json({ error: "QuickCart uses a shared WhatsApp sender; sellers do not need to connect a WhatsApp Business account.", code: "WHATSAPP_SELLER_CONNECTIONS_DISABLED" });
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: "Store not found." });
      return res.json(embeddedSignupService.publicConfig());
    } catch (error) {
      console.error("WhatsApp Embedded Signup config lookup failed:", error?.code || error?.name || "REQUEST_FAILED");
      return res.status(503).json({ error: "WhatsApp connection settings are temporarily unavailable." });
    }
  });

  app.get("/api/whatsapp/connection", auth, async (req, res) => {
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: "Store not found." });
      const connection = await database.collection("whatsapp_connections").findOne({ storeId: store.id });
      return res.json(publicWhatsAppConnection(connection));
    } catch (error) {
      console.error("WhatsApp connection lookup failed:", error?.code || error?.name || "REQUEST_FAILED");
      return res.status(503).json({ error: "WhatsApp connection status is temporarily unavailable." });
    }
  });

  app.post("/api/whatsapp/connection", auth, async (req, res) => {
    if (!allowNewConnections) return res.status(410).json({ error: "QuickCart uses a shared WhatsApp sender; sellers do not need to connect a WhatsApp Business account.", code: "WHATSAPP_SELLER_CONNECTIONS_DISABLED" });
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: "Store not found." });
      if (!isWhatsAppCredentialEncryptionConfigured()) {
        return res.status(503).json({ error: "WhatsApp credential encryption is not configured on the API service.", code: "WHATSAPP_ENCRYPTION_NOT_CONFIGURED" });
      }
      const phoneNumberId = String(req.body?.phoneNumberId || "").trim();
      if (!ID_PATTERN.test(phoneNumberId)) return res.status(400).json({ error: "The selected WhatsApp phone number is invalid.", code: "WHATSAPP_INVALID_SIGNUP_DATA" });
      const connections = database.collection("whatsapp_connections");
      const phoneOwners = database.collection("whatsapp_phone_number_owners");
      const [existingConnectionOwner, existingNumberOwner] = await Promise.all([
        connections.findOne({ phoneNumberId, storeId: { $ne: store.id } }, { projection: { storeId: 1 } }),
        phoneOwners.findOne({ phoneNumberId, storeId: { $ne: store.id } }, { projection: { storeId: 1 } })
      ]);
      if (existingConnectionOwner || existingNumberOwner) return res.status(409).json({ error: "This WhatsApp number is already connected to another QuickCart store.", code: "WHATSAPP_CONNECTION_ALREADY_USED" });

      const currentConnection = await connections.findOne({ storeId: store.id });
      const completed = await embeddedSignupService.complete({
        code: req.body?.code,
        wabaId: req.body?.wabaId,
        phoneNumberId,
        businessId: req.body?.businessId,
        signupEvent: req.body?.signupEvent,
        isOnBizApp: req.body?.isOnBizApp === true
      });
      const token = encryptWhatsAppAccessToken(completed.accessToken);
      const samePhoneNumber = currentConnection?.phoneNumberId === completed.phoneNumberId;
      const requiresFreshOnboardingSync = ["account_offboarded", "partner_removed"].includes(String(currentConnection?.status || ""));
      const connection = {
        storeId: store.id,
        userId: req.user.sub,
        provider: "meta-whatsapp-cloud-api",
        connectionType: completed.connectionType,
        status: "connected",
        phoneNumberId: completed.phoneNumberId,
        wabaId: completed.wabaId,
        businessId: completed.businessId || "",
        displayPhoneNumber: completed.displayPhoneNumber,
        verifiedName: completed.verifiedName,
        ...token,
        tokenType: completed.tokenType || "bearer",
        connectedAt: completed.connectedAt,
        tokenExpiresAt: completed.tokenExpiresAt,
        dataSync: samePhoneNumber && !requiresFreshOnboardingSync && currentConnection?.dataSync ? currentConnection.dataSync : initialSyncState(),
        updatedAt: new Date()
      };
      if (currentConnection?.phoneNumberId && currentConnection.phoneNumberId !== completed.phoneNumberId) {
        await phoneOwners.updateOne(
          { phoneNumberId: currentConnection.phoneNumberId },
          { $set: {
            phoneNumberId: currentConnection.phoneNumberId,
            storeId: store.id,
            wabaId: currentConnection.wabaId || "",
            displayPhoneNumber: currentConnection.displayPhoneNumber || "",
            connectionType: currentConnection.connectionType || "whatsapp_business_app_coexistence",
            status: "superseded",
            updatedAt: new Date()
          }, $setOnInsert: { createdAt: currentConnection.connectedAt || new Date() } },
          { upsert: true }
        );
      }
      await connections.updateOne(
        { storeId: store.id },
        { $set: connection, $setOnInsert: { createdAt: completed.connectedAt } },
        { upsert: true }
      );
      await phoneOwners.updateOne(
        { phoneNumberId: completed.phoneNumberId },
        { $set: {
          phoneNumberId: completed.phoneNumberId,
          storeId: store.id,
          wabaId: completed.wabaId,
          displayPhoneNumber: completed.displayPhoneNumber,
          connectionType: completed.connectionType,
          status: "connected",
          updatedAt: new Date()
        }, $setOnInsert: { createdAt: completed.connectedAt } },
        { upsert: true }
      );

      // Meta permits one contacts sync and one history sync per coexistence onboarding.
      // Claim each operation durably before calling Graph API so a retried request cannot
      // accidentally repeat a one-time operation if the network outcome is ambiguous.
      await initiateInitialSync({
        database,
        connections,
        connection,
        embeddedSignupService,
        accessToken: completed.accessToken
      });
      const savedConnection = await connections.findOne({ storeId: store.id });
      return res.status(201).json(publicWhatsAppConnection(savedConnection || connection));
    } catch (error) {
      if (error?.code === 11000) return res.status(409).json({ error: "This WhatsApp number is already connected to another QuickCart store.", code: "WHATSAPP_CONNECTION_ALREADY_USED" });
      return sendSetupError(res, error);
    }
  });

  app.delete("/api/whatsapp/connection", auth, async (req, res) => {
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: "Store not found." });
      const connections = database.collection("whatsapp_connections");
      const connection = await connections.findOne({ storeId: store.id }, { projection: { phoneNumberId: 1 } });
      if (connection?.phoneNumberId) {
        await connections.updateOne(
          { storeId: store.id },
          {
            $set: { status: "locally_disconnected", statusReason: "Seller removed QuickCart access", disconnectedAt: new Date(), updatedAt: new Date() },
            $unset: { accessTokenCiphertext: "", accessTokenIv: "", accessTokenTag: "", accessTokenEncryption: "" }
          }
        );
        await Promise.all([
          database.collection("whatsapp_phone_number_owners").updateOne(
            { phoneNumberId: connection.phoneNumberId, storeId: store.id },
            { $set: { status: "locally_disconnected", updatedAt: new Date() } }
          ),
          database.collection("whatsapp_conversation_routes").deleteMany({ phoneNumberId: connection.phoneNumberId }),
          database.collection("whatsapp_contacts").deleteMany({ phoneNumberId: connection.phoneNumberId }),
          database.collection("whatsapp_webhook_events").deleteMany({ phoneNumberId: connection.phoneNumberId })
        ]);
      }
      return res.json({ disconnected: true, metaAccountDisconnected: false });
    } catch (error) {
      console.error("WhatsApp disconnection failed:", error?.code || error?.name || "REQUEST_FAILED");
      return res.status(503).json({ error: "WhatsApp could not be disconnected right now." });
    }
  });
}
