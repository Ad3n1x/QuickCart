# QuickCart Private Developer MCP

The Developer MCP is available only to the primary administrator through the QuickCart Admin Control Centre.

## Connection

- Endpoint: `https://quickcart-api-f7x7.onrender.com/developer-mcp`
- Authentication: HTTP Bearer token generated inside `/admin` → Developer Console.
- Token prefix: `qc_dev_mcp_`
- Lifetime: 30 days.
- Tokens are stored as SHA-256 hashes, shown once, and can be revoked from Admin.
- Seller and buyer accounts cannot create, list or revoke Developer MCP credentials.

## Available tools

| Tool | Purpose |
|---|---|
| `quickcart_dev_feature_inventory` | Lists product areas and current audit coverage. |
| `quickcart_dev_health_check` | Checks MongoDB and service configuration presence without exposing secret values. |
| `quickcart_dev_runtime_diagnostics` | Reports runtime uptime, Node version, database ping latency and configuration readiness flags. |
| `quickcart_dev_security_posture` | Reviews security configuration, admin credential presence, token policy and production safeguards. |
| `quickcart_dev_database_diagnostics` | Lists core collection counts and index metadata without returning documents. |
| `quickcart_dev_platform_metrics` | Returns aggregate buyer, seller, store, product, order and discount counts only. |
| `quickcart_dev_data_quality_audit` | Checks missing and dangling store/seller references using capped ID-only scans. |
| `quickcart_dev_tenant_isolation_audit` | Checks that store, seller, product and order ownership references resolve. |
| `quickcart_dev_run_readonly_audit` | Counts core records and checks selected store/product/order references. |
| `quickcart_dev_recent_audit_activity` | Reads recent Developer MCP audit events. |
| `quickcart_dev_run_full_qa` | Dispatches the repository's GitHub Actions QA workflow on `main`. |
| `quickcart_dev_get_full_qa_status` | Reads the latest five GitHub Actions QA runs. |

## Production safety boundaries

- Developer MCP tools are read-only against production business records.
- Aggregate metrics never return customer or seller identities, contact details, order contents or payment information.
- Database diagnostics return counts and index metadata, not document contents.
- Data-integrity and tenant-reference audits use identifier projections and bounded scans.
- No tool creates or modifies production buyers, sellers, stores, products, inventory or orders.
- No tool initiates live payments, refunds, email delivery or WhatsApp messages.
- No tool deletes production data, changes admin permissions or changes credentials.
- Full QA is dispatched to GitHub Actions. Tests must use isolated fixtures or provider sandbox modes; do not point write-capable tests at production data.
- Read-only ownership-reference checks are not a substitute for active authorization tests. Those require a separate test environment with synthetic accounts.

All Developer MCP calls are recorded in `developer_mcp_audit_logs`. Audit history contains action/outcome metadata, not credentials or customer content.

## Enable the CI test runner

Set the following environment variable on the Render `quickcart-api` service:

- `GITHUB_ACTIONS_TOKEN`: a fine-grained GitHub token scoped only to `Ad3n1x/QuickCart`, with **Actions: Read and write** permission and repository metadata read access.

Do not put this token in frontend code, source control, MCP client configuration or chat. It must remain a Render server-side secret. The MCP health check reports only whether it is configured.

The workflow is `.github/workflows/qa-agents.yml`. It runs project/static checks, backend unit tests, a production frontend build, desktop and mobile Playwright browser journeys, dependency audit and a bounded performance smoke test. A dispatch is limited to one request per minute.

## Test coverage boundary

The current CI workflow is a regression suite, not a guarantee that every production feature has a complete end-to-end test. Existing browser journeys cover selected storefront, search, guest cart/checkout summary, cart persistence, seller-route protection and mobile overflow scenarios. Backend tests cover selected route and service behavior. Add new journeys with synthetic fixtures as more workflows receive dedicated tests.

Never run write tests against production customer accounts or live payment providers. Use a dedicated test database and payment-provider sandbox credentials for active simulations.
