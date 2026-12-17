# Seller-specific ALATPay settlement

QuickCart must not route marketplace buyer payments through the platform's default ALATPay business. Store orders are therefore fail-closed unless an approved seller settlement business is configured for that store.

## Provider requirements

ALATPay's bank-transfer virtual-account API accepts a `businessId` and its transaction response includes the business ID and settlement information. ALATPay describes the settlement leg as remitting funds to that business's collection account. Before enabling a seller, the platform operator must obtain written/provider-dashboard confirmation that:

1. The business ID is approved for the seller's legal business and its intended settlement bank account.
2. The QuickCart ALATPay API credential is authorised to create virtual accounts and verify transactions for that business ID.
3. The business is configured for the correct callback and settlement mode.

Do not map a seller's bank details directly in QuickCart or accept a business ID supplied by a seller as proof of ownership. Do not use the platform's default `ALATPAY_BUSINESS_ID` for seller orders.

## Render configuration

Set `ALATPAY_STORE_BUSINESS_IDS_JSON` on the QuickCart API service to a JSON object mapping internal QuickCart store IDs to provider-approved ALATPay business IDs:

```json
{
  "quickcart-store-id-1": "provider-approved-business-id-1",
  "quickcart-store-id-2": "provider-approved-business-id-2"
}
```

The mapping is server-side only. Never put it in frontend environment variables or return it from a public API. The ordinary `ALATPAY_BUSINESS_ID` remains reserved for platform-owned transactions such as subscriptions.

If a store ID is absent, buyer and seller order-payment initialization returns `409 SELLER_SETTLEMENT_NOT_CONFIGURED` and the WhatsApp/manual payment route remains available. Existing transfer accounts without a stored seller business ID are rejected for reuse; customers must not pay those legacy accounts.

## Verification and release gates

- Use ALATPay sandbox business IDs first.
- Verify that the generated virtual account's business ID is the mapped seller business ID.
- Make a test transfer and confirm ALATPay's server-side transaction lookup returns the same business ID, exact amount, NGN currency and order reference.
- Confirm the settlement lands in the seller's approved collection account before production activation.
- Keep the signed webhook and server-to-server transaction verification enabled.
- Do not describe this as escrow. QuickCart does not hold funds in escrow.

If ALATPay does not authorize one QuickCart API credential to operate the sellers' separate approved businesses, this mapping is not sufficient. Stop and use a provider-supported marketplace subaccount/split-settlement integration instead; do not collect seller proceeds into the platform account and attempt an informal payout.
