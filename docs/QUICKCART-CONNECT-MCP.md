# QuickCart Connect (MCP)

QuickCart Connect exposes a seller's own QuickCart store to compatible AI clients through the Model Context Protocol (MCP).

## Production endpoint

`https://quickcart-api-f7x7.onrender.com/mcp`

QuickCart Connect is mounted on the existing QuickCart backend; it is not a separate service.

## Create an access token

1. Sign in to QuickCart as a seller and obtain the normal seller session token.
2. Send an authenticated `POST` request to `/api/integrations/mcp-tokens`.
3. Optionally provide `storeId` in the JSON body to select one of your own stores, and a descriptive `name`.
4. Copy the returned `token` immediately into the MCP client's secure credential settings. It is displayed only once.

Example request:

```http
POST /api/integrations/mcp-tokens
Authorization: Bearer <seller-session-token>
Content-Type: application/json

{"name":"My AI assistant","storeId":"<your-store-id>"}
```

The returned access token is restricted to the selected store and receives only the resource-specific permissions selected in the connection screen. Read and write scopes are separate for store settings, products, order summaries, sensitive order fulfilment details, analytics, customers, finance, discounts, suppliers, inventory, purchase orders, deliveries, referrals, invoices and checkout follow-up. Sensitive buyer contact and delivery details require the separate `quickcart:orders:details:read` grant. New tokens default to store, product and order read access only. All write tools require an explicit `confirm: true` argument. Legacy broad `quickcart:read` and `quickcart:write` tokens remain recognized for compatibility; replace them with narrower grants. The token never grants access to another seller's store. It expires after 90 days. Up to three active tokens are allowed per store. Never paste a token into a public prompt, issue, repository, screenshot or shared configuration.

List token metadata with `GET /api/integrations/mcp-tokens` and revoke a token with `DELETE /api/integrations/mcp-tokens/:id`. These management routes require the seller's normal session token. The stored token is hashed; the original secret cannot be retrieved after creation.

## Seller setup: what to do after generating a token

1. Copy the token immediately. QuickCart shows the secret only once; the token list later shows metadata, not the secret.
2. Open an MCP-compatible AI client and find its MCP server / custom connector settings.
3. Add a server named **QuickCart**.
4. Select **Streamable HTTP** as the transport.
5. Enter the production server URL below.
6. Configure Bearer authentication or paste the token into the client's API-key field. If the client asks for a header, use either `Authorization: Bearer YOUR_QC_MCP_TOKEN` or `x-api-key: YOUR_QC_MCP_TOKEN`.
7. Save the connection and enable/approve the QuickCart tools in that client.
8. Test with: “Show my QuickCart store profile” or “List my store products”.

The exact settings screen differs between MCP clients. Do not paste the token into a normal chat message, a public prompt, source code, or a shared config file.

## Configure an MCP client

- **Server URL:** `https://quickcart-api-f7x7.onrender.com/mcp`
- **Transport:** Streamable HTTP
- **Authentication:** API key or HTTP Bearer token (`Authorization` or `x-api-key` header)
- **Token:** the one-time `qc_mcp_...` token returned by the token-creation endpoint

## Available seller tools

| Tool | Purpose |
| --- | --- |
| `quickcart_store_profile` | Read the selected store's public-facing profile fields |
| `quickcart_list_products` | Search the selected store's catalogue and stock |
| `quickcart_list_orders` | Read recent orders without customer contact or address details |
| `quickcart_sales_summary` | Summarise order volume and paid revenue for 1–365 days |
| `quickcart_get_order_details` | Read an individual order with fulfilment contact details, excluding payment secrets |
| `quickcart_update_store` | Update allowed store profile and delivery settings |
| `quickcart_create_product`, `quickcart_update_product`, `quickcart_delete_product` | Manage the store catalogue |
| `quickcart_adjust_stock`, `quickcart_list_stock_movements` | Adjust and audit inventory |
| `quickcart_create_discount`, `quickcart_list_discounts`, `quickcart_delete_discount` | Manage discount codes |
| `quickcart_update_order_status` | Move orders through allowed fulfilment states; paid orders cannot be cancelled through MCP |
| `quickcart_list_customers` | List customer records for this store |
| `quickcart_list_business_finance`, `quickcart_list_expenses`, `quickcart_record_expense` | Read cashflow and manage expenses |
| `quickcart_list_invoices`, `quickcart_create_invoice`, `quickcart_update_invoice_status` | Manage invoice records; no payment is collected |
| `quickcart_list_suppliers`, `quickcart_create_supplier` | Manage supplier directory |
| `quickcart_list_purchase_orders` | Read purchase orders |
| `quickcart_list_deliveries` | Read delivery assignments |
| `quickcart_list_referrals`, `quickcart_create_referral` | Manage referral codes |
| `quickcart_list_recommendations` | Read explainable business recommendations |

All database reads are scoped to the store bound to the access token. Write operations require a `confirm: true` argument and enforce store ownership. Destructive operations are marked in MCP tool annotations. Customer messaging, payment initiation, refunds, account credential changes and store deletion are intentionally excluded.

## Deployment

The MCP endpoint runs inside the existing Node.js API service. No separate database or service is required. The Render service automatically deploys commits from the repository's `main` branch.


## Current limitations and recommended next features

The seller connection includes read tools and selected write tools. Write tools require an explicit `confirm: true` argument and are restricted to the store bound to the token. Supported writes include product and store updates, stock adjustments, discounts, expenses, invoices, suppliers, purchase orders, delivery assignments/status updates, referrals, and preparing abandoned-checkout follow-ups. A prepared follow-up does not send a customer message, and a draft purchase order is not sent to a supplier. Review each tool's schema and confirmation boundary before enabling it in an AI client.

Recommended additions, in priority order:

1. **Connection diagnostics:** a server health/test action in the seller UI, last successful connection, last-used time, clearer expired/revoked/invalid-token errors.
2. **Client-specific setup guides:** copy-ready setup snippets for popular MCP clients, kept aligned with each client's current supported authentication flow.
3. **Negative scope tests:** verify that every tool is hidden and denied unless its exact resource/action scope is granted, including legacy-scope compatibility tests.
4. **Auditable write permissions:** optional seller-approved actions (for example, update stock or change order status), with explicit confirmation before every consequential change and a complete audit log. Keep write access off by default.
5. **Usage and security controls:** per-token usage history, last-used display, rate limits, suspicious-use alerts, and an option to rotate a token.
6. **Webhook/event subscriptions:** notify connected systems about new orders and stock changes without repeatedly polling.
7. **Multi-store management:** let sellers create a distinct token for each selected store and clearly show which store each token can access.

Do not add autonomous payment changes, refunds, customer messaging, or order cancellation without a separate permission model, confirmation flow, and audit trail.
