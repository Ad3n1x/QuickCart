import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { randomUUID } from "node:crypto";
import { registerStoreRoutes } from "../../server/src/routes/store.js";
import { createMemoryDatabase } from "../helpers/memory-mongo.js";

const store = { id: "store-1", userId: "seller-1", storeName: "Ada's Store", slug: "adas-store" };
const product = { id: "product-1", storeId: store.id, name: "Tee", price: 1200, stock: 5, active: true };

function createHarness(seed = {}) {
  const { state, collection } = createMemoryDatabase({
    stores: [structuredClone(store)],
    products: [structuredClone(product)],
    orders: [],
    discounts: [],
    inventory_reservations: [],
    ...structuredClone(seed)
  });
  const database = { collection };
  const app = express();
  app.use(express.json());
  registerStoreRoutes(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-1" }; next(); },
    planFor: async () => "free",
    planStoreLimit: () => 1,
    slugify: value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
    randomUUID,
    now: () => new Date().toISOString(),
    getUserStore: async (db, req) => db.collection("stores").findOne({ id: req.headers["x-store-id"] || store.id, userId: req.user.sub })
  });
  const server = app.listen(0);
  const url = new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
  return { state, server, url };
}

async function deleteStore(h) {
  return fetch((await h.url) + "/api/store", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ storeId: store.id })
  });
}

test("public store and Marketplace data never expose private or legacy seller contact numbers", async () => {
  const h = createHarness({
    stores: [{ ...structuredClone(store), contactPhone: "+2348012345678", vendorPhone: "2347033455023" }]
  });
  try {
    const [marketplaceResponse, storefrontResponse] = await Promise.all([
      fetch((await h.url) + "/api/marketplace"),
      fetch((await h.url) + "/api/storefront/" + store.slug)
    ]);
    const marketplace = await marketplaceResponse.json();
    const storefront = await storefrontResponse.json();
    for (const publicStore of [marketplace.stores[0], marketplace.products[0].store, storefront.store]) {
      assert.equal("contactPhone" in publicStore, false);
      assert.equal("vendorPhone" in publicStore, false);
    }
    assert.equal(marketplace.stores[0].storeName, store.storeName);
    assert.equal(storefront.store.storeName, store.storeName);
    assert.doesNotMatch(JSON.stringify({ marketplace, storefront }), /2347033455023|\+2348012345678/);
  } finally { h.server.close(); }
});

test("seller can save a private store contact phone and migrate the legacy field", async () => {
  const h = createHarness({ stores: [{ ...structuredClone(store), vendorPhone: "2347033455023" }] });
  try {
    const response = await fetch((await h.url) + "/api/store", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contactPhone: "+2348012345678" })
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.store.contactPhone, "+2348012345678");
    assert.equal("vendorPhone" in data.store, false);
    assert.equal(h.state.stores[0].contactPhone, "+2348012345678");
    assert.equal("vendorPhone" in h.state.stores[0], false);
    const [marketplaceResponse, storefrontResponse] = await Promise.all([
      fetch((await h.url) + "/api/marketplace"),
      fetch((await h.url) + "/api/storefront/" + store.slug)
    ]);
    assert.doesNotMatch(JSON.stringify({ marketplace: await marketplaceResponse.json(), storefront: await storefrontResponse.json() }), /\+2348012345678/);
  } finally { h.server.close(); }
});

test("store deletion retains the store, products, discounts, and order history when orders exist", async () => {
  const order = { id: "order-1", storeId: store.id, status: "delivered" };
  const h = createHarness({ orders: [order], discounts: [{ id: "discount-1", storeId: store.id }] });
  try {
    const response = await deleteStore(h);
    const data = await response.json();
    assert.equal(response.status, 409);
    assert.equal(data.code, "STORE_HAS_ORDER_HISTORY");
    assert.equal(h.state.stores.length, 1);
    assert.equal(h.state.products.length, 1);
    assert.equal(h.state.products[0].active, true);
    assert.deepEqual(h.state.orders, [order]);
    assert.equal(h.state.discounts.length, 1);
  } finally { h.server.close(); }
});

