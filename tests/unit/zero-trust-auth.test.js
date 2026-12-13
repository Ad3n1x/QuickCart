import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { createAuthServices } from "../../server/src/middleware/auth.js";
import { getUserStore } from "../../server/src/services/stores.js";

const sellerSecret = "seller-test-secret-that-is-long-enough-for-tests-123456";
const adminSecret = "admin-test-secret-that-is-long-enough-for-tests-123456";

function makeHarness({ seller, customer, adminCredential } = {}) {
  const records = {
    users: seller || null,
    customer_users: customer || null,
    admin_credentials: adminCredential || null
  };
  const db = async () => ({
    collection(name) {
      return {
        async findOne() { return records[name] || null; }
      };
    }
  });
  const services = createAuthServices(sellerSecret, adminSecret, db);
  const response = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  return { services, response };
}

async function runMiddleware(middleware, token, response) {
  const req = { headers: { authorization: `Bearer ${token}` } };
  let nextCalled = false;
  await middleware(req, response, () => { nextCalled = true; });
  return { req, nextCalled };
}

test("seller access rechecks the current verified account on every request", async () => {
  const seller = { id: "seller-1", email: "seller@example.com", name: "Seller", emailVerified: true, authVersion: 0 };
  const { services, response } = makeHarness({ seller });
  const token = services.tokenFor(seller);
  const { req, nextCalled } = await runMiddleware(services.auth, token, response);
  assert.equal(nextCalled, true);
  assert.equal(req.user.role, "seller");
  assert.equal(req.user.sub, seller.id);
});

test("seller access is denied immediately when the account is suspended", async () => {
  const seller = { id: "seller-1", email: "seller@example.com", name: "Seller", emailVerified: true, suspendedAt: new Date() };
  const { services, response } = makeHarness({ seller });
  const { nextCalled } = await runMiddleware(services.auth, services.tokenFor(seller), response);
  assert.equal(nextCalled, false);
  assert.equal(response.statusCode, 401);
  assert.equal(response.body.code, "ACCOUNT_UNAVAILABLE");
});

test("seller access is denied when the account session version changes", async () => {
  const seller = { id: "seller-1", email: "seller@example.com", name: "Seller", emailVerified: true, authVersion: 2 };
  const { services, response } = makeHarness({ seller });
  const token = services.tokenFor({ ...seller, authVersion: 1 });
  const { nextCalled } = await runMiddleware(services.auth, token, response);
  assert.equal(nextCalled, false);
  assert.equal(response.body.code, "SESSION_REVOKED");
});

test("customer tokens cannot be used as seller credentials", async () => {
  const customer = { id: "buyer-1", email: "buyer@example.com", name: "Buyer", emailVerified: true };
  const { services, response } = makeHarness({ customer });
  const token = services.customerTokenFor(customer);
  const { nextCalled } = await runMiddleware(services.auth, token, response);
  assert.equal(nextCalled, false);
  assert.equal(response.statusCode, 401);
});

test("customer access rechecks the current verified account", async () => {
  const customer = { id: "buyer-1", email: "buyer@example.com", name: "Buyer", emailVerified: true, authVersion: 0 };
  const { services, response } = makeHarness({ customer });
  const token = services.customerTokenFor(customer);
  const { req, nextCalled } = await runMiddleware(services.customerAuth, token, response);
  assert.equal(nextCalled, true);
  assert.equal(req.customer.role, "customer");
  assert.equal(req.customer.sub, customer.id);
});

test("admin access is invalidated after the stored password-change time", async () => {
  const { services, response } = makeHarness({
    adminCredential: { email: "admin@example.com", passwordChangedAt: new Date(Date.now() + 5000) }
  });
  const token = services.adminTokenFor({ id: "primary-admin", email: "admin@example.com", name: "Admin" });
  const { nextCalled } = await runMiddleware(services.adminAuth, token, response);
  assert.equal(nextCalled, false);
  assert.equal(response.statusCode, 401);
  assert.equal(response.body.code, "ADMIN_SESSION_REVOKED");
});

test("tokens without the QuickCart issuer and audience are rejected", async () => {
  const seller = { id: "seller-1", email: "seller@example.com", name: "Seller", emailVerified: true };
  const { services, response } = makeHarness({ seller });
  const legacyToken = jwt.sign({ sub: seller.id, role: "seller" }, sellerSecret, { expiresIn: "1h" });
  const { nextCalled } = await runMiddleware(services.auth, legacyToken, response);
  assert.equal(nextCalled, false);
  assert.equal(response.statusCode, 401);
});


test("administrator sessions are revoked when the stored auth version changes", async () => {
  const { services, response } = makeHarness({
    adminCredential: { email: "admin@example.com", authVersion: 3 }
  });
  const token = services.adminTokenFor({
    id: "primary-admin", email: "admin@example.com", name: "Admin", authVersion: 2
  });
  const { nextCalled } = await runMiddleware(services.adminAuth, token, response);
  assert.equal(nextCalled, false);
  assert.equal(response.statusCode, 401);
  assert.equal(response.body.code, "ADMIN_SESSION_REVOKED");
});

test("store selection never returns a store owned by another seller", async () => {
  const queries = [];
  const ownedStore = { id: "seller-a-store", userId: "seller-a" };
  const database = {
    collection(name) {
      assert.equal(name, "stores");
      return {
        async findOne(query) {
          queries.push(query);
          if (query.id === "seller-b-store") return null;
          if (query.userId === "seller-a") return ownedStore;
          return null;
        }
      };
    }
  };
  const selected = await getUserStore(database, {
    headers: { "x-store-id": "seller-b-store" },
    user: { sub: "seller-a" }
  });
  assert.equal(selected, ownedStore);
  assert.deepEqual(queries, [
    { id: "seller-b-store", userId: "seller-a" },
    { userId: "seller-a" }
  ]);
});

test("store selection returns the requested store only when seller ownership matches", async () => {
  const ownStore = { id: "seller-a-store", userId: "seller-a" };
  const database = {
    collection() {
      return {
        async findOne(query) {
          return query.id === ownStore.id && query.userId === "seller-a" ? ownStore : null;
        }
      };
    }
  };
  const selected = await getUserStore(database, {
    headers: { "x-store-id": ownStore.id },
    user: { sub: "seller-a" }
  });
  assert.equal(selected, ownStore);
});
