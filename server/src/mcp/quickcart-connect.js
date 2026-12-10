import { createHash } from "node:crypto";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import * as z from "zod/v4";

const MAX_LIMIT = 100;
const TOKEN_TTL_DAYS = 90;
const MAX_ACTIVE_TOKENS_PER_STORE = 3;
const tokenHash = token => createHash("sha256").update(token).digest("hex");

function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function registerQuickCartMcp(app, { db, auth, getUserStore, randomUUID, randomBytes }) {
  // Seller-session protected token management. The seller JWT is never used by MCP clients.
  app.post("/api/integrations/mcp-tokens", auth, async (req, res) => {
    try {
      const database = await db();
      const store = req.body?.storeId
        ? await database.collection("stores").findOne({ id: String(req.body.storeId), userId: req.user.sub })
        : await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: "Store not found.", code: "MCP_STORE_NOT_FOUND" });

      const tokens = database.collection("mcp_access_tokens");
      const activeCount = await tokens.countDocuments({
        userId: req.user.sub, storeId: store.id, revokedAt: { $exists: false }, expiresAt: { $gt: new Date().toISOString() }
      });
      if (activeCount >= MAX_ACTIVE_TOKENS_PER_STORE) {
        return res.status(409).json({ error: "This store already has the maximum of three active QuickCart Connect tokens. Revoke one before creating another.", code: "MCP_TOKEN_LIMIT" });
      }

      const token = "qc_mcp_" + randomBytes(32).toString("base64url");
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const record = {
        id: randomUUID(), userId: req.user.sub, storeId: store.id,
        name: String(req.body?.name || "QuickCart Connect").trim().slice(0, 60) || "QuickCart Connect",
        tokenHash: tokenHash(token), scopes: ["quickcart:read"],
        createdAt: createdAt.toISOString(), expiresAt
      };
      await tokens.insertOne(record);
      return res.status(201).json({
        id: record.id, name: record.name, token, scopes: record.scopes, storeId: store.id, expiresAt,
        warning: "This token is shown once. Copy it to your MCP client's secure credential settings."
      });
    } catch (error) {
      console.error("QuickCart MCP token creation failed:", error?.message || error);
      return res.status(500).json({ error: "Unable to create a QuickCart Connect token." });
    }
  });

  app.get("/api/integrations/mcp-tokens", auth, async (req, res) => {
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: "Store not found.", code: "MCP_STORE_NOT_FOUND" });
      const tokens = await database.collection("mcp_access_tokens")
        .find({ userId: req.user.sub, storeId: store.id }, { projection: { _id: 0, tokenHash: 0 } })
        .sort({ createdAt: -1 }).limit(20).toArray();
      return res.json({ storeId: store.id, tokens });
    } catch (error) {
      console.error("QuickCart MCP token listing failed:", error?.message || error);
      return res.status(500).json({ error: "Unable to load QuickCart Connect tokens." });
    }
  });

  app.delete("/api/integrations/mcp-tokens/:id", auth, async (req, res) => {
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: "Store not found.", code: "MCP_STORE_NOT_FOUND" });
      const result = await database.collection("mcp_access_tokens").updateOne(
        { id: req.params.id, userId: req.user.sub, storeId: store.id, revokedAt: { $exists: false } },
        { $set: { revokedAt: new Date().toISOString() } }
      );
      if (!result.modifiedCount) return res.status(404).json({ error: "Active QuickCart Connect token not found.", code: "MCP_TOKEN_NOT_FOUND" });
      return res.json({ revoked: true, id: req.params.id });
    } catch (error) {
      console.error("QuickCart MCP token revocation failed:", error?.message || error);
      return res.status(500).json({ error: "Unable to revoke the QuickCart Connect token." });
    }
  });

  const authenticateMcpToken = async (req, res, next) => {
    try {
      const authorization = String(req.headers.authorization || "");
      const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
      if (!token.startsWith("qc_mcp_")) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="QuickCart Connect"');
        return res.status(401).json({ error: "A QuickCart Connect access token is required.", code: "MCP_AUTH_REQUIRED" });
      }

      const database = await db();
      const record = await database.collection("mcp_access_tokens").findOne({
        tokenHash: tokenHash(token), revokedAt: { $exists: false }, expiresAt: { $gt: new Date().toISOString() },
        scopes: "quickcart:read"
      });
      if (!record) return res.status(401).json({ error: "The QuickCart Connect token is invalid, expired or revoked.", code: "MCP_INVALID_TOKEN" });

      const [user, store] = await Promise.all([
        database.collection("users").findOne({ id: record.userId, emailVerified: true }, { projection: { _id: 0, id: 1 } }),
        database.collection("stores").findOne({ id: record.storeId, userId: record.userId }, { projection: { _id: 0, id: 1, storeName: 1 } })
      ]);
      if (!user || !store) return res.status(401).json({ error: "The linked seller account or store is no longer available.", code: "MCP_ACCOUNT_UNAVAILABLE" });

      await database.collection("mcp_access_tokens").updateOne(
        { id: record.id, revokedAt: { $exists: false } },
        { $set: { lastUsedAt: new Date().toISOString() } }
      );
      req.auth = {
        token, clientId: record.id, scopes: record.scopes,
        extra: { userId: record.userId, storeId: record.storeId, storeName: store.storeName || "QuickCart Store" }
      };
      next();
    } catch (error) {
      console.error("QuickCart MCP authentication failed:", error?.message || error);
      return res.status(503).json({ error: "QuickCart Connect is temporarily unavailable.", code: "MCP_AUTH_UNAVAILABLE" });
    }
  };

  const handler = createMcpHandler(({ authInfo }) => {
    const userId = authInfo?.extra?.userId;
    const storeId = authInfo?.extra?.storeId;
    const storeName = authInfo?.extra?.storeName || "QuickCart Store";
    const server = new McpServer(
      { name: "quickcart-connect", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );

    server.registerTool(
      "quickcart_store_profile",
      {
        title: "Get store profile",
        description: "Read the authenticated seller's selected QuickCart store profile. Does not expose private payment credentials.",
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
      },
      async () => {
        const database = await db();
        const store = await database.collection("stores").findOne(
          { id: storeId, userId },
          { projection: { _id: 0, id: 1, storeName: 1, slug: 1, tagline: 1, deliveryEnabled: 1, deliveryFee: 1, createdAt: 1 } }
        );
        if (!store) throw new Error("The selected store is no longer available.");
        return textResult({ store });
      }
    );

    server.registerTool(
      "quickcart_list_products",
      {
        title: "List store products",
        description: "Search the authenticated seller's product catalogue and read stock, price and active status. Results are restricted to the selected store.",
        inputSchema: z.object({
          search: z.string().trim().max(100).optional().describe("Optional product-name search"),
          includeInactive: z.boolean().optional().default(false).describe("Include inactive catalogue entries"),
          limit: z.number().int().min(1).max(MAX_LIMIT).optional().default(30).describe("Maximum number of products to return")
        }),
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
      },
      async ({ search, includeInactive, limit }) => {
        const database = await db();
        const filter = { storeId, ...(includeInactive ? {} : { active: { $ne: false } }) };
        if (search) filter.name = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
        const products = await database.collection("products")
          .find(filter, { projection: { _id: 0, id: 1, name: 1, description: 1, price: 1, stock: 1, active: 1, category: 1, createdAt: 1 } })
          .sort({ createdAt: -1 }).limit(limit).toArray();
        return textResult({ storeName, count: products.length, products });
      }
    );

    server.registerTool(
      "quickcart_list_orders",
      {
        title: "List store orders",
        description: "Read recent orders for the authenticated seller's selected store. Customer names, phone numbers, email addresses and delivery addresses are intentionally excluded.",
        inputSchema: z.object({
          status: z.enum(["new", "confirmed", "processing", "ready", "shipped", "picked_up", "delivered", "cancelled"]).optional(),
          limit: z.number().int().min(1).max(50).optional().default(20)
        }),
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
      },
      async ({ status, limit }) => {
        const database = await db();
        const filter = { storeId, ...(status ? { status } : {}) };
        const orders = await database.collection("orders")
          .find(filter, { projection: { _id: 0, id: 1, items: 1, subtotal: 1, deliveryFee: 1, discount: 1, total: 1, status: 1, paymentStatus: 1, fulfillment: 1, createdAt: 1, updatedAt: 1 } })
          .sort({ createdAt: -1 }).limit(limit).toArray();
        return textResult({ storeName, count: orders.length, orders });
      }
    );

    server.registerTool(
      "quickcart_sales_summary",
      {
        title: "Summarise store sales",
        description: "Summarise order volume and paid revenue for the selected store over a recent period. Revenue counts only orders marked paid.",
        inputSchema: z.object({
          periodDays: z.number().int().min(1).max(365).optional().default(30)
        }),
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
      },
      async ({ periodDays }) => {
        const database = await db();
        const since = new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000).toISOString();
        const rows = await database.collection("orders").aggregate([
          { $match: { storeId, createdAt: { $gte: since } } },
          { $group: {
            _id: null,
            orderCount: { $sum: 1 },
            paidOrderCount: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, 1, 0] } },
            paidRevenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, { $ifNull: ["$total", 0] }, 0] } },
            pendingPaymentCount: { $sum: { $cond: [{ $ne: ["$paymentStatus", "paid"] }, 1, 0] } }
          } }
        ]).toArray();
        const summary = rows[0] || { orderCount: 0, paidOrderCount: 0, paidRevenue: 0, pendingPaymentCount: 0 };
        return textResult({ storeName, currency: "NGN", periodDays, since, ...summary });
      }
    );

    return server;
  }, { responseMode: "json" });

  const nodeHandler = toNodeHandler(handler);
  app.all("/mcp", authenticateMcpToken, (req, res) => void nodeHandler(req, res, req.body));
}
