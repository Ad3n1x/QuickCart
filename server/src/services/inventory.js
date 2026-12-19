import { CheckoutError } from "./order-pricing.js";

function reservationKey(orderId, productId) {
  return `${String(orderId)}:${String(productId)}:initial`;
}

function adjustmentKey(orderId, productId, changeId) {
  return `${String(orderId)}:${String(productId)}:${String(changeId)}`;
}

async function findProduct(database, storeId, productId) {
  return database.collection("products").findOne({ id: String(productId), storeId: String(storeId) }, {
    projection: { id: 1, storeId: 1, stock: 1, active: 1, inventoryReservations: 1 }
  });
}

function embeddedReservation(product, reservationId) {
  return product?.inventoryReservations?.find(entry => entry.reservationId === reservationId) || null;
}

async function setLedgerState(database, reservation, status, now) {
  return database.collection("inventory_reservations").updateOne({ _id: reservation._id }, {
    $set: { status, updatedAt: now(), [`${status}At`]: now() }
  });
}

async function ensureLedger(database, { reservationId, orderId, storeId, productId, quantity, now }) {
  const reservations = database.collection("inventory_reservations");
  let record = await reservations.findOne({ _id: reservationId });
  if (record) return record;
  const timestamp = now();
  const document = {
    _id: reservationId,
    reservationId,
    orderId: String(orderId),
    storeId: String(storeId),
    productId: String(productId),
    quantity: Number(quantity),
    status: "pending",
    adjustmentIds: [],
    releasedAdjustmentIds: [],
    createdAt: timestamp,
    updatedAt: timestamp
  };
  try {
    await reservations.insertOne(document);
    return document;
  } catch (error) {
    if (error?.code !== 11000) throw error;
    record = await reservations.findOne({ _id: reservationId });
    if (!record) throw error;
    return record;
  }
}

export async function reserveOrderInventory(database, { orderId, storeId, item, now = () => new Date().toISOString() }) {
  const reservationId = reservationKey(orderId, item.id);
  const quantity = Number(item.quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1) throw new CheckoutError(400, "INVALID_INVENTORY_QUANTITY", "Order inventory quantity is invalid.");
  const ledger = await ensureLedger(database, { reservationId, orderId, storeId, productId: item.id, quantity, now });
  if (Number(ledger.quantity) !== quantity || String(ledger.orderId) !== String(orderId) || String(ledger.storeId) !== String(storeId) || String(ledger.productId) !== String(item.id)) {
    throw new CheckoutError(409, "RESERVATION_KEY_REUSED", "This inventory reservation is already bound to another order line.");
  }
  if (ledger.status === "reserved") return { reservationId, replayed: true };
  if (ledger.status !== "pending") {
    throw new CheckoutError(409, "RESERVATION_NOT_REUSABLE", "This checkout attempt has already released its inventory reservation.");
  }

  const result = await database.collection("products").updateOne({
    id: String(item.id),
    storeId: String(storeId),
    active: true,
    stock: { $gte: quantity },
    "inventoryReservations.reservationId": { $ne: reservationId }
  }, {
    $inc: { stock: -quantity },
    $addToSet: {
      inventoryReservations: {
        reservationId,
        orderId: String(orderId),
        quantity,
        state: "reserved",
        adjustmentIds: [],
        releasedAdjustmentIds: [],
        createdAt: now()
      }
    }
  });
  if (result.modifiedCount) {
    await setLedgerState(database, ledger, "reserved", now);
    return { reservationId, replayed: false };
  }

  // The product document is the atomic stock authority. If a previous worker
  // stopped after changing stock but before updating the reservation ledger,
  // the embedded marker lets a retry recover without decrementing twice.
  const current = await findProduct(database, storeId, item.id);
  const existing = embeddedReservation(current, reservationId);
  if (existing?.state === "reserved" && Number(existing.quantity) === quantity) {
    await setLedgerState(database, ledger, "reserved", now);
    return { reservationId, replayed: true };
  }
  if (existing) {
    throw new CheckoutError(409, "RESERVATION_NOT_REUSABLE", "This checkout attempt can no longer reserve inventory.");
  }
  await database.collection("inventory_reservations").updateOne({ _id: reservationId, status: "pending" }, {
    $set: { status: "failed", updatedAt: now(), failureCode: current?.active === true ? "INSUFFICIENT_STOCK" : "PRODUCT_UNAVAILABLE" }
  });
  if (!current || current.active !== true) {
    throw new CheckoutError(409, "PRODUCT_UNAVAILABLE", "A selected product is no longer available. Refresh the cart and try again.", { productId: String(item.id) });
  }
  throw new CheckoutError(409, "INSUFFICIENT_STOCK", `${String(item.name || "This product")} does not have enough stock. Refresh the cart and try again.`, {
    productId: String(item.id),
    available: Number.isSafeInteger(Number(current.stock)) ? Math.max(0, Number(current.stock)) : 0
  });
}

