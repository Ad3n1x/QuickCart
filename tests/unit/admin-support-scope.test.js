import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerAdminSupportRoutes } from "../../server/src/routes/admin-support.js";
import { permissionsForAdminRole, requireAdminPermission } from "../../server/src/middleware/admin-permissions.js";

function createSupportApp({ admin, cases = [], buyers = [], orders = [] }) {
  const state = { cases: [...cases], buyers: [...buyers], orders: [...orders], audits: [] };
  const matches = (item, filter) => Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === "object" && Array.isArray(value.$in)) return value.$in.includes(item[key]);
    return item[key] === value;
  });
  const supportCases = {
    find(filter) {
      const rows = state.cases.filter(item => matches(item, filter));
      return {
        sort() { return this; },
        limit() { return this; },
        project() { return this; },
        async toArray() { return rows; }
      };
    },
    async findOne(filter) { return state.cases.find(item => matches(item, filter)) || null; },
    async insertOne(record) { state.cases.push(structuredClone(record)); return { insertedId: record.id }; },
    async updateOne(filter, update) {
      const row = state.cases.find(item => matches(item, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      if (update.$push?.messages) row.messages = [...(row.messages || []), update.$push.messages];
      if (update.$inc?.messageCount) row.messageCount = Number(row.messageCount || 0) + update.$inc.messageCount;
      Object.assign(row, update.$set || {});
      return { matchedCount: 1, modifiedCount: 1 };
    }
  };
  const database = {
    collection(name) {
      if (name === "support_cases") return supportCases;
      if (name === "customer_users") return { async findOne(filter) { return state.buyers.find(item => matches(item, filter)) || null; } };
      if (name === "orders") return {
        async countDocuments(filter) { return state.orders.filter(item => matches(item, filter)).length; },
        find(filter) { const rows = state.orders.filter(item => matches(item, filter)); return { limit() { return this; }, project() { return this; }, async toArray() { return rows; } }; }
      };
      if (name === "admin_audit_events") return { async insertOne(event) { state.audits.push(event); return { insertedId: "audit" }; } };
      throw new Error("Unexpected collection " + name);
    }
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.admin = admin; next(); });
  let counter = 0;
  registerAdminSupportRoutes(app, { db: async () => database, adminAuth: (_req, _res, next) => next(), randomUUID: () => "id-" + (++counter) });
  const server = app.listen(0);
  const url = new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
  return { state, server, url };
}

const supportAgent = { id: "staff-support", email: "support@example.com", role: "support_agent", permissions: permissionsForAdminRole("support_agent") };
const otherAgent = { id: "staff-other", email: "other@example.com", role: "support_agent", permissions: permissionsForAdminRole("support_agent") };
const owner = { id: "primary-admin", email: "owner@example.com", role: "owner", permissions: ["*"] };

const seedCase = (id, assignedTo) => ({
  id, subject: "Order not received", status: "open", priority: "normal", assignedTo,
  buyerId: "buyer-1", orderIds: ["order-1"], messages: [{ id: "m-1", authorRole: "support", body: "Initial message" }], messageCount: 1
});

test("support agents only list cases assigned to them", async () => {
  const h = createSupportApp({ admin: supportAgent, cases: [seedCase("case-mine", "staff-support"), seedCase("case-other", "staff-other")] });
  try {
    const response = await fetch((await h.url) + "/api/admin/support/cases");
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.scope, "assigned");
    assert.deepEqual(data.cases.map(item => item.id), ["case-mine"]);
  } finally { h.server.close(); }
});

test("the owner sees every support case", async () => {
  const h = createSupportApp({ admin: owner, cases: [seedCase("case-mine", "staff-support"), seedCase("case-other", "staff-other")] });
  try {
    const response = await fetch((await h.url) + "/api/admin/support/cases");
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.scope, "all");
    assert.equal(data.cases.length, 2);
  } finally { h.server.close(); }
});

test("another agent's case is not readable or replyable", async () => {
  const h = createSupportApp({ admin: otherAgent, cases: [seedCase("case-mine", "staff-support")] });
  try {
    const read = await fetch((await h.url) + "/api/admin/support/cases/case-mine");
    assert.equal(read.status, 404);
    const reply = await fetch((await h.url) + "/api/admin/support/cases/case-mine/replies", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "Trying to reply" })
    });
    assert.equal(reply.status, 404);
    assert.equal(h.state.cases[0].messageCount, 1);
  } finally { h.server.close(); }
});

