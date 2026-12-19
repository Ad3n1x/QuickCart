const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createCheckoutRequestId(cryptoApi = globalThis.crypto) {
  if (typeof cryptoApi?.randomUUID === "function") {
    const id = cryptoApi.randomUUID();
    if (UUID_V4.test(id)) return id;
  }
  if (typeof cryptoApi?.getRandomValues !== "function") {
    throw new Error("This browser cannot create a secure checkout request. Update your browser and try again.");
  }
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function browserStorage(name) {
  try { return globalThis[name] || null; } catch { return null; }
}

export function getCheckoutRequestId(storageKey, fingerprint) {
  const stores = [browserStorage("localStorage"), browserStorage("sessionStorage")].filter(Boolean);
  for (const storage of stores) {
    try {
      const saved = JSON.parse(storage.getItem(storageKey) || "null");
      if (saved && saved.fingerprint === fingerprint && UUID_V4.test(String(saved.id || ""))) return saved.id;
    } catch { /* Storage may be disabled or contain malformed legacy data. */ }
  }
  const id = createCheckoutRequestId();
  for (const storage of stores) {
    try { storage.setItem(storageKey, JSON.stringify({ id, fingerprint })); } catch { /* Keep the in-memory request usable. */ }
  }
  return id;
}

export function clearCheckoutRequestId(storageKey) {
  for (const storage of [browserStorage("localStorage"), browserStorage("sessionStorage")].filter(Boolean)) {
    try { storage.removeItem(storageKey); } catch { /* The server remains the idempotency authority. */ }
  }
}
