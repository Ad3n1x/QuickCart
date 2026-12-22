# Seller WhatsApp Business app + Cloud API coexistence

QuickCart supports a separate seller-owned WhatsApp number for each store through Meta's **WhatsApp Business app + Cloud API coexistence** Embedded Signup flow. The seller keeps using the WhatsApp Business app; the same number can send/receive through Cloud API, and customer-initiated messages are routed to that store's QuickCart inbox. Connecting a store contact phone number alone is only a click-to-chat handoff; it does **not** connect an inbox.

The legacy platform-owned QuickCart Cloud API number remains available for existing shared-number flows and as a fallback for approved order notifications when a store has no active seller sender. Seller inbox replies are strict and never fall back to that shared number.

## Meta prerequisites — do not skip

The code uses Meta's **Embedded Signup v5** (`extras.version: "v5"`) and Graph API **v27.0** by default. v5 is required by this implementation because it returns the coexistence flag and Messaging account IDs in the current session-info shape. Meta's versioning documentation says v2/v3 were deprecated on October 15, 2026, and v5 was released on October 20, 2026.

Before exposing onboarding to sellers, QuickCart must be configured and approved as a Meta **Tech Provider/Tech Partner or Solution Partner**. Configure and verify all of the following in the Meta app:

1. Add the exact HTTPS frontend domains that will launch signup under Facebook Login for Business **Allowed domains** and **Valid OAuth redirect URIs**. Enable Client OAuth, Web OAuth, Enforce HTTPS, Strict Mode, and Login with the JavaScript SDK.
2. Create a Facebook Login for Business configuration from Meta's current **WhatsApp Embedded Signup** configuration template (the documented template includes a 60-day token), selecting only the required WhatsApp assets/products and permissions. Copy its configuration ID into Render.
3. Enable WhatsApp Business app onboarding/coexistence in the configuration. In v5 it is on by default unless explicitly disabled. Test with a real WhatsApp Business app number and confirm Meta shows the coexistence verification/connection flow—not standard Cloud API number registration.
4. Obtain App Review/Advanced Access for `whatsapp_business_management` and `whatsapp_business_messaging`, and complete the required business, access, and partner verification for the production use case. Meta's rolling onboarding limits and billing/partner requirements apply.
5. Configure the Meta WhatsApp webhook callback to `https://quickcart-api-f7x7.onrender.com/api/webhooks/whatsapp`, use the exact verify token below, and subscribe the app to **all** fields: `messages`, `account_update`, `history`, `smb_app_state_sync`, and `smb_message_echoes`. The additional coexistence fields are needed for contact/history sync, seller-app message echoes, and offboarding state. Each seller Messaging account is subscribed by the server after signup.
6. Confirm the app's webhook `X-Hub-Signature-256` is signed with the same Meta app secret configured on Render. The endpoint verifies the HMAC over the raw request bytes before storing webhook data.
7. Complete a real test onboarding, seller-app reply, buyer reply, status update, history/contacts sync, and disconnect/reconnect cycle before claiming production readiness.

Meta's current references:

- [Embedded Signup versions](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/versions)
- [Embedded Signup v5](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/version-5)
- [Implementation and session logging](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation)
- [WhatsApp Business app user onboarding / coexistence](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)
- [Tech Provider onboarding](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider)

Meta currently requires the seller's WhatsApp Business app to be version **2.24.17 or newer**. Coexistence shares one-to-one messages; group chats are not synchronized. Meta may unlink companion devices during onboarding; the seller may need to pair them again. Cloud API pricing and the coexistence 20 messages/second throughput limit apply. Review Meta's current feature/eligibility rules before rollout.

## API service environment

Set these secrets on the Render API service. Never commit them, expose them to the browser, or log authorization codes/tokens.

### Per-seller coexistence

- `META_APP_ID` — Meta app ID (publicly returned to the browser by the authenticated setup-config route).
- `META_APP_SECRET` (or legacy alias `WHATSAPP_APP_SECRET`) — Meta app secret, also used to verify webhook signatures.
- `META_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID` — Facebook Login for Business WhatsApp Embedded Signup configuration ID.
- `META_WHATSAPP_EMBEDDED_SIGNUP_VERSION` — optional; must be `v5` for this implementation.
- `WHATSAPP_GRAPH_API_VERSION` — optional; defaults to `v27.0`.
- `WHATSAPP_CREDENTIAL_ENCRYPTION_KEY` — **required for seller connections**; exactly 32 random bytes encoded as 64 hexadecimal characters or 44-character padded Base64. Keep it in Render's secret environment only and back it up securely. Losing/changing this key makes stored seller tokens undecryptable; sellers must reconnect.
- `META_WHATSAPP_VERIFY_TOKEN` (or `WHATSAPP_VERIFY_TOKEN`) — private webhook verification string entered in the Meta app.