test("store deletion restores products and retains data when a reservation ledger is active", async () => {
  const reservation = { _id: "order-1:product-1:initial", storeId: store.id, productId: product.id, status: "pending" };
  const h = createHarness({ inventory_reservations: [reservation], discounts: [{ id: "discount-1", storeId: store.id }] });
  try {
    const response = await deleteStore(h);
    const data = await response.json();
    assert.equal(response.status, 409);
    assert.equal(data.code, "STORE_HAS_ACTIVE_RESERVATIONS");
    assert.equal(h.state.stores.length, 1);
    assert.equal(h.state.products.length, 1);
    assert.equal(h.state.products[0].active, true);
    assert.equal("storeDeleteLock" in h.state.products[0], false);
    assert.equal(h.state.inventory_reservations[0].status, "pending");
    assert.equal(h.state.discounts.length, 1);
  } finally { h.server.close(); }
});

test("store deletion also blocks on a reserved embedded marker if its ledger is missing", async () => {
  const reservedProduct = {
    ...product,
    inventoryReservations: [{ reservationId: "order-1:product-1:initial", state: "reserved", quantity: 1 }]
  };
  const h = createHarness({ products: [reservedProduct] });
  try {
    const response = await deleteStore(h);
    const data = await response.json();
    assert.equal(response.status, 409);
    assert.equal(data.code, "STORE_HAS_ACTIVE_RESERVATIONS");
    assert.equal(h.state.stores.length, 1);
    assert.equal(h.state.products.length, 1);
    assert.equal(h.state.products[0].active, true);
    assert.equal(h.state.products[0].inventoryReservations[0].state, "reserved");
  } finally { h.server.close(); }
});

test("an empty store can be deleted without removing another store's records", async () => {
  const h = createHarness({
    stores: [structuredClone(store), { id: "store-2", userId: "seller-2", storeName: "Other Store" }],
    products: [structuredClone(product), { id: "product-2", storeId: "store-2", active: true }],
    discounts: [{ id: "discount-1", storeId: store.id }, { id: "discount-2", storeId: "store-2" }],
    inventory_reservations: [{ _id: "old-reservation", storeId: store.id, status: "released" }]
  });
  try {
    const response = await deleteStore(h);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data, { deleted: true, storeId: store.id, cleanupPending: false });
    assert.deepEqual(h.state.stores.map(value => value.id), ["store-2"]);
    assert.deepEqual(h.state.products.map(value => value.id), ["product-2"]);
    assert.deepEqual(h.state.discounts.map(value => value.id), ["discount-2"]);
    assert.equal(h.state.inventory_reservations.length, 1);
  } finally { h.server.close(); }
});

test("a product with an active embedded inventory reservation cannot be deleted", async () => {
  const reservedProduct = {
    ...product,
    inventoryReservations: [{ reservationId: "order-1:product-1:initial", state: "reserved", quantity: 1 }]
  };
  const h = createHarness({ products: [reservedProduct] });
  try {
    const response = await fetch((await h.url) + "/api/products/" + product.id, { method: "DELETE" });
    const data = await response.json();
    assert.equal(response.status, 409);
    assert.equal(data.code, "PRODUCT_HAS_ACTIVE_RESERVATIONS");
    assert.equal(h.state.products.length, 1);
  } finally { h.server.close(); }
});

test("a product with an active reservation ledger cannot be deleted when its embedded marker is missing", async () => {
  const reservation = { _id: "order-1:product-1:initial", storeId: store.id, productId: product.id, status: "pending" };
  const h = createHarness({ inventory_reservations: [reservation] });
  try {
    const response = await fetch((await h.url) + "/api/products/" + product.id, { method: "DELETE" });
    const data = await response.json();
    assert.equal(response.status, 409);
    assert.equal(data.code, "PRODUCT_HAS_ACTIVE_RESERVATIONS");
    assert.equal(h.state.products.length, 1);
  } finally { h.server.close(); }
});
