import test from "node:test";
import assert from "node:assert/strict";
import { createWhatsAppEmbeddedSignupService } from "../../server/src/services/whatsapp-embedded-signup.js";

const ids = { wabaId: "123456789012345", phoneNumberId: "198765432109876", businessId: "112233445566778" };
function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}
function graphService(fetchImpl, options = {}) {
  return createWhatsAppEmbeddedSignupService({
    appId: "meta-app-id",
    appSecret: "meta-app-secret",
    embeddedSignupConfigId: "embedded-config-id",
    graphApiVersion: "v27.0",
    fetchImpl,
    now: () => new Date("2026-12-18T00:00:00.000Z"),
    ...options
  });
}

test("publishes only the v5 launch config and current Graph API version", () => {
  const service = graphService(async () => jsonResponse({}));
  assert.deepEqual(service.publicConfig(), {
    configured: true,
    appId: "meta-app-id",
    configId: "embedded-config-id",
    graphApiVersion: "v27.0",
    embeddedSignupVersion: "v5",
    launchExtras: { version: "v5" }
  });
  assert.equal(createWhatsAppEmbeddedSignupService({ appId: "a", appSecret: "b", embeddedSignupConfigId: "c", embeddedSignupVersion: "v3" }).configured, false);
});

test("exchanges the one-time code, verifies coexistence and account ownership, then subscribes the Messaging account", async () => {
  const calls = [];
  const service = graphService(async (url, options) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, options });
    if (parsed.pathname.endsWith("/oauth/access_token")) return jsonResponse({ access_token: "seller-business-token", token_type: "bearer", expires_in: 86400 });
    if (parsed.pathname.endsWith("/" + ids.phoneNumberId)) return jsonResponse({ id: ids.phoneNumberId, display_phone_number: "+234 801 234 5678", verified_name: "Seller One", is_on_biz_app: true, platform_type: "CLOUD_API" });
    if (parsed.pathname.endsWith("/" + ids.wabaId + "/phone_numbers")) return jsonResponse({ data: [{ id: ids.phoneNumberId }] });
    if (parsed.pathname.endsWith("/" + ids.wabaId + "/subscribed_apps")) return jsonResponse({ success: true });
    throw new Error("Unexpected Graph request " + parsed.pathname);
  });
  const result = await service.complete({
    code: "authorization-code-abcdefghijklmnopqrstuvwxyz",
    ...ids,
    signupEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
    isOnBizApp: true
  });
  assert.equal(result.accessToken, "seller-business-token");
  assert.equal(result.connectionType, "whatsapp_business_app_coexistence");
  assert.equal(result.phoneNumberId, ids.phoneNumberId);
  assert.equal(result.displayPhoneNumber, "+234 801 234 5678");
  assert.equal(result.tokenExpiresAt.toISOString(), "2026-12-19T00:00:00.000Z");
  assert.equal(calls.length, 4);
  assert.equal(calls[0].url.searchParams.get("code"), "authorization-code-abcdefghijklmnopqrstuvwxyz");
  assert.equal(calls.some(call => call.url.pathname.endsWith("/register")), false, "coexistence must skip phone registration");
  assert.equal(calls.some(call => call.url.searchParams.has("grant_type")), false, "do not attempt a user-token exchange on a business token");
  assert.equal(calls.at(-1).url.pathname.endsWith("/subscribed_apps"), true);
  assert.equal(calls.at(-1).options.method, "POST");
});

test("fails closed if the session is not explicitly confirmed as Business app coexistence", async () => {
  let calls = 0;
  const service = graphService(async () => { calls += 1; return jsonResponse({}); });
  await assert.rejects(service.complete({ code: "authorization-code-abcdefghijklmnopqrstuvwxyz", ...ids, signupEvent: "FINISH", isOnBizApp: false }), { code: "WHATSAPP_COEXISTENCE_REQUIRED" });
  assert.equal(calls, 0);
});

test("rejects a Cloud API-only phone and a phone outside the selected Messaging account", async () => {
  const standardOnly = graphService(async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/oauth/access_token")) return jsonResponse({ access_token: "seller-business-token" });
    return jsonResponse({ id: ids.phoneNumberId, display_phone_number: "+2348012345678", is_on_biz_app: false, platform_type: "CLOUD_API" });
  });
  await assert.rejects(standardOnly.complete({ code: "authorization-code-abcdefghijklmnopqrstuvwxyz", ...ids, signupEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", isOnBizApp: true }), { code: "WHATSAPP_COEXISTENCE_NOT_CONFIRMED" });

  const wrongAccount = graphService(async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/oauth/access_token")) return jsonResponse({ access_token: "seller-business-token" });
    if (parsed.pathname.endsWith("/" + ids.phoneNumberId)) return jsonResponse({ id: ids.phoneNumberId, display_phone_number: "+2348012345678", is_on_biz_app: true, platform_type: "CLOUD_API" });
    if (parsed.pathname.endsWith("/" + ids.wabaId + "/phone_numbers")) return jsonResponse({ data: [{ id: "100000000000000" }] });
    throw new Error("Subscription should not happen for a mismatched account");
  });
  await assert.rejects(wrongAccount.complete({ code: "authorization-code-abcdefghijklmnopqrstuvwxyz", ...ids, signupEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", isOnBizApp: true }), { code: "WHATSAPP_PHONE_ACCOUNT_MISMATCH" });
});

test("requests one-time contacts and history sync through the coexistence SMB API", async () => {
  const calls = [];
  const service = graphService(async (url, options) => {
    calls.push({ url: new URL(url), options });
    return jsonResponse({ request_id: "sync-request-1" });
  });
  const result = await service.requestCoexistenceSync({ phoneNumberId: ids.phoneNumberId, accessToken: "seller-business-token", syncType: "smb_app_state_sync" });
  assert.deepEqual(result, { requestId: "sync-request-1" });
  assert.equal(calls[0].url.pathname.endsWith("/" + ids.phoneNumberId + "/smb_app_data"), true);
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].options.body), { messaging_product: "whatsapp", sync_type: "smb_app_state_sync" });
  await assert.rejects(service.requestCoexistenceSync({ phoneNumberId: ids.phoneNumberId, accessToken: "seller-business-token", syncType: "arbitrary" }), { code: "WHATSAPP_INVALID_SYNC_TYPE" });
});
