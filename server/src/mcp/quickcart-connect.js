import jwt from "jsonwebtoken";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import * as z from "zod/v4";

const MAX_LIMIT = 100;

function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function registerQuickCartMcp(app, { db, jwtSecret }) {
  const authenticateMcpSeller = async (req, res, next) => {
    try {
      const authorization = String(req.headers.authorization || "");
      const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
      if (!token || !jwtSecret) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="QuickCart Connect"');
        return res.status(401).json({ error: "A valid QuickCart seller bearer token is required.", code: "MCP_AUTH_REQUIRED" });
      }

      const payload = jwt.verify(token, jwtSecret);
      if (!payload?.sub || payload.role === "customer" || payload.role === "admin") {
        return res.status(403).json({ error: "QuickCart Connect is available to seller accounts only.", code: "MCP_SELLER_REQUIRED" });
      }

      const database = await db();
      const user = await database.collection("users").findOne(
        { id: payload.sub, emailVerified: true },
        { projection: { id: 1, name: 1, email: 1 } }
      );
      if (!user) return res.status(401).json({ error: "Seller account is unavailable. Sign in again.", code: "MCP_ACCOUNT_UNAVAILABLE" });

      const requestedStoreId = String(req.headers["x-store-id"] || "").trim();
      const storeQuery = { userId: user.id, ...(requestedStoreId ? { id: requestedStoreId } : {}) };
      const store = await database.collection("stores").findOne(storeQuery, { sort: { createdAt: 1 } });
      if (!store) return res.status(404).json({ error: "No accessible QuickCart store was found.", code: "MCP_STORE_NOT_FOUND" });

      // The MCP SDK adapter forwards req.auth to each request's tool context.
      req.auth = {
        token,
        clientId: user.id,
        scopes: ["quickcart:read"],
        extra: { userId: user.id, storeId: store.id, storeName: store.storeName || "QuickCart Store" }
      };
      next();
    } catch (error) {
      if (error?.name === "TokenExpiredError" || error?.name === "JsonWebTokenError" || error?.name === "NotBeforeError") {
        return res.status(401).json({ error: "The seller token is invalid or expired. Sign in again.", code: "MCP_INVALID_TOKEN" });
      }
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
  app.all("/mcp", authenticateMcpSeller, (req, res) => void nodeHandler(req, res, req.body));
}
