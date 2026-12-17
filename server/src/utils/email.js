const invisibleCharacters = /[\u200B-\u200D\uFEFF]/g;

export function normalizeEmail(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(invisibleCharacters, "")
    .trim()
    .toLowerCase();
}

/**
 * Validates an email address with a single forward scan of the string.
 *
 * A backtracking expression such as /^[^\s@]+@[^\s@]+\.[^\s@]+$/ is quadratic on
 * inputs with many dots because the two domain character classes overlap the
 * separating dot. Rejecting structure with index lookups keeps the cost linear
 * in the length of the address, so bounded user-supplied input cannot be used
 * to stall the event loop.
 */
export function isValidEmail(value) {
  const email = String(value ?? "");
  if (email.length < 3 || email.length > 254) return false;
  for (const character of email) {
    const code = character.charCodeAt(0);
    if (code <= 32 || code === 127) return false;
  }
  const at = email.indexOf("@");
  if (at < 1 || at !== email.lastIndexOf("@")) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!local || local.length > 64 || !domain || domain.length > 253) return false;
  const lastDot = domain.lastIndexOf(".");
  if (lastDot < 1 || lastDot === domain.length - 1) return false;
  return true;
}

function storedEmailExpression() {
  let input = { $ifNull: ["$email", ""] };
  for (const character of ["\u200B", "\u200C", "\u200D", "\uFEFF"]) {
    input = { $replaceAll: { input, find: character, replacement: "" } };
  }
  return { $toLower: { $trim: { input } } };
}

/**
 * Finds an account by its canonical email while remaining compatible with
 * older records that contain mixed case, surrounding whitespace, or invisible
 * formatting characters. New records must always store normalizeEmail(email).
 */
export async function findAccountByEmail(collection, value, options) {
  const email = normalizeEmail(value);
  if (!email) return null;

  const exact = await collection.findOne({ email }, options);
  if (exact) return exact;

  return collection.findOne({
    $expr: { $eq: [storedEmailExpression(), email] }
  }, options);
}
