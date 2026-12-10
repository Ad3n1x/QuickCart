# QuickCart Connect (MCP)

QuickCart Connect exposes a seller's own QuickCart store to compatible AI clients through the Model Context Protocol (MCP).

## Endpoint

`https://<quickcart-render-api-host>/mcp`

Replace the placeholder with the HTTPS URL of the existing QuickCart backend service on Render. QuickCart Connect is mounted on that backend; it is not a separate service.

## Authentication

QuickCart Connect currently uses the existing seller sign-in JWT:

1. Sign in to QuickCart as a seller.
2. Use the returned `token` as an HTTP Bearer token in the MCP client's connection settings.
3. Optionally send `X-Store-Id` to select one of the seller's own stores. If omitted, the first store is selected.
4. The token expires according to the existing seller-session lifetime. Sign in again to obtain a fresh token when it expires.

Never paste a seller token into a public prompt, issue, repository, screenshot or shared configuration. Treat it like a password. Customer and administrator tokens are rejected.

## Available read-only tools

| Tool | Purpose |
| --- | --- |
| `quickcart_store_profile` | Read the selected store's public-facing profile fields |
| `quickcart_list_products` | Search the selected store's catalogue and stock |
| `quickcart_list_orders` | Read recent orders without customer contact or address details |
| `quickcart_sales_summary` | Summarise order volume and paid revenue for 1–365 days |

All database reads are scoped to the authenticated seller and selected store. The initial release is read-only: it cannot create orders, change stock, edit products, send messages or alter payments.

## Deployment

The MCP endpoint runs inside the existing Node.js API service. No separate database or service is required. The Render service must install the updated dependencies from the root `package.json` and redeploy the repository.

## Future work

- Dedicated, revocable, scope-limited MCP access tokens rather than reusing seller session JWTs.
- Seller-facing integration settings and token rotation.
- Seller-approved write tools with explicit confirmations and audit records.
- Automated protocol and tenant-isolation tests.
