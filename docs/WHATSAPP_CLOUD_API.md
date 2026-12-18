# QuickCart shared WhatsApp Cloud API

QuickCart uses one platform-owned WhatsApp Cloud API number for all stores. Sellers do not connect their own Meta numbers or enter access tokens. QuickCart owns the Meta credentials; each seller sees only conversations routed to their store.

## Render environment

Configure these on the QuickCart API service:

- `WHATSAPP_ACCESS_TOKEN` — production system-user access token with `whatsapp_business_messaging` and access to the QuickCart WABA/phone number.
- `WHATSAPP_PHONE_NUMBER_ID` — the Cloud API phone-number ID, not the display phone number.
- `META_APP_SECRET` or `WHATSAPP_APP_SECRET` — Meta app secret used for webhook HMAC validation.
- `META_WHATSAPP_VERIFY_TOKEN` or `WHATSAPP_VERIFY_TOKEN` — private verification string entered in Meta's webhook setup.
- `WHATSAPP_ORDER_UPDATE_TEMPLATE` — approved Utility template name for opted-in order notifications outside the 24-hour customer-service window.
- `WHATSAPP_SELLER_ORDER_TEMPLATE` — approved Utility template name for new-order alerts sent to sellers who explicitly enable WhatsApp new-order alerts in Store settings.
- `WHATSAPP_TEMPLATE_LANGUAGE` — optional; defaults to `en_US`.
- `WHATSAPP_GRAPH_API_VERSION` — optional; defaults to `v23.0`.

Never commit tokens, app secrets or verification strings to the repository. The public storefront obtains only the display number from `GET /api/whatsapp/public-config`; the access token is never returned.

## Seller new-order alerts

Sellers must add a WhatsApp contact number and explicitly enable **Store settings → WhatsApp new-order alerts**. QuickCart sends an approved template to that number after a marketplace order is successfully created. Configure the exact approved Utility template name in `WHATSAPP_SELLER_ORDER_TEMPLATE` on Render. The template body must contain four text placeholders in this order: store name, order reference, buyer name, and order total. Free-form business-initiated messages are not used, because WhatsApp requires an approved template outside an open 24-hour customer-service window. If the seller has not opted in, has no valid contact number, or the template is not configured, QuickCart skips the automatic alert; the buyer's prefilled WhatsApp handoff remains available.

## Meta webhook

Configure the callback URL:

`https://quickcart-api-f7x7.onrender.com/api/webhooks/whatsapp`

Use the exact same verify token as the Render variable. Subscribe the WhatsApp Business Account webhook to the `messages` field. QuickCart validates `X-Hub-Signature-256` against the raw request body before storing any event.

## How store routing works

- Every store's checkout opens the same QuickCart WhatsApp Business number.
- The prefilled order message places the QuickCart order ID at the top.
- The webhook verifies that the inbound sender's WhatsApp number matches the phone number on that order before assigning the message to the order's store.
- QuickCart stores a short-lived sender-to-store conversation route so subsequent messages from that sender continue to the same seller. A new valid order message switches the active route to the new store.
- If no verified order or unambiguous customer match exists, the message remains unassigned. It is never copied into multiple seller inboxes.
- Replies sent by sellers use the single central Meta number, while the outbound event is tagged with the authenticated seller's store ID.

Because WhatsApp exposes one chat thread per customer and platform number, one sender has one active seller route at a time. A new checkout for another store changes that active route. This avoids pretending that a single WhatsApp thread can be split into multiple independent phone-number conversations.

## Approved order-update template

Create and get approval for a Utility template in WhatsApp Manager. Configure its body with exactly four text placeholders in this order:

1. Customer name
2. Order reference
3. Current order status
4. Store name

Suggested body:

`Hi {{1}}, your QuickCart order {{2}} at {{4}} is now {{3}}. Reply STOP to stop WhatsApp order updates.`

Set the approved template's exact name in Render as `WHATSAPP_ORDER_UPDATE_TEMPLATE`. Set its language code in `WHATSAPP_TEMPLATE_LANGUAGE` if it is not `en_US`.

QuickCart sends automated order-created and order-status messages only when the customer has explicitly opted in. A customer can send `STOP`, `UNSUBSCRIBE`, `CANCEL`, `END` or `QUIT` to opt out. `START` records a new opt-in for the currently routed store.

## Seller inbox

Sellers can open **Workspace → WhatsApp Inbox** or visit `/app/whatsapp`.

- Each inbox query is scoped to the authenticated seller's active store.
- The sender-to-store route is established from a verified order reference or a unique customer record.
- Free-form replies are allowed only when the customer has messaged the central number within the previous 24 hours.
- Outside the 24-hour customer-service window, only the approved order-notification template is used, and only for customers who explicitly opted in.

## Test and operational checks

1. Confirm Meta webhook callback verification succeeds.
2. Confirm the WABA is subscribed to the `messages` webhook field.
3. Place a test order in a store and continue to WhatsApp using the shared QuickCart number.
4. Send the prefilled order message and confirm it appears in that store's WhatsApp Inbox.
5. Send a follow-up message from the same number and confirm it remains routed to that store.
6. Place a new test order for another store from the same customer number; confirm the active route changes to the new store and the first store cannot see the new conversation.
7. Reply from the seller inbox while the 24-hour window is open; confirm the reply comes from the central QuickCart number.
8. Confirm sent, delivered, read and failed status updates appear in the correct store conversation.
9. Test `STOP` and `START` consent handling.

Code-level tests do not prove live Meta delivery. Production readiness requires the end-to-end checks above and an approved Utility template.
