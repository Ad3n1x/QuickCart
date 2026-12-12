import { createHash } from "node:crypto";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";

const TOKEN_TTL_DAYS = 30;
const COLLECTIONS = [
  "customer_users", "users", "stores", "products", "orders",
  "discounts", "mcp_access_tokens", "buyer_mcp_access_tokens"
];
const hash = value => createHash("sha256").update(String(value)).digest("hex");
const result = value => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

const QA_WORKFLOW_URL = "https://api.github.com/repos/Ad3n1x/QuickCart/actions/workflows/qa-agents.yml";
async function githubRequest(path, options = {}) {
  const token = process.env.GITHUB_ACTIONS_TOKEN;
  if (!token) throw new Error("GITHUB_ACTIONS_TOKEN is not configured on the QuickCart API service.");
  const response = await fetch(path, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.headers || {})
    }
  });
  if (!response.ok && response.status !== 204) {
    const body = await response.text().catch(() => "");
    throw new Error("GitHub Actions request failed (" + response.status + "). " + body.slice(0, 300));
  }
  return response.status === 204 ? null : response.json();
}
async function dispatchFullQa(database, randomUUID) {
  const recent = await database.collection("developer_mcp_qa_runs").findOne({ createdAt: { $gt: new Date(Date.now() - 60000).toISOString() } });
  if (recent) throw new Error("A full QA run was requested recently. Wait one minute before starting another.");
  await githubRequest(QA_WORKFLOW_URL + "/dispatches", { method: "POST", body: JSON.stringify({ ref: "main" }), headers: { "Content-Type": "application/json" } });
  const record = { id: randomUUID(), workflow: "qa-agents.yml", ref: "main", createdAt: new Date().toISOString(), status: "dispatched" };
  await database.collection("developer_mcp_qa_runs").insertOne(record);
  return { ...record, workflowUrl: "https://github.com/Ad3n1x/QuickCart/actions/workflows/qa-agents.yml" };
}
async function readFullQaStatus() {
  const data = await githubRequest(QA_WORKFLOW_URL + "/runs?branch=main&per_page=5");
  return (data.workflow_runs || []).map(run => ({
    id: run.id, name: run.name, status: run.status, conclusion: run.conclusion,
    branch: run.head_branch, commit: run.head_sha, createdAt: run.created_at,
    updatedAt: run.updated_at, url: run.html_url
  }));
}


const FEATURES = [
  { area: "Buyer accounts", checks: ["buyer account collection", "buyer MCP token records"], mode: "read-only audit" },
  { area: "Seller accounts", checks: ["seller account collection", "seller MCP token records"], mode: "read-only audit" },
  { area: "Stores and storefronts", checks: ["store records", "store ownership references"], mode: "read-only audit" },
  { area: "Products and inventory", checks: ["product records", "store references"], mode: "read-only audit" },
  { area: "Orders and fulfilment", checks: ["order records", "store references"], mode: "read-only audit" },
  { area: "Discounts", checks: ["discount records"], mode: "collection availability" },
  { area: "Payments", checks: ["payment provider configuration presence"], mode: "configuration check only; no live payment" },
  { area: "Admin Control Centre", checks: ["primary administrator record", "admin signing configuration"], mode: "session and configuration check" },
  { area: "Seller MCP", checks: ["seller MCP token records"], mode: "token storage check" },
  { area: "Buyer MCP", checks: ["buyer MCP token records"], mode: "token storage check" },
  { area: "Media", checks: ["QuickCart media storage"], mode: "storage availability check" },
  { area: "Business OS", checks: ["business OS route registration"], mode: "repository inventory" }
];

