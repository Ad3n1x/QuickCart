# QuickCart Buyer Connect (MCP)

Buyer MCP endpoint: `https://quickcart-api-f7x7.onrender.com/buyer-mcp`

Buyers can create and revoke tokens from Marketplace → AI connections after signing in with a verified buyer account.

## Client setup

- Transport: Streamable HTTP
- URL: `https://quickcart-api-f7x7.onrender.com/buyer-mcp`
- Authentication: Bearer token created in the buyer's QuickCart account.

Tokens are shown once, stored as hashes, expire after 90 days, and are limited to three active tokens per buyer. Revoke unused tokens from the buyer account.

## Read-only tools

- `quickcart_buyer_profile`: the authenticated buyer's own profile.
- `quickcart_buyer_order_history`: the buyer's own order history, excluding delivery addresses, phone numbers and confirmation secrets.
- `quickcart_marketplace_search`: search public active marketplace products.

Buyer tokens cannot access seller tools or other buyers' accounts. No order placement, payment, messaging, or account changes are available through MCP.
