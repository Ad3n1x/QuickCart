import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerStoreRoutes } from "../../server/src/routes/store.js";
import { registerDiscountRoutes } from "../../server/src/routes/discounts.js";

function start(app) {
  const server = app.listen(0);
  const url = new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
  return { server, url };
}

test("store update reads the result back inside the authenticated seller boundary", async () => {
  const store = { id: "store-a", userId: "seller-a", storeName: "Before" };
  let finalReadFilter = null;
  const stores = {
    async findOne(filter) {
      finalReadFilter = filter;
      return filter.id === store.id && filter.userId === "seller-a" ? { ...store } : null;
    },
    async updateOne(filter, update) {
      if (filter.id !== store.id || filter.userId !== "seller-a") return { matchedCount: 0 };
      Object.assign(store, update.$set);
      return { matchedCount: 1 };
    }
  };
  const database = { collection(name) { if (name === "stores") return stores; throw new Error("Unexpected collection " + name); } };
  const app = express();
  app.use(express.json());
  registerStoreRoutes(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-a" }; next(); },
    getUserStore: async () => store,
    slugify: value => String(value).toLowerCase().replace(/\s+/g, "-"),
    randomUUID: () => "generated-id",
    now: () => new Date().toISOString()
  });
  const h = start(app);
  try {
    const response = await fetch((await h.url) + "/api/store", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeName: "Updated" })
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.store.storeName, "Updated");
    assert.deepEqual(finalReadFilter, { id: "store-a", userId: "seller-a" });
  } finally { h.server.close(); }
});

test("product update reads back only the authenticated seller's tenant record", async () => {
  const rows = [
    { id: "shared-id", storeId: "store-a", name: "Seller A product", price: 10, stock: 2 },
    { id: "shared-id", storeId: "store-b", name: "Seller B private product", price: 99, stock: 7 }
  ];
  let finalReadFilter = null;
  const products = {
    async findOne(filter) {
      finalReadFilter = filter;
      return rows.find(row => Object.entries(filter).every(([key, value]) => row[key] === value)) || null;
    },
    async updateOne(filter, update) {
      const row = rows.find(item => Object.entries(filter).every(([key, value]) => item[key] === value));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(row, update.$set || {});
      return { matchedCount: 1, modifiedCount: 1 };
    }
  };
  const database = { collection(name) { if (name === "products") return products; throw new Error("Unexpected collection " + name); } };
  const app = express();
  app.use(express.json());
  registerStoreRoutes(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-a" }; next(); },
    getUserStore: async () => ({ id: "store-a", userId: "seller-a" }),
    slugify: value => String(value),
    randomUUID: () => "generated-id",
    now: () => new Date().toISOString()
  });
  const h = start(app);
  try {
    const response = await fetch((await h.url) + "/api/products/shared-id", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Updated A product" })
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.product.name, "Updated A product");
    assert.equal(data.product.storeId, "store-a");
    assert.deepEqual(finalReadFilter, { id: "shared-id", storeId: "store-a" });
  } finally { h.server.close(); }
});

test("discount deletion fails closed when the authenticated seller has no store", async () => {
  let deleteCalled = false;
  const discounts = {
    async deleteOne() { deleteCalled = true; return { deletedCount: 1 }; }
  };
  const database = {
    collection(name) {
      if (name === "discounts") return discounts;
      if (name === "users") return { async findOne() { return null; } };
      throw new Error("Unexpected collection " + name);
    }
  };
  const app = express();
  app.use(express.json());
  registerDiscountRoutes(app, {
    db: async () => database,
    auth: (req, _res, next) => { req.user = { sub: "seller-without-store" }; next(); },
    getUserStore: async () => null,
    planFor: () => null,
    planStoreLimit: () => 0,
    PLAN_CONFIG: {},
    slugify: value => String(value),
    now: () => new Date().toISOString(),
    randomUUID: () => "generated-id"
  });
  const h = start(app);
  try {
    const response = await fetch((await h.url) + "/api/discounts/discount-from-another-tenant", { method: "DELETE" });
    assert.equal(response.status, 404);
    assert.equal(deleteCalled, false);
  } finally { h.server.close(); }
});
