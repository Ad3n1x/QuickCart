const API_ORIGIN = (process.env.API_URL || process.env.VITE_API_URL || "https://quickcart-api-f7x7.onrender.com").replace(/\/+$/, "");
const BRAND_ORIGIN = "https://quick-cart-ad3n1x.vercel.app";
const FALLBACK_IMAGE = BRAND_ORIGIN + "/quickcart-social.svg";

const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[character]));

const cleanText = (value, limit = 300) => String(value ?? "").replace(/<[^>]*>/g, " ").replace(/[\s\u0000-\u001f]+/g, " ").trim().slice(0, limit);

const absoluteImage = value => {
  const image = String(value || "").trim();
  if (!image) return "";
  try {
    if (/^https:\/\//i.test(image)) return image;
    if (/^\/api\/media\/[a-f0-9]{24}$/i.test(image)) return API_ORIGIN + image;
    if (/^\/https?:/i.test(image)) return "";
    return "";
  } catch { return ""; }
};

const prettyPath = path => path.split("/").filter(Boolean).map(part => decodeURIComponent(part).replace(/[-_]+/g, " ")).map(part => part.replace(/\b\w/g, c => c.toUpperCase())).join(" · ");

const formatPrice = value => {
  const amount = Number(value);
  return Number.isFinite(amount) ? "₦" + new Intl.NumberFormat("en-NG", { maximumFractionDigits: 2 }).format(amount) : "";
};

async function getJson(url) {
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(6500) });
    if (!response.ok) return null;
    return await response.json();
  } catch { return null; }
}