export async function reserveAdditionalInventory(database, { orderId, storeId, productId, quantity = 1, changeId, now = () => new Date().toISOString() }) {
  const baseId = reservationKey(orderId, productId);
  const eventId = adjustmentKey(orderId, productId, changeId);
  if (!Number.isSafeInteger(Number(quantity)) || Number(quantity) < 1 || !String(changeId || "")) {
    throw new CheckoutError(400, "INVALID_INVENTORY_ADJUSTMENT", "This inventory change is invalid.");
  }
  quantity = Number(quantity);
  const reservations = database.collection("inventory_reservations");
  const ledger = await reservations.findOne({ _id: baseId });
  if (!ledger || ledger.status !== "reserved" || String(ledger.orderId) !== String(orderId) || String(ledger.storeId) !== String(storeId) || String(ledger.productId) !== String(productId)) {
    throw new CheckoutError(409, "INVENTORY_RESERVATION_MISSING", "This order no longer has an active catalogue reservation.");
  }
  const adjustments = database.collection("inventory_adjustments");
  let event = await adjustments.findOne({ _id: eventId });
  const eventMatchesRequest = value => !value || (String(value.orderId) === String(orderId) && String(value.storeId) === String(storeId) && String(value.productId) === String(productId) && String(value.changeId) === String(changeId) && Number(value.quantity) === quantity);
  if (!eventMatchesRequest(event)) throw new CheckoutError(409, "INVENTORY_ADJUSTMENT_KEY_REUSED", "This inventory change identifier is already bound to another adjustment.");
  if (event?.status === "reserved") return { replayed: true };
  if (event?.status === "released" || event?.status === "failed") {
    throw new CheckoutError(409, "INVENTORY_ADJUSTMENT_REPLAYED", "This inventory change has already been reversed or rejected.");
  }
  if (!event) {
    try {
      await adjustments.insertOne({ _id: eventId, orderId: String(orderId), storeId: String(storeId), productId: String(productId), changeId: String(changeId), quantity, status: "pending", createdAt: now(), updatedAt: now() });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      event = await adjustments.findOne({ _id: eventId });
      if (!eventMatchesRequest(event)) throw new CheckoutError(409, "INVENTORY_ADJUSTMENT_KEY_REUSED", "This inventory change identifier is already bound to another adjustment.");
      if (event?.status === "reserved") return { replayed: true };
      if (event?.status === "released" || event?.status === "failed") throw new CheckoutError(409, "INVENTORY_ADJUSTMENT_REPLAYED", "This inventory change has already been reversed or rejected.");
    }
  }
  const result = await database.collection("products").updateOne({
    id: String(productId),
    storeId: String(storeId),
    active: true,
    stock: { $gte: quantity },
    inventoryReservations: { $elemMatch: { reservationId: baseId, state: "reserved", adjustmentIds: { $ne: String(changeId) } } }
  }, {
    $inc: { stock: -quantity, "inventoryReservations.$.quantity": quantity },
    $addToSet: { "inventoryReservations.$.adjustmentIds": String(changeId) }
  });
  if (result.modifiedCount) {
    const ledgerUpdate = await reservations.updateOne({ _id: baseId, adjustmentIds: { $ne: String(changeId) } }, {
      $inc: { quantity }, $addToSet: { adjustmentIds: String(changeId) }, $set: { updatedAt: now() }
    });
    if (!ledgerUpdate.modifiedCount) {
      const fresh = await reservations.findOne({ _id: baseId });
      if (!fresh?.adjustmentIds?.includes(String(changeId))) throw new Error("Inventory adjustment ledger could not be updated.");
    }
    await adjustments.updateOne({ _id: eventId }, { $set: { status: "reserved", updatedAt: now() } });
    return { replayed: false };
  }
  const current = await findProduct(database, storeId, productId);
  const embedded = embeddedReservation(current, baseId);
  if (embedded?.adjustmentIds?.includes(String(changeId))) {
    await reservations.updateOne({ _id: baseId, adjustmentIds: { $ne: String(changeId) } }, { $inc: { quantity }, $addToSet: { adjustmentIds: String(changeId) }, $set: { updatedAt: now() } });
    await adjustments.updateOne({ _id: eventId }, { $set: { status: "reserved", updatedAt: now() } }, { upsert: true });
    return { replayed: true };
  }
  await adjustments.updateOne({ _id: eventId, status: "pending" }, { $set: { status: "failed", updatedAt: now(), failureCode: "INSUFFICIENT_STOCK" } });
  throw new CheckoutError(409, "INSUFFICIENT_STOCK", "This item is out of stock. Refresh the store and try again.");
}

