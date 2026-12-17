import { hash } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";

const TOKEN_TTL_DAYS = 30;
const COLLECTIONS = [
  "customer_users", "users", "stores", "products", "orders",
  "discounts", "mcp_access_tokens", "buyer_mcp_access_tokens"
];
const digest = value => hash("sha256", String(value), "hex");
const routeGuard = rateLimit({windowMs:60000,limit:1200,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});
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
  { area: "Business OS", checks: ["business OS route registration"], mode: "repository inventory" },
  { area: "Runtime diagnostics", checks: ["uptime", "Node version", "database ping latency", "configuration readiness"], mode: "read-only diagnostics" },
  { area: "Security posture", checks: ["secret configuration presence", "admin credential presence", "token expiry and storage policy"], mode: "non-invasive security review" },
  { area: "Database structure", checks: ["collection counts", "index metadata"], mode: "read-only database diagnostics" },
  { area: "Platform metrics", checks: ["aggregate buyer, seller, store, product, order and discount counts"], mode: "privacy-safe aggregate metrics" },
  { area: "Data quality", checks: ["missing and dangling ownership references"], mode: "capped identifier-only audit" },
  { area: "Tenant isolation", checks: ["store-to-seller", "product-to-store", "order-to-store references"], mode: "ownership-reference audit; not an authorization penetration test" }
];

