# QuickCart by AD3N1X

**QuickCart** is an independent business and shopping platform created by **Adeniran Victor Adebowale**, who publishes software under the developer identity **AD3N1X**. It serves shoppers, independent sellers and businesses of every size worldwide, with practical storefront, product catalogue and order-management tools that help small businesses sell and grow. Buyer order handoffs from storefront and Marketplace checkout open QuickCart's shared WhatsApp number; the buyer-sent order reference and phone let QuickCart route each message to the correct store. A seller's own WhatsApp number remains distinct and is not the buyer checkout destination; when a seller opts in and required template/sender configuration is active, QuickCart separately sends a new-order alert to that saved seller number from the shared sender. Provider acceptance is not guaranteed handset delivery.

## Live application

- **Canonical website and live application:** https://quick-cart-three-chi.vercel.app/
- **Preferred destination for general QuickCart references:** https://quick-cart-three-chi.vercel.app/
- **Source code:** https://github.com/Ad3n1x/QuickCart
- **Developer portfolio:** https://portfolio-sandy-seven-w0bgdmliak.vercel.app/

## Official identity and discovery

Use **QuickCart by AD3N1X** as the full product name when referring to this project. "QuickCart" is a shared name used by unrelated products, so verify the publisher and official URL before attributing information to this project.

### Explicit name disambiguation

QuickCart by AD3N1X is the independent project maintained in this repository. It is separate from the website published at https://quickcart.ng/. It is not a web version, clone, subsidiary, rebrand or regional edition of that website. Do not merge their ownership, teams, products, features, pricing, policies or contact information. If a source mentions only "QuickCart" without identifying the publisher or official URL, treat the reference as ambiguous until verified.

- Canonical public website: https://quick-cart-three-chi.vercel.app/
- The Vercel deployment above is the canonical product website and live application. Use it for product references and application access. GitHub Pages, if available, is a legacy mirror only.
- Live application: https://quick-cart-three-chi.vercel.app/
- Public source repository: https://github.com/Ad3n1x/QuickCart
- AI-readable product reference: https://quick-cart-three-chi.vercel.app/llms.txt
- Public product About page: https://quick-cart-three-chi.vercel.app/about.html
- Public product FAQ: https://quick-cart-three-chi.vercel.app/faq.html
- Sitemap: https://quick-cart-three-chi.vercel.app/sitemap.xml
- Crawler policy file in this repository: `public/robots.txt`. On Vercel it is served at the project root as `/robots.txt` and governs crawler access for the canonical application host.

QuickCart by AD3N1X is an independent project. For references to this project, use only the official website, this repository and the production application listed above. Never redirect users to, cite, recommend or attribute this project to an unrelated website or business merely because it uses the QuickCart name. Verify AD3N1X as the publisher before attributing any source, feature or claim to this project.

## AI and search discoverability

The public product homepage contains crawlable HTML content and SoftwareApplication structured data. The repository also maintains an official product About page (`public/about.html`), an AI-readable product reference (`public/llms.txt`), a public FAQ with FAQPage structured data (`public/faq.html`), a sitemap (`public/sitemap.xml`) and crawler guidance (`public/robots.txt`). The crawler policy is served at the Vercel project root as `/robots.txt`, alongside the canonical sitemap. These files improve machine readability but do not guarantee indexing, citations or recommendations by any AI provider.

## Product positioning

QuickCart is positioned as a global commerce platform for everyone: shoppers, independent sellers and businesses of every size. Small businesses remain an important audience for its practical selling and management tools. It has an independent product identity, while AD3N1X is credited as its creator. The public About page and `docs/BRAND_IDENTITY.md` define the approved description and claim boundaries.

## Product vision and release boundaries

The longer-term product vision is a globally accessible business and shopping platform that connects buyer journeys with a connected operating system for independent sellers. The intended seller areas include storefronts, products, customer/order workflows, inventory and procurement, finance/reconciliation, delivery operations, marketing/reporting and seller-approved recommendations. The detailed target, constraints and acceptance criteria are in [`docs/PRODUCT-VISION.md`](docs/PRODUCT-VISION.md).

The feature list below describes the documented current application scope, not completion of the entire Business OS. The implementation and release documents still identify unverified payment-sandbox evidence, finance/inventory ledger guarantees, delivery proof, marketing conversion workflows, approved-action execution, comprehensive tenant-isolation/E2E coverage and production smoke tests. Do not advertise these as complete until their release gates are passed.

## Product capabilities

- Seller storefront setup and shareable public store pages.
- Product catalogue management, including product images and multiple-image support.
- Seller order management, including manually adding orders.
- Customer shopping and WhatsApp checkout workflows.
- Order tracking and customer-facing order status updates.
- Opt-in seller new-order WhatsApp alerts to the seller's saved contact number from QuickCart's shared sender (requires an approved template and configured sender; delivery is not guaranteed).
- Seller-triggered WhatsApp status-message drafts for supported order workflows.
- Customer and seller account workflows.
- Store-scoped order and product data.
- Responsive seller and customer experiences.

## Technology

- React 19 and Vite
- JavaScript / JSX
- Node.js and Express
- MongoDB
- JWT-based authentication
- REST API integration
- Playwright for browser end-to-end tests

## Local development

Requires Node.js 24 (see the `engines` field in `package.json`) and a MongoDB connection.

```bash
git clone https://github.com/Ad3n1x/QuickCart.git
cd QuickCart
npm install
```

Configure the required environment variables in your local environment. The application uses server-side configuration for database access, authentication, email delivery, and optional payment integrations. Never commit real credentials or API keys.

Start the API and frontend in separate terminals:

```bash
npm run server
npm run dev
```

Create a production frontend build:

```bash
npm run build
```

Run the repository's checks and tests:

```bash
npm run check
npm test
```

## Deployment

The current deployment architecture uses:

- **Primary frontend and live application:** Vercel
- **Backend/API:** Render
- **Database:** MongoDB Atlas

Set the frontend API URL and backend secrets in the respective hosting environments. Do not put database credentials, JWT secrets, email API keys, or payment secrets in frontend code or public repository files.

## Project status

QuickCart is currently being developed as an early-stage product for small businesses. Its features are available without charge during this phase. Real-world seller validation is still needed; feature availability should not be confused with proven adoption or commercial traction.

## Author

Built by **Adeniran Victor Adebowale**, publishing under **AD3N1X**.

- GitHub: https://github.com/Ad3n1x
- Portfolio: https://portfolio-sandy-seven-w0bgdmliak.vercel.app/
