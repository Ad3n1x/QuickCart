import { createHash } from "node:crypto";

export const ORDER_CURRENCY = "NGN";
export const MAX_ORDER_LINES = 50;
export const MAX_ORDER_QUANTITY = 1000;
export const MAX_ORDER_UNITS = 5000;
export const MAX_MONEY_MINOR = 100_000_000_000; // NGN 1,000,000,000.00

export class CheckoutError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = "CheckoutError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function toMinorUnits(value, field = "amount") {
  if (typeof value !== "number" && typeof value !== "string") {
    throw new CheckoutError(400, "INVALID_MONEY", `Invalid ${field}.`);
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new CheckoutError(400, "INVALID_MONEY", `Invalid ${field}.`);
  }
  const text = String(value).trim();
  const match = /^(0|[1-9][0-9]{0,8})(?:\.([0-9]{1,2}))?$/.exec(text);
  if (!match) throw new CheckoutError(400, "INVALID_MONEY", `${field} must be a non-negative amount with no more than two decimal places.`);
  const whole = Number(match[1]);
  const fraction = Number((match[2] || "").padEnd(2, "0"));
  const result = whole * 100 + fraction;
  if (!Number.isSafeInteger(result) || result > MAX_MONEY_MINOR) {
    throw new CheckoutError(400, "INVALID_MONEY", `${field} is above the supported limit.`);
  }
  return result;
}

export function fromMinorUnits(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_MONEY_MINOR) {
    throw new CheckoutError(400, "INVALID_MONEY", "Invalid calculated amount.");
  }
  return Number((value / 100).toFixed(2));
}

export function normalizeOrderItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > MAX_ORDER_LINES) {
    throw new CheckoutError(400, "INVALID_ITEMS", "Add between one and fifty products to the order.");
  }
  const merged = new Map();
  let units = 0;
  for (const raw of rawItems) {
    const id = typeof raw?.id === "string" ? raw.id.trim() : "";
    const quantity = Number(raw?.quantity);
    if (!id || id.length > 128 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_QUANTITY) {
      throw new CheckoutError(400, "INVALID_ITEMS", "Each product needs a valid identifier and a whole-number quantity between one and one thousand.");
    }
    const next = (merged.get(id) || 0) + quantity;
    if (!Number.isSafeInteger(next) || next > MAX_ORDER_QUANTITY) {
      throw new CheckoutError(400, "INVALID_ITEMS", "A product quantity exceeds the supported limit.");
    }
    merged.set(id, next);
  }
  const items = [...merged.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([id, quantity]) => {
    units += quantity;
    return { id, quantity };
  });
  if (units > MAX_ORDER_UNITS) throw new CheckoutError(400, "INVALID_ITEMS", "An order cannot contain more than five thousand units.");
  return items;
}

export function normalizePaymentMethod(value) {
  const method = String(value || "seller_direct").trim().toLowerCase();
  const allowed = new Set(["seller_direct", "pay_on_delivery", "bank_transfer", "alatpay_bank_transfer"]);
  if (!allowed.has(method)) throw new CheckoutError(400, "INVALID_PAYMENT_METHOD", "Choose a supported payment arrangement.");
  return method;
}

export function normalizeFulfillment(value) {
  const fulfillment = String(value || "pickup").trim().toLowerCase();
  if (fulfillment !== "pickup" && fulfillment !== "delivery") {
    throw new CheckoutError(400, "INVALID_FULFILLMENT", "Choose pickup or delivery.");
  }
  return fulfillment;
}

export function normalizeEmail(value) {
  return String(value || "").normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").trim().toLowerCase();
}

export function normalizePhone(value) {
  let digits = String(value || "").trim().replace(/[^0-9+]/g, "");
  if (digits.startsWith("00")) digits = "+" + digits.slice(2);
  else if (digits.startsWith("+")) digits = "+" + digits.slice(1).replace(/\D/g, "");
  else {
    digits = digits.replace(/\D/g, "");
    if (digits.startsWith("0") && digits.length === 11) digits = "+234" + digits.slice(1);
    else if (digits.startsWith("234") && digits.length === 13) digits = "+" + digits;
    else if (digits.length === 10) digits = "+234" + digits;
  }
  return /^\+[1-9][0-9]{6,14}$/.test(digits) ? digits : "";
}

