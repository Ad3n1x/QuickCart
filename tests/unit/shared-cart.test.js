import test from "node:test";
import assert from "node:assert/strict";
import { readSharedShoppingCart, writeSharedShoppingCart } from "../../src/lib/shared-cart.js";

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get length() { return values.size; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(String(key), String(value)); },
    removeItem(key) { values.delete(String(key)); },
    key(index) { return [...values.keys()][index] ?? null; }
  };
}

test("shared cart imports guest and signed-in storefront carts but leaves other buyers' legacy carts untouched", () => {
  const storage = createStorage({
    "qc_marketplace_cart": JSON.stringify({ "market-item": 1 }),
    "qc_cart:store-one:guest": JSON.stringify({ "store-one-item": 1 }),
    "qc_cart:store-two:ada@example.com": JSON.stringify({ "store-two-item": 2 }),
    "qc_cart:store-three:other@example.com": JSON.stringify({ "private-item": 5 })
  });

  const migrated = readSharedShoppingCart("ada@example.com", storage);
  assert.deepEqual(migrated, { "market-item": 1, "store-one-item": 1, "store-two-item": 2 });
  assert.equal(storage.getItem("qc_cart:store-one:guest"), null);
  assert.equal(storage.getItem("qc_cart:store-two:ada@example.com"), null);
  assert.notEqual(storage.getItem("qc_cart:store-three:other@example.com"), null);
  assert.deepEqual(readSharedShoppingCart("ada@example.com", storage), migrated, "a second read must not import quantities twice");
});

test("shared cart writes sanitize ids and positive whole-number quantities", () => {
  const storage = createStorage();
  const result = writeSharedShoppingCart({ item: 2.8, zero: 0, invalid: "nope", "": 3, negative: -2 }, storage);

  assert.deepEqual(result, { item: 2 });
  assert.deepEqual(JSON.parse(storage.getItem("qc_marketplace_cart")), { item: 2 });
});
