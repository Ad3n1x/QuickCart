# QuickCart shared WhatsApp Cloud API sender

QuickCart sends API-originated WhatsApp messages from one centrally configured QuickCart Business number. Sellers do **not** connect or authorize their own WhatsApp Business accounts. Recipients see QuickCart as the sender; a seller's number is never selected as the API sending identity (it may receive a separate new-order alert when that store has opted in and the alert prerequisites are configured).

This applies to QuickCart seller-inbox replies, approved WhatsApp templates for opted-in customer order updates, and seller new-order alerts. Configure the sender's Meta Business profile/display name to identify QuickCart. Messages can include the relevant store and order details, while inbox and consent records remain scoped to the store that initiated the message.

## Seller settings and browser click-to-chat are separate

**Store settings → QuickCart shared WhatsApp sender** displays the centrally configured number and its availability. Sellers do not need Embedded Signup, a personal WhatsApp Business account, or a seller-specific token to use QuickCart API messaging. New seller-number authorization is disabled in the API. Legacy seller connections created before this model are not used as API senders; sellers can remove QuickCart's local access from settings.

Marketplace and storefront order handoffs always open a buyer-initiated browser chat to QuickCart's shared WhatsApp number, never to a seller's saved or legacy connected number. The public `/api/whatsapp/public-config` endpoint returns only that shared number, regardless of the store slug. The buyer reviews and sends the prefilled message from their own WhatsApp account; this is not an automatic QuickCart API send. Each message includes the QuickCart order reference and buyer phone. The webhook routes it to the store only when both values safely identify the saved order; ambiguous or unmatched messages remain unassigned. Seller-owned numbers remain separate and may still be used for seller-operated communication outside this checkout flow.

## Meta and API service configuration

Set secrets on the API service only. Never commit them, expose access tokens to the browser, or log authorization codes/tokens.

Required for the shared sender:

- `WHATSAPP_ACCESS_TOKEN` — QuickCart's platform-owned WhatsApp Cloud API access token.
- `WHATSAPP_PHONE_NUMBER_ID` — QuickCart's shared Cloud API phone-number ID, not the display phone number.
- `META_APP_SECRET` (or legacy alias `WHATSAPP_APP_SECRET`) — Meta app secret used to verify webhook signatures.
- `META_WHATSAPP_VERIFY_TOKEN` (or legacy alias `WHATSAPP_VERIFY_TOKEN`) — private webhook verification string entered in the Meta app.

Optional:

- `WHATSAPP_GRAPH_API_VERSION` — Graph API version; defaults to `v27.0`. The public sender-status endpoint uses this to fetch the number's display phone.
- `WHATSAPP_ORDER_UPDATE_TEMPLATE` — approved Utility template for customer order updates outside an open customer-service window. It is sent only after explicit customer opt-in is recorded for that store/customer.
- `WHATSAPP_SELLER_ORDER_TEMPLATE` — approved Utility template required for enabled seller new-order alerts. QuickCart sends from its shared number to the store's saved vendor contact (the seller's own number); the template body parameters are store name, order reference, buyer name, and order total.
- `WHATSAPP_TEMPLATE_LANGUAGE` — template language; defaults to `en_US`.
- `CRON_SECRET` — strong random secret required by the protected Vercel job that retries seller alerts from the durable notification outbox.

In Meta, configure the QuickCart WhatsApp Business account/phone number, the app's required WhatsApp messaging permissions and review/production access, and a webhook callback at `https://quickcart-api-f7x7.onrender.com/api/webhooks/whatsapp`. Subscribe the app to `messages`. The endpoint verifies `X-Hub-Signature-256` against the raw body before persisting events. Subscribe to `account_update`, `history`, `smb_app_state_sync`, and `smb_message_echoes` only if an existing legacy seller coexistence connection still uses those events.

The shared sender is not considered production-ready until the actual Meta app, permissions, number, webhook, templates, API secrets, and live delivery have been verified in the deployed environment.

## Seller new-order alerts and retries

Buyer checkout and seller alerts have different recipients: buyers start a chat with QuickCart's **shared inbox**; when a seller opts in, a separate approved template alert is sent **from QuickCart's shared number to that store's saved vendor contact number**. That saved number is the seller's own phone and is never substituted as the buyer checkout destination. The store setting starts off for new stores; sellers must enable it and save their settings.

An enabled alert requires a valid saved seller phone, `WHATSAPP_SELLER_ORDER_TEMPLATE` approved by Meta in `WHATSAPP_TEMPLATE_LANGUAGE`, and the configured QuickCart shared sender. The seller settings screen reports these readiness checks, tracks queued/failed alerts, and exposes a manual retry. A missing prerequisite leaves an alert in `needs_configuration` rather than silently marking it sent.

Seller alerts use the MongoDB `notification_outbox` with an idempotent order key. Transient send failures are retained with exponential-backoff `nextAttemptAt` values; the worker at `/api/jobs/retry-seller-order-alerts` scans due alerts once per day at 08:00 UTC, matching Vercel Hobby's daily Cron limit. On Hobby, automatic retries can therefore wait up to about 24 hours even when their backoff expires sooner. Sellers can retry pending/failed alerts immediately in **Store settings** after correcting configuration. For prompt scheduled retries, use Vercel Pro or an external scheduler with a five-minute cadence. Set `CRON_SECRET` in the production Vercel environment; the protected job validates `Authorization: Bearer <CRON_SECRET>` and sends at most 20 due alerts per run.

