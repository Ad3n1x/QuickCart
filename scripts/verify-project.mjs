import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");
const checks = [];
function check(label, test) {
  assert.ok(test, label);
  checks.push(label);
}

const packageJson = JSON.parse(read("package.json"));
const workflowFiles = readdirSync(resolve(process.cwd(), ".github/workflows")).filter((file) => file.endsWith(".yml"));
const workflowNodeMajors = workflowFiles.flatMap((file) =>
  readFileSync(resolve(process.cwd(), ".github/workflows", file), "utf8")
    .split("\n")
    .filter((line) => line.trimStart().startsWith("node-version:"))
    .map((line) => Number.parseInt(line.split(":")[1].trim().replaceAll("\"", "").replaceAll("'", ""), 10))
);
const packageNodeMajor = Number.parseInt(packageJson.engines?.node?.split(">=")[1], 10);
const html = read("index.html");

check("GitHub Actions use the Node.js major declared by package.json",
  packageNodeMajor > 0 && workflowNodeMajors.length > 0 &&
  workflowNodeMajors.every((major) => major === packageNodeMajor));
const main = read("src/main.jsx");
const apiClient = read("src/lib/api.js");
const app = [read("src/App.jsx"), read("src/app/App.jsx"), read("src/lib/order-utils.js"), read("src/lib/identity.js"), read("src/lib/navigation.js"), read("src/lib/shared-cart.js"), read("src/features/dashboard/DashboardViews.jsx"), read("src/features/storefront/PublicStore.jsx"), read("src/lib/checkout-id.js"), read("src/lib/cart-quantity.js"), read("src/features/auth/AuthViews.jsx"), read("src/features/auth/PasswordRecovery.jsx"), read("src/features/marketing/Landing.jsx"), read("src/features/receipts/ReceiptScanner.jsx"), read("src/features/receipts/OrderReceiptModal.jsx"), read("src/components/common/SharedUI.jsx"), read("src/components/forms/PhoneField.jsx")].join("\n");
const css = read("src/styles/main.css");
const serviceWorker = read("public/sw.js");
const vite = read("vite.config.js");
const apiIndex = read("api/index.js");
const api = [apiIndex, read("server/src/config/database.js"), read("server/src/middleware/auth.js"), read("server/src/services/email.js"), read("server/src/services/payments.js"), read("server/src/services/stores.js"), read("server/src/config/plans.js"), read("server/src/utils/identity.js"), read("server/src/routes/customer-auth.js"), read("server/src/routes/seller-auth.js"), read("server/src/routes/account-password-recovery.js"), read("server/src/routes/store.js"), read("server/src/routes/payments.js"), read("server/src/routes/discounts.js"), read("server/src/routes/orders.js"), read("server/src/utils/order-cancellation-policy.js"), read("server/src/services/order-pricing.js"), read("server/src/services/inventory.js"), read("server/src/services/notification-outbox.js")].join("\n");
const workflow = read(".github/workflows/deploy-pages.yml");
const vercel = JSON.parse(read("vercel.json"));
const vercelCsp = vercel.headers.flatMap(rule => rule.headers || []).find(header => header.key === "Content-Security-Policy")?.value || "";
const cspDirectives = new Map(vercelCsp.split(";").map(directive => {
  const [name, ...sources] = directive.trim().split(/\s+/);
  return [name, sources];
}));
const scriptSources = cspDirectives.get("script-src") || [];
const frameSources = cspDirectives.get("frame-src") || [];
const marketplace = read("src/features/marketplace/Marketplace.jsx");
const sharedUI = read("src/components/common/SharedUI.jsx");
const paymentReceiptUpload = read("src/components/forms/PaymentReceiptUpload.jsx");
const paymentReceiptRules = read("src/lib/payment-receipt.js");
const paymentReceiptOcr = read("src/lib/payment-receipt-ocr.js");
const sellerDashboard = read("src/features/dashboard/DashboardViews.jsx");
const orderRoutes = read("server/src/routes/orders.js");
const orderRoutesWithoutLegacyProjection = orderRoutes.replace(/const internalOrderProjection=\{[^\n]+\};/, "");
const storeRoutes=read("server/src/routes/store.js");
const publicStoreRoutes=storeRoutes.slice(storeRoutes.indexOf("app.get('/api/marketplace'"));
const retiredMessagingFiles = [
  "server/src/routes/whatsapp-inbox.js", "server/src/routes/whatsapp-settings.js", "server/src/routes/whatsapp-webhook.js",
  "server/src/services/whatsapp.js", "server/src/services/whatsapp-connections.js", "server/src/services/whatsapp-credentials.js",
  "server/src/services/whatsapp-embedded-signup.js", "src/features/dashboard/WhatsAppInbox.jsx",
  "src/features/dashboard/WhatsAppConnectionSettings.jsx", "src/lib/whatsapp.js", "src/styles/whatsapp-inbox.css",
  "src/styles/whatsapp-inbox-connection.css", "src/styles/whatsapp-connections.css", "tests/unit/whatsapp-inbox.test.js",
  "tests/unit/whatsapp-settings.test.js", "tests/unit/whatsapp-webhook.test.js"
];
const retiredIntegrationToken = ["what", "sapp"].join("");
const sellerDashboardWithoutHandoffGuidance = sellerDashboard.replace(/If this number uses WhatsApp,[^<]*/gi, "");
const orderHandoffComponent = read("src/components/common/SellerOrderHandoff.jsx");
const orderHandoffLibrary = read("src/lib/order-handoff.js");
const activeCustomerSurface = [apiIndex, orderRoutesWithoutLegacyProjection, publicStoreRoutes, marketplace,
  read("src/features/storefront/PublicStore.jsx"), sellerDashboardWithoutHandoffGuidance, read("src/features/marketing/Landing.jsx"),
  read("src/features/auth/AuthViews.jsx"), read("src/components/forms/PhoneField.jsx"), read("src/lib/i18n.js")].join("\n");

check("Product modal CSS uses real line breaks and does not contain escaped newline tokens",
  !css.includes("\\n") &&
  css.includes("/* Product add/edit modal polish */") &&
  css.includes(".product-modal{width:min(620px,calc(100vw - 24px));"));
check("Vercel CSP permits OCR WebAssembly without enabling third-party Meta signup",
  scriptSources.join(" ") === "'self' 'wasm-unsafe-eval'" &&
  frameSources.join(" ") === "'self'");

check("Vite HTML entry exists and points to the JavaScript React entrypoint",
  existsSync("src/main.jsx") && !existsSync("src/main.tsx") && !existsSync("src/App.tsx") && /src\/main\.jsx/.test(html) && !/src\/main\.tsx/.test(html));
