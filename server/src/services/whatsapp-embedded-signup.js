const DEFAULT_GRAPH_VERSION = "v27.0";
const DEFAULT_EMBEDDED_SIGNUP_VERSION = "v5";
const META_GRAPH_BASE = "https://graph.facebook.com";
const ID_PATTERN = /^[1-9][0-9]{4,31}$/;
const CODE_PATTERN = /^[A-Za-z0-9._-]{20,4096}$/;

function setupError(message, code) {
  return Object.assign(new Error(message), { code });
}

function safeId(value, field) {
  const id = String(value || "").trim();
  if (!ID_PATTERN.test(id)) throw setupError("The WhatsApp setup returned an invalid " + field + ".", "WHATSAPP_INVALID_SIGNUP_DATA");
  return id;
}

function graphVersion(value) {
  const version = String(value || DEFAULT_GRAPH_VERSION).trim();
  if (!/^v[0-9]{1,3}\.[0-9]{1,2}$/.test(version)) throw setupError("WhatsApp Graph API version is invalid.", "WHATSAPP_GRAPH_VERSION_INVALID");
  return version;
}

async function responseJson(response, code = "WHATSAPP_META_ONBOARDING_FAILED") {
  let body;
  try { body = await response.json(); } catch { body = null; }
  if (!response?.ok || !body || body.error) {
    const status = Number(response?.status) || 502;
    throw Object.assign(new Error("Meta could not complete WhatsApp onboarding."), { code, status });
  }
  return body;
}

