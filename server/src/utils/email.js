const invisibleCharacters = /[\\u200B-\\u200D\\uFEFF]/g;

export function normalizeEmail(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(invisibleCharacters, "")
    .trim()
    .toLowerCase();
}

function storedEmailExpression() {
  let input = { $ifNull: ["$email", ""] };
  for (const character of ["\\u200B", "\\u200C", "\\u200D", "\\uFEFF"]) {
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
