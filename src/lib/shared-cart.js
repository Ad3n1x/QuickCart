export const SHARED_CART_STORAGE_KEY = "qc_marketplace_cart";
const LEGACY_STOREFRONT_CART_PREFIX = "qc_cart:";
const SHARED_CART_EVENT = "quickcart:shared-cart-change";
const MAX_CART_PRODUCTS = 300;

function getStorage(storage) {
  if (storage !== undefined) return storage;
  try { return globalThis.localStorage || null; } catch { return null; }
}

function normalizeCart(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).slice(0, MAX_CART_PRODUCTS).map(([id, rawQuantity]) => {
    const quantity = Number(rawQuantity);
    return [String(id), Number.isFinite(quantity) ? Math.max(0, Math.floor(quantity)) : 0];
  }).filter(([id, quantity]) => id && quantity > 0));
}

function parseCart(storage, key) {
  try { return normalizeCart(JSON.parse(storage.getItem(key) || "{}")); } catch { return {}; }
}

function notifyCartChanged(storage) {
  if (storage !== getStorage()) return;
  try { window.dispatchEvent(new Event(SHARED_CART_EVENT)); } catch {}
}

export function readSharedShoppingCart(customerEmail = "", storageOverride) {
  const storage = getStorage(storageOverride);
  if (!storage) return {};
  const cart = parseCart(storage, SHARED_CART_STORAGE_KEY);
  const email = String(customerEmail || "").trim().toLowerCase();
  const legacyKeys = [];

  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key?.startsWith(LEGACY_STOREFRONT_CART_PREFIX)) continue;
      const owner = key.slice(key.lastIndexOf(":") + 1).toLowerCase();
      if (owner !== "guest" && (!email || owner !== email)) continue;

      const legacyCart = parseCart(storage, key);
      for (const [productId, quantity] of Object.entries(legacyCart)) {
        cart[productId] = (Number(cart[productId]) || 0) + quantity;
      }
      legacyKeys.push(key);
    }
  } catch {
    // Storage may be unavailable or partially readable. Keep the shared snapshot usable.
  }

  if (legacyKeys.length) {
    const migrated = normalizeCart(cart);
    try {
      storage.setItem(SHARED_CART_STORAGE_KEY, JSON.stringify(migrated));
      for (const key of legacyKeys) storage.removeItem(key);
      notifyCartChanged(storage);
      return migrated;
    } catch {
      // Keep legacy records if the shared cart could not be saved.
    }
  }
  return normalizeCart(cart);
}

export function writeSharedShoppingCart(value, storageOverride) {
  const storage = getStorage(storageOverride);
  const cart = normalizeCart(value);
  if (!storage) return cart;
  const serialized = JSON.stringify(cart);
  try {
    if (storage.getItem(SHARED_CART_STORAGE_KEY) === serialized) return cart;
    storage.setItem(SHARED_CART_STORAGE_KEY, serialized);
    notifyCartChanged(storage);
  } catch {
    // Cart state remains available in memory when browser storage is disabled.
  }
  return cart;
}

export function subscribeToSharedShoppingCart(onChange, customerEmail = "") {
  if (typeof window === "undefined") return () => {};
  const sync = event => {
    if (event.type === "storage" && event.key !== SHARED_CART_STORAGE_KEY) return;
    onChange(readSharedShoppingCart(customerEmail));
  };
  window.addEventListener("storage", sync);
  window.addEventListener(SHARED_CART_EVENT, sync);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener(SHARED_CART_EVENT, sync);
  };
}