test("a support agent can reply to their assigned case and the audit trail records it", async () => {
  const h = createSupportApp({ admin: supportAgent, cases: [seedCase("case-mine", "staff-support")] });
  try {
    const response = await fetch((await h.url) + "/api/admin/support/cases/case-mine/replies", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "We are checking this now.", status: "pending" })
    });
    const data = await response.json();
    assert.equal(response.status, 201);
    assert.equal(data.status, "pending");
    assert.equal(h.state.cases[0].messageCount, 2);
    assert.equal(h.state.cases[0].status, "pending");
    assert.equal(h.state.audits.at(-1).action, "support.case.replied");
  } finally { h.server.close(); }
});

test("case detail masks buyer email and returns linked buyer orders only", async () => {
  const h = createSupportApp({
    admin: supportAgent,
    cases: [seedCase("case-mine", "staff-support")],
    buyers: [{ id: "buyer-1", name: "Ada", email: "ada@example.com", emailVerified: true }],
    orders: [
      { id: "order-1", customerId: "buyer-1", status: "new", total: 2500, fulfillment: "pickup", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "order-other", customerId: "buyer-2", status: "new", total: 9900, fulfillment: "pickup", createdAt: "2026-01-01T00:00:00.000Z" }
    ]
  });
  try {
    const response = await fetch((await h.url) + "/api/admin/support/cases/case-mine");
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.context.buyer.email, "a***@example.com");
    assert.equal(data.context.buyer.email.includes("ada@"), false);
    assert.deepEqual(data.context.orders.map(order => order.id), ["order-1"]);
  } finally { h.server.close(); }
});

test("a support agent cannot read platform overview data", async () => {
  assert.equal(permissionsForAdminRole("support_agent").includes("platform:overview:read"), false);
  const app = express();
  app.use((req, _res, next) => { req.admin = supportAgent; next(); });
  app.get("/api/admin/overview", requireAdminPermission("platform:overview:read"), (_req, res) => res.json({ metrics: {} }));
  const server = app.listen(0);
  try {
    const url = await new Promise(resolve => server.once("listening", () => resolve("http://127.0.0.1:" + server.address().port)));
    const response = await fetch(url + "/api/admin/overview");
    const data = await response.json();
    assert.equal(response.status, 403);
    assert.equal(data.code, "ADMIN_PERMISSION_DENIED");
  } finally { server.close(); }
});

test("creating a case assigns it to the creator and validates linked orders belong to the buyer", async () => {
  const h = createSupportApp({
    admin: supportAgent,
    buyers: [{ id: "buyer-1", name: "Ada", email: "ada@example.com" }],
    orders: [{ id: "order-1", customerId: "buyer-1", status: "new", total: 2500 }]
  });
  try {
    const rejected = await fetch((await h.url) + "/api/admin/support/cases", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ subject: "Wrong order", message: "Check", buyerId: "buyer-1", orderIds: ["order-not-owned"] })
    });
    assert.equal(rejected.status, 400);

    const created = await fetch((await h.url) + "/api/admin/support/cases", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ subject: "Missing item", message: "The parcel arrived incomplete", buyerId: "buyer-1", orderIds: ["order-1"] })
    });
    const data = await created.json();
    assert.equal(created.status, 201);
    assert.equal(h.state.cases[0].assignedTo, "staff-support");
    assert.equal(data.case.subject, "Missing item");
  } finally { h.server.close(); }
});

test("an administrator without support permissions is denied case access", async () => {
  const auditor = { id: "staff-auditor", email: "auditor@example.com", role: "auditor", permissions: permissionsForAdminRole("auditor") };
  const h = createSupportApp({ admin: auditor, cases: [seedCase("case-mine", "staff-auditor")] });
  try {
    const response = await fetch((await h.url) + "/api/admin/support/cases");
    const data = await response.json();
    assert.equal(response.status, 403);
    assert.equal(data.code, "ADMIN_PERMISSION_DENIED");
  } finally { h.server.close(); }
});
