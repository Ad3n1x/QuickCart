import test from "node:test";
import assert from "node:assert/strict";
import { adjustCartItemQuantity, setCartItemQuantity } from "../../src/lib/cart-quantity.js";

test("consecutive quantity increases use the latest cart state and do not lose rapid taps", () => {
  let cart = {};
  cart = adjustCartItemQuantity(cart, "product-1", 1, 5);
  cart = adjustCartItemQuantity(cart, "product-1", 1, 5);
  cart = adjustCartItemQuantity(cart, "product-1", 1, 5);
  assert.deepEqual(cart, { "product-1": 3 });
});

test("quantity adjustments clamp at stock and remove entries at zero", () => {
  let cart = setCartItemQuantity({}, "product-1", 50, 4);
  assert.deepEqual(cart, { "product-1": 4 });
  assert.equal(adjustCartItemQuantity(cart, "product-1", 1, 4), cart);
  cart = adjustCartItemQuantity(cart, "product-1", -4, 4);
  assert.deepEqual(cart, {});
});

test("invalid quantities, stock, and deltas cannot create invalid cart counts", () => {
  assert.deepEqual(setCartItemQuantity({}, "product-1", "not a number", 5), {});
  assert.deepEqual(setCartItemQuantity({}, "product-1", 2, 0), {});
  assert.deepEqual(adjustCartItemQuantity({ "product-1": 2 }, "product-1", Infinity, 5), { "product-1": 2 });
  assert.deepEqual(setCartItemQuantity({}, "product-1", 2.8, 3.5), { "product-1": 2 });
});