Generate an encryption key in an approved secret-management environment; do not paste it into chat or commit it. Rotation requires a planned decrypt/re-encrypt migration while the old key is still available.

### Existing shared-number flows and templates

- `WHATSAPP_ACCESS_TOKEN` — QuickCart's existing platform-owned Cloud API token.
- `WHATSAPP_PHONE_NUMBER_ID` — QuickCart's shared Cloud API phone-number ID (not its display number).
- `WHATSAPP_ORDER_UPDATE_TEMPLATE` — approved Utility template used for customer order updates outside an open customer-service window, only after explicit customer opt-in.
- `WHATSAPP_SELLER_ORDER_TEMPLATE` — approved Utility template for seller new-order alerts sent via the existing shared platform number.
- `WHATSAPP_TEMPLATE_LANGUAGE` — optional template language; defaults to `en_US`.

The shared platform sender remains necessary for legacy behavior. Seller free-form inbox replies do not use it. Order status templates use the seller's connected sender when available, otherwise the legacy shared sender; seller new-order alerts retain the existing shared sender.

## Seller setup and credential protection

In **Store settings → WhatsApp Business app + API**, a seller reviews the coexistence disclosure and launches Facebook's JavaScript SDK Embedded Signup. QuickCart consumes the v5 session-log event and exchangeable authorization code, then sends the code and selected IDs to the API over the seller's authenticated session.

The server:

1. Exchanges the short-lived code server-to-server with Meta; it is not sent to the browser again or logged.
2. Requires the v5 `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` event and `is_on_biz_app: true`.
3. Verifies the selected phone through Graph API and requires `is_on_biz_app: true`, `platform_type: "CLOUD_API"`, and membership in the selected Messaging account's phone-number list. A plain Cloud API number is rejected.
4. Skips the `/register` operation because coexistence numbers are already registered.
5. Subscribes QuickCart to the seller's Messaging account webhooks.
6. Stores one connection per `storeId`, with a unique phone-number ID, and AES-256-GCM encrypts the business access token before writing it to MongoDB. Status/config endpoints never return the token or ciphertext.
7. Starts Meta's one-time `smb_app_state_sync` contact sync and `history` sync immediately after the connection is saved. Meta controls whether the seller shares contacts/history. Keep the Business app open while onboarding/sync completes; Meta requires these sync requests within 24 hours, and each is a one-time operation.

The UI surfaces the sync request state and history progress when Meta's webhooks arrive. Imported history is marked as history and does **not** open the 24-hour Cloud API reply window. Contacts are stored separately from QuickCart customer/consent records; synced contacts never imply marketing opt-in.

## Tenant routing and coexistence webhooks

All inbound webhooks are HMAC-verified before processing. For a connected seller number, the signed `metadata.phone_number_id` mapping is authoritative and maps events only to that store—even if the customer's phone exists in other stores or a message includes a stale order reference. A locally removed, offboarded, or partner-removed seller number is never re-routed through the legacy shared-number heuristics.

- `messages` — inbound customer messages and Cloud API delivery statuses. Shared QuickCart numbers retain the existing verified-order, outbound-reply, existing-route, and unique-customer matching logic.
- `smb_message_echoes` — messages the seller sends from the WhatsApp Business app; these are persisted as outbound messages in the same store inbox and deduplicated by WhatsApp message ID.
- `history` — one-to-one chat history Meta permits the seller to share, up to 180 days. Coexistence webhooks may identify users only by business-scoped user ID (BSUID) and omit the phone number; these conversations are still routed into the correct store inbox, but are read-only until a usable phone number is available. Group chats are excluded; media history is limited by Meta and may arrive as a placeholder followed by a separate media echo.
- `smb_app_state_sync` — seller-app contacts, stored as contact names only; this does not set WhatsApp marketing consent.
- `account_update` — offboarding/partner-removal events disable the sender. A `PARTNER_REMOVED` event also removes QuickCart's encrypted access token.

