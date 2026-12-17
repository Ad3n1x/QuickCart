# QuickCart marketplace legal and consumer-protection launch gate

> Internal readiness checklist, not legal advice and not a substitute for review by a Nigerian-qualified lawyer. Do not publish this file as customer-facing terms.

## Release decision

**Do not activate production marketplace bank-transfer checkout** until all payment, seller identity, consumer policy, privacy and provider-approval gates below are satisfied. The implementation is deliberately fail-closed when a store has no approved seller settlement mapping.

QuickCart must not describe itself as an escrow service, wallet, bank, payment processor, guarantor of sellers, or holder of customer funds unless qualified counsel and the relevant regulated providers confirm that description and operating model.

## 1. Business and contractual ownership

- Identify the adult/legal entity that owns and operates QuickCart, signs provider contracts, accepts marketplace terms, receives legal notices and is accountable for customer support.
- Because the project operator may be under 18, a parent/guardian and a qualified Nigerian lawyer must review who can lawfully own, operate and contract for the service before any live commercial launch or payment-provider onboarding. Do not misstate age, identity, ownership or authority in provider applications.
- Record the legal name, physical business address, support email and working telephone/contact channel for the platform operator.
- Decide and disclose whether QuickCart is a marketplace/intermediary, a seller of record, or a mixed model for each transaction. The interface, invoices, receipts and terms must match the real arrangement.
- Obtain provider confirmation and legal advice on whether the actual payment flow requires any additional licensing, registration or regulatory approvals. Do not assume that using a licensed payment provider automatically resolves every platform-level obligation.

## 2. Seller onboarding and marketplace integrity

Before a seller can accept paid orders, collect and verify, proportionately:
- Legal/business name and trading name.
- Responsible adult/authorised representative and reliable contact details.
- Evidence the seller controls the store and the settlement account/business profile.
- Product categories, fulfilment locations, delivery promises and returns contact.
- Acceptance of seller terms and prohibited/restricted listing rules.

Keep verification evidence access-controlled and only for a documented lawful purpose and retention period. Do not expose identity documents or bank details to buyers or other sellers.

Require sellers to warrant that their listings are accurate, lawful, safe, authentic and that they have rights to use uploaded text, images, logos and other content. Provide a report, moderation, suspension and appeal process. Remove listings that are illegal, unsafe, counterfeit, misleading or infringe third-party rights; preserve evidence where legally appropriate.

## 3. Buyer disclosures before order/payment

The buyer must be able to see, before committing:
- The seller's legal/trading identity and a working contact channel.
- Accurate product description, condition (including used/refurbished), quantity and availability.
- Item prices, delivery fees, taxes/other charges, discounts and the final payable total.
- Fulfilment method, delivery area, expected timeframe and what happens if the seller cannot fulfil.
- The payment recipient/settlement arrangement and payment provider.
- Cancellation, return, refund, complaint and escalation instructions.
- A durable order confirmation and transaction record.

Do not show a seller as "verified" or a payment account as "seller's account" unless that exact fact has been checked.

## 4. Payment handling

- Use only provider-approved business IDs and provider-approved settlement accounts. A QuickCart store-to-provider-business mapping is not proof that the seller owns that business or bank account.
- Obtain written confirmation from ALATPay that the current API credential is authorised to create and verify payments for each seller's approved business ID, and confirm the resulting settlement reaches the intended seller collection account.
- Do not route seller proceeds into a platform-owned account and manually forward them as an informal workaround.
- Do not pool, hold, delay, lend, deduct from or otherwise control seller funds unless the provider contract and legal advice expressly authorise the arrangement.
- Do not call the flow escrow. QuickCart does not provide escrow in this implementation.
- Never mark an order paid from a browser redirect, buyer screenshot, client-supplied status, unverified webhook or a mismatched transaction.
- Match the provider-verified transaction ID, seller business ID, order reference, amount, currency and terminal status. Keep an idempotent payment event/audit record.
- A successful payment received after an order is cancelled must be flagged for human review and refund handling; it must not silently reopen or fulfil the order.
- Define a documented process for overpayments, underpayments, duplicate transfers, expired virtual accounts, reversals, chargebacks, provider outages and refunds. Do not promise a refund time the provider/bank cannot meet.
- Reconcile provider transactions to QuickCart orders and seller settlement reports regularly. Restrict reconciliation/refund actions to authorised staff and log every change.

