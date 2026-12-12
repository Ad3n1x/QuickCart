# QuickCart Private Developer MCP

The Developer MCP is available only to the primary administrator through the QuickCart Admin Control Centre.

## Connection

- Endpoint: `https://quickcart-api-f7x7.onrender.com/developer-mcp`
- Authentication: HTTP Bearer token generated inside `/admin` → Developer Console.
- Token prefix: `qc_dev_mcp_`
- Lifetime: 30 days.
- Tokens are stored as SHA-256 hashes, shown once, and can be revoked from Admin.
- Seller and buyer accounts cannot create, list or revoke Developer MCP credentials.

## Tools

| Tool | Purpose |
|---|---|
| `quickcart_dev_feature_inventory` | Lists product areas and the current audit coverage. |
| `quickcart_dev_health_check` | Checks MongoDB and service configuration presence without exposing secret values. |
| `quickcart_dev_run_readonly_audit` | Counts core records and checks selected store/product/order references. |
| `quickcart_dev_recent_audit_activity` | Reads recent Developer MCP audit events. |
| `quickcart_dev_run_full_qa` | Dispatches the GitHub Actions QA workflow on `main`. |
| `quickcart_dev_get_full_qa_status` | Reads the latest five GitHub Actions QA runs. |

All Developer MCP calls are recorded in `developer_mcp_audit_logs`. The audit tools do not modify buyer, seller, product, inventory or order data. They do not initiate payments or send email/WhatsApp messages.

## Enable the full CI test runner

Set the following environment variable on the Render `quickcart-api` service:

- `GITHUB_ACTIONS_TOKEN`: a fine-grained GitHub token scoped only to `Ad3n1x/QuickCart`, with **Actions: Read and write** permission and repository metadata read access.

Do not put this token in frontend code, source control, MCP client configuration or chat. It must remain a Render server-side secret. The MCP health check reports only whether it is configured.

The full QA workflow is `.github/workflows/qa-agents.yml`. It runs project/static checks, backend unit tests, a production frontend build, desktop and mobile Playwright browser journeys, dependency audit and a bounded performance smoke test. A dispatch is limited to one request per minute.

## Important test coverage boundary

The full QA workflow is currently a CI regression suite, not a guarantee that every production feature has an end-to-end test. Existing browser journeys currently focus on storefront rendering, product search, guest cart/checkout summary, cart persistence, seller-route protection and mobile overflow. API/unit tests cover selected backend areas. Expand the test matrix as more workflows receive isolated fixtures.

No full test run should write to production customer accounts or call live payment providers. Production data checks are read-only.
