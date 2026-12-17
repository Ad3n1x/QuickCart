# QuickCart WhatsApp Cloud API

QuickCart uses Meta's WhatsApp Cloud API for seller replies and opted-in order notifications. The integration is tenant-scoped: seller API requests are restricted to the seller's active store.

## Render environment

Set these on the QuickCart API service:

- `WHATSAPP_ACCESS_TOKEN` — production system-user access token with `whatsapp_business_messaging` and access to this WABA/phone number. `whatsapp_business_management` is needed for management operations such as managing WhatsApp assets and templates; `business_management` alone does not grant message-sending access.
- `WHATSAPP_PHONE_NUMBER_ID` — the Cloud API phone-number ID, not the display phone number.
- `WHATSAPP_BUSINESS_ACCOUNT_ID` — the WABA ID.
- `META_APP_SECRET` or `WHATSAPP_APP_SECRET` — Meta app secret used for webhook HMAC validation.
- `META_WHATSAPP_VERIFY_TOKEN` or `WHATSAPP_VERIFY_TOKEN` — the same private verification string entered in Meta's webhook setup.
- `WHATSAPP_ORDER_UPDATE_TEMPLATE` — optional but required for automatic order notifications outside the customer-service window.
- `WHATSAPP_SELLER_MESSAGE_TEMPLATE` — optional approved template with one body placeholder (`{{1}}`) for seller inbox messages outside the customer-service window.
- `WHATSAPP_TEMPLATE_LANGUAGE` — optional; defaults to `en_US`.
- `WHATSAPP_GRAPH_API_VERSION` — optional; defaults to `v23.0`.

Never commit tokens, app secrets or verification strings to the repository.

## Meta webhook

Configure the callback URL:

`https://quickcart-api-f7x7.onrender.com/api/webhooks/whatsapp`

Use the exact same verify token as the Render variable. Subscribe the WhatsApp Business Account webhook to the `messages` field. QuickCart validates `X-Hub-Signature-256` against the raw request body before storing any event.

## Approved order-update template

Create and get approval for a Utility template in WhatsApp Manager. Configure its body with exactly four text placeholders in this order:

1. Customer name
2. Order reference
3. Current order status
4. Store name

Suggested body:

`Hi {{1}}, your QuickCart order {{2}} at {{4}} is now {{3}}. Reply STOP to stop WhatsApp order updates.`

Set the approved template's exact name in Render as `WHATSAPP_ORDER_UPDATE_TEMPLATE`. Set its language code in `WHATSAPP_TEMPLATE_LANGUAGE` if it is not `en_US`.

For seller inbox replies outside the 24-hour window, create a separate approved Utility template with one body placeholder (`{{1}}`), for example: `A message from your QuickCart seller: {{1}}`. Set its exact approved name as `WHATSAPP_SELLER_MESSAGE_TEMPLATE`. QuickCart requires the customer to have opted in before using this template.

QuickCart sends automated order-created and order-status messages only when the customer has explicitly opted in. A customer can send `STOP`, `UNSUBSCRIBE`, `CANCEL`, `END` or `QUIT` to opt out. `START` records a new opt-in.

## Seller inbox

After deployment, sellers can open **Workspace → WhatsApp Inbox** or visit `/app/whatsapp`.

- Incoming messages are shown only when the sender's phone maps unambiguously to one store's customer record. If a phone belongs to multiple stores, the shared-number conversation is deliberately left unassigned to prevent cross-store disclosure.
- Free-form seller replies are allowed when the customer has messaged the connected number within the previous 24 hours, or where the customer has recorded WhatsApp consent.
- Outside the 24-hour customer-service window, use an approved template. The order-notification template is used for automatic status updates.

## Test and operational checks

1. Confirm the Meta webhook callback verification succeeds.
2. Confirm the WABA is subscribed to the `messages` webhook field.
3. Send a WhatsApp message from a test customer number that already exists in exactly one QuickCart store's customer records.
4. Confirm it appears in that store's WhatsApp Inbox.
5. Reply from the seller inbox while the 24-hour window is open.
6. Confirm sent, delivered, read and failed status updates appear in the conversation.
7. Place an order with the optional WhatsApp order-updates consent selected and confirm the approved template is delivered.
8. Send `STOP` and confirm subsequent automated messages are suppressed. Send `START` to opt in again.

The code does not prove that a live Meta message was delivered. Production readiness requires the end-to-end checks above and an approved template.