## 5. Consumer complaints, cancellations, returns and refunds

- Publish a clear, accessible policy that explains how to contact the seller and QuickCart, what evidence is useful, response targets, escalation and available remedies.
- Explain that sellers are responsible for their own products and fulfilment, while QuickCart remains responsible for its own platform conduct, representations, payment handling and any duties imposed by law.
- Provide a route for non-delivery, fraud, seller disappearance, defective/misdescribed goods, unauthorised payment, duplicate payment and delivery disputes.
- Do not use blanket clauses claiming QuickCart has no liability for everything a seller or payment provider does. Do not attempt to waive statutory consumer rights or exclude liability for fraud, negligence, misrepresentation or defective performance.
- Do not make "no refunds under any circumstances" the default. Any exclusions, cancellation charges and return conditions must be lawful, fair, clearly disclosed before purchase and reviewed by counsel.
- Keep a case ID, timeline, communications, evidence, resolution and refund/reconciliation record for each complaint.

## 6. Privacy and security

- Publish a privacy notice that identifies the controller(s), data collected, purposes and lawful bases, recipients/processors (including hosting, payment, email and messaging providers), international transfers where relevant, retention periods, security measures, data-subject rights and contact route.
- Collect only data needed for the transaction. Make WhatsApp marketing/updates opt-in, separate from essential order processing, and honour STOP/withdrawal promptly.
- Do not expose customer order tokens, personal data, addresses, phone numbers, seller settlement IDs or provider credentials in public APIs, URLs, logs, analytics or frontend bundles.
- Set retention and deletion schedules for orders, customer data, webhook payloads, identity checks and support evidence. Preserve only what is legally necessary for accounting, dispute or security purposes.
- Maintain an incident-response process: contain, investigate, document, assess notification obligations and communicate accurately. Do not promise that a breach is impossible.
- Have the data-protection lead/counsel determine NDPA controller/processor roles, registration obligations (if any), DPIA needs, cross-border transfer requirements and whether a DPO is required.

## 7. Customer-facing documents required before public launch

These must be separate, accessible pages linked prominently from checkout, account creation and the site footer:
- Platform Terms of Service.
- Privacy Notice.
- Buyer Cancellation, Returns and Refund Policy.
- Seller Terms and Marketplace Rules.
- Prohibited/Restricted Products and Content Policy.
- Complaints, Disputes and Escalation Policy.
- Delivery/Fulfilment disclosure.
- Cookie/tracking notice and consent controls where applicable.

Each page must show its effective date and version. Store the version accepted by each seller and, where appropriate, each buyer. Obtain legal review before publishing. Avoid copying another marketplace's terms.

## 8. Operational launch checklist

- [ ] Adult/legal entity and authorised contracting representative confirmed.
- [ ] Nigerian legal review completed and written scope of platform/payment obligations recorded.
- [ ] ALATPay written confirmation for seller-specific business IDs and settlement accounts.
- [ ] Sandbox tests passed for each seller business, including successful, failed, expired, duplicate, mismatched and cancelled-order payments.
- [ ] Production settlement verified with a controlled low-value test for each approved seller, with seller consent.
- [ ] Customer-facing policies published, linked and versioned.
- [ ] Seller identity and listing moderation process staffed.
- [ ] Complaint/refund owner and escalation contact staffed.
- [ ] Privacy notice, data retention and incident response reviewed.
- [ ] Reconciliation and refund controls tested.
- [ ] Backups, access control, secret rotation and incident alerts verified.
- [ ] No unresolved critical/high security findings or failed required CI checks.

## Regulatory references for counsel

- FCCPC e-commerce business guidance: https://fccpc.gov.ng/business-guidance-on-e-commerce-2/
- FCCPC consumer rights and responsibilities: https://fccpc.gov.ng/consumers/consumer-rights-responsibilities/rights-responsibilities/
- Nigeria Data Protection Act / NDPC resources: https://ndpc.gov.ng/
- ALATPay webhook signature validation: https://docs.alatpay.ng/webhook-validation
- ALATPay bank-transfer settlement and business prerequisites: https://developer.alatpay.ng/pay-with-bank-transfer

The FCCPC guidance calls for clear terms, prominent privacy information, full pre-payment disclosures and an accessible complaint mechanism. The FCCPA consumer-rights materials also warn against terms that improperly waive statutory rights. Treat these as requirements to validate with counsel against the current law and the actual QuickCart operating model.