`sent` in the outbox means the WhatsApp API accepted the send request and returned a message ID. It does **not** prove delivery to the seller's handset or that the seller read it. Meta can reject or fail delivery because of recipient, template, policy, quality, account, or provider issues. If a request times out after Meta accepted it, a retry may result in a duplicate alert; the provider does not provide an end-to-end exactly-once delivery guarantee. Do not tell sellers that WhatsApp alerts are guaranteed.

## Shared sending, customer consent, and the service window

All API sends use `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_ACCESS_TOKEN`; a store ID never selects a seller-owned sender. The seller inbox checks that the recipient is a customer in the authenticated seller's active store, then requires a recent live inbound message to QuickCart's shared number from that same recipient and store. The server also records the shared-number outbound message and a `(phoneNumberId, recipient) → storeId` reply route.

- Free-form inbox replies are allowed only within 24 hours of the customer's latest **live** inbound message to QuickCart's shared number. The query uses Meta's message timestamp, not webhook receipt time.
- Imported history does not open or extend the 24-hour window. A live message received only by a legacy seller-owned number is not a valid window for sending from QuickCart's shared number; those legacy conversations are read-only in QuickCart's inbox.
- Outside the window, QuickCart sends only an approved Utility template and only when the customer explicitly opted in. Marketplace checkout's optional WhatsApp consent names QuickCart as the sender. No opt-in means no customer order template.
- `STOP`, `UNSUBSCRIBE`, `CANCEL`, `END`, and `QUIT` opt the phone out of QuickCart WhatsApp messages. Because the sender is shared across stores, a STOP received by QuickCart disables WhatsApp consent for that phone across QuickCart stores. `START` restores consent only for the store to which the inbound message was safely routed. Synced contacts never imply opt-in.

## Inbound routing and store isolation

All webhook signatures are verified before any data is stored. For an existing legacy seller-owned number, its signed `metadata.phone_number_id` mapping remains authoritative and routes events only to that store. New seller-number onboarding is disabled; legacy connections are retained only for their existing inbound/history routing and local removal.

For QuickCart's shared number, an inbound event is assigned to a store only when QuickCart can safely resolve it using a verified order reference plus customer phone, a reply to an outbound message recorded for that store, an existing recent conversation route, or a unique store/customer match. Ambiguous messages are not exposed in any seller inbox until they can be matched. Inbox replies and successfully sent, opted-in customer order-update templates record the initiating `storeId`, and their shared-number reply route is updated for the recipient. The authenticated conversations endpoint always filters on the active store and only the configured shared number plus that store's legacy number, if any.

MongoDB indexes enforce unique conversation routes, idempotent webhook events, and historical ownership of legacy seller phone-number IDs. No seller inbox endpoint can query another store's events, customer profiles, or WhatsApp contacts.

## Inbox and legacy seller connection cleanup

Sellers open **Workspace → WhatsApp Inbox**. Store-scoped conversations from the shared QuickCart number can be replied to during the live 24-hour service window. Replies and order templates show QuickCart as sender. If a store still has an older seller-owned number connected, incoming messages and history from that number may remain visible as read-only, separate conversations; QuickCart will never use that number for an API send.

**Remove old QuickCart access** erases QuickCart's locally stored encrypted token and deletes contacts, routes, and events for that legacy seller number. Its historical number-owner record remains marked locally disconnected as a no-fallback tombstone, so the number is not reassigned or mistaken for the shared sender. This does not disconnect the number from Meta or the WhatsApp Business app. The seller can continue using their app; offboarding from Meta, if desired, must be completed by the business owner in WhatsApp Business app settings.

## Production verification checklist

1. Confirm the API has the QuickCart shared `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, Meta app secret, webhook verify token, database, and Graph API version. Verify the Meta Business profile shows QuickCart.
2. Confirm the production webhook URL and `messages` subscription, HMAC signature validation, and delivery-status events for the shared number.
3. Confirm approved Utility templates are active in the correct language and inspect their content, parameters, and sender identity.
4. Send an opted-in test order update and confirm it comes from the shared QuickCart number; repeat without opt-in and confirm it is not sent.
5. Send a live inbound message to the QuickCart shared number; confirm a uniquely matched order/customer appears only in the correct store inbox. Verify ambiguous phone matches are not shown to any store.
6. Reply from that store's inbox inside the 24-hour window and confirm the outbound uses the shared QuickCart phone-number ID. Confirm a history-only event or inbound message to a legacy seller number cannot open that window.
7. Verify outside-window free-form sends are rejected; approved opted-in templates are the only permitted API notification path outside the service window.
8. Test replies to QuickCart outbound messages with and without WhatsApp context, order-reference routing, delivery status updates, duplicate webhooks, STOP across stores, and START scoped to its safely resolved store.
9. Confirm `/api/whatsapp/embedded-signup/config` and `POST /api/whatsapp/connection` return `WHATSAPP_SELLER_CONNECTIONS_DISABLED`; confirm sellers can use QuickCart messaging without a connected seller account.
10. Test any legacy seller-number conversations remain store-scoped and read-only, and that removing old local access does not affect the shared QuickCart sender.
11. Enable seller alerts for a test store with a valid vendor phone, confirm the alert comes **from QuickCart's shared phone-number ID to the seller's saved number**, and verify the template parameters. Test opt-out, missing template/sender, invalid recipient, transient provider failure, outbox retry, manual retry, cron authorization, and the settings status screen. Confirm the cron runs in production with `CRON_SECRET` set.
12. Treat an API `messageId` as acceptance only. Verify Meta delivery-status events and document unresolved/rejected alert states; do not equate API acceptance with handset delivery/read.

Code-level tests do not establish Meta approval, live delivery, template approval, cron execution, production secrets, or Vercel plan compatibility. Complete the checklist in the deployed Meta, Vercel, and API environments before launch.