export function canonicalOrderRequest(input) {
  const items = normalizeOrderItems(input.items);
  const fulfillment = normalizeFulfillment(input.fulfillment);
  const paymentMethod = normalizePaymentMethod(input.paymentMethod);
  const email = normalizeEmail(input.customerEmail);
  const phone = normalizePhone(input.customerPhone);
  const address = fulfillment === "delivery" ? String(input.address || "").normalize("NFKC").trim() : "Pickup from store";
  const discountCode = String(input.discountCode || "").trim().toUpperCase();
  if (!String(input.storeId || "").trim() || String(input.storeId).length > 128) {
    throw new CheckoutError(400, "INVALID_STORE", "Choose a valid store.");
  }
  if (!String(input.customerName || "").trim() || String(input.customerName).trim().length > 120) {
    throw new CheckoutError(400, "INVALID_CUSTOMER", "Enter a customer name of no more than 120 characters.");
  }
  if (!phone) throw new CheckoutError(400, "INVALID_PHONE", "Enter a valid international phone number.");
  if (input.customerId == null && !/^[^\s@]{1,128}@[^\s@]{1,190}\.[^\s@]{2,63}$/.test(email)) {
    throw new CheckoutError(400, "GUEST_EMAIL_REQUIRED", "Enter a valid email address so you can securely recover guest orders.");
  }
  if (email && !/^[^\s@]{1,128}@[^\s@]{1,190}\.[^\s@]{2,63}$/.test(email)) {
    throw new CheckoutError(400, "INVALID_EMAIL", "Enter a valid email address.");
  }
  if (fulfillment === "delivery" && (!address || address.length > 500)) {
    throw new CheckoutError(400, "INVALID_ADDRESS", "Enter a delivery address of no more than 500 characters.");
  }
  if (discountCode && !/^[A-Z0-9_-]{1,50}$/.test(discountCode)) {
    throw new CheckoutError(400, "INVALID_DISCOUNT_CODE", "Enter a valid discount code.");
  }
  return {
    storeId: String(input.storeId).trim(),
    customerId: input.customerId == null ? null : String(input.customerId),
    customerName: String(input.customerName).normalize("NFKC").trim(),
    customerPhone: phone,
    customerEmail: email,
    whatsappOptIn: input.whatsappOptIn === true,
    address,
    fulfillment,
    paymentMethod,
    discountCode,
    items
  };
}