export function registerQuickCartDeveloperMcp(app, { db, adminAuth, adminEmail, randomUUID, randomBytes }) {
  const collection = "developer_mcp_access_tokens";
  const audit = async (database, action, outcome) => {
    try {
      await database.collection("developer_mcp_audit_logs").insertOne({
        action, outcome, actor: "primary-admin", createdAt: new Date().toISOString()
      });
    } catch (error) {
      console.warn("Developer MCP audit write failed:", error?.message || error);
    }
  };

  app.post("/api/admin/developer-mcp/qa/run", adminAuth, async (req, res) => {
    try {
      if (req.admin?.id !== "primary-admin") return res.status(403).json({ error: "Primary administrator access required." });
      const database = await db();
      const run = await dispatchFullQa(database, randomUUID);
      await audit(database, "developer_mcp_full_qa_dispatched", "success");
      return res.status(202).json({ started: true, run });
    } catch (error) {
      console.error("Developer MCP QA dispatch failed:", error?.message || error);
      return res.status(503).json({ error: error.message || "Unable to start the full QA workflow." });
    }
  });

  app.get("/api/admin/developer-mcp/qa/status", adminAuth, async (req, res) => {
    try {
      if (req.admin?.id !== "primary-admin") return res.status(403).json({ error: "Primary administrator access required." });
      return res.json({ runs: await readFullQaStatus() });
    } catch (error) {
      return res.status(503).json({ error: error.message || "Unable to load full QA status." });
    }
  });

  app.post("/api/admin/developer-mcp/tokens", adminAuth, async (req, res) => {
    try {
      if (req.admin?.id !== "primary-admin" || String(req.admin?.email || "").toLowerCase() !== String(adminEmail || "").toLowerCase()) {
        return res.status(403).json({ error: "Only the primary QuickCart administrator can manage Developer MCP access." });
      }
      const database = await db();
      const tokens = database.collection(collection);
      const active = await tokens.countDocuments({ adminId: "primary-admin", revokedAt: { $exists: false }, expiresAt: { $gt: new Date().toISOString() } });
      if (active >= 3) return res.status(409).json({ error: "Three active Developer MCP credentials already exist. Revoke one first." });
      const token = "qc_dev_mcp_" + randomBytes(32).toString("base64url");
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + TOKEN_TTL_DAYS * 86400000).toISOString();
      const record = {
        id: randomUUID(), adminId: "primary-admin", adminEmail: String(adminEmail).toLowerCase(),
        name: String(req.body?.name || "QuickCart Developer Console").trim().slice(0, 60) || "QuickCart Developer Console",
        tokenHash: hash(token), createdAt: createdAt.toISOString(), expiresAt
      };
      await tokens.insertOne(record);
      await audit(database, "developer_mcp_token_created", "success");
      return res.status(201).json({ id: record.id, name: record.name, token, endpoint: "/developer-mcp", expiresAt, warning: "Copy this credential now. It will not be shown again." });
    } catch (error) {
      console.error("Developer MCP token creation failed:", error?.message || error);
      return res.status(500).json({ error: "Unable to create Developer MCP credentials." });
    }
  });

  app.post("/api/admin/developer-mcp/audit", adminAuth, async (req, res) => {
    try {
      if (req.admin?.id !== "primary-admin") return res.status(403).json({ error: "Primary administrator access required." });
      const database = await db();
      const checks = [];
      try { await database.command({ ping: 1 }); checks.push({ feature: "MongoDB connectivity", status: "passed" }); }
      catch { checks.push({ feature: "MongoDB connectivity", status: "failed" }); }
      for (const name of COLLECTIONS) {
        try { checks.push({ feature: name.replaceAll("_", " "), status: "passed", records: await database.collection(name).countDocuments({}) }); }
        catch { checks.push({ feature: name.replaceAll("_", " "), status: "failed" }); }
      }
      const stores = await database.collection("stores").find({}, { projection: { _id: 0, id: 1, userId: 1 } }).limit(5000).toArray().catch(() => []);
      const users = await database.collection("users").find({}, { projection: { _id: 0, id: 1 } }).limit(10000).toArray().catch(() => []);
      const userIds = new Set(users.map(user => user.id));
      const orphanStores = stores.filter(store => store.userId && !userIds.has(store.userId)).length;
      checks.push({ feature: "Store ownership references", status: orphanStores ? "needs_attention" : "passed", affectedRecords: orphanStores });
      const passed = checks.filter(item => item.status === "passed").length;
      const failed = checks.filter(item => item.status === "failed").length;
      const needsAttention = checks.filter(item => item.status === "needs_attention").length;
      await audit(database, "developer_mcp_admin_audit", failed ? "failed" : needsAttention ? "needs_attention" : "passed");
      return res.json({ completedAt: new Date().toISOString(), summary: { passed, failed, needsAttention }, checks, limitations: ["This production-safe audit checks service connectivity, collection access and basic data references. It does not run browser workflows, send messages, create orders or initiate payments."] });
    } catch (error) {
      console.error("Developer MCP admin audit failed:", error?.message || error);
      return res.status(500).json({ error: "Unable to run the read-only platform audit." });
    }
  });

  app.get("/api/admin/developer-mcp/tokens", adminAuth, async (req, res) => {
    try {
      if (req.admin?.id !== "primary-admin") return res.status(403).json({ error: "Primary administrator access required." });
      const database = await db();
      const tokens = await database.collection(collection)
        .find({ adminId: "primary-admin" }, { projection: { _id: 0, tokenHash: 0 } })
        .sort({ createdAt: -1 }).limit(10).toArray();
      return res.json({ tokens });
    } catch (error) {
      console.error("Developer MCP token listing failed:", error?.message || error);
      return res.status(500).json({ error: "Unable to load Developer MCP credentials." });
    }
  });

  app.delete("/api/admin/developer-mcp/tokens/:id", adminAuth, async (req, res) => {
    try {
      if (req.admin?.id !== "primary-admin") return res.status(403).json({ error: "Primary administrator access required." });
      const database = await db();
      const changed = await database.collection(collection).updateOne(
        { id: req.params.id, adminId: "primary-admin", revokedAt: { $exists: false } },
        { $set: { revokedAt: new Date().toISOString() } }
      );
      if (!changed.modifiedCount) return res.status(404).json({ error: "Active Developer MCP credential not found." });
      await audit(database, "developer_mcp_token_revoked", "success");
      return res.json({ revoked: true, id: req.params.id });
    } catch (error) {
      console.error("Developer MCP token revocation failed:", error?.message || error);
      return res.status(500).json({ error: "Unable to revoke Developer MCP credentials." });
    }
  });

  const authenticate = async (req, res, next) => {
    try {
      const header = String(req.headers.authorization || "");
      const bearer = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
      if (!bearer.startsWith("qc_dev_mcp_")) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="QuickCart Developer MCP"');
        return res.status(401).json({ error: "A private QuickCart Developer MCP credential is required." });
      }
      const database = await db();
      const record = await database.collection(collection).findOne({
        tokenHash: hash(bearer), adminId: "primary-admin",
        adminEmail: String(adminEmail || "").toLowerCase(),
        revokedAt: { $exists: false }, expiresAt: { $gt: new Date().toISOString() }
      });
      if (!record) return res.status(401).json({ error: "Developer MCP credential is invalid, expired or revoked." });
      const credential = await database.collection("admin_credentials").findOne({ id: "primary-admin", email: String(adminEmail || "").toLowerCase() }, { projection: { _id: 0, id: 1, passwordChangedAt: 1 } });
      if (!credential) return res.status(401).json({ error: "The primary administrator account is unavailable." });
      if (credential.passwordChangedAt && new Date(record.createdAt) <= new Date(credential.passwordChangedAt)) return res.status(401).json({ error: "This Developer MCP credential predates the latest administrator password change. Generate a new credential." });
      await database.collection(collection).updateOne({ id: record.id }, { $set: { lastUsedAt: new Date().toISOString() } });
      req.auth = { token: bearer, clientId: record.id, scopes: ["quickcart:dev:admin"], extra: { adminId: "primary-admin", adminEmail: record.adminEmail } };
      next();
    } catch (error) {
      console.error("Developer MCP authentication failed:", error?.message || error);
      return res.status(503).json({ error: "Developer MCP authentication is temporarily unavailable." });
    }
  };

  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "quickcart-private-developer", version: "1.0.0" }, { capabilities: { tools: {} } });

    server.registerTool("quickcart_dev_feature_inventory", {
      title: "List QuickCart feature coverage",
      description: "List the QuickCart product areas covered by the private developer audit and explain the type of check available for each area.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => result({ features: FEATURES, note: "This inventory describes current read-only audit coverage. It does not claim to execute every interactive browser workflow." }));

    server.registerTool("quickcart_dev_health_check", {
      title: "Check QuickCart platform health",
      description: "Check MongoDB connectivity and whether key service configuration is present. Secret values are never returned.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => {
      const database = await db();
      let databaseStatus = "unavailable";
      try { await database.command({ ping: 1 }); databaseStatus = "connected"; } catch {}
      const config = {
        authentication: Boolean(process.env.JWT_SECRET),
        adminAuthentication: Boolean(process.env.ADMIN_JWT_SECRET),
        emailProvider: Boolean(process.env.BREVO_API_KEY && process.env.BREVO_FROM_EMAIL),
        paymentProvider: Boolean(process.env.ALATPAY_SECRET_KEY && process.env.ALATPAY_BUSINESS_ID),
        frontendUrl: Boolean(process.env.FRONTEND_URL),
        githubActions: Boolean(process.env.GITHUB_ACTIONS_TOKEN)
      };
      const checks = [
        { name: "MongoDB", status: databaseStatus },
        ...Object.entries(config).map(([name, ready]) => ({ name, status: ready ? "configured" : "not configured" }))
      ];
      const healthy = databaseStatus === "connected" && config.authentication && config.adminAuthentication;
      await audit(database, "developer_mcp_health_check", healthy ? "passed" : "needs_attention");
      return result({ status: healthy ? "healthy" : "needs_attention", checkedAt: new Date().toISOString(), checks });
    });


    server.registerTool("quickcart_dev_run_full_qa", {
      title: "Run the full QuickCart CI QA pipeline",
      description: "Dispatch the repository's GitHub Actions QA workflow on main. It runs static checks, backend unit tests, production build, desktop/mobile Playwright journeys, dependency audit and performance smoke tests. Requires GITHUB_ACTIONS_TOKEN on the API service with Actions write/read permission. Does not test against production customer data.",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    }, async () => {
      const database = await db();
      try {
        const run = await dispatchFullQa(database, randomUUID);
        await audit(database, "developer_mcp_full_qa_dispatched", "success");
        return result({ started: true, run, note: "The workflow is asynchronous. Use quickcart_dev_get_full_qa_status to inspect its progress." });
      } catch (error) {
        await audit(database, "developer_mcp_full_qa_dispatch", "failed");
        throw error;
      }
    });

    server.registerTool("quickcart_dev_get_full_qa_status", {
      title: "Get full QuickCart QA status",
      description: "Read the five most recent GitHub Actions QA runs for the main branch, including status, conclusion, commit and run URL.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true }
    }, async () => {
      const runs = await readFullQaStatus();
      return result({ configured: true, runs });
    });

    server.registerTool("quickcart_dev_run_readonly_audit", {
      title: "Run QuickCart read-only feature audit",
      description: "Inspect core collections, record totals and basic missing-reference checks. Does not change data, place orders, send messages or initiate payments.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => {
      const database = await db();
      const checks = [];
      let ping = false;
      try { await database.command({ ping: 1 }); ping = true; } catch {}
      checks.push({ feature: "Database connectivity", status: ping ? "passed" : "failed" });
      for (const name of COLLECTIONS) {
        try {
          const count = await database.collection(name).countDocuments({});
          checks.push({ feature: name.replaceAll("_", " "), status: "passed", records: count });
        } catch {
          checks.push({ feature: name.replaceAll("_", " "), status: "failed", detail: "Collection could not be queried." });
        }
      }
      const stores = await database.collection("stores").find({}, { projection: { _id: 0, id: 1, userId: 1 } }).limit(5000).toArray().catch(() => []);
      const users = await database.collection("users").find({}, { projection: { _id: 0, id: 1 } }).limit(10000).toArray().catch(() => []);
      const userIds = new Set(users.map(user => user.id));
      const orphanStores = stores.filter(store => store.userId && !userIds.has(store.userId)).length;
      checks.push({ feature: "Store ownership references", status: orphanStores ? "needs_attention" : "passed", affectedRecords: orphanStores });
      const productsWithoutStore = await database.collection("products").countDocuments({ $or: [{ storeId: { $exists: false } }, { storeId: "" }] }).catch(() => -1);
      checks.push({ feature: "Product store references", status: productsWithoutStore < 0 ? "failed" : productsWithoutStore ? "needs_attention" : "passed", affectedRecords: Math.max(0, productsWithoutStore) });
      const ordersWithoutStore = await database.collection("orders").countDocuments({ $or: [{ storeId: { $exists: false } }, { storeId: "" }] }).catch(() => -1);
      checks.push({ feature: "Order store references", status: ordersWithoutStore < 0 ? "failed" : ordersWithoutStore ? "needs_attention" : "passed", affectedRecords: Math.max(0, ordersWithoutStore) });
      const failed = checks.filter(item => item.status === "failed").length;
      const attention = checks.filter(item => item.status === "needs_attention").length;
      const passed = checks.filter(item => item.status === "passed").length;
      await audit(database, "developer_mcp_readonly_audit", failed ? "failed" : attention ? "needs_attention" : "passed");
      return result({ completedAt: new Date().toISOString(), summary: { passed, failed, needsAttention: attention }, checks, limitations: ["This is a production-safe data and configuration audit, not a full browser-based end-to-end test.", "Payment, email delivery, WhatsApp messaging and order-writing workflows are not triggered."] });
    });

    server.registerTool("quickcart_dev_recent_audit_activity", {
      title: "View recent developer audit activity",
      description: "Read recent Developer MCP audit events. No customer content or credentials are included.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => {
      const database = await db();
      const entries = await database.collection("developer_mcp_audit_logs").find({}, { projection: { _id: 0, action: 1, outcome: 1, actor: 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(30).toArray();
      return result({ entries });
    });

    return server;
  }, { responseMode: "json" });
  const nodeHandler = toNodeHandler(handler);
  app.all("/developer-mcp", authenticate, (req, res) => void nodeHandler(req, res, req.body));
}