export function createWhatsAppEmbeddedSignupService({
  appId = process.env.META_APP_ID,
  appSecret = process.env.META_APP_SECRET || process.env.WHATSAPP_APP_SECRET,
  embeddedSignupConfigId = process.env.META_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID,
  graphApiVersion = process.env.WHATSAPP_GRAPH_API_VERSION || DEFAULT_GRAPH_VERSION,
  embeddedSignupVersion = process.env.META_WHATSAPP_EMBEDDED_SIGNUP_VERSION || DEFAULT_EMBEDDED_SIGNUP_VERSION,
  fetchImpl = globalThis.fetch,
  now = () => new Date()
} = {}) {
  const version = graphVersion(graphApiVersion);
  const signupVersion = String(embeddedSignupVersion || DEFAULT_EMBEDDED_SIGNUP_VERSION).trim();
  const validSignupVersion = signupVersion === DEFAULT_EMBEDDED_SIGNUP_VERSION;
  const configured = Boolean(
    String(appId || "").trim()
      && String(appSecret || "").trim()
      && String(embeddedSignupConfigId || "").trim()
      && validSignupVersion
      && typeof fetchImpl === "function"
  );

  async function getJson(url, accessToken) {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: "Bearer " + accessToken },
      signal: AbortSignal.timeout(15000)
    });
    return responseJson(response);
  }

  async function postJson(url, accessToken, body) {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + accessToken },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });
    return responseJson(response);
  }

  function graphUrl(path) {
    return new URL(META_GRAPH_BASE + "/" + version + "/" + path);
  }

  return {
    configured,
    publicConfig() {
      return configured
        ? { configured: true, appId: String(appId).trim(), configId: String(embeddedSignupConfigId).trim(), graphApiVersion: version, embeddedSignupVersion: signupVersion, launchExtras: { version: signupVersion } }
        : { configured: false };
    },

    async complete({ code, wabaId, phoneNumberId, businessId = "", signupEvent = "", isOnBizApp = false } = {}) {
      if (!configured) throw setupError("WhatsApp Business App onboarding is not configured.", "WHATSAPP_EMBEDDED_SIGNUP_NOT_CONFIGURED");
      const authCode = String(code || "").trim();
      if (!CODE_PATTERN.test(authCode)) throw setupError("The WhatsApp setup code is invalid or expired. Start setup again.", "WHATSAPP_INVALID_SIGNUP_CODE");
      const accountId = safeId(wabaId, "Messaging account ID");
      const numberId = safeId(phoneNumberId, "phone number ID");
      const businessAccountId = businessId ? safeId(businessId, "business ID") : "";
      if (signupEvent !== "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" || isOnBizApp !== true) {
        throw setupError("This signup did not confirm WhatsApp Business app + API coexistence. No number was connected.", "WHATSAPP_COEXISTENCE_REQUIRED");
      }

      const exchangeUrl = graphUrl("oauth/access_token");
      exchangeUrl.searchParams.set("client_id", String(appId).trim());
      exchangeUrl.searchParams.set("client_secret", String(appSecret).trim());
      exchangeUrl.searchParams.set("code", authCode);
      const exchanged = await responseJson(await fetchImpl(exchangeUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15000)
      }));
      const accessToken = String(exchanged.access_token || "").trim();
      if (!accessToken || accessToken.length > 8192) throw setupError("Meta did not return a valid WhatsApp business token.", "WHATSAPP_INVALID_ACCESS_TOKEN");

      const phoneUrl = graphUrl(encodeURIComponent(numberId));
      phoneUrl.searchParams.set("fields", "id,display_phone_number,verified_name,is_on_biz_app,platform_type");
      const phone = await getJson(phoneUrl, accessToken);
      if (String(phone.id || "") !== numberId || !String(phone.display_phone_number || "").trim()) {
        throw setupError("Meta did not confirm the selected WhatsApp phone number.", "WHATSAPP_PHONE_VERIFICATION_FAILED");
      }
      if (phone.is_on_biz_app !== true || String(phone.platform_type || "").toUpperCase() !== "CLOUD_API") {
        throw setupError("Meta did not confirm that this number is active on both WhatsApp Business app and Cloud API.", "WHATSAPP_COEXISTENCE_NOT_CONFIRMED");
      }

      const accountUrl = graphUrl(encodeURIComponent(accountId) + "/phone_numbers");
      accountUrl.searchParams.set("fields", "id,display_phone_number,verified_name");
      accountUrl.searchParams.set("limit", "100");
      const phoneList = await getJson(accountUrl, accessToken);
      const numberIsInAccount = Array.isArray(phoneList.data) && phoneList.data.some(item => String(item?.id || "") === numberId);
      if (!numberIsInAccount) throw setupError("The selected phone number is not part of the connected WhatsApp Messaging account.", "WHATSAPP_PHONE_ACCOUNT_MISMATCH");

      const subscribeUrl = graphUrl(encodeURIComponent(accountId) + "/subscribed_apps");
      const subscription = await postJson(subscribeUrl, accessToken, {});
      if (subscription.success !== true) throw setupError("Meta did not subscribe the connected WhatsApp Messaging account to QuickCart webhooks.", "WHATSAPP_WEBHOOK_SUBSCRIPTION_FAILED");

      const connectedAt = now();
      const expiresIn = Number(exchanged.expires_in);
      const dataAccessExpiresAt = Number(exchanged.data_access_expiration_time);
      let tokenExpiresAt = null;
      if (Number.isFinite(expiresIn) && expiresIn > 0) tokenExpiresAt = new Date(new Date(connectedAt).getTime() + expiresIn * 1000);
      else if (Number.isFinite(dataAccessExpiresAt) && dataAccessExpiresAt > 0) tokenExpiresAt = new Date(dataAccessExpiresAt * 1000);

      return {
        accessToken,
        wabaId: accountId,
        phoneNumberId: numberId,
        businessId: businessAccountId,
        displayPhoneNumber: String(phone.display_phone_number).trim().slice(0, 40),
        verifiedName: String(phone.verified_name || "").trim().slice(0, 160),
        connectedAt,
        tokenExpiresAt,
        tokenType: String(exchanged.token_type || "bearer").slice(0, 40),
        connectionType: "whatsapp_business_app_coexistence"
      };
    },

    async requestCoexistenceSync({ phoneNumberId, accessToken, syncType } = {}) {
      const numberId = safeId(phoneNumberId, "phone number ID");
      if (!accessToken || typeof accessToken !== "string" || accessToken.length > 8192) throw setupError("A valid WhatsApp business token is required for coexistence data sync.", "WHATSAPP_INVALID_ACCESS_TOKEN");
      if (!new Set(["smb_app_state_sync", "history"]).has(syncType)) throw setupError("Unsupported WhatsApp coexistence sync type.", "WHATSAPP_INVALID_SYNC_TYPE");
      const response = await postJson(graphUrl(encodeURIComponent(numberId) + "/smb_app_data"), accessToken, {
        messaging_product: "whatsapp",
        sync_type: syncType
      });
      const requestId = String(response.request_id || "").trim();
      if (!requestId || requestId.length > 256) throw setupError("Meta did not return a WhatsApp data-sync request ID.", "WHATSAPP_SYNC_INVALID_RESPONSE");
      return { requestId };
    }
  };
}