export async function releaseAdditionalInventory(database, { orderId, storeId, productId, quantity = 1, changeId, now = () => new Date().toISOString() }) {
  const baseId = reservationKey(orderId, productId);
  const eventId = adjustmentKey(orderId, productId, changeId);
  quantity = Number(quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || !String(changeId || "")) {
    throw new CheckoutError(400, "INVALID_INVENTORY_ADJUSTMENT", "This inventory change is invalid.");
  }
  const reservations = database.collection("inventory_reservations");
  const ledger = await reservations.findOne({ _id: baseId });
  if (!ledger || ledger.status !== "reserved" || String(ledger.orderId) !== String(orderId) || String(ledger.storeId) !== String(storeId) || String(ledger.productId) !== String(productId)) {
    throw new CheckoutError(409, "INVENTORY_RESERVATION_MISSING", "This order no longer has an active catalogue reservation.");
  }
  const adjustments = database.collection("inventory_adjustments");
  const event = await adjustments.findOne({ _id: eventId });
  if (event && (String(event.orderId) !== String(orderId) || String(event.storeId) !== String(storeId) || String(event.productId) !== String(productId) || String(event.changeId) !== String(changeId) || Number(event.quantity) !== quantity)) {
    throw new CheckoutError(409, "INVENTORY_ADJUSTMENT_KEY_REUSED", "This inventory change identifier is already bound to another adjustment.");
  }
  if (event?.status === "released") return { replayed: true };
  if (Number(ledger.quantity) < quantity) throw new CheckoutError(409, "INVENTORY_RESERVATION_MISMATCH", "The inventory reservation could not be safely released. It has been left for reconciliation.");
  const productResult = await database.collection("products").updateOne({
    id: String(productId),
    storeId: String(storeId),
    inventoryReservations: { $elemMatch: { reservationId: baseId, state: "reserved", releasedAdjustmentIds: { $ne: String(changeId) }, quantity: { $gte: quantity } } }
  }, {
    $inc: { stock: quantity, "inventoryReservations.$.quantity": -quantity },
    $addToSet: { "inventoryReservations.$.releasedAdjustmentIds": String(changeId) }
  });
  if (productResult.modifiedCount) {
    const ledgerResult = await database.collection("inventory_reservations").updateOne({ _id: baseId, releasedAdjustmentIds: { $ne: String(changeId) } }, {
      $inc: { quantity: -quantity }, $addToSet: { releasedAdjustmentIds: String(changeId) }, $set: { updatedAt: now() }
    });
    if (!ledgerResult.modifiedCount) {
      const fresh = await database.collection("inventory_reservations").findOne({ _id: baseId });
      if (!fresh?.releasedAdjustmentIds?.includes(String(changeId))) throw new Error("Inventory release ledger could not be updated.");
    }
    await adjustments.updateOne({ _id: eventId }, { $set: { status: "released", updatedAt: now() } }, { upsert: true });
    return { replayed: false };
  }
  const current = await findProduct(database, storeId, productId);
  const embedded = embeddedReservation(current, baseId);
  if (embedded?.releasedAdjustmentIds?.includes(String(changeId))) {
    await database.collection("inventory_reservations").updateOne({ _id: baseId, releasedAdjustmentIds: { $ne: String(changeId) } }, { $inc: { quantity: -quantity }, $addToSet: { releasedAdjustmentIds: String(changeId) }, $set: { updatedAt: now() } });
    await adjustments.updateOne({ _id: eventId }, { $set: { status: "released", updatedAt: now() } }, { upsert: true });
    return { replayed: true };
  }
  throw new CheckoutError(409, "INVENTORY_RESERVATION_MISMATCH", "The inventory reservation could not be safely released. It has been left for reconciliation.");
}