export function fingerprintOrderRequest(input, ownerKey = "") {
  const canonical = canonicalOrderRequest(input);
  const payload = { ...canonical, ownerKey: String(ownerKey || "") };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function percentBasisPoints(value) {
  const text = String(value ?? "").trim();
  const match = /^(0|[1-9][0-9]{0,2})(?:\.([0-9]{1,2}))?$/.exec(text);
  if (!match) return null;
  const result = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  return result > 0 && result <= 10000 ? result : null;
}

export async function calculateOrderQuote(database, input, { now = new Date() } = {}) {
  const request = canonicalOrderRequest(input);
  const stores = database.collection("stores");
  const store = await stores.findOne({ id: request.storeId });
  if (!store) throw new CheckoutError(404, "STORE_NOT_FOUND", "Store not found.");
  const currency = String(store.currency || ORDER_CURRENCY).toUpperCase();
  if (currency !== ORDER_CURRENCY) throw new CheckoutError(422, "UNSUPPORTED_CURRENCY", "This store cannot accept checkout in the configured currency.");
  if (request.fulfillment === "delivery" && store.deliveryEnabled === false) {
    throw new CheckoutError(400, "DELIVERY_UNAVAILABLE", "This store does not offer delivery.");
  }
  const address = request.fulfillment === "delivery" ? request.address : "Pickup from store";
  if (request.fulfillment === "delivery" && !address) throw new CheckoutError(400, "INVALID_ADDRESS", "Delivery address is required.");

  const products = await database.collection("products").find({
    storeId: request.storeId,
    active: true,
    id: { $in: request.items.map(item => item.id) }
  }).toArray();
  const byId = new Map(products.map(product => [String(product.id), product]));
  const items = [];
  let subtotalMinor = 0;
  for (const requested of request.items) {
    const product = byId.get(requested.id);
    if (!product || product.active !== true) {
      throw new CheckoutError(409, "PRODUCT_UNAVAILABLE", "A selected product is no longer available. Refresh the cart and try again.", { productId: requested.id });
    }
    const stock = Number(product.stock);
    if (!Number.isSafeInteger(stock) || stock < requested.quantity) {
      throw new CheckoutError(409, "INSUFFICIENT_STOCK", `${String(product.name || "This product")} does not have enough stock. Refresh the cart and try again.`, { productId: requested.id, available: Number.isSafeInteger(stock) && stock >= 0 ? stock : 0 });
    }
    const priceMinor = toMinorUnits(product.price, "product price");
    const lineMinor = priceMinor * requested.quantity;
    if (!Number.isSafeInteger(lineMinor) || lineMinor > MAX_MONEY_MINOR || subtotalMinor + lineMinor > MAX_MONEY_MINOR) {
      throw new CheckoutError(400, "ORDER_AMOUNT_LIMIT", "This order exceeds the supported total amount.");
    }
    subtotalMinor += lineMinor;
    items.push({
      id: String(product.id),
      name: String(product.name || "Product").slice(0, 160),
      price: fromMinorUnits(priceMinor),
      priceMinor,
      quantity: requested.quantity,
      inventoryTracked: true
    });
  }

  let deliveryFeeMinor = 0;
  if (request.fulfillment === "delivery") {
    deliveryFeeMinor = toMinorUnits(store.deliveryFee ?? 0, "delivery fee");
  }
  let discountMinor = 0;
  let discountDetails = null;
  if (request.discountCode) {
    const discount = await database.collection("discounts").findOne({
      storeId: request.storeId,
      code: request.discountCode,
      active: true
    });
    if (!discount) throw new CheckoutError(400, "INVALID_DISCOUNT", "That discount code is not available for this store.");
    const expiresAt = discount.expiresAt == null ? null : new Date(discount.expiresAt).getTime();
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= new Date(now).getTime())) {
      throw new CheckoutError(400, "DISCOUNT_EXPIRED", "That discount code has expired.");
    }
    const minimumSubtotalMinor = discount.minimumSubtotalMinor != null
      ? Number(discount.minimumSubtotalMinor)
      : discount.minimumSubtotal != null ? toMinorUnits(discount.minimumSubtotal, "discount minimum") : 0;
    if (!Number.isSafeInteger(minimumSubtotalMinor) || minimumSubtotalMinor < 0 || subtotalMinor < minimumSubtotalMinor) {
      throw new CheckoutError(400, "DISCOUNT_NOT_ELIGIBLE", "This order does not meet the discount's minimum spend.");
    }
    if (Array.isArray(discount.productIds) && discount.productIds.length > 0 && !items.some(item => discount.productIds.map(String).includes(item.id))) {
      throw new CheckoutError(400, "DISCOUNT_NOT_ELIGIBLE", "This discount is not valid for the selected products.");
    }
    if (discount.type === "percent") {
      const basisPoints = percentBasisPoints(discount.value);
      if (basisPoints == null) throw new CheckoutError(400, "INVALID_DISCOUNT", "The discount is configured incorrectly.");
      discountMinor = Math.min(subtotalMinor, Math.round(subtotalMinor * basisPoints / 10000));
    } else if (discount.type === "fixed") {
      discountMinor = Math.min(subtotalMinor, toMinorUnits(discount.value, "fixed discount"));
    } else {
      throw new CheckoutError(400, "INVALID_DISCOUNT", "The discount is configured incorrectly.");
    }
    discountDetails = {
      code: String(discount.code).toUpperCase(),
      type: discount.type,
      value: discount.value,
      appliedMinor: discountMinor,
      minimumSubtotalMinor,
      ...(Array.isArray(discount.productIds) ? { productIds: discount.productIds.map(String) } : {})
    };
  }
  const totalMinor = Math.max(0, subtotalMinor + deliveryFeeMinor - discountMinor);
  if (!Number.isSafeInteger(totalMinor) || totalMinor > MAX_MONEY_MINOR) {
    throw new CheckoutError(400, "ORDER_AMOUNT_LIMIT", "This order exceeds the supported total amount.");
  }
  const quote = {
    storeId: request.storeId,
    currency,
    fulfillment: request.fulfillment,
    items,
    subtotalMinor,
    deliveryFeeMinor,
    discountMinor,
    totalMinor,
    subtotal: fromMinorUnits(subtotalMinor),
    deliveryFee: fromMinorUnits(deliveryFeeMinor),
    discount: fromMinorUnits(discountMinor),
    total: fromMinorUnits(totalMinor),
    discountDetails,
    calculation: {
      currency,
      precision: 2,
      subtotalMinor,
      deliveryFeeMinor,
      discountMinor,
      totalMinor
    }
  };
  quote.quoteVersion = createHash("sha256").update(JSON.stringify({
    storeId: quote.storeId,
    currency: quote.currency,
    fulfillment: quote.fulfillment,
    items: quote.items.map(item => ({ id: item.id, priceMinor: item.priceMinor, quantity: item.quantity })),
    subtotalMinor,
    deliveryFeeMinor,
    discountMinor,
    discountDetails
  })).digest("hex");
  return { ...quote, store };
}
