# QuickCart shared WhatsApp Cloud API sender

QuickCart sends API-originated WhatsApp messages from one centrally configured QuickCart Business number. Sellers do **not** connect or authorize their own WhatsApp Business accounts. Recipients see QuickCart as the sender; a seller's number is never selected as the API sending identity (it may still receive an optional seller order alert).

This applies to QuickCart seller-inbox replies, approved WhatsApp templates for opted-in customer order updates, and optional seller order alerts. Configure the sender's Meta Business profile/display name to identify QuickCart. Messages can include the relevant store and order details, while inbox and consent records remain scoped to the store that initiated the message.

## Seller settings and browser click-to-chat are separate

**Store settings → QuickCart shared WhatsApp sender** displays the centrally configured number and its availability. Sellers do not need Embedded Signup, a personal WhatsApp Business account, or a seller-specific token to use QuickCart API messaging. New seller-number authorization is disabled in the API. Legacy seller connections created before this model are not used as API senders; sellers can remove QuickCart's local access from settings.

Marketplace and storefront click-to-chat remain separate buyer-initiated browser flows. Where available, the storefront may open a chat to the seller's saved contact (or a legacy connected seller number); the buyer reviews and sends that message from their own WhatsApp account. This is not a QuickCart API send. If a storefront has no seller contact, it may show the shared QuickCart number as a fallback; the prefilled order reference lets the webhook route a buyer-sent message to the relevant store when it can verify the order and phone. Marketplace checkout without a seller contact does not create a WhatsApp link.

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
- `WHATSAPP_SELLER_ORDER_TEMPLATE` — approved Utility template for optional seller new-order alerts, sent to the store's saved vendor contact from QuickCart's shared number.
- `WHATSAPP_TEMPLATE_LANGUAGE` — template language; defaults to `en_US`.

In Meta, configure the QuickCart WhatsApp Business account/phone number, the app's required WhatsApp messaging permissions and review/production access, and a webhook callback at `https://quickcart-api-f7x7.onrender.com/api/webhooks/whatsapp`. Subscribe the app to `messages`. The endpoint verifies `X-Hub-Signature-256` against the raw body before persisting events. Subscribe to `account_update`, `history`, `smb_app_state_sync`, and `smb_message_echoes` only if an existing legacy seller coexistence connection still uses those events.

The shared sender is not considered production-ready until the actual Meta app, permissions, number, webhook, templates, API secrets, and live delivery have been verified in the deployed environment.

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

Code-level tests do not establish Meta approval, live delivery, template approval, or production secrets. Complete the checklist in the deployed Meta and API environments before launch.