export function registerQuickCartDeveloperMcp(app, { db, adminAuth, adminRateLimit = (req, res, next) => next(), adminEmail, randomUUID, randomBytes }) {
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

  app.post("/api/admin/developer-mcp/qa/run", adminRateLimit, routeGuard, adminAuth, async (req, res) => {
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

  app.get("/api/admin/developer-mcp/qa/status", adminRateLimit, routeGuard, adminAuth, async (req, res) => {
    try {
      if (req.admin?.id !== "primary-admin") return res.status(403).json({ error: "Primary administrator access required." });
      return res.json({ runs: await readFullQaStatus() });
    } catch (error) {
      return res.status(503).json({ error: error.message || "Unable to load full QA status." });
    }
  });

  app.post("/api/admin/developer-mcp/tokens", adminRateLimit, routeGuard, adminAuth, async (req, res) => {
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
        tokenHash: digest(token), createdAt: createdAt.toISOString(), expiresAt
      };
      await tokens.insertOne(record);
      await audit(database, "developer_mcp_token_created", "success");
      return res.status(201).json({ id: record.id, name: record.name, token, endpoint: "/developer-mcp", expiresAt, warning: "Copy this credential now. It will not be shown again." });
    } catch (error) {
      console.error("Developer MCP token creation failed:", error?.message || error);
      return res.status(500).json({ error: "Unable to create Developer MCP credentials." });
    }
  });

  app.post("/api/admin/developer-mcp/audit", adminRateLimit, routeGuard, adminAuth, async (req, res) => {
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

  app.get("/api/admin/developer-mcp/tokens", adminRateLimit, routeGuard, adminAuth, async (req, res) => {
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

  app.delete("/api/admin/developer-mcp/tokens/:id", adminRateLimit, routeGuard, adminAuth, async (req, res) => {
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
        tokenHash: digest(bearer), adminId: "primary-admin",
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


    server.registerTool("quickcart_dev_runtime_diagnostics", {
      title: "Inspect QuickCart runtime diagnostics",
      description: "Read runtime uptime, Node version, database ping latency and configuration readiness flags. Never returns secret values, user records or request payloads.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => {
      const database = await db();
      const started = Date.now();
      let databaseStatus = "unavailable";
      let databaseLatencyMs = null;
      try { await database.command({ ping: 1 }); databaseLatencyMs = Date.now() - started; databaseStatus = "connected"; } catch {}
      const env = {
        nodeEnvironment: process.env.NODE_ENV || "unspecified",
        nodeVersion: process.version,
        uptimeSeconds: Math.floor(process.uptime()),
        database: databaseStatus,
        databaseLatencyMs,
        configuration: {
          jwt: Boolean(process.env.JWT_SECRET),
          adminJwt: Boolean(process.env.ADMIN_JWT_SECRET),
          mongodb: Boolean(process.env.MONGODB_URI),
          email: Boolean(process.env.BREVO_API_KEY && process.env.BREVO_FROM_EMAIL),
          payment: Boolean(process.env.ALATPAY_SECRET_KEY && process.env.ALATPAY_BUSINESS_ID),
          githubActions: Boolean(process.env.GITHUB_ACTIONS_TOKEN),
          frontendUrl: Boolean(process.env.FRONTEND_URL)
        },
        checkedAt: new Date().toISOString()
      };
      await audit(database, "developer_mcp_runtime_diagnostics", databaseStatus === "connected" ? "passed" : "failed");
      return result(env);
    });

    server.registerTool("quickcart_dev_security_posture", {
      title: "Review QuickCart security posture",
      description: "Run non-invasive security configuration checks. Reports only readiness booleans and policy observations; does not reveal secrets, inspect customer content or change settings.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => {
      const database = await db();
      const activeTokens = await database.collection(collection).countDocuments({
        adminId: "primary-admin", revokedAt: { $exists: false }, expiresAt: { $gt: new Date().toISOString() }
      }).catch(() => null);
      const credential = await database.collection("admin_credentials").findOne(
        { id: "primary-admin" }, { projection: { _id: 0, id: 1, passwordChangedAt: 1 } }
      ).catch(() => null);
      const checks = [
        { check: "Admin JWT secret configured", status: process.env.ADMIN_JWT_SECRET ? "configured" : "missing" },
        { check: "Customer JWT secret configured", status: process.env.JWT_SECRET ? "configured" : "missing" },
        { check: "MongoDB connection string configured", status: process.env.MONGODB_URI ? "configured" : "missing" },
        { check: "Primary admin credential record", status: credential ? "present" : "missing" },
        { check: "Developer MCP token count", status: activeTokens === null ? "unavailable" : activeTokens <= 3 ? "within_limit" : "over_limit", activeTokens },
        { check: "Developer MCP token expiry policy", status: "30-day expiry enforced" },
        { check: "Developer MCP token storage", status: "SHA-256 hash only" },
        { check: "Production transport", status: process.env.NODE_ENV === "production" ? "HTTPS enforced by API middleware" : "non-production environment" },
        { check: "Secret values exposed by diagnostics", status: "never returned" },
        { check: "Production write operations", status: "not available through Developer MCP" }
      ];
      await audit(database, "developer_mcp_security_posture", "completed");
      return result({ checkedAt: new Date().toISOString(), checks, note: "This is a configuration and policy review, not a penetration test or external vulnerability scan." });
    });

    server.registerTool("quickcart_dev_database_diagnostics", {
      title: "Inspect QuickCart database structure",
      description: "Read collection availability, approximate record counts and index metadata for core collections. Index key definitions are returned; no document contents or personal data are returned.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => {
      const database = await db();
      const collections = [];
      for (const name of COLLECTIONS) {
        try {
          const target = database.collection(name);
          const [count, indexes] = await Promise.all([
            target.countDocuments({}),
            target.listIndexes().toArray()
          ]);
          collections.push({
            collection: name,
            status: "available",
            records: count,
            indexes: indexes.map(index => ({
              name: index.name,
              keys: index.key,
              unique: Boolean(index.unique),
              sparse: Boolean(index.sparse),
              expireAfterSeconds: index.expireAfterSeconds ?? null
            }))
          });
        } catch {
          collections.push({ collection: name, status: "unavailable_or_not_accessible" });
        }
      }
      await audit(database, "developer_mcp_database_diagnostics", "completed");
      return result({ checkedAt: new Date().toISOString(), collections, note: "Index metadata and record counts only; no database documents are returned." });
    });

    server.registerTool("quickcart_dev_platform_metrics", {
      title: "Get privacy-safe QuickCart platform metrics",
      description: "Return aggregate counts for buyers, sellers, stores, products and orders. Does not return identities, contact details, order contents or payment information.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => {
      const database = await db();
      const targets = [
        ["buyers", "customer_users"], ["sellerAccounts", "users"], ["stores", "stores"],
        ["products", "products"], ["orders", "orders"], ["discounts", "discounts"]
      ];
      const metrics = {};
      for (const [label, name] of targets) {
        try { metrics[label] = await database.collection(name).countDocuments({}); }
        catch { metrics[label] = null; }
      }
      await audit(database, "developer_mcp_platform_metrics", "completed");
      return result({ generatedAt: new Date().toISOString(), metrics, privacy: "Aggregate counts only. No personal or transactional details are included." });
    });

    server.registerTool("quickcart_dev_data_quality_audit", {
      title: "Check QuickCart data integrity",
      description: "Check for missing and dangling store references in stores, products and orders using IDs only. Read-only and capped to avoid unbounded scans.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => {
      const database = await db();
      const stores = await database.collection("stores").find({}, { projection: { _id: 0, id: 1, userId: 1 } }).limit(10000).toArray();
      const users = await database.collection("users").find({}, { projection: { _id: 0, id: 1 } }).limit(20000).toArray();
      const storeIds = new Set(stores.map(item => item.id).filter(Boolean));
      const userIds = new Set(users.map(item => item.id).filter(Boolean));
      const products = await database.collection("products").find({}, { projection: { _id: 0, storeId: 1 } }).limit(20000).toArray();
      const orders = await database.collection("orders").find({}, { projection: { _id: 0, storeId: 1 } }).limit(20000).toArray();
      const countIssues = (items, key, valid) => ({
        scanned: items.length,
        missingReference: items.filter(item => !item[key]).length,
        danglingReference: items.filter(item => item[key] && !valid.has(item[key])).length
      });
      const checks = [
        { area: "Store to seller ownership", ...countIssues(stores, "userId", userIds) },
        { area: "Product to store reference", ...countIssues(products, "storeId", storeIds) },
        { area: "Order to store reference", ...countIssues(orders, "storeId", storeIds) }
      ];
      const needsAttention = checks.some(item => item.missingReference || item.danglingReference);
      await audit(database, "developer_mcp_data_quality_audit", needsAttention ? "needs_attention" : "passed");
      return result({
        completedAt: new Date().toISOString(),
        checks,
        capped: { stores: 10000, sellers: 20000, products: 20000, orders: 20000 },
        status: needsAttention ? "needs_attention" : "passed",
        note: "This audit checks identifier references only. It does not expose personal data or modify records. Results apply to the scanned sample when a cap is reached."
      });
    });

    server.registerTool("quickcart_dev_tenant_isolation_audit", {
      title: "Audit QuickCart tenant isolation references",
      description: "Verify that product and order store identifiers resolve to known stores and that store ownership identifiers resolve to known seller IDs. Returns counts only, not identities or records.",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    }, async () => {
      const database = await db();
      const [stores, users, products, orders] = await Promise.all([
        database.collection("stores").find({}, { projection: { _id: 0, id: 1, userId: 1 } }).limit(10000).toArray(),
        database.collection("users").find({}, { projection: { _id: 0, id: 1 } }).limit(20000).toArray(),
        database.collection("products").find({}, { projection: { _id: 0, storeId: 1 } }).limit(20000).toArray(),
        database.collection("orders").find({}, { projection: { _id: 0, storeId: 1 } }).limit(20000).toArray()
      ]);
      const storeIds = new Set(stores.map(item => item.id).filter(Boolean));
      const sellerIds = new Set(users.map(item => item.id).filter(Boolean));
      const resultFor = (items, key, known) => ({
        scanned: items.length,
        unresolvedReferences: items.filter(item => !item[key] || !known.has(item[key])).length
      });
      const checks = [
        { relation: "Store → seller", ...resultFor(stores, "userId", sellerIds) },
        { relation: "Product → store", ...resultFor(products, "storeId", storeIds) },
        { relation: "Order → store", ...resultFor(orders, "storeId", storeIds) }
      ];
      const failed = checks.some(item => item.unresolvedReferences > 0);
      await audit(database, "developer_mcp_tenant_isolation_audit", failed ? "needs_attention" : "passed");
      return result({
        completedAt: new Date().toISOString(),
        status: failed ? "needs_attention" : "passed",
        checks,
        limitations: ["This validates stored ownership references, not every API authorization path.", "A separate isolated test environment is required for active cross-tenant attack simulations."]
      });
    });

    return server;
  }, { responseMode: "json" });
  const nodeHandler = toNodeHandler(handler);
  app.all("/developer-mcp", routeGuard, authenticate, (req, res) => void nodeHandler(req, res, req.body));
}
