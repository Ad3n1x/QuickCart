# QuickCart Connect (MCP)

QuickCart Connect exposes a seller's own QuickCart store to compatible AI clients through the Model Context Protocol (MCP).

## Endpoint

`https://<quickcart-render-api-host>/mcp`

Replace the placeholder with the HTTPS URL of the existing QuickCart backend service on Render. QuickCart Connect is mounted on that backend; it is not a separate service.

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

The returned access token is restricted to the selected store and the `quickcart:read` scope. It expires after 90 days. Up to three active tokens are allowed per store. Never paste a token into a public prompt, issue, repository, screenshot or shared configuration.

List token metadata with `GET /api/integrations/mcp-tokens` and revoke a token with `DELETE /api/integrations/mcp-tokens/:id`. These management routes require the seller's normal session token. The stored token is hashed; the original secret cannot be retrieved after creation.

## Configure an MCP client

- **Server URL:** `https://<quickcart-render-api-host>/mcp`
- **Transport:** Streamable HTTP
- **Authentication:** HTTP Bearer token
- **Token:** the one-time `qc_mcp_...` token returned by the token-creation endpoint

## Available read-only tools

| Tool | Purpose |
| --- | --- |
| `quickcart_store_profile` | Read the selected store's public-facing profile fields |
| `quickcart_list_products` | Search the selected store's catalogue and stock |
| `quickcart_list_orders` | Read recent orders without customer contact or address details |
| `quickcart_sales_summary` | Summarise order volume and paid revenue for 1–365 days |

All database reads are scoped to the store bound to the access token. The initial release is read-only: it cannot create orders, change stock, edit products, send messages or alter payments.

## Deployment

The MCP endpoint runs inside the existing Node.js API service. No separate database or service is required. The Render service must install the updated dependencies from the root `package.json` and redeploy the repository.

## Future work

- Seller-facing integration settings UI for creating, viewing and revoking tokens.
- Seller-approved write tools with explicit confirmations and audit records.
- Automated protocol and tenant-isolation tests.
