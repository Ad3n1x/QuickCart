# QuickCart Buyer Connect (MCP)

Buyer MCP endpoint: `https://quickcart-api-f7x7.onrender.com/buyer-mcp`

Buyers can create and revoke tokens from Marketplace → AI connections after signing in with a verified buyer account.

## Client setup

- Transport: Streamable HTTP
- URL: `https://quickcart-api-f7x7.onrender.com/buyer-mcp`
- Authentication: Bearer token created in the buyer's QuickCart account.

Tokens are shown once, stored as hashes, expire after 90 days, and are limited to three active tokens per buyer. Revoke unused tokens from the buyer account.

## Granular permissions

Each new token receives only the permissions selected when it is created:

- `quickcart:buyer:profile`: read the connected buyer's basic profile.
- `quickcart:buyer:orders`: read the buyer's order history and status. Delivery addresses, phone numbers and confirmation secrets are excluded.
- `quickcart:buyer:marketplace`: search active public marketplace products.
- `quickcart:buyer:checkout:prepare`: prepare a read-only checkout quote for products from one store, including stock checks and delivery estimate.

A token exposes only the MCP tools allowed by its scopes. Buyers can create separate tokens for different assistants and revoke each token independently. Existing legacy buyer tokens with `quickcart:buyer:read` continue to receive the original three read tools.

## Checkout safety

`quickcart_prepare_checkout` only prepares a quote. It does not create an order, reserve inventory, submit checkout, contact a seller, initiate a payment or approve a payment. The buyer must review the quote and complete the order directly in QuickCart.

There are no MCP tools for payment initiation/approval, sending messages, changing account credentials, or accessing another buyer's data. Buyer tokens cannot access seller tools or seller records.