async function finishReservations(database, orderId, storeId, targetState, { now = () => new Date().toISOString() } = {}) {
  const rows = await database.collection("inventory_reservations").find({
    orderId: String(orderId), storeId: String(storeId), status: { $in: ["pending", "reserved", targetState] }
  }).toArray();
  const failures = [];
  for (const reservation of rows) {
    const product = await findProduct(database, storeId, reservation.productId);
    let embedded = embeddedReservation(product, reservation.reservationId);
    if (!embedded) {
      // A pending ledger row without a product marker means the reservation never
      // changed stock. A reserved row without its marker is ambiguous and must be
      // surfaced for reconciliation rather than guessing at a stock adjustment.
      if (reservation.status === "pending") {
        await setLedgerState(database, reservation, targetState, now);
        continue;
      }
      if (reservation.status === targetState) continue;
      failures.push({ reservationId: reservation.reservationId, productId: reservation.productId, reason: "reservation_record_missing" });
      continue;
    }
    if (embedded.state === targetState) {
      await setLedgerState(database, reservation, targetState, now);
      await database.collection("products").updateOne({ id: String(reservation.productId), storeId: String(storeId) }, { $pull: { inventoryReservations: { reservationId: reservation.reservationId } } });
      continue;
    }
    if (embedded.state !== "reserved") {
      failures.push({ reservationId: reservation.reservationId, productId: reservation.productId, reason: "reservation_state_mismatch" });
      continue;
    }
    const filter = {
      id: String(reservation.productId),
      storeId: String(storeId),
      inventoryReservations: { $elemMatch: { reservationId: reservation.reservationId, state: "reserved" } }
    };
    const update = targetState === "released"
      ? { $inc: { stock: Number(reservation.quantity) }, $set: { "inventoryReservations.$.state": "released", "inventoryReservations.$.releasedAt": now() } }
      : { $set: { "inventoryReservations.$.state": "committed", "inventoryReservations.$.committedAt": now() } };
    const result = await database.collection("products").updateOne(filter, update);
    if (!result.modifiedCount) {
      const fresh = await findProduct(database, storeId, reservation.productId);
      const freshEntry = embeddedReservation(fresh, reservation.reservationId);
      if (freshEntry?.state !== targetState) {
        failures.push({ reservationId: reservation.reservationId, productId: reservation.productId, reason: "reservation_transition_failed" });
        continue;
      }
    }
    // The product's stock and reservation state change atomically. Ledger writes
    // and cleanup can be retried without applying the stock delta a second time.
    await setLedgerState(database, reservation, targetState, now);
    await database.collection("products").updateOne({ id: String(reservation.productId), storeId: String(storeId) }, { $pull: { inventoryReservations: { reservationId: reservation.reservationId } } });
  }
  if (failures.length) {
    const error = new Error("Some inventory reservations require reconciliation.");
    error.code = "INVENTORY_RECONCILIATION_REQUIRED";
    error.failures = failures;
    throw error;
  }
  return { processed: rows.length, status: targetState };
}

export function releaseOrderInventory(database, orderId, storeId, options = {}) {
  return finishReservations(database, orderId, storeId, "released", options);
}

export function commitOrderInventory(database, orderId, storeId, options = {}) {
  return finishReservations(database, orderId, storeId, "committed", options);
}

