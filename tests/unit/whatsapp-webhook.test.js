import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { registerWhatsAppWebhookRoutes } from "../../server/src/routes/whatsapp-webhook.js";

function setup(options = {}) {
  const handlers = {};
  const app = {
    get(path, handler) { handlers["GET " + path] = handler; },
    post(path, handler) { handlers["POST " + path] = handler; }
  };
  registerWhatsAppWebhookRoutes(app, options);
  return handlers;
}

function response() {
  return {
    statusCode: 200,
    body: undefined,
    typeValue: undefined,
    status(code) { this.statusCode = code; return this; },
    type(value) { this.typeValue = value; return this; },
    send(value) { this.body = value; return this; },
    json(value) { this.body = value; return this; },
    sendStatus(code) { this.statusCode = code; return this; }
  };
}

test("WhatsApp webhook answers Meta verification challenge for the correct token", () => {
  const handlers = setup({ verifyToken: "v".repeat(40), appSecret: "a".repeat(40) });
  const res = response();
  handlers["GET /api/webhooks/whatsapp"]({
    query: { "hub.mode": "subscribe", "hub.verify_token": "v".repeat(40), "hub.challenge": "challenge-123" }
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, "challenge-123");
});

test("WhatsApp webhook rejects an incorrect verification token", () => {
  const handlers = setup({ verifyToken: "v".repeat(40), appSecret: "a".repeat(40) });
  const res = response();
  handlers["GET /api/webhooks/whatsapp"]({
    query: { "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "challenge-123" }
  }, res);
  assert.equal(res.statusCode, 403);
});

test("WhatsApp webhook accepts only a correctly signed Cloud API payload", () => {
  const secret = "a".repeat(40);
  const rawBody = Buffer.from(JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "123" }, messages: [{ id: "message-id" }] } }] }]
  }));
  let received;
  const handlers = setup({ verifyToken: "v".repeat(40), appSecret: secret, onEvent: event => { received = event; } });
  const signature = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  const res = response();
  handlers["POST /api/webhooks/whatsapp"]({
    rawBody,
    body: JSON.parse(rawBody.toString("utf8")),
    get: name => name.toLowerCase() === "x-hub-signature-256" ? signature : undefined
  }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(received, { field: "messages", phoneNumberId: "123", hasMessages: true, hasStatuses: false });
});

test("WhatsApp webhook rejects unsigned or tampered payloads", () => {
  const handlers = setup({ verifyToken: "v".repeat(40), appSecret: "a".repeat(40) });
  const res = response();
  handlers["POST /api/webhooks/whatsapp"]({
    rawBody: Buffer.from("{}"),
    body: {},
    get: () => "sha256=" + "0".repeat(64)
  }, res);
  assert.equal(res.statusCode, 401);
});