Webhook events and inbox conversations are filtered by the authenticated seller's active store. MongoDB unique indexes enforce one connection per store, one store owner per phone-number ID, and idempotent message events.

## Marketplace and storefront handoff

Marketplace checkout and seller storefronts use the connected number's display phone when active. If no seller connection exists, they use the seller's saved contact number for direct click-to-chat. That contact number alone is **not** an inbox integration. If a store has neither a connected number nor a saved contact, the storefront may use the legacy shared QuickCart number; it labels that as a shared fallback and states that the message will not appear in the seller inbox.

Customers must send the prefilled message themselves in WhatsApp. A click-to-chat URL is not evidence that the message was sent or received. The order reference includes the locale-independent marker `QuickCart Order Reference:`; the webhook also continues to recognize the previous English `Order ID:` marker for legacy shared-number orders.

## Seller inbox, replies, consent, and templates

Sellers open **Workspace → WhatsApp Inbox**. The inbox is scoped to the active store and shows inbound customer messages, replies sent through QuickCart, seller-app echoes, and imported history for conversations with a usable phone number.

- A free-form inbox reply is sent only from the seller's connected phone-number ID, and only within 24 hours of a **live inbound** customer message. Historical sync does not open/extend the window. If the seller has no active connected number, reply controls are disabled; the API rejects replies rather than silently using QuickCart's shared number.
- Outside the service window, QuickCart uses only an approved Utility template and only when the customer explicitly opted in. Existing `STOP`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, and `START` handling remains; `START` from a seller number affects only that seller's customer record, while a shared-number STOP retains the legacy global opt-out behavior.
- The WhatsApp Business app continues to support its own one-to-one messaging behavior. Seller-app messages are echoed into QuickCart; QuickCart messages sent with the API are mirrored by WhatsApp back into the Business app.
- Automatic new-order alerts to the seller's saved `vendorPhone` continue through the shared platform sender, preserving the previous notification behavior.

## Seller-local removal vs Meta offboarding

**Remove QuickCart access** deletes QuickCart's local encrypted token and disables the seller inbox sender. It intentionally does not call Meta's phone-number deregistration API; Meta says that API cannot be used for coexistence numbers. The seller can continue using the WhatsApp Business app and must use **WhatsApp Business app → Settings → Account → Business Platform → Disconnect Account** to offboard from Meta. Meta's `account_update` webhook then updates QuickCart's local state. Reconnecting through Embedded Signup is required to restore an inactive/expired connection.

## Production verification checklist

Code-level tests do not establish Meta app approval or live delivery. Before launch, verify each item against the actual Meta app, Render service, and test seller number:

1. Confirm Render has the required Meta app/config IDs, v5 config, v27 API version, encryption key, verify token, app secret, database, and existing shared sender values.
2. Confirm production and staging HTTPS frontend origins are allowed in Meta's Login for Business settings.
3. Confirm Advanced Access/App Review, partner status, permissions, configuration, coexistence eligibility, webhook callback URL, and all five webhook fields.
4. Use a real seller's WhatsApp Business app number, approve the coexistence flow, and confirm Meta says `is_on_biz_app: true` and `platform_type: CLOUD_API`.
5. Confirm the connection appears only on that seller's store, the access token is encrypted in MongoDB, and another seller cannot claim that phone-number ID.
6. From another WhatsApp account, send a customer message to the seller number; confirm only the correct store inbox receives it.
7. Send a message from the seller's Business app; confirm an outbound echo appears in the same seller inbox. Confirm history/contacts sync status, including a history-sharing decline if the seller chooses not to share.
8. Reply from the seller inbox within the live 24-hour window; confirm the reply comes from that seller's connected number and appears in the Business app. Confirm a history-only thread cannot open a service window.
9. Test expired/invalid Meta access, webhook HMAC rejection, delivery status updates, explicit opt-in/template behavior, and STOP isolation for shared and seller-connected numbers.
10. Remove QuickCart access and confirm no further seller-inbox reply uses the shared number; offboard separately in the Business app and test the `account_update` behavior.

Until Meta's app, permissions, webhook-field subscriptions, Render secrets, and a real coexistence onboarding are checked, the integration is **implemented but not verified as production-ready**.