export async function ensureLegacyOrderInventoryReservations(database, order, { now = () => new Date().toISOString() } = {}) {
  const result = [];
  const quantities = new Map();
  for (const item of order.items || []) {
    if (!item?.id || item.inventoryTracked === false || !Number.isSafeInteger(Number(item.quantity)) || Number(item.quantity) < 1) continue;
    const productId = String(item.id);
    quantities.set(productId, (quantities.get(productId) || 0) + Number(item.quantity));
  }

  for (const [productId, requestedQuantity] of quantities) {
    const reservationId = reservationKey(order.id, productId);
    const reservations = database.collection("inventory_reservations");
    const existing = await reservations.findOne({ _id: reservationId });
    if (existing) { result.push(existing); continue; }

    const current = await findProduct(database, order.storeId, productId);
    if (!current) {
      result.push({ reservationId, missingProduct: true, productId });
      continue;
    }
    let embedded = embeddedReservation(current, reservationId);
    if (embedded && embedded.state !== "reserved") {
      result.push({ reservationId, missingProduct: true, productId, reason: "reservation_state_mismatch" });
      continue;
    }
    if (!embedded) {
      const marker = {
        reservationId,
        orderId: String(order.id),
        quantity: requestedQuantity,
        state: "reserved",
        adjustmentIds: [],
        releasedAdjustmentIds: [],
        legacy: true,
        createdAt: now()
      };
      const markerResult = await database.collection("products").updateOne(
        { id: productId, storeId: String(order.storeId) },
        { $addToSet: { inventoryReservations: marker } }
      );
      embedded = markerResult.modifiedCount ? marker : embeddedReservation(await findProduct(database, order.storeId, productId), reservationId);
      if (!embedded || embedded.state !== "reserved") {
        result.push({ reservationId, missingProduct: true, productId, reason: "reservation_marker_missing" });
        continue;
      }
    }

    const quantity = Number(embedded.quantity ?? requestedQuantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      result.push({ reservationId, missingProduct: true, productId, reason: "invalid_reservation_quantity" });
      continue;
    }
    const timestamp = now();
    const document = {
      _id: reservationId,
      reservationId,
      orderId: String(order.id),
      storeId: String(order.storeId),
      productId,
      quantity,
      status: "reserved",
      legacy: true,
      adjustmentIds: Array.isArray(embedded.adjustmentIds) ? [...embedded.adjustmentIds] : [],
      releasedAdjustmentIds: Array.isArray(embedded.releasedAdjustmentIds) ? [...embedded.releasedAdjustmentIds] : [],
      createdAt: timestamp,
      updatedAt: timestamp
    };
    try {
      await reservations.insertOne(document);
      result.push(document);
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const raced = await reservations.findOne({ _id: reservationId });
      if (!raced) throw error;
      result.push(raced);
    }
  }
  return result;
}
export async function inspectInventoryReservations(database, { limit = 500 } = {}) {
  const reservations = await database.collection("inventory_reservations").find({ status: { $in: ["pending", "reserved"] } }).limit(limit).toArray();
  const findings = [];
  for (const reservation of reservations) {
    const order = await database.collection("orders").findOne({ id: reservation.orderId, storeId: reservation.storeId });
    const product = await findProduct(database, reservation.storeId, reservation.productId);
    const embedded = embeddedReservation(product, reservation.reservationId);
    if (!order) findings.push({ type: "reservation_without_order", severity: "high", reservationId: reservation.reservationId, orderId: reservation.orderId, storeId: reservation.storeId, status: reservation.status });
    else if (order.status === "cancelled" && reservation.status === "reserved") findings.push({ type: "cancelled_order_stock_not_released", severity: "critical", reservationId: reservation.reservationId, orderId: reservation.orderId, storeId: reservation.storeId });
    else if (["delivered", "picked_up"].includes(order.status) && reservation.status === "reserved") findings.push({ type: "completed_order_stock_not_committed", severity: "high", reservationId: reservation.reservationId, orderId: reservation.orderId, storeId: reservation.storeId });
    else if (reservation.status === "reserved" && (!embedded || embedded.state !== "reserved")) findings.push({ type: "reservation_ledger_mismatch", severity: "high", reservationId: reservation.reservationId, orderId: reservation.orderId, storeId: reservation.storeId });
  }
  return { scanned: reservations.length, findings };
}