check("Offline storefront cache is only used for network failures, not HTTP errors",
  /if\(!e\?\.status&&method===["']GET["']&&path\.startsWith\(["']\/api\/storefront\/["']\)\)/.test(apiClient));
check("Public storefront cache keys use the same encoded path for reads and writes",
  /qc_public_["']\+path/.test(apiClient) && /qc_public_\/api\/storefront\/["']\+encodeURIComponent\(route\.slug\)/.test(app));
check("API client is isolated in a dedicated module and imported by feature modules",
  app.includes("lib/api.js") && /export \{ api \}/.test(apiClient) && /AbortController/.test(apiClient) && /isPublicStorefront/.test(apiClient));
check("React entrypoint imports the active app and global stylesheet",
  /from ["']\.\/App\.jsx["']/.test(main) && /import ["']\.\/index\.css["']/.test(main));
check("Production entrypoint includes a render-error boundary",
  /FatalBoundary/.test(main) && /getDerivedStateFromError/.test(main));
check("Only one Vite configuration is present, deployment base is explicit, and Arena previews are host-allowed",
  !existsSync("vite.config.ts") && /VITE_GITHUB_PAGES/.test(vite) && /\/QuickCart\//.test(vite) &&
  /allowedHosts:\s*\[['\"]\.e2b\.app['\"]\]/.test(vite));
check("Tailwind v4 PostCSS is configured with QuickCart semantic design tokens and utility scanning",
  Boolean(packageJson.devDependencies?.tailwindcss && packageJson.devDependencies?.["@tailwindcss/postcss"] && packageJson.devDependencies?.postcss && packageJson.devDependencies?.autoprefixer) &&
  existsSync("tailwind.config.js") && existsSync("postcss.config.js") &&
  /@import ["\']tailwindcss\/utilities["\']/.test(css) &&
  /qc-shop-card/.test(app) &&
  /customer-tracking-toggle/.test(app));
check("Package exposes build, API-server, and local-development commands",
  Boolean(packageJson.scripts?.build && packageJson.scripts?.server && packageJson.scripts?.dev));
check("Marketplace and seller storefront share a persistent cart with legacy storefront-cart migration and cross-tab syncing",
  /SHARED_CART_STORAGE_KEY\s*=\s*"qc_marketplace_cart"/.test(app) &&
  /readSharedShoppingCart/.test(app) && /writeSharedShoppingCart/.test(app) &&
  /subscribeToSharedShoppingCart/.test(app) &&
  /LEGACY_STOREFRONT_CART_PREFIX\s*=\s*"qc_cart:"/.test(app) &&
  /cart\[productId\]\s*=\s*\(Number\(cart\[productId\]\)\s*\|\|\s*0\)\s*\+\s*quantity/.test(app) &&
  /window\.addEventListener\("storage",\s*sync\)/.test(app));
check("Customer order history requires a customer-authenticated API route",
  /app\.get\('\/api\/customer\/orders',customerAuth/.test(api));
check("Guest checkout accepts customer details without registration while validating optional customer sessions",
  /app\.post\('\/api\/orders',checkoutLimit,async/.test(api) &&
  /resolveOrderCustomer\(req,database/.test(api) &&
  /guestCheckout:!customer/.test(api) &&
  /GUEST_EMAIL_REQUIRED/.test(api) &&
  /customerConfirmationTokenHash/.test(api) &&
  /INVALID_CUSTOMER_SESSION/.test(api));
check("Guest checkout sends no empty bearer token and submits a reviewed server quote",
  /headers:\{Authorization:customerToken\?"Bearer "\+customerToken:""\}/.test(app) &&
  /quoteVersion:orderQuote\.quoteVersion/.test(app));
check("Order idempotency has a database uniqueness constraint",
  /createIndex\(\{storeId:1,clientOrderId:1\},\{unique:true/.test(api));
check("Seller order archival is store-scoped, terminal-status-only, and retains order history",
  /app\.delete\('\/api\/orders\/:id',auth/.test(api) &&
  /findOne\(\{id:req\.params\.id,storeId:store\.id\}\)/.test(api) &&
  /!\["cancelled","delivered","picked_up"\]\.includes\(current\.status\)/.test(api) &&
  /archivedAt:\{\$exists:false\}/.test(api) &&
  /historyRetained:true/.test(api));
check("Store deletion preserves order history and blocks deletion while inventory is reserved",
  api.includes("STORE_HAS_ORDER_HISTORY") &&
  api.includes("STORE_HAS_ACTIVE_RESERVATIONS") &&
  api.includes('\"inventoryReservations.state\":\"reserved\"') &&
  !/orders\\.deleteMany\\(\\{storeId:store\\.id\\}\\)/.test(api));
check("Customer accounts cannot retain seller credentials or enter the seller dashboard",
  /localStorage\.removeItem\("quickcart_token"\);localStorage\.removeItem\("quickcart_store_id"\);localStorage\.removeItem\("quickcart_login_at"\);localStorage\.setItem\("quickcart_customer_token"/.test(app) &&
  /if\(route\.type!=="app"\|\|!\(customerSession\|\|localStorage\.getItem\("quickcart_customer_token"\)\)\)return;localStorage\.removeItem\("quickcart_token"\)/.test(app) &&
  /if\(route\.type==="app"&&\(customerSession\|\|localStorage\.getItem\("quickcart_customer_token"\)\)\)return <Landing/.test(app) &&
  /localStorage\.removeItem\("quickcart_customer_token"\);localStorage\.removeItem\("quickcart_customer"\);setCustomerSession\(null\);localStorage\.setItem\("quickcart_token"/.test(app));
check("Customer storefront uses the new responsive product card and full-width quantity stepper",
  /qc-shop-card/.test(app) &&
  /qc-shop-stepper/.test(app) &&
  /\.qc-shop-stepper\{display:grid;grid-template-columns:42px minmax\(0,1fr\) 42px/.test(css) &&
  /@media\(max-width:640px\)[\s\S]*?\.qc-shop-stepper/.test(css));
check("Dashboard header remains in document flow and content has no fixed-header compensation gap",
  /\.app-topbar\{position:sticky!important;top:0!important/.test(css) &&
  /\.app-content\{padding-top:0!important\}/.test(css));
check("Analytics graphs use real order timestamps and totals with selectable reporting periods",
  /new Date\(order\.createdAt\)/.test(app) &&
  /Number\(order\.total\|\|0\)/.test(app) &&
  /Last 7 days/.test(app) && /Last 30 days/.test(app) && /Last 90 days/.test(app) &&
  /chart-sales-line/.test(css) && /analytics-bars/.test(css));
check("Customer checkout defaults to pickup",
  /\[ful,setFul\]=useState\("pickup"\)/.test(app));
check("Checkout retries reuse a UUID idempotency key only for the same cart and checkout details",
  /checkoutFingerprint=JSON\.stringify/.test(app) && /getCheckoutRequestId\(clientOrderKey,checkoutFingerprint\)/.test(app) &&
  /getCheckoutRequestId\(storageKey, fingerprint\)/.test(app) && app.includes("saved.fingerprint === fingerprint") &&
  /clearCheckoutRequestId\(clientOrderKey\)/.test(app));
check("Customer receipt OCR validates uploads and always releases worker resources",
  /file\.size>10\*1024\*1024/.test(app) &&
  /if\(worker\)try\{await worker\.terminate\(\)\}catch\{\}/.test(app) &&
  /URL\.revokeObjectURL\(preview\)/.test(app));
check("Storefront and per-seller marketplace checkout upload validated buyer receipts only after order creation",
  /<PaymentReceiptUpload value=\{paymentReceipt\}/.test(app) &&
  /submitOrderPaymentReceipt\(order\.orderId,paymentReceipt/.test(app) &&
  /<PaymentReceiptUpload value=\{paymentReceipts\[String\(group\.store\.id\)\]/.test(marketplace) &&
  /submitOrderPaymentReceipt\(response\.orderId,receipt/.test(marketplace) &&
  /2 \* 1024 \* 1024/.test(paymentReceiptRules) &&
  /image\/jpeg/.test(paymentReceiptRules) && /image\/png/.test(paymentReceiptRules) && /image\/webp/.test(paymentReceiptRules) &&
  /onPreparingChange/.test(paymentReceiptUpload));
check("Buyer payment receipt images are OCR-screened for receipt text before upload, not collected by seller UI",
  /preparePaymentReceiptFile/.test(paymentReceiptRules) &&
  /analyzePaymentReceiptImage/.test(paymentReceiptOcr) &&
  /classifyPaymentReceiptText/.test(paymentReceiptOcr) &&
  /does not look like a payment receipt/.test(paymentReceiptRules) &&
  /Your payment receipt for/.test(marketplace) &&
  /OCR can catch unrelated pictures/.test(paymentReceiptUpload) &&
  !/PaymentReceiptUpload/.test(sellerDashboard));
check("Marketplace offers receipt uploads and auto-refreshed order monitoring in an accessible popup",
  /market-cart-receipt-notice/.test(marketplace) &&
  /market-cart-receipt-shortcuts/.test(marketplace) &&
  /market-cart-receipt-picker/.test(marketplace) &&
  /<Modal open=\{orderMonitorOpen\}/.test(marketplace) &&
  /setOrderMonitorOpen\(true\)/.test(marketplace) &&
  /api\("\/api\/customer\/orders"/.test(marketplace) &&
  /customer-status/.test(marketplace) &&
  /window\.setInterval\(refreshNow,12000\)/.test(marketplace) &&
  /uploadMarketplaceOrderReceipt/.test(marketplace));
check("Seller settings retain storefront, delivery and payment controls without shared-inbox or automated-alert settings",
  /Store settings/.test(sellerDashboard) && /Delivery/.test(sellerDashboard) &&
  /payment details/i.test(sellerDashboard) &&
  !/whatsapp(?:OrderNotificationsEnabled|Alerts?|Inbox|ConnectionSettings|Webhook|Consent)/i.test(sellerDashboard));
check("Shared modal supports labeled dialogs, focus management, keyboard dismissal, and optional closed state",
  /export function Modal\(\{open=true/.test(sharedUI) &&
  /aria-modal="true" aria-labelledby=\{titleId\}/.test(sharedUI) &&
  /aria-describedby=\{subtitle\?subtitleId:undefined\}/.test(sharedUI) &&
  /event\.key==="Escape"/.test(sharedUI) &&
  /event\.key!=="Tab"/.test(sharedUI) &&
  /previouslyFocused\?\.isConnected/.test(sharedUI) &&
  /if\(!open\)return null/.test(sharedUI));
check("Checkout idempotency rejects malformed and legacy un-fingerprinted keys",
  app.includes("UUID_V4.test(String(saved.id || \"\"))") &&
  app.includes("createCheckoutRequestId()") &&
  !app.includes("typeof saved === \"string\" ? saved"));
check("Buyer and seller accounts both expose secure forgot-password and reset-password flows",
  app.includes("account-recovery") &&
  app.includes("Forgot password?") &&
  api.includes("createAccountPasswordResetEmailSender") &&
  api.includes("account_password_resets") &&
  api.includes("15 * 60 * 1000") &&
  api.includes("passwordChangedAt"));

check("Deployment workflow checks backend syntax and verifies live sitemap files",
  /node --check api\/index\.js/.test(workflow) &&
  /Verify live SEO files/.test(workflow) &&
  /sitemap\.xml/.test(workflow));

check("Restored cart is not cleared before storefront products finish loading",
  /if\(!data\?\.store\|\|!Array\.isArray\(data\?\.products\)\)return;/.test(app));
check("Storefront stock reconciliation prunes only its own products and preserves other sellers in the shared cart",
  /const next=\{\.\.\.prev\};\s*let changed=false;\s*for\(const x of p\)/.test(app) &&
  /if\(qty>0\)next\[x\.id\]=qty;else delete next\[x\.id\]/.test(app) &&
  /return changed\?next:prev/.test(app));

check("Adding the first product opens the accessible storefront order summary popup",
  /const adding=Number\(delta\)>0;\s*if\(adding&&cartCount===0\)setOpenCheckoutAfterAdd\(true\)/.test(app) &&
  /if\(!openCheckoutAfterAdd\|\|!items\.length\)return;setOpenCheckoutAfterAdd\(false\);setCheckoutOpen\(true\)/.test(app) &&
  app.includes('checkoutOpen&&hasCheckoutItems&&<Modal title="Order summary"') &&
  !/setPanelsExpanded|panelsExpanded|panelsPreferenceStore/.test(app));
check("Legacy guest and matching customer storefront carts merge into the shared bag without importing another customer’s cart",
  /owner !== "guest" && \(!email \|\| owner !== email\)/.test(app) &&
  /cart\[productId\] = \(Number\(cart\[productId\]\) \|\| 0\) \+ quantity/.test(app));

check("Storefront order tracking opens on demand in an accessible modal while preserving order actions",
  /className="customer-tracking-modal"/.test(app) &&
  /trackingVisible&&<CustomerOrderStatus orders=\{displayedTrackingOrders\}/.test(app) &&
  /onClose=\{closeTracking\}/.test(app) &&
  /onModifyOrder=\{modifyCustomerOrder\}/.test(app) &&
  /onPaymentReceiptUploaded=\{markPaymentReceiptUploaded\}/.test(app) &&
  /aria-haspopup="dialog" aria-expanded=\{trackingVisible\}/.test(app) &&
  /trackingOrders=customerOrders\.filter/.test(app));

check("Storefront My orders shows order summaries with one expanded full-tracking dropdown at a time",
  /trackingDetailsIdPrefix=useId\(\)/.test(app) &&
  /aria-expanded=\{expanded\}/.test(app) &&
  /hidden=\{!expanded\}/.test(app) &&
  /setExpandedOrderId\(current=>current===orderId\?"":orderId\)/.test(app) &&
  /initialExpandedOrderId=\{trackingOrderId\}/.test(app));

check("Marketplace My orders expands one tracking dropdown at a time without route navigation",
  /data-order-id=\{orderId\}/.test(marketplace) &&
  /aria-expanded=\{trackingExpanded\}/.test(marketplace) &&
  /MarketplaceOrderTrackingDetails order=\{order\}/.test(marketplace) &&
  /trackingOrderId:new URLSearchParams\(window\.location\.search\)/.test(app) &&
  /displayedTrackingOrders=trackingOrderId\?trackingOrders\.filter/.test(app) &&
  /const orderTrackingPath=.*trackingOrderId=/.test(marketplace) &&
  /orderTrackingHref\(order\.storeSlug,orderId\)/.test(marketplace) &&
  /onClick=\{event=>openOrderTracking\(event,order\.storeSlug,orderId\)\}/.test(marketplace) &&
  /go\("\/store\/"\+encodeURIComponent\(slug\),true\)/.test(app));

check("Every in-stock product card has accessible plus and minus quantity controls without remove-one wording",
  !app.includes("Remove one") &&
  app.includes("qc-shop-stepper") &&
  app.includes('aria-label={t("Decrease {productName} quantity",{productName:x.name})}') &&
  app.includes('aria-label={t("Increase {productName} quantity",{productName:x.name})}') &&
  app.includes('disabled={qty<=0}') &&
  app.includes('disabled={qty>=stock}'));

check("Successful storefront checkout opens the order-monitoring modal",
  /setTrackingVisible\(true\)/.test(app) &&
  /trackingVisible&&<CustomerOrderStatus/.test(app) &&
  /className="customer-tracking-modal"/.test(app) &&
  /id="customer-order-tracking" className="customer-order-status customer-order-status-popup"/.test(app));

check("First product opens the storefront order summary popup while quantity adjustments preserve rapid increments",
  /\[openCheckoutAfterAdd,setOpenCheckoutAfterAdd\]=useState\(false\)/.test(app) &&
  /if\(adding&&cartCount===0\)setOpenCheckoutAfterAdd\(true\)/.test(app) &&
  /if\(!openCheckoutAfterAdd\|\|!items\.length\)return;setOpenCheckoutAfterAdd\(false\);setCheckoutOpen\(true\)/.test(app) &&
  /updateCart=\(id,delta\)/.test(app) &&
  /adjustCartItemQuantity\(prev,id,delta,product\?\.stock\)/.test(app) &&
  /onClick=\{\(\)=>updateCart\(x\.id,1\)\}/.test(app));

check("Marketplace add and cart controls apply functional, stock-limited quantity adjustments",
  /const adjustQty=\(id,delta\)=>\{const product=catalog\.products\.find\(item=>item\.id===id\);setCart\(prev=>adjustCartItemQuantity\(prev,id,delta,product\?\.stock\)\)\};/.test(marketplace) &&
  /const add=\(product\)=>\{adjustQty\(product\.id,1\);setMessage\(""\)\};/.test(marketplace) &&
  /onClick=\{\(\)=>adjustQty\(item\.id,1\)\} disabled=\{item\.quantity>=item\.stock\}/.test(marketplace));

check("Server order history remains authoritative after reload while merging the latest seller status",
  /const currentById=new Map\(current\.map\(order=>\[String\(order\.id\),order\]\)\)/.test(app) &&
  /result\.orders\s*\.filter\(order=>String\(order\.storeId\)===String\(storeId\)\)/.test(app) &&
  /const currentOrder=currentById\.get\(String\(order\.id\)\)/.test(app) &&
  /mergeCustomerOrderStatus\(currentOrder\|\|order,order\)/.test(app) &&
  /setCustomerOrders\(current=>\{/.test(app));
check("Customer order quantity changes use idempotent inventory reservations and preserve minimum quantities",
  /\/api\/orders\/:id\/customer-update/.test(api) &&
  /customerConfirmationTokenHash/.test(api) &&
  /CUSTOMER_CANCELABLE_ORDER_STATUSES\s*=\s*Object\.freeze\(\[\s*"new",\s*"confirmed"\s*\]\)/.test(api) &&
  /CUSTOMER_CANCELLATION_LOCKED_PAYMENT_STATUSES\s*=\s*Object\.freeze\(\[\s*"paid",\s*"awaiting_transfer"\s*\]\)/.test(api) &&
  /status:\{\$in:CUSTOMER_CANCELABLE_ORDER_STATUSES\}/.test(api) &&
  /reserveAdditionalInventory\(database,\{orderId:order\.id,storeId:order\.storeId,productId:itemId,quantity:1,changeId,now:clock\}\)/.test(api) &&
  /releaseAdditionalInventory\(database,\{orderId:order\.id,storeId:order\.storeId,productId:itemId,quantity:1,changeId,now:clock\}\)/.test(api) &&
  /if\(action==="increase"\)/.test(api) &&
  /Each item must stay at quantity one or more/.test(api));
check("Buyer MCP cancellation shares the server policy and atomically guards status, items and payment state",
  /isCustomerOrderCancellationEligible\(order\)/.test(read("server/src/mcp/quickcart-buyer-mcp.js")) &&
  /status:\{\$in:CUSTOMER_CANCELABLE_ORDER_STATUSES\},items:order\.items,paymentStatus:\{\$nin:CUSTOMER_CANCELLATION_LOCKED_PAYMENT_STATUSES\}/.test(read("server/src/mcp/quickcart-buyer-mcp.js")));
check("Customer order tracking exposes plus/minus and cancel actions and refreshes storefront data after changes",
  /onModifyOrder/.test(app) &&
  /action:"reduce",itemId:item\.id/.test(app) &&
  /action:"increase",itemId:item\.id/.test(app) &&
  /action:"cancel"/.test(app) &&
  /onStoreRefresh\?\.\(fresh\)/.test(app) &&
  /onStoreRefresh=\{setPublicData\}/.test(app));
check("Customer order edits recover through a current, audience-scoped customer session",
  /const customerToken=localStorage\.getItem\("quickcart_customer_token"\)/.test(app) &&
  /headers:customerToken\?\{Authorization:"Bearer "\+customerToken\}:\{\}/.test(app) &&
  /audience:"quickcart-customer"/.test(api) &&
  /customer_users"\)\.findOne/.test(api) &&
  /current\.emailVerified!==true/.test(api) &&
  /Number\(payload\.authVersion\|\|0\)!==Number\(current\.authVersion\|\|0\)/.test(api) &&
  /normalizeEmail\(order\.customerEmail\)===normalizeEmail\(customer\.email\)/.test(api));
check("Startup no longer deletes saved customer order confirmation tokens",
  /localStorage\.setItem\("qc_order_reset_v1","done"\)/.test(app) &&
  !/localStorage\.removeItem\(key\)[^\n]*qc_customer_orders|key\.startsWith\("qc_order_token:"\)[^\n]*removeItem/.test(app));
check("Order-edit controls validate successful server responses, show action-specific loading states, and prevent duplicate requests",
  /if\(busy===order\.id\)return/.test(app) &&
  /setMsg\(e\.message\|\|"Could not update this order/.test(app) &&
  app.includes('finally{setBusy("");setBusyAction("")}') &&
  /if\(!order\|\|busy\|\|orderEditBusy\)return/.test(app) &&
  /if\(!result\?\.order\?\.id\)throw new Error/.test(app) &&
  /busyAction==="update"\?"Updating…":"Confirming…"/.test(app) &&
  /customer-cancel-order/.test(app));
check("Storefront order tracking is closed by default unless a selected order is linked; product cards do not contain order-edit rows",
  /\[trackingVisible,setTrackingVisible\]=useState\(\(\)=>Boolean\(trackingOrderId\)\)/.test(app) &&
  /useEffect\(\(\)=>\{setTrackingVisible\(Boolean\(trackingOrderId\)\)\},\[trackingOrderId\]\)/.test(app) &&
  /trackingVisible\?"Close order tracking":"Track my orders"/.test(app) &&
  /trackingVisible&&<CustomerOrderStatus/.test(app) &&
  /aria-haspopup="dialog"/.test(app) &&
  !/editableOrderLines\.filter\(item=>String\(item\.id\)===String\(x\.id\)\)/.test(app) &&
  /qc-shop-stepper/.test(app));
check("Guest checkout is available without a customer account and keeps order tracking on the same device",
  /const ready=Boolean\(hasCheckoutItems&&ful&&customerForm\.name\.trim\(\)&&customerForm\.phone\.trim\(\)/.test(app) &&
  /Checkout as guest/.test(app) &&
  /qc_guest_orders:/.test(app) &&
  /guestCheckout:!customer/.test(app) &&
  !/if\(!customer\)\{onLogin\?\.\("login"\);return;\}/.test(app));
check("Storefront checkout summary opens in a populated, accessible popup; order tracking remains on demand",
  app.includes("const hasCheckoutItems=items.length>0") &&
  app.includes('checkoutOpen&&hasCheckoutItems&&<Modal title="Order summary"') &&
  app.includes('items.length?setCheckoutOpen(true):openMarketplaceCart()') &&
  app.includes("setOpenCheckoutAfterAdd(true)") &&
  /className="customer-tracking-modal"/.test(app) &&
  /trackingVisible&&<CustomerOrderStatus/.test(app) &&
  /saved\.filter\(o=>o&&o\.id!=null&&o\.storeId!=null&&String\(o\.storeId\)===String\(storeId\)\)/.test(app));

check("Customer order tracking deduplicates repeated order IDs, idempotency keys, and immediate duplicate submissions",
  /function dedupeCustomerOrders\(list\)/.test(app) &&
  /seenIds\.has\(id\)/.test(app) &&
  /seenClientIds\.has\(clientKey\)/.test(app) &&
  /Math\.abs\(created-previous\)<=5000/.test(app) &&
  /setCustomerOrders\(dedupeCustomerOrders\(remote\.map/.test(app) &&
  /setCustomerOrders\(current=>dedupeCustomerOrders\(\[savedOrder,\.\.\.current\]\)\.slice\(0,10\)\)/.test(app));

check("Customer order quantities use plus and minus controls backed by idempotent inventory adjustments",
  /action:"increase"/.test(app) && /action:"reduce"/.test(app) &&
  /reserveAdditionalInventory/.test(api) && /releaseAdditionalInventory/.test(api) &&
  /Each item must stay at quantity one or more/.test(api));

check("Service worker refreshes cached shell and fetches JS/CSS assets network-first",
  /const CACHE = 'quickcart-shell-v5'/.test(serviceWorker) &&
  serviceWorker.includes("const isAsset = /\\.(?:js|css)(?:$|\\?)/i") &&
  serviceWorker.includes("fetch(request, { cache: 'no-store' })"));

check("Storefront and Marketplace preserve secure order tracking while optional seller handoff stays buyer-initiated",
  /setTrackingVisible\(true\)/.test(app) &&
  /Order created and saved\. Track seller updates in your order monitor\./.test(app) &&
  /customer-status/.test(orderRoutes) &&
  /sendOrderUpdateEmail/.test(orderRoutes) &&
  /channel:\"email\"/.test(orderRoutes) &&
  !/\/api\/whatsapp\//i.test(activeCustomerSurface) &&
  !activeCustomerSurface.includes("customer-whatsapp-sent") &&
  !activeCustomerSurface.includes("whatsappOptIn") &&
  /orderCreationSummary/.test(orderRoutes) &&
  /sellerHandoffPhone/.test(orderRoutes) &&
  /buildSellerOrderHandoffHref/.test(orderHandoffComponent) &&
  /Review prefilled message/.test(orderHandoffComponent) &&
  /This opens WhatsApp to this seller’s contact number, not a shared QuickCart inbox/.test(orderHandoffComponent) &&
  /public-guest-checkout-note/.test(app) &&
  !read("src/lib/i18n.js").includes("shared QuickCart number") &&
  /new URL\(href\)/.test(orderHandoffComponent) &&
  /target=\"_blank\"/.test(orderHandoffComponent) &&
  /rel=\"noopener noreferrer\"/.test(orderHandoffComponent) &&
  /<SellerOrderHandoff order=\{o\}/.test(app) &&
  /<SellerOrderHandoff order=\{x\}/.test(marketplace) &&
  /sellerHandoffPhone:order\.sellerHandoffPhone/.test(app) &&
  /response\.sellerHandoffPhone/.test(marketplace) &&
  /https:\/\/wa\.me\//.test(orderHandoffLibrary));
check("Obsolete messaging routes, services, settings, styles and retry cron are absent",
  retiredMessagingFiles.every(path => !existsSync(path)) &&
  !apiIndex.toLowerCase().includes(retiredIntegrationToken) &&
  !orderRoutesWithoutLegacyProjection.toLowerCase().includes(retiredIntegrationToken) &&
  !(vercel.crons || []).some(cron => String(cron.path || "").includes("retry-seller-order-alerts")));
check("Seller settings retain a generic private store contact phone",
  /PhoneField label="Store contact phone \(optional\)"/.test(sellerDashboard) &&
  /details\.contactPhone/.test(sellerDashboard) &&
  /contactPhone/.test(storeRoutes));
check("Public storefront and Marketplace projections omit private seller contact numbers",
  !/contactPhone|vendorPhone|whatsappPhone|whatsappInboxConnected/.test(publicStoreRoutes));
check("Legacy message consent and sent markers stay excluded from order projections",
  /whatsappOptIn:0/.test(orderRoutes) && /whatsappSent:0/.test(orderRoutes) && /whatsappSentAt:0/.test(orderRoutes));

check("Checkout has a per-store duplicate-submit lock and stable retry idempotency key",
  /quickcart_checkout_lock:/.test(app) &&
  /sessionStorage\.getItem\(checkoutLockKey\)==="1"/.test(app) &&
  /clientOrderId/.test(app) &&
  /clientOrderKey/.test(app));

check("Order retries replay only the same buyer's existing store order under a UUID idempotency key",
  /findOne\(\{storeId:request\.storeId,clientOrderId\}\)/.test(api) &&
  /orderFingerprint===fingerprint/.test(api) && /checkoutOwnerKey===ownerKey/.test(api) &&
  /orders_store_clientOrder_unique/.test(api));
check("Customer order edits use compare-and-set status and item snapshots to reject stale concurrent updates",
  /status:\{\$in:CUSTOMER_CANCELABLE_ORDER_STATUSES\},items:order\.items/.test(api) &&
  /order changed elsewhere\. Refresh tracking and try again\./.test(api) &&
  /if\(!result\.modifiedCount\)/.test(api));
check("Order creation reserves stock with an idempotent ledger and reconciles partial failures safely",
  /reserveOrderInventory\(database/.test(api) &&
  /releaseOrderInventory\(database/.test(api) &&
  /inventory_reservations/.test(api) &&
  /INVENTORY_RECONCILIATION_REQUIRED/.test(api));
check("Order cancellation restores reserved stock only after a guarded conditional status change",
  /orders\.updateOne\(\{id:current\.id,storeId:store\.id,status:current\.status,fulfillment:current\.fulfillment,paymentStatus:current\.paymentStatus,\$and:\[/.test(api) &&
  /if\(!result\.modifiedCount\)return res\.status\(409\)/.test(api) &&
  /await releaseOrderInventory\(database,current\.id,store\.id/.test(api));

check("Seller order status cannot reopen cancelled orders or cancel orders during an active provider payment",
  /if\(current\.status==="cancelled"\)return res\.status\(409\)\.json\(\{error:"Cancelled orders cannot be reopened/.test(api) &&
  /if\(status==="cancelled"&&isCustomerCancellationPaymentLocked\(current\)\)/.test(api) &&
  /paymentProvider:\{\$ne:"alatpay"\}/.test(api) && /paymentTransactionId:\{\$exists:false\}/.test(api) &&
  /shipped:\["delivered"\],delivered:\[\],picked_up:\[\],cancelled:\[\]/.test(api));


check("Seller order status changes follow fulfillment-specific transitions and tracking includes picked-up orders",
  /const nextStatuses=\{new:\["confirmed","cancelled"\],confirmed:\["processing","cancelled"\],processing:current\.fulfillment==="delivery"\?\["shipped","cancelled"\]:\["ready","cancelled"\],ready:current\.fulfillment==="delivery"\?\["cancelled"\]:\["picked_up","cancelled"\],shipped:\["delivered"\],delivered:\[\],picked_up:\[\],cancelled:\[\]\}/.test(api) &&
  /if\(!nextStatuses\[current\.status\]\?\.includes\(status\)\)return res\.status\(409\)/.test(api) &&
  /const statuses=\["all","new","confirmed","processing","ready","shipped","delivered","picked_up","cancelled"\]/.test(app) &&
  /o\.fulfillment==="delivery"\?\["shipped","cancelled"\]:\["ready","cancelled"\]/.test(app) &&
  /o\.status==="ready"\?\(o\.fulfillment==="delivery"\?\["cancelled"\]:\["picked_up","cancelled"\]\)/.test(app));

check("Customer order refresh results are deduplicated, store-scoped, and merged with the latest local state",
  /dedupeCustomerOrders\(freshOrders\.orders\.filter\(order=>String\(order\.storeId\)===String\(s\.id\)\)/.test(app) &&
  /const currentById=new Map\(current\.map\(order=>\[String\(order\.id\),order\]\)\)/.test(app) &&
  /mergeCustomerOrderStatus\(currentById\.get\(String\(order\.id\)\)\|\|order,order\)/.test(app));

check("Order tracking renders once inside the on-demand popup and reconciles refreshes with current local state",
  (app.match(/id="customer-order-tracking"/g)||[]).length===1 &&
  /className="customer-order-status customer-order-status-popup"/.test(app) &&
  /className="customer-tracking-modal"/.test(app) &&
  !app.includes("trackingExpanded") &&
  /setCustomerOrders\(current=>dedupeCustomerOrders\(current\.map\(order=>\{/.test(app) &&
  /mergeCustomerOrderStatus\(order,update\)/.test(app));

check("Order monitoring popup styles include responsive summary, toolbar and empty/loading states",
  css.includes(".qc-modal.order-monitor-modal") &&
  css.includes(".customer-tracking-summary") &&
  css.includes(".customer-tracking-empty") &&
  css.includes(".order-monitor-loading") &&
  css.includes(".order-monitor-trust") &&
  css.includes(".public-product-actions-stepper"));

check("GitHub Pages route redirects retain the /QuickCart base path even if the build base is accidentally root",
  app.includes('window.location.hostname==="ad3n1x.github.io"?"/QuickCart":""') &&
  app.includes('const url=(BASE||"")+safePath'));

check("Seller and customer authentication use separate role-scoped JWT audiences and revalidate current database accounts",
  api.includes('payload.role !== "seller"') &&
  api.includes('payload?.role !== "customer"') &&
  api.includes("SELLER_AUDIENCE") &&
  api.includes("CUSTOMER_AUDIENCE") &&
  api.includes("SELLER_AUTH_REQUIRED") &&
  api.includes("customer_users") &&
  api.includes("authVersion"));

check("Client utilities and shared UI are extracted into importable modules",
  /export function splitPhone/.test(read("src/lib/phone.js")) &&
  /export function joinPhone/.test(read("src/lib/phone.js")) &&
  /export const emailOf/.test(read("src/lib/identity.js")) &&
  /export default PhoneField/.test(read("src/components/forms/PhoneField.jsx")) &&
  /export function Modal/.test(read("src/components/common/SharedUI.jsx")));
check("Global stylesheet keeps the Vite entrypoint while Tailwind config resolves from the new location",
  /@import ["']\.\/styles\/main\.css["']/.test(read("src/index.css")) &&
  /@config ["']\.\.\/\.\.\/tailwind\.config\.js["']/.test(css));
check("API infrastructure and external services are isolated from route registration",
  /createDatabaseConnection/.test(read("api/index.js")) &&
  /createAuthServices/.test(read("api/index.js")) &&
  /createVerificationEmailSender/.test(read("api/index.js")) &&
  /createPaymentServices/.test(read("api/index.js")) &&
  /export function createDatabaseConnection/.test(read("server/src/config/database.js")) &&
  /export function createAuthServices/.test(read("server/src/middleware/auth.js")));


check("Manual catalogue orders reserve stock through a durable ledger and compensate partial reservations",
  /inventoryTracked:Boolean\(product\)/.test(api) &&
  /const quantities=new Map\(\)/.test(api) &&
  /for\(const \[productId,quantity\] of quantities\)/.test(api) &&
  /reserveOrderInventory\(database,\{orderId:order\.id,storeId:store\.id,item:\{id:productId,name:product\?\.name,quantity\},now:clock\}\)/.test(api) &&
  /releaseOrderInventory\(database,order\.id,store\.id/.test(api) &&
  /inventoryReservations/.test(api) && /state:\s*"reserved"/.test(api));

check("Every route family that handles credentials or tenant data declares an explicit rate-limit guard",
  ["server/src/routes/admin.js","server/src/routes/admin-support.js","server/src/routes/orders.js","server/src/routes/payments.js","server/src/mcp/quickcart-connect.js","server/src/mcp/quickcart-buyer-mcp.js","server/src/mcp/quickcart-developer-mcp.js"]
    .every(path => /import \{ rateLimit \} from "express-rate-limit"/.test(read(path)) && /windowMs:60000,limit:1200/.test(read(path))));

check("The global API ceiling is bounded and tunable per deployment",
  /process\.env\.API_GLOBAL_RATE_LIMIT/.test(read("api/index.js")) &&
  /configured>=120\?configured:1200/.test(read("api/index.js")) &&
  /app\.use\('\/api',platformRouteGuard\)/.test(read("api/index.js")));

check("Support case access is case-scoped in the query, permission-gated and audited",
  /registerAdminSupportRoutes\(app, \{ db, adminAuth:requireCurrentAdminSession, adminRateLimit:distributedRateLimiter/.test(read("api/index.js")) &&
  /requireAdminPermission\("support:cases:read"\)/.test(read("server/src/routes/admin-support.js")) &&
  /requireAdminPermission\("support:cases:reply"\)/.test(read("server/src/routes/admin-support.js")) &&
  /caseScope\(req\.admin\)/.test(read("server/src/routes/admin-support.js")) &&
  /buyers:read_limited/.test(read("server/src/routes/admin-support.js")) &&
  /orders:read_limited/.test(read("server/src/routes/admin-support.js")) &&
  /maskEmail/.test(read("server/src/routes/admin-support.js")) &&
  /admin_audit_events/.test(read("server/src/routes/admin-support.js")));

check("Build output and dependencies stay out of version control",
  existsSync(resolve(process.cwd(), ".gitignore")) &&
  /^node_modules\/$/m.test(read(".gitignore")) &&
  /^dist\/$/m.test(read(".gitignore")) &&
  /\.env/m.test(read(".gitignore")));

check("Route-by-route negative authorization matrices cover the administrator, seller, buyer and MCP surfaces",
  existsSync(resolve(process.cwd(), "tests/unit/admin-route-authorization.test.js")) &&
  existsSync(resolve(process.cwd(), "tests/unit/seller-route-authorization.test.js")) &&
  existsSync(resolve(process.cwd(), "tests/unit/mcp-credential-negative.test.js")) &&
  existsSync(resolve(process.cwd(), "tests/unit/admin-support-scope.test.js")));

check("Refund records are owner-only, append-only and audited without touching the payment state machine",
  /registerAdminRefundRoutes\(app, \{ db, adminAuth:requireCurrentAdminSession, adminRateLimit:distributedRateLimiter/.test(read("api/index.js")) &&
  /requireAdminPermission\(REFUND_PERMISSION\)/.test(read("server/src/routes/admin-refunds.js")) &&
  /const REFUND_PERMISSION="refunds:manage"/.test(read("server/src/routes/admin-refunds.js")) &&
  /ORDER_NOT_PAID/.test(read("server/src/routes/admin-refunds.js")) &&
  /REFUND_EXCEEDS_TOTAL/.test(read("server/src/routes/admin-refunds.js")) &&
  /REFUND_CONFLICT/.test(read("server/src/routes/admin-refunds.js")) &&
  /order\.refund\.recorded/.test(read("server/src/routes/admin-refunds.js")) &&
  !/paymentStatus:"?refunded/.test(read("server/src/routes/admin-refunds.js")));

check("Backup and uptime operations are automated, verified and non-silent",
  existsSync(resolve(process.cwd(), ".github/workflows/backup.yml")) &&
  /--dryRun/.test(read(".github/workflows/backup.yml")) &&
  /BACKUP_PASSPHRASE/.test(read(".github/workflows/backup.yml")) &&
  /if \[ -z "\$\{MONGODB_URI:-\}" \]/.test(read(".github/workflows/backup.yml")) &&
  existsSync(resolve(process.cwd(), ".github/workflows/uptime.yml")) &&
  /_healthcheck/.test(read(".github/workflows/uptime.yml")) &&
  existsSync(resolve(process.cwd(), "docs/BACKUP_AND_RESTORE.md")));

check("Seller writes are counted by the distributed limiter, with the tighter policies still winning",
  /name: "seller-writes"/.test(read("server/src/middleware/rate-limit.js")) &&
  /POLICIES\.find\(item => item\.appliesTo\(req\.path, req\)\)/.test(read("server/src/middleware/rate-limit.js")) &&
  /\["POST", "PUT", "PATCH", "DELETE"\]/.test(read("server/src/middleware/rate-limit.js")) &&
  /tighter checkout quota still wins/.test(read("tests/unit/rate-limit.test.js")));

check("Account signup shares the strict authentication quota",
  /\["login", "register", "signup", "verify", "resend", "otp"\]/.test(read("server/src/middleware/rate-limit.js")));

check("Payment reconciliation compares provider-verified receipts against order state and never writes",
  /registerAdminReconciliationRoutes\(app, \{ db, adminAuth:requireCurrentAdminSession, adminRateLimit:distributedRateLimiter/.test(read("api/index.js")) &&
  /const RECONCILE_PERMISSION="payments:reconcile"/.test(read("server/src/routes/admin-reconciliation.js")) &&
  /Cache-Control"?,\s*"?no-store/.test(read("server/src/routes/admin-reconciliation.js")) &&
  !/insertOne|updateOne|updateMany|deleteOne|deleteMany|\.replaceOne|\bfetch\(/.test(read("server/src/services/reconciliation.js")) &&
  /paid_without_receipt/.test(read("server/src/services/reconciliation.js")) &&
  existsSync(resolve(process.cwd(), "tests/unit/payment-reconciliation.test.js")));

check("Reconciliation findings are ranked worst-first and the rank is pinned by a test",
  /const SEVERITY_RANK = Object\.freeze\(\{ critical: 0, high: 1, medium: 2, low: 3 \}\)/.test(read("server/src/services/reconciliation.js")) &&
  /SEVERITY_RANK\[left\.severity\] - SEVERITY_RANK\[right\.severity\]/.test(read("server/src/services/reconciliation.js")) &&
  /ranked by severity, not by the order they were discovered/.test(read("tests/unit/payment-reconciliation.test.js")));

check("Production WebAuthn relying party is compared with the storefront and asserted on a schedule",
  /describeWebAuthnConfig\(\{origin:adminWebAuthnOrigin,rpId:adminWebAuthnRPID,storefrontUrl:frontendUrl\}\)/.test(read("api/index.js")) &&
  /webauthn,/.test(read("api/index.js")) &&
  existsSync(resolve(process.cwd(), "server/src/services/webauthn-config.js")) &&
  /webauthn-relying-party:/.test(read(".github/workflows/uptime.yml")) &&
  /matches the storefront/.test(read(".github/workflows/uptime.yml")) &&
  existsSync(resolve(process.cwd(), "tests/unit/webauthn-config.test.js")));

check("A restore drill restores a real backup into a scratch cluster and verifies what arrived",
  existsSync(resolve(process.cwd(), ".github/workflows/restore-drill.yml")) &&
  /Type RESTORE/.test(read(".github/workflows/restore-drill.yml")) &&
  /RESTORE_DRILL_URI/.test(read(".github/workflows/restore-drill.yml")) &&
  /the restore created no new database/.test(read("server/src/services/restore-drill.js")) &&
  /requiredCollections/.test(read("server/src/services/restore-drill.js")) &&
  !/MONGODB_URI\b/.test(read("scripts/restore-drill.mjs")) &&
  existsSync(resolve(process.cwd(), "tests/unit/restore-drill.test.js")));

check("Mail authentication is verified against live DNS for a domain we actually own",
  existsSync(resolve(process.cwd(), ".github/workflows/email-auth.yml")) &&
  /cron:/.test(read(".github/workflows/email-auth.yml")) &&
  /check-email-auth\.mjs/.test(read(".github/workflows/email-auth.yml")) &&
  /v=spf1/.test(read("server/src/services/email-auth.js")) &&
  /p=none/.test(read("server/src/services/email-auth.js")) &&
  /PLATFORM_DOMAINS/.test(read("server/src/services/email-auth.js")) &&
  /domainOwnership/.test(read("server/src/services/email-auth.js")) &&
  /vars\.EMAIL_DOMAIN/.test(read(".github/workflows/email-auth.yml")) &&
  existsSync(resolve(process.cwd(), "tests/unit/email-auth.test.js")));

check("Every administrator permission is enforced, owner-only or explicitly reserved",
  existsSync(resolve(process.cwd(), "tests/unit/admin-permission-integrity.test.js")) &&
  /const OWNER_ONLY = new Set\(\["refunds:manage", "payments:reconcile", "admin:staff:manage"\]\)/.test(read("tests/unit/admin-permission-integrity.test.js")) &&
  /const RESERVED_UNENFORCED = new Map\(\[/.test(read("tests/unit/admin-permission-integrity.test.js")) &&
  /const guardPatterns = \[/.test(read("tests/unit/admin-permission-integrity.test.js")));

check("Accepted risk is recorded with owners, compensating controls and review dates",
  /## Accepted risk register/.test(read("docs/SECURITY_PROGRAMME.md")) &&
  /\| R1 \|/.test(read("docs/SECURITY_PROGRAMME.md")) &&
  /Re-review/.test(read("docs/SECURITY_PROGRAMME.md")) &&
  /docs\/LEAST_PRIVILEGE_STANDARD\.md/.test(read("docs/SECURITY_PROGRAMME.md")));

check("A vulnerability disclosure contact is published at the well-known path",
  existsSync(resolve(process.cwd(), "public/.well-known/security.txt")) &&
  /^Contact: mailto:/m.test(read("public/.well-known/security.txt")) &&
  /^Expires: /m.test(read("public/.well-known/security.txt")));

// Workflow permissions are the cheapest supply-chain control there is: a workflow
// that does not declare them inherits a token that may write to the repository.
{
  const workflowDir = resolve(process.cwd(), ".github/workflows");
  const workflows = existsSync(workflowDir) ? readdirSync(workflowDir).filter(name => name.endsWith(".yml")) : [];
  const problems = [];
  for (const file of workflows) {
    const source = readFileSync(resolve(workflowDir, file), "utf8");
    if (!/^permissions:/m.test(source)) problems.push(file + " does not declare permissions");
    if (/permissions:\s*(write-all|read-all)/.test(source)) problems.push(file + " requests write-all");
    if (/^\s*pull_request_target:/m.test(source)) problems.push(file + " uses pull_request_target");
  }
  check("The browser origin allowlist is a tested module, not an inline list in the entrypoint",
  existsSync(resolve(process.cwd(), "server/src/middleware/origin.js")) &&
  /createOriginPolicy/.test(read("api/index.js")) &&
  /const \{ isAllowedOrigin \} = createOriginPolicy/.test(read("api/index.js")) &&
  /previewPatterns/.test(read("server/src/middleware/origin.js")) &&
  existsSync(resolve(process.cwd(), "tests/unit/origin-policy.test.js")));

check("Security evidence is indexed against the code, with the gaps named rather than implied",
  existsSync(resolve(process.cwd(), "docs/SECURITY_EVIDENCE.md")) &&
  /Verified/.test(read("docs/SECURITY_EVIDENCE.md")) &&
  /\*\*Open\*\*/.test(read("docs/SECURITY_EVIDENCE.md")) &&
  /\*\*Unproven\*\*/.test(read("docs/SECURITY_EVIDENCE.md")) &&
  /Re-running the evidence/.test(read("docs/SECURITY_EVIDENCE.md")) &&
  /only the owner can do/.test(read("docs/SECURITY_EVIDENCE.md")));

check("Every workflow declares least-privilege permissions and none request write-all",
    workflows.length > 0 && problems.length === 0);
  if (problems.length) console.error(problems.join("\n"));
}

check("A scheduled job alerts when payment records stop agreeing with the provider",
  existsSync(resolve(process.cwd(), ".github/workflows/reconciliation.yml")) &&
  /cron:/.test(read(".github/workflows/reconciliation.yml")) &&
  /reconciliation-alert\.mjs/.test(read(".github/workflows/reconciliation.yml")) &&
  /MONGODB_URI/.test(read(".github/workflows/reconciliation.yml")) &&
  existsSync(resolve(process.cwd(), "tests/unit/reconciliation-alert.test.js")));

check("A software bill of materials is generated from the lockfile and uploaded",
  /npm sbom --sbom-format=cyclonedx/.test(read(".github/workflows/security-analysis.yml")) &&
  /quickcart-sbom/.test(read(".github/workflows/security-analysis.yml")) &&
  /if-no-files-found: error/.test(read(".github/workflows/security-analysis.yml")));

console.log(`QuickCart project checks passed: ${checks.length}/${checks.length}`);
for (const label of checks) console.log(`✓ ${label}`);
