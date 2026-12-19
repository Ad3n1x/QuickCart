import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryDatabase } from "../helpers/memory-mongo.js";
import {
  commitOrderInventory,
  ensureLegacyOrderInventoryReservations,
  inspectInventoryReservations,
  releaseAdditionalInventory,
  releaseOrderInventory,
  reserveAdditionalInventory,
  reserveOrderInventory
} from "../../server/src/services/inventory.js";

function createInventoryDatabase({ stock = 5, active = true, orders = [], products = null } = {}) {
  const seededProducts = products || [{ id: "p-1", storeId: "store-1", name: "Classic Tee", price: 2500, stock, active }];
  const { state, collection } = createMemoryDatabase({
    products: structuredClone(seededProducts),
    orders: structuredClone(orders),
    inventory_reservations: [],
    inventory_adjustments: []
  });
  return { state, database: { collection } };
}

const now = () => new Date("2026-02-18T12:00:00.000Z").toISOString();
const reserve = (database, { orderId = "order-1", quantity = 2, productId = "p-1", storeId = "store-1" } = {}) =>
  reserveOrderInventory(database, { orderId, storeId, item: { id: productId, name: "Classic Tee", quantity }, now });

test("initial inventory reservation decrements stock once and a retry is idempotent", async () => {
  const { state, database } = createInventoryDatabase({ stock: 5 });
  const first = await reserve(database, { quantity: 2 });
  const replay = await reserve(database, { quantity: 2 });
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(state.products[0].stock, 3);
  assert.equal(state.products[0].inventoryReservations.length, 1);
  assert.equal(state.products[0].inventoryReservations[0].state, "reserved");
  assert.equal(state.inventory_reservations[0].status, "reserved");
});

test("a reservation key cannot be replayed with a different quantity", async () => {
  const { state, database } = createInventoryDatabase({ stock: 5 });
  await reserve(database, { quantity: 2 });
  await assert.rejects(() => reserve(database, { quantity: 1 }), error => error.code === "RESERVATION_KEY_REUSED");
  assert.equal(state.products[0].stock, 3);
});

test("insufficient stock and inactive products fail without mutating product stock", async () => {
  const short = createInventoryDatabase({ stock: 1 });
  await assert.rejects(() => reserve(short.database, { quantity: 2 }), error => error.code === "INSUFFICIENT_STOCK");
  assert.equal(short.state.products[0].stock, 1);
  assert.equal(short.state.inventory_reservations[0].status, "failed");

  const inactive = createInventoryDatabase({ stock: 5, active: false });
  await assert.rejects(() => reserve(inactive.database, { quantity: 1 }), error => error.code === "PRODUCT_UNAVAILABLE");
  assert.equal(inactive.state.products[0].stock, 5);
});

test("release restores stock once while commit consumes the reserved stock without restoring it", async () => {
  const released = createInventoryDatabase({ stock: 5 });
  await reserve(released.database, { quantity: 2 });
  await releaseOrderInventory(released.database, "order-1", "store-1", { now });
  await releaseOrderInventory(released.database, "order-1", "store-1", { now });
  assert.equal(released.state.products[0].stock, 5);
  assert.deepEqual(released.state.products[0].inventoryReservations, []);
  assert.equal(released.state.inventory_reservations[0].status, "released");

  const committed = createInventoryDatabase({ stock: 5 });
  await reserve(committed.database, { quantity: 2 });
  await commitOrderInventory(committed.database, "order-1", "store-1", { now });
  await commitOrderInventory(committed.database, "order-1", "store-1", { now });
  assert.equal(committed.state.products[0].stock, 3);
  assert.deepEqual(committed.state.products[0].inventoryReservations, []);
  assert.equal(committed.state.inventory_reservations[0].status, "committed");
});

test("a pending ledger without an embedded reservation can be finalized without changing stock", async () => {
  const { state, database } = createInventoryDatabase({ stock: 5 });
  state.inventory_reservations.push({
    _id: "order-1:p-1:initial", reservationId: "order-1:p-1:initial", orderId: "order-1",
    storeId: "store-1", productId: "p-1", quantity: 2, status: "pending"
  });
  const result = await releaseOrderInventory(database, "order-1", "store-1", { now });
  assert.equal(result.processed, 1);
  assert.equal(state.products[0].stock, 5);
  assert.equal(state.inventory_reservations[0].status, "released");
});

