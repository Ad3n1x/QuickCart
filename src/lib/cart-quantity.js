function wholeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : 0;
}

export function setCartItemQuantity(cart, itemId, requestedQuantity, stock) {
  const current = cart && typeof cart === "object" && !Array.isArray(cart) ? cart : {};
  const key = String(itemId);
  const limit = Math.max(0, wholeNumber(stock));
  const quantity = Math.max(0, Math.min(wholeNumber(requestedQuantity), limit));
  const currentQuantity = Math.max(0, wholeNumber(current[key]));
  if (quantity === currentQuantity && (quantity > 0 || !Object.hasOwn(current, key))) return current;

  const next = { ...current };
  if (quantity > 0) next[key] = quantity;
  else delete next[key];
  return next;
}

export function adjustCartItemQuantity(cart, itemId, delta, stock) {
  const current = cart && typeof cart === "object" && !Array.isArray(cart) ? cart : {};
  const change = Number(delta);
  if (!Number.isFinite(change)) return current;
  const quantity = wholeNumber(current[String(itemId)]) + wholeNumber(change);
  return setCartItemQuantity(current, itemId, quantity, stock);
}
