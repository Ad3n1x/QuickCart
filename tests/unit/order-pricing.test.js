import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateOrderQuote,
  canonicalOrderRequest,
  CheckoutError,
  fingerprintOrderRequest,
  fromMinorUnits,
  normalizeOrderItems,
  normalizePhone,
  toMinorUnits
} from "../../server/src/services/order-pricing.js";

function database({ store, products, discounts = [] }) {
  return {
    collection(name) {
      if (name === "stores") return { async findOne(filter) { return store?.id === filter.id ? store : null; } };
      if (name === "products") return {
        find(filter) {
          const rows = products.filter(product => product.storeId === filter.storeId && product.active === true && filter.id.$in.includes(product.id));
          return { async toArray() { return structuredClone(rows); } };
        }
      };
      if (name === "discounts") return { async findOne(filter) { return discounts.find(discount => discount.storeId === filter.storeId && discount.code === filter.code && discount.active === true) || null; } };
      throw new Error(`Unexpected collection ${name}`);
    }
  };
}

const store = { id: "store-1", currency: "NGN", deliveryEnabled: true, deliveryFee: 350 };
const product = { id: "p-1", storeId: "store-1", name: "Classic Tee", price: 2500, stock: 10, active: true };
const request = {
  storeId: "store-1", customerName: "Ada Lovelace", customerPhone: "08012345678",
  customerEmail: "ada@example.com", fulfillment: "delivery", address: "12 Market Road",
  paymentMethod: "seller_direct", items: [{ id: "p-1", quantity: 2 }]
};

test("money converts to and from integer minor units without floating-point arithmetic", () => {
  assert.equal(toMinorUnits("125.40"), 12540);
  assert.equal(toMinorUnits(0), 0);
  assert.equal(fromMinorUnits(12540), 125.4);
  for (const invalid of [-1, "1.001", "01.00", "1e3", "NaN", Infinity]) {
    assert.throws(() => toMinorUnits(invalid), CheckoutError);
  }
});

test("requested duplicate lines are merged and quantities are bounded", () => {
  assert.deepEqual(normalizeOrderItems([{ id: "p-2", quantity: 2 }, { id: "p-1", quantity: 1 }, { id: "p-2", quantity: 3 }]), [
    { id: "p-1", quantity: 1 }, { id: "p-2", quantity: 5 }
  ]);
  assert.throws(() => normalizeOrderItems([{ id: "p-1", quantity: 1001 }]), CheckoutError);
  assert.equal(normalizePhone("08012345678"), "+2348012345678");
});

test("catalogue prices, delivery and discounts—not client totals—determine the quote", async () => {
  const db = database({
    store,
    products: [product],
    discounts: [{ storeId: "store-1", code: "SAVE10", type: "percent", value: 10, active: true }]
  });
  const quote = await calculateOrderQuote(db, { ...request, subtotal: 1, total: 0, discountCode: "save10" }, { now: new Date("2026-01-01T00:00:00.000Z") });
  assert.equal(quote.subtotal, 5000);
  assert.equal(quote.deliveryFee, 350);
  assert.equal(quote.discount, 500);
  assert.equal(quote.total, 4850);
  assert.deepEqual(quote.calculation, { currency: "NGN", precision: 2, subtotalMinor: 500000, deliveryFeeMinor: 35000, discountMinor: 50000, totalMinor: 485000 });
  assert.match(quote.quoteVersion, /^[a-f0-9]{64}$/);
});

test("fixed discount is capped at the eligible subtotal and respects eligibility rules", async () => {
  const db = database({
    store,
    products: [product],
    discounts: [{ storeId: "store-1", code: "FIXED", type: "fixed", value: 99999, minimumSubtotal: 1, productIds: ["p-1"], active: true }]
  });
  const quote = await calculateOrderQuote(db, { ...request, discountCode: "FIXED" });
  assert.equal(quote.discount, 5000);
  assert.equal(quote.total, 350);
  await assert.rejects(() => calculateOrderQuote(database({ store, products: [product], discounts: [{ storeId: "store-1", code: "ONLY-OTHER", type: "fixed", value: 10, productIds: ["p-2"], active: true }] }), { ...request, discountCode: "ONLY-OTHER" }), error => error.code === "DISCOUNT_NOT_ELIGIBLE");
});

test("quote rejects unavailable stock, invalid currency, and expired discounts", async () => {
  await assert.rejects(() => calculateOrderQuote(database({ store, products: [{ ...product, stock: 1 }] }), request), error => error.code === "INSUFFICIENT_STOCK");
  await assert.rejects(() => calculateOrderQuote(database({ store: { ...store, currency: "USD" }, products: [product] }), request), error => error.code === "UNSUPPORTED_CURRENCY");
  await assert.rejects(() => calculateOrderQuote(database({ store, products: [product], discounts: [{ storeId: "store-1", code: "OLD", type: "fixed", value: 100, expiresAt: "2025-01-01T00:00:00.000Z", active: true }] }), { ...request, discountCode: "OLD" }, { now: new Date("2026-01-01T00:00:00.000Z") }), error => error.code === "DISCOUNT_EXPIRED");
});

test("request fingerprints are stable for canonical line order and bind buyer, terms and products", () => {
  const first = canonicalOrderRequest({ ...request, items: [{ id: "p-1", quantity: 1 }, { id: "p-1", quantity: 1 }] });
  const second = canonicalOrderRequest({ ...request, items: [{ id: "p-1", quantity: 2 }] });
  assert.deepEqual(first, second);
  assert.equal(fingerprintOrderRequest(first, "owner"), fingerprintOrderRequest(second, "owner"));
  assert.notEqual(fingerprintOrderRequest(first, "owner"), fingerprintOrderRequest(first, "another-owner"));
  assert.notEqual(fingerprintOrderRequest(first, "owner"), fingerprintOrderRequest({ ...first, address: "Different address" }, "owner"));
});