test("additional reservations and releases reconcile embedded and ledger quantities idempotently", async () => {
  const { state, database } = createInventoryDatabase({ stock: 5 });
  await reserve(database, { quantity: 2 });
  const increase = { orderId: "order-1", storeId: "store-1", productId: "p-1", quantity: 1, changeId: "increase-1", now };
  assert.equal((await reserveAdditionalInventory(database, increase)).replayed, false);
  assert.equal((await reserveAdditionalInventory(database, increase)).replayed, true);
  assert.equal(state.products[0].stock, 2);
  assert.equal(state.inventory_reservations[0].quantity, 3);

  assert.equal((await releaseAdditionalInventory(database, increase)).replayed, false);
  assert.equal((await releaseAdditionalInventory(database, increase)).replayed, true);
  assert.equal(state.products[0].stock, 3);
  assert.equal(state.inventory_reservations[0].quantity, 2);
  assert.equal(state.inventory_adjustments[0].status, "released");
  await assert.rejects(() => reserveAdditionalInventory(database, increase), error => error.code === "INVENTORY_ADJUSTMENT_REPLAYED");
});

test("a change identifier cannot be reused with another adjustment quantity", async () => {
  const { state, database } = createInventoryDatabase({ stock: 5 });
  await reserve(database, { quantity: 2 });
  const request = { orderId: "order-1", storeId: "store-1", productId: "p-1", quantity: 1, changeId: "same-change", now };
  await reserveAdditionalInventory(database, request);
  await assert.rejects(() => reserveAdditionalInventory(database, { ...request, quantity: 2 }), error => error.code === "INVENTORY_ADJUSTMENT_KEY_REUSED");
  assert.equal(state.products[0].stock, 2);
  assert.equal(state.inventory_reservations[0].quantity, 3);
});

test("a failed additional reservation leaves stock unchanged and permanently records that change id", async () => {
  const { state, database } = createInventoryDatabase({ stock: 3 });
  await reserve(database, { quantity: 2 });
  const request = { orderId: "order-1", storeId: "store-1", productId: "p-1", quantity: 2, changeId: "out-of-stock", now };
  await assert.rejects(() => reserveAdditionalInventory(database, request), error => error.code === "INSUFFICIENT_STOCK");
  assert.equal(state.products[0].stock, 1);
  assert.equal(state.inventory_reservations[0].quantity, 2);
  assert.equal(state.inventory_adjustments[0].status, "failed");
  await assert.rejects(() => reserveAdditionalInventory(database, request), error => error.code === "INVENTORY_ADJUSTMENT_REPLAYED");
});

test("legacy duplicate product lines are represented by one complete reservation", async () => {
  const order = { id: "legacy-1", storeId: "store-1", status: "new", items: [
    { id: "p-1", quantity: 1 }, { id: "p-1", quantity: 2 }, { id: null, quantity: 8, inventoryTracked: false }
  ] };
  const { state, database } = createInventoryDatabase({ stock: 3, orders: [order] });
  const reservations = await ensureLegacyOrderInventoryReservations(database, order, { now });
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].quantity, 3);
  assert.equal(state.products[0].inventoryReservations[0].quantity, 3);
  assert.equal(state.products[0].stock, 3, "legacy repair must not decrement stock a second time");
  const report = await inspectInventoryReservations(database);
  assert.deepEqual(report.findings, []);
});

test("reservation inspection reports orphaned inventory ledgers", async () => {
  const { state, database } = createInventoryDatabase({ stock: 3 });
  state.inventory_reservations.push({
    _id: "orphan:p-1:initial", reservationId: "orphan:p-1:initial", orderId: "orphan",
    storeId: "store-1", productId: "p-1", quantity: 1, status: "reserved"
  });
  const report = await inspectInventoryReservations(database);
  assert.equal(report.scanned, 1);
  assert.equal(report.findings[0].type, "reservation_without_order");
  assert.equal(report.findings[0].severity, "high");
});