function buildPage(path, search, origin, data) {
  const url = new URL(path + search, origin);
  const segments = path.split("/").filter(Boolean);
  const storeIndex = segments.indexOf("store");
  const isStore = storeIndex >= 0 && Boolean(segments[storeIndex + 1]);
  const isMarketplace = path.replace(/\/+$/, "") === "/marketplace";
  const isHome = path === "/" || path === "";
  const privateRoute = /^\/(admin|app|auth)(\/|$)/.test(path) || /^\/marketplace\/auth(\/|$)/.test(path) || (isStore && segments.includes("auth"));

  let title = "QuickCart by AD3N1X — Nigerian business and shopping platform";
  let description = "Discover independent Nigerian businesses on QuickCart. Explore seller storefronts, products and practical tools for managing orders and connecting with customers.";
  let image = FALLBACK_IMAGE;
  let type = "website";
  let indexable = !privateRoute;

  if (isMarketplace) {
    title = "QuickCart Marketplace — Discover Nigerian stores and products";
    description = "Explore products from independent Nigerian sellers. Discover stores, compare products and connect with the businesses behind them through QuickCart.";
    const marketplaceProducts = data?.marketplace?.products || [];
    const requestedProduct = url.searchParams.get("product") || url.searchParams.get("productId") || url.searchParams.get("item");
    const product = requestedProduct ? marketplaceProducts.find(item => String(item.id) === requestedProduct || String(item._id) === requestedProduct) : null;
    const firstProduct = marketplaceProducts.find(item => item.imageUrl || item.imageUrls?.[0]);
    const firstStore = data?.marketplace?.stores?.find(store => store.bannerImage || store.logo);
    if (product) {
      const storeName = cleanText(product.store?.storeName || "Independent seller", 90);
      title = cleanText(product.name, 100) + " | " + storeName + " on QuickCart";
      description = cleanText((product.description || ("Discover " + product.name + " from " + storeName + " on QuickCart.")) + (formatPrice(product.price) ? " Price: " + formatPrice(product.price) + "." : ""), 220);
      image = absoluteImage(product.imageUrl || product.imageUrls?.[0] || product.store?.bannerImage || product.store?.logo) || image;
      type = "product";
    } else {
      image = absoluteImage(firstProduct?.imageUrl || firstProduct?.imageUrls?.[0] || firstStore?.bannerImage || firstStore?.logo) || image;
    }
  } else if (isStore) {
    const slug = segments[storeIndex + 1];
    const store = data?.storefront?.store || {};
    const products = data?.storefront?.products || [];
    const requestedProduct = url.searchParams.get("product") || url.searchParams.get("productId") || url.searchParams.get("item");
    const product = requestedProduct ? products.find(item => String(item.id) === requestedProduct || String(item._id) === requestedProduct) : null;
    const name = cleanText(store.storeName || store.name || slug.replace(/[-_]+/g, " "), 90);
    const tagline = cleanText(store.tagline || store.description, 180);
    if (product) {
      title = cleanText(product.name, 100) + " | " + name + " on QuickCart";
      description = cleanText((product.description || ("Discover " + product.name + " from " + name + " on QuickCart.")) + (formatPrice(product.price) ? " Price: " + formatPrice(product.price) + "." : ""), 220);
      image = absoluteImage(product.imageUrl || product.imageUrls?.[0] || store.bannerImage || store.logo) || image;
      type = "product";
    } else {
      title = name + " — Official Online Store | QuickCart";
      description = tagline || ("Explore products, browse the catalogue and connect with " + name + " through its official QuickCart storefront.");
      image = absoluteImage(store.bannerImage || store.logo || products.find(item => item.imageUrl || item.imageUrls?.[0])?.imageUrl) || image;
    }
  } else if (isHome) {
    title = "QuickCart by AD3N1X — Commerce made practical";
    description = "An independent commerce platform for Nigerian businesses and shoppers. Create a storefront, publish products, manage orders and connect with customers.";
  } else {
    const normalized = path.replace(/\/+$/, "");
    const known = {
      "/demo": ["QuickCart Product Demo | AD3N1X", "Explore the QuickCart product experience and its seller and buyer workflows."],
      "/seller-demo": ["QuickCart Seller Demo | AD3N1X", "Explore a demonstration of the QuickCart seller workspace and store-management tools."],
      "/ad-demo": ["QuickCart Marketplace Demo | AD3N1X", "Explore a demonstration of the QuickCart buyer marketplace."],
      "/marketplace/auth/login": ["Buyer Sign In | QuickCart Marketplace", "Sign in to your QuickCart buyer account."],
      "/marketplace/auth/signup": ["Create Buyer Account | QuickCart Marketplace", "Create a QuickCart buyer account."]
    };
    const meta = known[normalized];
    if (meta) { title = meta[0]; description = meta[1]; }
    else if (privateRoute) { title = "Private QuickCart account area"; description = "Sign-in is required to access this QuickCart page."; }
    else if (normalized.startsWith("/app/")) { title = prettyPath(normalized) + " | QuickCart Seller Workspace"; description = "Private QuickCart seller workspace for managing your business."; }
    else if (normalized.startsWith("/admin")) { title = "QC Admin | QuickCart by AD3N1X"; description = "Private administrator console."; }
    else if (normalized.startsWith("/auth/")) { title = "Seller Account | QuickCart by AD3N1X"; description = "Sign in or create a QuickCart seller account."; }
    else if (normalized) { title = prettyPath(normalized) + " | QuickCart by AD3N1X"; description = "Explore " + prettyPath(normalized) + " on QuickCart by AD3N1X."; }
  }

  const canonicalParams = new URLSearchParams();
  for (const key of ["product", "productId", "item"]) {
    const value = url.searchParams.get(key);
    if (value) { canonicalParams.set(key, value); break; }
  }
  const canonicalQuery = canonicalParams.toString();
  const canonical = origin + path + (canonicalQuery ? "?" + canonicalQuery : "");
  const safeTitle = escapeHtml(title);
  const safeDescription = escapeHtml(description);
  const safeCanonical = escapeHtml(canonical);
  const safeImage = escapeHtml(image);
  const imageAlt = escapeHtml(title + " — QuickCart by AD3N1X");
  const robots = indexable ? "index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1" : "noindex,nofollow,noarchive";
  const selectedProduct = isStore
    ? (data?.storefront?.products || []).find(item => String(item.id) === (url.searchParams.get("product") || url.searchParams.get("productId") || url.searchParams.get("item")))
    : (data?.marketplace?.products || []).find(item => String(item.id) === (url.searchParams.get("product") || url.searchParams.get("productId") || url.searchParams.get("item")));
  const structuredType = selectedProduct ? "Product" : isStore ? "Store" : isMarketplace ? "CollectionPage" : "WebPage";
  const structuredData = indexable ? JSON.stringify({
    "@context": "https://schema.org",
    "@type": structuredType,
    "name": title,
    "description": description,
    "url": canonical,
    "image": image,
    ...(selectedProduct ? {
      "sku": selectedProduct.id,
      "offers": { "@type": "Offer", "priceCurrency": "NGN", "price": Number(selectedProduct.price || 0), "availability": Number(selectedProduct.stock || 0) > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock", "url": canonical }
    } : {}),
    "isPartOf": { "@type": "WebSite", "name": "QuickCart by AD3N1X", "url": BRAND_ORIGIN + "/" },
    "publisher": { "@type": "Organization", "name": "AD3N1X", "url": "https://github.com/Ad3n1x" }
  }).replace(/</g, "\\u003c") : "";

  return `<!doctype html>
<html lang="en-NG">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<meta name="description" content="${safeDescription}">
<meta name="robots" content="${robots}">
<meta name="googlebot" content="${robots}">
<link rel="canonical" href="${safeCanonical}">
<meta name="author" content="AD3N1X">
<meta name="application-name" content="QuickCart by AD3N1X">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="QuickCart by AD3N1X">
<meta property="og:locale" content="en_NG">
<meta property="og:title" content="${safeTitle}">
<meta property="og:description" content="${safeDescription}">
<meta property="og:url" content="${safeCanonical}">
<meta property="og:image" content="${safeImage}">
<meta property="og:image:secure_url" content="${safeImage}">
<meta property="og:image:alt" content="${imageAlt}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${safeTitle}">
<meta name="twitter:description" content="${safeDescription}">
<meta name="twitter:image" content="${safeImage}">
<meta name="twitter:image:alt" content="${imageAlt}">
<meta name="theme-color" content="#12392d">
${structuredData ? '<script type="application/ld+json">' + structuredData + '</script>' : ""}
</head>
<body><main><h1>${safeTitle}</h1><p>${safeDescription}</p><a href="${safeCanonical}">Open QuickCart</a></main></body>
</html>`;
}

export default async function handler(req, res) {
  const forwardedHost = String(req.headers["x-forwarded-host"] || req.headers.host || "quick-cart-ad3n1x.vercel.app").split(",")[0].trim();
  const protocol = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim() === "http" ? "http" : "https";
  const origin = BRAND_ORIGIN;
  const requestUrl = new URL(req.url || "/", origin);
  const path = "/" + String(requestUrl.searchParams.get("path") || "").replace(/^\/+/, "");
  const originalQuery = new URLSearchParams(requestUrl.searchParams);
  originalQuery.delete("path");
  originalQuery.delete("query");
  const search = originalQuery.toString() ? "?" + originalQuery.toString() : "";
  const segments = path.split("/").filter(Boolean);
  const storeIndex = segments.indexOf("store");
  const data = {};
  if (storeIndex >= 0 && segments[storeIndex + 1] && !segments.includes("auth")) {
    data.storefront = await getJson(API_ORIGIN + "/api/storefront/" + encodeURIComponent(segments[storeIndex + 1]));
  } else if (path.replace(/\/+$/, "") === "/marketplace") {
    data.marketplace = await getJson(API_ORIGIN + "/api/marketplace");
  }
  const html = buildPage(path, search, origin, data);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=600");
  res.setHeader("Vary", "User-Agent, Accept");
  res.status(200).send(html);
}
