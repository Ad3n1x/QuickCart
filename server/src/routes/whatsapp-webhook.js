import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Meta WhatsApp Cloud API webhook.
 *
 * Configure:
 *   META_WHATSAPP_VERIFY_TOKEN — random secret (32+ characters)
 *   META_APP_SECRET            — Meta app secret; keep only in Render secrets
 *
 * The handler deliberately does not persist message contents or phone numbers.
 * Add an explicit, consent-aware event processor before enabling business actions.
 */
export function registerWhatsAppWebhookRoutes(app, {
  verifyToken = process.env.META_WHATSAPP_VERIFY_TOKEN,
  appSecret = process.env.META_APP_SECRET,
  onEvent = () => {}
} = {}) {
  app.get("/api/webhooks/whatsapp", (req, res) => {
    if (typeof verifyToken !== "string" || verifyToken.length < 32) {
      return res.status(503).send("WhatsApp webhook verification is not configured.");
    }

    const mode = req.query["hub.mode"];
    const suppliedToken = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    if (mode !== "subscribe" || typeof suppliedToken !== "string" ||
        typeof challenge !== "string" || challenge.length > 512) {
      return res.sendStatus(400);
    }

    const expected = Buffer.from(verifyToken, "utf8");
    const supplied = Buffer.from(suppliedToken, "utf8");
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
      return res.sendStatus(403);
    }

    return res.status(200).type("text/plain").send(challenge);
  });

  app.post("/api/webhooks/whatsapp", (req, res) => {
    if (typeof appSecret !== "string" || appSecret.length < 32) {
      return res.status(503).json({ error: "WhatsApp webhook signature verification is not configured." });
    }

    const rawBody = req.rawBody;
    const signature = req.get("x-hub-signature-256");
    if (!Buffer.isBuffer(rawBody) || typeof signature !== "string" ||
        !/^sha256=[a-f0-9]{64}$/i.test(signature)) {
      return res.sendStatus(401);
    }

    const expected = createHmac("sha256", appSecret).update(rawBody).digest();
    const supplied = Buffer.from(signature.slice(7), "hex");
    if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) {
      return res.sendStatus(401);
    }

    const body = req.body;
    if (!body || body.object !== "whatsapp_business_account" || !Array.isArray(body.entry)) {
      return res.sendStatus(400);
    }

    // Acknowledge verified notifications quickly. Only non-sensitive event metadata
    // is passed to the processor; message text, contact details and access tokens
    // are intentionally excluded from logs and this callback.
    for (const entry of body.entry) {
      if (!entry || typeof entry !== "object") continue;
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      for (const change of changes) {
        if (!change || typeof change !== "object") continue;
        const value = change.value && typeof change.value === "object" ? change.value : {};
        const metadata = value.metadata && typeof value.metadata === "object" ? value.metadata : {};
        const event = {
          field: typeof change.field === "string" ? change.field : "unknown",
          phoneNumberId: typeof metadata.phone_number_id === "string" ? metadata.phone_number_id : null,
          hasMessages: Array.isArray(value.messages) && value.messages.length > 0,
          hasStatuses: Array.isArray(value.statuses) && value.statuses.length > 0
        };
        try {
          onEvent(event);
        } catch (error) {
          // Provider retries must not be triggered by a local, non-critical observer.
          console.error("WhatsApp webhook event observer failed:", error?.message || "unknown error");
        }
      }
    }

    return res.sendStatus(200);
  });
}
