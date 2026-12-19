import { hash } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import * as z from "zod/v4";
import { GridFSBucket, ObjectId } from "mongodb";
import { commitOrderInventory, ensureLegacyOrderInventoryReservations, releaseOrderInventory } from "../services/inventory.js";
import { hasActiveCustomerPaymentInitialization, isCustomerCancellationPaymentLocked } from "../utils/order-cancellation-policy.js";

const MAX_LIMIT = 100;
const TOKEN_TTL_DAYS = 90;
const MAX_ACTIVE_TOKENS_PER_STORE = 3;
export const SELLER_MCP_SCOPES = [
  "quickcart:store:read", "quickcart:store:write",
  "quickcart:products:read", "quickcart:products:write",
  "quickcart:orders:read", "quickcart:orders:details:read", "quickcart:orders:write",
  "quickcart:analytics:read", "quickcart:customers:read",
  "quickcart:finance:read", "quickcart:finance:write",
  "quickcart:discounts:read", "quickcart:discounts:write",
  "quickcart:suppliers:read", "quickcart:suppliers:write",
  "quickcart:inventory:read", "quickcart:inventory:write",
  "quickcart:purchase-orders:read", "quickcart:purchase-orders:write",
  "quickcart:deliveries:read", "quickcart:deliveries:write",
  "quickcart:referrals:read", "quickcart:referrals:write",
  "quickcart:invoices:read", "quickcart:invoices:write",
  "quickcart:checkout:read", "quickcart:checkout:write"
];
export const TOOL_SCOPES = {
  quickcart_store_profile: "quickcart:store:read",
  quickcart_list_products: "quickcart:products:read",
  quickcart_list_orders: "quickcart:orders:read",
  quickcart_sales_summary: "quickcart:analytics:read",
  quickcart_update_store: "quickcart:store:write",
  quickcart_upload_image: "quickcart:store:write",
  quickcart_delete_image: "quickcart:store:write",
  quickcart_create_product: "quickcart:products:write",
  quickcart_update_product: "quickcart:products:write",
  quickcart_delete_product: "quickcart:products:write",
  quickcart_update_order_status: "quickcart:orders:write",
  quickcart_create_discount: "quickcart:discounts:write",
  quickcart_list_customers: "quickcart:customers:read",
  quickcart_list_business_finance: "quickcart:finance:read",
  quickcart_record_expense: "quickcart:finance:write",
  quickcart_update_invoice_status: "quickcart:invoices:write",
  quickcart_list_discounts: "quickcart:discounts:read",
  quickcart_delete_discount: "quickcart:discounts:write",
  quickcart_list_suppliers: "quickcart:suppliers:read",
  quickcart_create_supplier: "quickcart:suppliers:write",
  quickcart_adjust_stock: "quickcart:inventory:write",
  quickcart_list_stock_movements: "quickcart:inventory:read",
  quickcart_list_purchase_orders: "quickcart:purchase-orders:read",
  quickcart_list_deliveries: "quickcart:deliveries:read",
  quickcart_list_referrals: "quickcart:referrals:read",
  quickcart_create_referral: "quickcart:referrals:write",
  quickcart_get_order_details: "quickcart:orders:details:read",
  quickcart_list_expenses: "quickcart:finance:read",
  quickcart_list_invoices: "quickcart:invoices:read",
  quickcart_create_invoice: "quickcart:invoices:write",
  quickcart_list_recommendations: "quickcart:analytics:read",
  quickcart_create_purchase_order: "quickcart:purchase-orders:write",
  quickcart_receive_purchase_order: "quickcart:purchase-orders:write",
  quickcart_assign_delivery: "quickcart:deliveries:write",
  quickcart_update_delivery: "quickcart:deliveries:write",
  quickcart_list_abandoned_checkouts: "quickcart:checkout:read",
  quickcart_prepare_checkout_followup: "quickcart:checkout:write"
};

export function sellerMcpScopeAllowed(scopes, toolName) {
  const requiredScope = TOOL_SCOPES[toolName];
  if (!requiredScope) return false;
  const granted = new Set(Array.isArray(scopes) ? scopes : []);
  return granted.has(requiredScope);
}
const tokenHash = token => hash("sha256", String(token), "hex");
const routeGuard = rateLimit({windowMs:60000,limit:1200,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});

function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function registerQuickCartMcp(app, { db, auth, getUserStore, randomUUID, randomBytes }) {
  // Seller-session protected token management. The seller JWT is never used by MCP clients.
  app.post("/api/integrations/mcp-tokens", routeGuard, auth, async (req, res) => {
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

      const requestedScopes = Array.isArray(req.body?.scopes)
        ? [...new Set(req.body.scopes)]
        : ["quickcart:store:read", "quickcart:products:read", "quickcart:orders:read"];
      if (!requestedScopes.length || requestedScopes.some(scope => !SELLER_MCP_SCOPES.includes(scope))) {
        return res.status(400).json({ error: "Choose at least one valid QuickCart Connect permission.", code: "MCP_INVALID_SCOPES" });
      }
      const token = "qc_mcp_" + randomBytes(32).toString("base64url");
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const record = {
        id: randomUUID(), userId: req.user.sub, storeId: store.id,
        name: String(req.body?.name || "QuickCart Connect").trim().slice(0, 60) || "QuickCart Connect",
        tokenHash: tokenHash(token), scopes: requestedScopes, authVersion: Number(req.user.authVersion || 0),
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

  app.get("/api/integrations/mcp-tokens", routeGuard, auth, async (req, res) => {
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: "Store not found.", code: "MCP_STORE_NOT_FOUND" });
      const tokens = await database.collection("mcp_access_tokens")
        .find({ userId: req.user.sub }, { projection: { _id: 0, tokenHash: 0 } })
        .sort({ createdAt: -1 }).limit(20).toArray();
      return res.json({ storeId: store.id, tokens });
    } catch (error) {
      console.error("QuickCart MCP token listing failed:", error?.message || error);
      return res.status(500).json({ error: "Unable to load QuickCart Connect tokens." });
    }
  });

  app.delete("/api/integrations/mcp-tokens/:id", routeGuard, auth, async (req, res) => {
    try {
      const database = await db();
      const store = await getUserStore(database, req);
      if (!store) return res.status(404).json({ error: "Store not found.", code: "MCP_STORE_NOT_FOUND" });
      const result = await database.collection("mcp_access_tokens").updateOne(
        { id: req.params.id, userId: req.user.sub, revokedAt: { $exists: false } },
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
      const rawAuthorization = req.headers?.authorization;
      const authorization = typeof rawAuthorization === "string" && rawAuthorization.length <= 4096
        ? rawAuthorization
        : "";
      const hasBearerPrefix = authorization.length >= 7 && authorization.slice(0, 7).toLowerCase() === "bearer ";
      const bearer = hasBearerPrefix ? authorization.slice(7).trim() : "";
      const rawApiKey = req.headers?.["x-api-key"];
      const rawToken = bearer || rawApiKey;
      const token = typeof rawToken === "string" && rawToken.length <= 4096 ? rawToken.trim() : "";
      if (!token.startsWith("qc_mcp_")) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="QuickCart Connect"');
        return res.status(401).json({ error: "A QuickCart Connect access token is required.", code: "MCP_AUTH_REQUIRED" });
      }

      const database = await db();
      const record = await database.collection("mcp_access_tokens").findOne({
        tokenHash: tokenHash(token), revokedAt: { $exists: false }, expiresAt: { $gt: new Date().toISOString() },
        scopes: { $in: SELLER_MCP_SCOPES }
      });
      if (!record) return res.status(401).json({ error: "The QuickCart Connect token is invalid, expired or revoked.", code: "MCP_INVALID_TOKEN" });

      const [user, store] = await Promise.all([
        database.collection("users").findOne({ id: record.userId }, { projection: { _id: 0, id: 1, emailVerified: 1, authVersion: 1, isActive: 1, disabled: 1, suspendedAt: 1, deletedAt: 1, status: 1 } }),
        database.collection("stores").findOne({ id: record.storeId, userId: record.userId }, { projection: { _id: 0, id: 1, storeName: 1 } })
      ]);
      const unavailable = !user || user.emailVerified !== true || user.isActive === false || user.disabled === true ||
        Boolean(user.suspendedAt) || Boolean(user.deletedAt) || Boolean(user.status && user.status !== "active");
      if (unavailable || Number(record.authVersion || 0) !== Number(user.authVersion || 0) || !store) {
        return res.status(401).json({ error: "The linked seller account or store is no longer available. Reconnect QuickCart Connect.", code: "MCP_ACCOUNT_UNAVAILABLE" });
      }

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
    const grantedScopes = new Set(authInfo?.scopes || []);
    const registerTool = (name, config, handler) => {
      if (!TOOL_SCOPES[name]) throw new Error("MCP tool is missing an explicit permission mapping: " + name);
      if (sellerMcpScopeAllowed([...grantedScopes], name)) server.registerTool(name, config, handler);
    };

    registerTool(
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

    registerTool(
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

    registerTool(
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

    registerTool(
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


    const canWrite = grantedScopes.has("quickcart:write") ||
      SELLER_MCP_SCOPES.some(scope => scope.endsWith(":write") && grantedScopes.has(scope));
    const requireWrite = () => {
      if (!canWrite) throw new Error("This connection is read-only. Create a new QuickCart Connect token with write access.");
    };

    registerTool(
      "quickcart_update_store",
      {
        title: "Update store settings",
        description: "Update allowed settings on the authenticated seller's store. Never changes ownership, account credentials or payment-provider secrets.",
        inputSchema: z.object({
          storeName: z.string().trim().min(1).max(100).optional(),
          tagline: z.string().max(240).optional(),
          vendorPhone: z.string().max(40).optional(),
          deliveryFee: z.number().min(0).optional(),
          deliveryEnabled: z.boolean().optional(),
          primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
          confirm: z.boolean().describe("Must be true to apply this store change")
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      },
      async ({ confirm, ...patch }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required. Set confirm=true to apply store changes.");
        const allowed = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
        if (!Object.keys(allowed).length) throw new Error("Provide at least one store setting to update.");
        const database = await db();
        const result = await database.collection("stores").findOneAndUpdate(
          { id: storeId, userId },
          { $set: allowed },
          { returnDocument: "after", projection: { _id: 0, id: 1, storeName: 1, slug: 1, tagline: 1, vendorPhone: 1, deliveryFee: 1, deliveryEnabled: 1, primaryColor: 1 } }
        );
        const store = result?.value || result;
        if (!store) throw new Error("Store not found.");
        return textResult({ updated: true, store });
      }
    );

    registerTool(
      "quickcart_upload_image",
      {
        title: "Upload an image",
        description: "Upload a PNG, JPEG, WebP or GIF image to QuickCart storage. Supply the image bytes as base64. Images can be attached to one of the authenticated seller's products, used as the store logo or banner, or uploaded without attaching. Maximum decoded size is 4 MiB.",
        inputSchema: z.object({
          fileName: z.string().trim().min(1).max(180),
          mimeType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
          imageBase64: z.string().min(1).max(6_000_000),
          attachTo: z.enum(["product", "store_logo", "store_banner", "none"]).optional().default("none"),
          productId: z.string().min(1).optional(),
          confirm: z.boolean().describe("Must be true to upload and store this image")
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      },
      async ({ fileName, mimeType, imageBase64, attachTo, productId, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required. Set confirm=true to upload this image.");
        if (attachTo === "product" && !productId) throw new Error("productId is required when attachTo is product.");
        if (attachTo !== "product" && productId) throw new Error("productId can only be supplied when attachTo is product.");
        const normalized = imageBase64.replace(/^data:image\/(?:jpeg|png|webp|gif);base64,/i, "").replace(/\s/g, "");
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1) throw new Error("imageBase64 must contain valid base64 image data.");
        const bytes = Buffer.from(normalized, "base64");
        if (!bytes.length || bytes.length > 4 * 1024 * 1024) throw new Error("Image must be between 1 byte and 4 MiB.");
        const signatures = {
          "image/jpeg": bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
          "image/png": bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
          "image/webp": bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP",
          "image/gif": bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))
        };
        if (!signatures[mimeType]) throw new Error("The file contents do not match the declared image type.");
        const database = await db();
        if (attachTo === "product") {
          const product = await database.collection("products").findOne({ id: productId, storeId });
          if (!product) throw new Error("Product not found in the authenticated seller's store.");
          if ((product.imageUrls || []).length >= 5) throw new Error("A product can have at most five images.");
        }
        const bucket = new GridFSBucket(database, { bucketName: "quickcart_media" });
        const imageId = new ObjectId();
        const extension = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" })[mimeType];
        const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-140) || ("image." + extension);
        const upload = bucket.openUploadStreamWithId(imageId, safeName, {
          contentType: mimeType,
          metadata: { storeId, userId, mimeType, originalName: safeName, uploadedAt: new Date().toISOString() }
        });
        await new Promise((resolve, reject) => {
          upload.once("error", reject);
          upload.once("finish", resolve);
          upload.end(bytes);
        });
        const baseUrl = (process.env.PUBLIC_API_URL || "https://quickcart-api-f7x7.onrender.com").replace(/\/+$/, "");
        const imageUrl = baseUrl + "/api/media/" + imageId.toString();
        try {
          if (attachTo === "product") {
            await database.collection("products").updateOne({ id: productId, storeId }, { $push: { imageUrls: imageUrl }, $set: { imageUrl: imageUrl, visualType: "photos" } });
          } else if (attachTo === "store_logo") {
            await database.collection("stores").updateOne({ id: storeId, userId }, { $set: { logo: imageUrl } });
          } else if (attachTo === "store_banner") {
            await database.collection("stores").updateOne({ id: storeId, userId }, { $set: { bannerImage: imageUrl } });
          }
        } catch (error) {
          await bucket.delete(imageId).catch(() => {});
          throw error;
        }
        return textResult({ uploaded: true, imageId: imageId.toString(), imageUrl, mimeType, sizeBytes: bytes.length, attachedTo: attachTo, productId: attachTo === "product" ? productId : undefined });
      }
    );

    registerTool(
      "quickcart_delete_image",
      {
        title: "Delete an uploaded image",
        description: "Delete an image uploaded by this authenticated seller and remove its URL from this seller's product and store image fields. Requires explicit confirmation.",
        inputSchema: z.object({ imageId: z.string().regex(/^[a-f0-9]{24}$/i), confirm: z.boolean() }),
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
      },
      async ({ imageId, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required before deleting an image.");
        const database = await db();
        const bucket = new GridFSBucket(database, { bucketName: "quickcart_media" });
        const id = new ObjectId(imageId);
        const file = await database.collection("quickcart_media.files").findOne({ _id: id, "metadata.storeId": storeId, "metadata.userId": userId });
        if (!file) throw new Error("Image not found in the authenticated seller's store.");
        const imageUrl = (process.env.PUBLIC_API_URL || "https://quickcart-api-f7x7.onrender.com").replace(/\/+$/, "") + "/api/media/" + imageId;
        await Promise.all([
          database.collection("products").updateMany({ storeId }, { $pull: { imageUrls: imageUrl } }),
          database.collection("products").updateMany({ storeId, imageUrl }, { $set: { imageUrl: "" } }),
          database.collection("stores").updateMany({ id: storeId, userId, logo: imageUrl }, { $set: { logo: "" } }),
          database.collection("stores").updateMany({ id: storeId, userId, bannerImage: imageUrl }, { $set: { bannerImage: "" } })
        ]);
        await bucket.delete(id);
        return textResult({ deleted: true, imageId });
      }
    );

    registerTool(
      "quickcart_create_product",
      {
        title: "Create a product",
        description: "Add a product to the authenticated seller's catalogue.",
        inputSchema: z.object({
          name: z.string().trim().min(1).max(120),
          price: z.number().min(0),
          stock: z.number().int().min(0).optional().default(0),
          description: z.string().max(2000).optional().default(""),
          category: z.string().max(80).optional(),
          imageUrl: z.string().url().max(2000).optional(),
          confirm: z.boolean().describe("Must be true to create the product")
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      },
      async ({ confirm, ...input }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required. Set confirm=true to create this product.");
        const database = await db();
        const product = { id: randomUUID(), storeId, name: input.name, price: input.price, stock: input.stock, description: input.description, category: input.category || "General", imageUrl: input.imageUrl || "", imageUrls: input.imageUrl ? [input.imageUrl] : [], variants: [], active: true, createdAt: new Date().toISOString() };
        await database.collection("products").insertOne(product);
        return textResult({ created: true, product });
      }
    );

    registerTool(
      "quickcart_update_product",
      {
        title: "Update a product",
        description: "Update the name, price, stock, description, category or active status of a product belonging to the authenticated seller.",
        inputSchema: z.object({
          productId: z.string().min(1),
          name: z.string().trim().min(1).max(120).optional(),
          price: z.number().min(0).optional(),
          stock: z.number().int().min(0).optional(),
          description: z.string().max(2000).optional(),
          category: z.string().max(80).optional(),
          active: z.boolean().optional(),
          confirm: z.boolean().describe("Must be true to apply the product update")
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      },
      async ({ productId, confirm, ...patch }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required. Set confirm=true to update this product.");
        const updates = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
        if (!Object.keys(updates).length) throw new Error("Provide at least one product field to update.");
        const database = await db();
        const result = await database.collection("products").findOneAndUpdate(
          { id: productId, storeId },
          { $set: updates },
          { returnDocument: "after", projection: { _id: 0 } }
        );
        const product = result?.value || result;
        if (!product) throw new Error("Product not found in this store.");
        return textResult({ updated: true, product });
      }
    );

    registerTool(
      "quickcart_delete_product",
      {
        title: "Delete a product",
        description: "Permanently delete a product from the authenticated seller's catalogue. Requires explicit confirmation.",
        inputSchema: z.object({ productId: z.string().min(1), confirm: z.boolean() }),
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
      },
      async ({ productId, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Deletion blocked. Set confirm=true only after the seller explicitly approves.");
        const database = await db();
        const deleted = await database.collection("products").deleteOne({ id: productId, storeId });
        if (!deleted.deletedCount) throw new Error("Product not found in this store.");
        return textResult({ deleted: true, productId });
      }
    );

    registerTool(
      "quickcart_update_order_status",
      {
        title: "Update order status",
        description: "Move one of the authenticated seller's orders through QuickCart's allowed fulfilment transitions. Cancellation requires explicit confirmation.",
        inputSchema: z.object({
          orderId: z.string().min(1),
          status: z.enum(["confirmed", "processing", "ready", "picked_up", "shipped", "delivered", "cancelled"]),
          confirm: z.boolean().describe("Must be true before applying an order status change")
        }),
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
      },
      async ({ orderId, status, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required. Set confirm=true after the seller approves this status change.");
        const database = await db();
        const orders = database.collection("orders");
        const current = await orders.findOne({ id: orderId, storeId });
        if (!current) throw new Error("Order not found in this store.");
        const timestamp = new Date().toISOString();
        const settleCancellation = async (order, replayed) => {
          if (order.inventoryReservationStatus === "release_pending") {
            try {
              await releaseOrderInventory(database, order.id, storeId);
              await orders.updateOne({ id: order.id, storeId, status: "cancelled", inventoryReservationStatus: "release_pending" }, { $set: { inventoryReservationStatus: "released", updatedAt: new Date().toISOString() } });
              const pendingChange = (order.changeHistory || []).find(event => event.action === "cancel" && event.inventoryAdjustmentStatus !== "completed");
              if (pendingChange?.changeId) await orders.updateOne({ id: order.id, "changeHistory.changeId": pendingChange.changeId }, { $set: { "changeHistory.$.inventoryAdjustmentStatus": "completed" } });
            } catch (error) {
              console.error("Seller MCP cancelled-order inventory release requires reconciliation:", error?.code || error?.message || "unknown error");
            }
          }
          try { await database.collection("deliveries").deleteMany({ storeId, orderId: order.id }); }
          catch (error) { console.error("Seller MCP cancelled-order delivery cleanup failed:", error?.code || error?.message || "unknown error"); }
          const fresh = await orders.findOne({ id: order.id, storeId });
          const released = fresh?.inventoryReservationStatus === "released";
          const reconciliationRequired = !released && fresh?.inventoryReservationStatus !== "release_pending";
          return textResult({ updated: true, orderId: order.id, status: "cancelled", inventoryPending: !released, ...(reconciliationRequired ? { inventoryReconciliationRequired: true } : {}), replayed });
        };
        const settleCompletion = async (order, replayed) => {
          if (order.inventoryReservationStatus === "committed") return textResult({ updated: true, orderId: order.id, status: order.status, inventoryPending: false, replayed });
          try {
            const legacy = await ensureLegacyOrderInventoryReservations(database, order);
            if (legacy.some(item => item.missingProduct)) throw new Error("Inventory reservation requires reconciliation.");
            await commitOrderInventory(database, order.id, storeId);
            await orders.updateOne({ id: order.id, storeId, status: order.status, inventoryReservationStatus: { $ne: "committed" } }, { $set: { inventoryReservationStatus: "committed", updatedAt: new Date().toISOString() } });
          } catch (error) {
            console.error("Seller MCP completed-order inventory commit requires reconciliation:", error?.code || error?.message || "unknown error");
          }
          const fresh = await orders.findOne({ id: order.id, storeId });
          return textResult({ updated: true, orderId: order.id, status: order.status, inventoryPending: fresh?.inventoryReservationStatus !== "committed", replayed });
        };
        if (current.status === status) {
          if (status === "cancelled") return settleCancellation(current, true);
          if (status === "delivered" || status === "picked_up") return settleCompletion(current, true);
          return textResult({ updated: true, replayed: true, status });
        }
        const transitions = {
          new: ["confirmed", "cancelled"],
          confirmed: ["processing", "cancelled"],
          processing: current.fulfillment === "delivery" ? ["shipped", "cancelled"] : ["ready", "cancelled"],
          ready: current.fulfillment === "delivery" ? ["cancelled"] : ["picked_up", "cancelled"],
          shipped: ["delivered"],
          delivered: [],
          picked_up: [],
          cancelled: []
        };
        if (status === "cancelled" && isCustomerCancellationPaymentLocked(current)) throw new Error("This order has a verified or active payment. Resolve it with the seller before cancellation.");
        if (hasActiveCustomerPaymentInitialization(current, timestamp)) throw new Error("Payment initialization is in progress. Refresh the order before changing its status.");
        const paymentUnverified = current.paymentReceiptRequired === true && current.paymentStatus !== "paid";
        if (paymentUnverified) {
          const cashAtHandoff = current.paymentMethod === "pay_on_delivery";
          const blocked = cashAtHandoff ? ["delivered", "picked_up"].includes(status) : ["processing", "ready", "shipped", "delivered", "picked_up"].includes(status);
          if (blocked) throw new Error(cashAtHandoff ? "Verify payment before completing this cash-on-delivery order." : "Verify payment before fulfilment can begin.");
        }
        if (!transitions[current.status]?.includes(status)) throw new Error("That order status transition is not allowed.");
        const needsInventoryTransition = status === "cancelled" || status === "delivered" || status === "picked_up";
        if (needsInventoryTransition) {
          const legacy = await ensureLegacyOrderInventoryReservations(database, current);
          if (legacy.some(item => item.missingProduct)) throw new Error("Product inventory needs reconciliation before this order can be completed.");
        }
        const inventoryReservationStatus = status === "cancelled" ? "release_pending" : ["delivered", "picked_up"].includes(status) ? "commit_pending" : current.inventoryReservationStatus;
        const updateFilter = {
          id: orderId, storeId, status: current.status, fulfillment: current.fulfillment,
          items: current.items, paymentStatus: current.paymentStatus,
          $and: [
            { $or: [{ paymentInitializationLockId: { $exists: false } }, { paymentInitializationLockExpiresAt: { $lte: timestamp } }] },
            ...(status === "cancelled" ? [{ $or: [
              { paymentProvider: { $ne: "alatpay" } }, { paymentTransactionId: { $exists: false } },
              { paymentTransactionId: "" }, { paymentStatus: { $in: ["failed", "failure", "expired", "cancelled", "canceled"] } }
            ] }] : [])
          ]
        };
        const update = { $set: { status, updatedAt: timestamp, ...(inventoryReservationStatus ? { inventoryReservationStatus } : {}) }, $push: { statusHistory: { status, at: timestamp, actor: { type: "seller", id: userId } } } };
        const updated = await orders.updateOne(updateFilter, update);
        if (!updated.modifiedCount) throw new Error("Order changed concurrently. Refresh and try again.");
        if (status === "cancelled") return settleCancellation(await orders.findOne({ id: orderId, storeId }) || { ...current, status, inventoryReservationStatus }, false);
        if (status === "delivered" || status === "picked_up") return settleCompletion(await orders.findOne({ id: orderId, storeId }) || { ...current, status, inventoryReservationStatus }, false);
        return textResult({ updated: true, orderId, previousStatus: current.status, status });
      }
    );

    registerTool(
      "quickcart_create_discount",
      {
        title: "Create a discount",
        description: "Create a percentage or fixed-amount discount code for the authenticated seller's store.",
        inputSchema: z.object({
          code: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
          type: z.enum(["percent", "fixed"]),
          value: z.number().positive(),
          expiresAt: z.string().datetime().optional(),
          confirm: z.boolean()
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      },
      async ({ code, type, value, expiresAt, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required. Set confirm=true to create the discount.");
        if (type === "percent" && value > 100) throw new Error("Percentage discounts cannot exceed 100.");
        const database = await db();
        const normalized = code.toUpperCase();
        if (await database.collection("discounts").findOne({ storeId, code: normalized })) throw new Error("That discount code already exists.");
        const discount = { id: randomUUID(), storeId, code: normalized, type, value, expiresAt: expiresAt || null, active: true, createdAt: new Date().toISOString() };
        await database.collection("discounts").insertOne(discount);
        return textResult({ created: true, discount });
      }
    );

    registerTool(
      "quickcart_list_customers",
      {
        title: "List store customers",
        description: "Read customers who have interacted with the authenticated seller's store. Returns only the store's own customer records and limits results.",
        inputSchema: z.object({ limit: z.number().int().min(1).max(100).optional().default(30) }),
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
      },
      async ({ limit }) => {
        const database = await db();
        const customers = await database.collection("customers").find({ storeId }, { projection: { _id: 0, id: 1, name: 1, email: 1, phone: 1, address: 1, createdAt: 1, updatedAt: 1 } }).sort({ updatedAt: -1 }).limit(limit).toArray();
        return textResult({ count: customers.length, customers });
      }
    );

    registerTool(
      "quickcart_list_business_finance",
      {
        title: "Read business finance",
        description: "Read the authenticated seller's expenses, invoices and cashflow summary. Payment totals are sourced from paid orders and paid invoices.",
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
      },
      async () => {
        const database = await db();
        const [expenses, invoices, orders] = await Promise.all([
          database.collection("businessExpenses").find({ storeId }, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(100).toArray(),
          database.collection("businessInvoices").find({ storeId }, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(100).toArray(),
          database.collection("orders").find({ storeId, paymentStatus: "paid" }, { projection: { _id: 0, total: 1 } }).limit(5000).toArray()
        ]);
        const received = orders.reduce((sum, order) => sum + Number(order.total || 0), 0);
        const spent = expenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
        const paidInvoices = invoices.filter(invoice => invoice.status === "paid").reduce((sum, invoice) => sum + Number(invoice.amount || 0), 0);
        return textResult({ currency: "NGN", received, paidInvoices, expenses: spent, netCashflow: received + paidInvoices - spent, expensesList: expenses, invoices });
      }
    );

    registerTool(
      "quickcart_record_expense",
      {
        title: "Record a business expense",
        description: "Add an expense record to the authenticated seller's business ledger.",
        inputSchema: z.object({ amount: z.number().positive(), category: z.string().trim().min(1).max(80), description: z.string().max(500).optional().default(""), confirm: z.boolean() }),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      },
      async ({ amount, category, description, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required. Set confirm=true to record the expense.");
        const database = await db();
        const expense = { id: randomUUID(), storeId, amount: Math.round(amount * 100) / 100, currency: "NGN", category, description, spentAt: new Date().toISOString(), createdAt: new Date().toISOString(), createdBy: userId };
        await database.collection("businessExpenses").insertOne(expense);
        return textResult({ created: true, expense });
      }
    );

    registerTool(
      "quickcart_update_invoice_status",
      {
        title: "Update invoice status",
        description: "Update an invoice belonging to the authenticated seller. Paid invoices cannot be reverted and voided invoices cannot be changed.",
        inputSchema: z.object({ invoiceId: z.string().min(1), status: z.enum(["issued", "paid", "void", "overdue"]), confirm: z.boolean() }),
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
      },
      async ({ invoiceId, status, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required. Set confirm=true after the seller approves the invoice change.");
        const database = await db();
        const invoices = database.collection("businessInvoices");
        const current = await invoices.findOne({ id: invoiceId, storeId });
        if (!current) throw new Error("Invoice not found.");
        if (current.status === "void" || (current.status === "paid" && status !== "paid")) throw new Error("This invoice cannot be changed from its current status.");
        const update = await invoices.updateOne({ id: invoiceId, storeId, status: current.status }, { $set: { status, updatedAt: new Date().toISOString(), ...(status === "paid" ? { paidAt: new Date().toISOString() } : {}), updatedBy: userId } });
        if (!update.modifiedCount && current.status !== status) throw new Error("Invoice changed concurrently. Refresh and try again.");
        return textResult({ updated: true, invoiceId, status });
      }
    );

    registerTool("quickcart_list_discounts",{title:"List discount codes",description:"List discount codes for this seller store.",inputSchema:z.object({limit:z.number().int().min(1).max(100).optional().default(30)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{const database=await db();const discounts=await database.collection("discounts").find({storeId},{projection:{_id:0}}).sort({createdAt:-1}).limit(limit).toArray();return textResult({count:discounts.length,discounts});});

    registerTool("quickcart_delete_discount",{title:"Delete discount code",description:"Delete a discount code belonging to this store. Requires explicit confirmation.",inputSchema:z.object({discountId:z.string().min(1),confirm:z.boolean()}),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},async({discountId,confirm})=>{requireWrite();if(confirm!==true)throw new Error("Confirmation required.");const database=await db();const deleted=await database.collection("discounts").deleteOne({id:discountId,storeId});if(!deleted.deletedCount)throw new Error("Discount not found.");return textResult({deleted:true,discountId});});

    registerTool("quickcart_list_suppliers",{title:"List suppliers",description:"List suppliers for this seller store.",inputSchema:z.object({limit:z.number().int().min(1).max(100).optional().default(50)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{const database=await db();const suppliers=await database.collection("businessSuppliers").find({storeId},{projection:{_id:0}}).sort({createdAt:-1}).limit(limit).toArray();return textResult({count:suppliers.length,suppliers});});

    registerTool("quickcart_create_supplier",{title:"Create supplier",description:"Add a supplier to this seller store.",inputSchema:z.object({name:z.string().trim().min(1).max(120),phone:z.string().max(40).optional().default(""),email:z.string().email().optional(),notes:z.string().max(1000).optional().default(""),confirm:z.boolean()}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},async({name,phone,email,notes,confirm})=>{requireWrite();if(confirm!==true)throw new Error("Confirmation required.");const database=await db();const supplier={id:randomUUID(),storeId,name,phone,email:email||"",notes,active:true,createdAt:new Date().toISOString(),createdBy:userId};await database.collection("businessSuppliers").insertOne(supplier);return textResult({created:true,supplier});});

    registerTool("quickcart_adjust_stock",{title:"Adjust stock",description:"Adjust product stock and write an inventory movement record. Negative adjustments cannot exceed available stock.",inputSchema:z.object({productId:z.string().min(1),quantity:z.number().int().refine(v=>v!==0),reason:z.string().trim().min(1).max(160),reference:z.string().max(120).optional().default(""),confirm:z.boolean()}),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},async({productId,quantity,reason,reference,confirm})=>{requireWrite();if(confirm!==true)throw new Error("Confirmation required.");const database=await db();const filter={id:productId,storeId,...(quantity<0?{stock:{$gte:Math.abs(quantity)}}:{})};const changed=await database.collection("products").updateOne(filter,{$inc:{stock:quantity}});if(!changed.modifiedCount)throw new Error("Product not found or insufficient stock.");const movement={id:randomUUID(),storeId,productId,quantity,reason,reference,createdBy:userId,createdAt:new Date().toISOString()};await database.collection("stockMovements").insertOne(movement);return textResult({updated:true,movement});});

    registerTool("quickcart_list_stock_movements",{title:"List stock movements",description:"Read inventory adjustments for this seller store.",inputSchema:z.object({limit:z.number().int().min(1).max(100).optional().default(50)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{const database=await db();const movements=await database.collection("stockMovements").find({storeId},{projection:{_id:0}}).sort({createdAt:-1}).limit(limit).toArray();return textResult({count:movements.length,movements});});

    registerTool("quickcart_list_purchase_orders",{title:"List purchase orders",description:"Read purchase orders for this seller store.",inputSchema:z.object({limit:z.number().int().min(1).max(100).optional().default(30)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{const database=await db();const purchaseOrders=await database.collection("purchaseOrders").find({storeId},{projection:{_id:0}}).sort({createdAt:-1}).limit(limit).toArray();return textResult({count:purchaseOrders.length,purchaseOrders});});

    registerTool("quickcart_list_deliveries",{title:"List deliveries",description:"Read delivery assignments for this seller store.",inputSchema:z.object({limit:z.number().int().min(1).max(100).optional().default(30)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{const database=await db();const deliveries=await database.collection("deliveries").find({storeId},{projection:{_id:0}}).sort({createdAt:-1}).limit(limit).toArray();return textResult({count:deliveries.length,deliveries});});

    registerTool("quickcart_list_referrals",{title:"List referral codes",description:"List referral codes for this seller store.",inputSchema:z.object({limit:z.number().int().min(1).max(100).optional().default(50)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{const database=await db();const referrals=await database.collection("referralCodes").find({storeId},{projection:{_id:0}}).sort({createdAt:-1}).limit(limit).toArray();return textResult({count:referrals.length,referrals});});

    registerTool("quickcart_create_referral",{title:"Create referral code",description:"Create a referral code for this store. Discount percentage is capped at 30 percent.",inputSchema:z.object({code:z.string().trim().min(4).max(32).regex(/^[A-Za-z0-9_-]+$/),discountPercent:z.number().min(0).max(30).optional().default(0),confirm:z.boolean()}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},async({code,discountPercent,confirm})=>{requireWrite();if(confirm!==true)throw new Error("Confirmation required.");const database=await db();const normalized=code.toUpperCase();if(await database.collection("referralCodes").findOne({storeId,code:normalized}))throw new Error("Referral code already exists.");const referral={id:randomUUID(),storeId,code:normalized,discountPercent,active:true,uses:0,createdAt:new Date().toISOString(),createdBy:userId};await database.collection("referralCodes").insertOne(referral);return textResult({created:true,referral});});

    registerTool("quickcart_get_order_details",{title:"Get order details",description:"Read the authenticated seller store order including buyer contact and delivery details needed to fulfil it. Payment secrets and customer confirmation tokens are never returned.",inputSchema:z.object({orderId:z.string().min(1)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({orderId})=>{const database=await db();const order=await database.collection("orders").findOne({id:orderId,storeId},{projection:{_id:0,id:1,items:1,subtotal:1,deliveryFee:1,discount:1,total:1,status:1,paymentStatus:1,fulfillment:1,customerName:1,customerPhone:1,customerEmail:1,address:1,paymentMethod:1,createdAt:1,updatedAt:1}});if(!order)throw new Error("Order not found in this store.");return textResult({order});});

    registerTool("quickcart_list_expenses",{title:"List business expenses",description:"Read expense records for the authenticated seller store.",inputSchema:z.object({limit:z.number().int().min(1).max(100).optional().default(50)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{const database=await db();const expenses=await database.collection("businessExpenses").find({storeId},{projection:{_id:0}}).sort({createdAt:-1}).limit(limit).toArray();return textResult({count:expenses.length,expenses});});

    registerTool("quickcart_list_invoices",{title:"List invoices",description:"Read invoices for the authenticated seller store.",inputSchema:z.object({limit:z.number().int().min(1).max(100).optional().default(50)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{const database=await db();const invoices=await database.collection("businessInvoices").find({storeId},{projection:{_id:0}}).sort({createdAt:-1}).limit(limit).toArray();return textResult({count:invoices.length,invoices});});

    registerTool("quickcart_create_invoice",{title:"Create invoice",description:"Create an issued invoice in the authenticated seller store. This records an invoice only and does not collect payment.",inputSchema:z.object({customerName:z.string().trim().min(1).max(120),amount:z.number().positive(),customerEmail:z.string().email().optional(),customerPhone:z.string().max(40).optional().default(""),description:z.string().max(500).optional().default(""),dueAt:z.string().optional(),confirm:z.boolean()}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},async({customerName,amount,customerEmail,customerPhone,description,dueAt,confirm})=>{requireWrite();if(confirm!==true)throw new Error("Confirmation required before creating an invoice.");const database=await db();const invoice={id:randomUUID(),storeId,invoiceNumber:"QC-"+randomUUID().slice(0,8).toUpperCase(),customerName,customerEmail:customerEmail||"",customerPhone,description,amount:Math.round(amount*100)/100,currency:"NGN",status:"issued",dueAt:dueAt||null,createdBy:userId,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};await database.collection("businessInvoices").insertOne(invoice);return textResult({created:true,invoice,note:"Invoice created; no payment was collected."});});

    registerTool("quickcart_list_recommendations",{title:"List business recommendations",description:"Read explainable inventory and payment review recommendations. No recommendations are executed automatically.",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async()=>{const database=await db();const [products,orders]=await Promise.all([database.collection("products").find({storeId,active:true},{projection:{_id:0,id:1,name:1,stock:1}}).toArray(),database.collection("orders").find({storeId},{projection:{_id:0,id:1,paymentStatus:1,status:1}}).sort({createdAt:-1}).limit(200).toArray()]);const recommendations=[];for(const product of products)if(Number(product.stock||0)<=3)recommendations.push({id:"low-stock:"+product.id,type:"inventory",title:"Review low stock",product});const unpaid=orders.filter(order=>order.paymentStatus!=="paid"&&order.status!=="cancelled");if(unpaid.length)recommendations.push({id:"unpaid-orders",type:"finance",title:"Review outstanding payments",count:unpaid.length});return textResult({recommendations,automatedActions:false});});

    registerTool("quickcart_create_purchase_order",{title:"Create purchase order",description:"Create a draft purchase order for an active supplier and products in this store. Does not send it to the supplier.",inputSchema:z.object({supplierId:z.string().min(1),items:z.array(z.object({productId:z.string().min(1),quantity:z.number().int().min(1),unitCost:z.number().min(0)})).min(1).max(50),confirm:z.boolean()}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},async({supplierId,items,confirm})=>{requireWrite();if(confirm!==true)throw new Error("Confirmation required.");const database=await db();const supplier=await database.collection("businessSuppliers").findOne({id:supplierId,storeId,active:true});if(!supplier)throw new Error("Active supplier not found.");const normalized=[];for(const item of items){const product=await database.collection("products").findOne({id:item.productId,storeId},{projection:{_id:0,id:1,name:1}});if(!product)throw new Error("A selected product does not belong to this store.");normalized.push({productId:product.id,productName:product.name,quantity:item.quantity,unitCost:item.unitCost});}const purchaseOrder={id:randomUUID(),storeId,supplierId,supplierName:supplier.name,items:normalized,status:"draft",total:normalized.reduce((sum,item)=>sum+item.quantity*item.unitCost,0),createdBy:userId,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};await database.collection("purchaseOrders").insertOne(purchaseOrder);return textResult({created:true,purchaseOrder,note:"Draft only; not sent to supplier."});});

    registerTool(
      "quickcart_receive_purchase_order",
      {
        title: "Receive purchase order",
        description: "Receive a draft or submitted purchase order and add its item quantities to store stock. Requires confirmation.",
        inputSchema: z.object({ purchaseOrderId: z.string().min(1), confirm: z.boolean() }),
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
      },
      async ({ purchaseOrderId, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required.");
        const database = await db(), pos = database.collection("purchaseOrders"), po = await pos.findOne({ id: purchaseOrderId, storeId });
        if (!po) throw new Error("Purchase order not found.");
        if (po.status === "received") return textResult({ received: true, replayed: true, purchaseOrderId });
        if (!["draft", "submitted"].includes(po.status)) throw new Error("Purchase order cannot be received in its current state.");
        const movements = database.collection("stockMovements");
        for (const [index, item] of po.items.entries()) {
          const movementId = po.id + ":" + index + ":" + item.productId;
          const existing = await movements.findOne({ storeId, id: movementId });
          if (existing) {
            if (existing.status === "applied") continue;
            throw new Error("A purchase-order stock movement is already processing or requires reconciliation. No duplicate stock was applied.");
          }
          const movement = { id: movementId, storeId, productId: item.productId, quantity: item.quantity, reason: "purchase_order_received", reference: po.id, createdBy: userId, createdAt: new Date().toISOString(), status: "pending" };
          try {
            await movements.insertOne(movement);
          } catch (error) {
            if (error?.code !== 11000) throw error;
            const existing = await movements.findOne({ storeId, id: movementId });
            if (existing?.status === "applied") continue;
            throw new Error("A purchase-order stock movement is already processing or requires reconciliation. No duplicate stock was applied.");
          }
          const updated = await database.collection("products").updateOne({ id: item.productId, storeId }, { $inc: { stock: item.quantity } });
          if (!updated.modifiedCount) {
            await movements.deleteOne({ storeId, id: movementId, status: "pending" });
            throw new Error("A purchase-order product is missing; reconcile before retrying.");
          }
          const marked = await movements.updateOne({ storeId, id: movementId, status: "pending" }, { $set: { status: "applied", appliedAt: new Date().toISOString() } });
          if (!marked.modifiedCount) throw new Error("Stock changed but its movement is pending reconciliation. Do not retry with a new purchase order.");
        }
        const marked = await pos.updateOne({ id: po.id, storeId, status: po.status }, { $set: { status: "received", receivedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), receivedBy: userId } });
        if (!marked.modifiedCount) {
          const latest = await pos.findOne({ id: po.id, storeId });
          if (latest?.status === "received") return textResult({ received: true, replayed: true, purchaseOrderId });
          throw new Error("Purchase order changed concurrently; verify its stock movements.");
        }
        return textResult({ received: true, purchaseOrderId });
      }
    );

    registerTool(
      "quickcart_assign_delivery",
      {
        title: "Assign delivery",
        description: "Create a courier assignment for an active delivery order in this seller store.",
        inputSchema: z.object({ orderId: z.string().min(1), courierName: z.string().trim().min(1).max(120), courierPhone: z.string().max(40).optional().default(""), trackingReference: z.string().max(120).optional().default(""), notes: z.string().max(500).optional().default(""), confirm: z.boolean() }),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
      },
      async ({ orderId, courierName, courierPhone, trackingReference, notes, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required.");
        const database = await db(), orders = database.collection("orders"), order = await orders.findOne({ id: orderId, storeId });
        if (!order) throw new Error("Order not found.");
        if (order.status === "cancelled") throw new Error("Cancelled orders cannot receive a delivery assignment.");
        if (order.fulfillment !== "delivery") throw new Error("Only delivery orders can be assigned.");
        const deliveries = database.collection("deliveries");
        if (await deliveries.findOne({ storeId, orderId })) throw new Error("Delivery assignment already exists.");
        const delivery = { id: randomUUID(), storeId, orderId, courierName, courierPhone, status: "assigned", trackingReference, notes, timeline: [{ status: "assigned", at: new Date().toISOString(), by: userId }], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        await deliveries.insertOne(delivery);
        const latest = await orders.findOne({ id: orderId, storeId });
        if (!latest || latest.status === "cancelled") {
          await deliveries.deleteOne({ id: delivery.id, storeId });
          throw new Error("The order was cancelled before delivery could be assigned.");
        }
        return textResult({ created: true, delivery });
      }
    );

    registerTool(
      "quickcart_update_delivery",
      {
        title: "Update delivery status",
        description: "Move a delivery through allowed states without reopening cancelled orders or bypassing payment verification.",
        inputSchema: z.object({ deliveryId: z.string().min(1), status: z.enum(["assigned", "picked_up", "in_transit", "delivered", "failed", "cancelled"]), note: z.string().max(300).optional().default(""), trackingReference: z.string().max(120).optional(), confirm: z.boolean() }),
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
      },
      async ({ deliveryId, status, note, trackingReference, confirm }) => {
        requireWrite();
        if (confirm !== true) throw new Error("Confirmation required.");
        const database = await db(), deliveries = database.collection("deliveries"), delivery = await deliveries.findOne({ id: deliveryId, storeId });
        if (!delivery) throw new Error("Delivery not found.");
        const orders = database.collection("orders"), order = await orders.findOne({ id: delivery.orderId, storeId });
        if (!order) throw new Error("Order not found.");
        if (order.status === "cancelled") throw new Error("Cancelled orders cannot be reopened through delivery tracking.");
        if (order.fulfillment !== "delivery") throw new Error("This order is not configured for delivery.");
        const transitions = { assigned: ["picked_up", "in_transit", "failed", "cancelled"], picked_up: ["in_transit", "delivered", "failed"], in_transit: ["delivered", "failed"], delivered: [], failed: [], cancelled: [] };
        const nextOrderStatus = status === "delivered" ? "delivered" : ["picked_up", "in_transit"].includes(status) ? "shipped" : null;
        const finalizeDeliveredOrder = async (current, replayed) => {
          if (current.inventoryReservationStatus === "committed") return textResult({ updated: true, replayed, deliveryId, status, inventoryPending: false });
          try {
            const legacy = await ensureLegacyOrderInventoryReservations(database, current);
            if (legacy.some(item => item.missingProduct)) throw new Error("Inventory reservation requires reconciliation.");
            await commitOrderInventory(database, current.id, storeId);
            await orders.updateOne({ id: current.id, storeId, status: "delivered" }, { $set: { inventoryReservationStatus: "committed", updatedAt: new Date().toISOString() } });
          } catch (error) {
            console.error("Seller MCP delivery inventory commit requires reconciliation:", error?.code || error?.message || "unknown error");
            return textResult({ updated: true, replayed, deliveryId, status, inventoryPending: true });
          }
          const fresh = await orders.findOne({ id: current.id, storeId });
          return textResult({ updated: true, replayed, deliveryId, status, inventoryPending: fresh?.inventoryReservationStatus !== "committed" });
        };
        if (nextOrderStatus) {
          if (hasActiveCustomerPaymentInitialization(order, Date.now())) throw new Error("Payment initialization is in progress. Refresh the order before dispatch or delivery.");
          const paymentUnverified = order.paymentReceiptRequired === true && order.paymentStatus !== "paid";
          const cashAtHandoff = order.paymentMethod === "pay_on_delivery";
          const dispatchStep = ["picked_up", "in_transit", "delivered"].includes(status);
          if (order.paymentProvider === "alatpay" && order.paymentStatus !== "paid") throw new Error("Verify the provider payment before dispatch or delivery.");
          if (paymentUnverified && (cashAtHandoff ? status === "delivered" : dispatchStep)) throw new Error(cashAtHandoff ? "Verify payment before completing this cash-on-delivery order." : "Verify payment before dispatch or delivery.");
          if (nextOrderStatus === "shipped" && !["processing", "shipped"].includes(order.status)) throw new Error("Move the order into processing before dispatch.");
          if (nextOrderStatus === "delivered" && !["shipped", "delivered"].includes(order.status)) throw new Error("The order must be shipped before it can be marked delivered.");
        }
        if (delivery.status === status) {
          if (status === "delivered" && order.status === "delivered") return finalizeDeliveredOrder(order, true);
          return textResult({ updated: true, replayed: true });
        }
        if (!transitions[delivery.status]?.includes(status)) throw new Error("Delivery transition not allowed.");
        if (status === "delivered") {
          const legacy = await ensureLegacyOrderInventoryReservations(database, order);
          if (legacy.some(item => item.missingProduct)) throw new Error("Product inventory needs reconciliation before delivery can be completed.");
        }
        const timeline = [...(delivery.timeline || []), { status, at: new Date().toISOString(), by: userId, note }];
        const changed = await deliveries.updateOne({ id: deliveryId, storeId, status: delivery.status }, { $set: { status, timeline, updatedAt: new Date().toISOString(), ...(trackingReference !== undefined ? { trackingReference } : {}) } });
        if (!changed.modifiedCount) throw new Error("Delivery changed concurrently.");
        if (nextOrderStatus && order.status !== nextOrderStatus) {
          const changedAt = new Date().toISOString();
          const patch = { status: nextOrderStatus, updatedAt: changedAt, ...(nextOrderStatus === "delivered" ? { inventoryReservationStatus: "commit_pending" } : {}) };
          const orderChanged = await orders.updateOne({ id: order.id, storeId, status: order.status, fulfillment: "delivery", paymentStatus: order.paymentStatus, $and: [{ $or: [{ paymentInitializationLockId: { $exists: false } }, { paymentInitializationLockExpiresAt: { $lte: changedAt } }] }] }, { $set: patch, $push: { statusHistory: { status: nextOrderStatus, at: changedAt, actor: { type: "seller", id: userId } } } });
          if (!orderChanged.modifiedCount) {
            await deliveries.updateOne({ id: deliveryId, storeId, status }, { $set: { status: delivery.status, timeline: delivery.timeline || [], updatedAt: new Date().toISOString() } }).catch(() => {});
            throw new Error("Order changed concurrently. Refresh and try again.");
          }
        }
        if (status === "delivered") return finalizeDeliveredOrder({ ...order, status: "delivered", inventoryReservationStatus: "commit_pending" }, false);
        return textResult({ updated: true, deliveryId, status, timeline });
      }
    );

    registerTool("quickcart_list_abandoned_checkouts",{title:"List abandoned checkouts",description:"List stale, unconverted checkout sessions in this store. Customer contact data is excluded.",inputSchema:z.object({limit:z.number().int().min(1).max(100).optional().default(30)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{const database=await db(),cutoff=new Date(Date.now()-30*60*1000).toISOString();const checkouts=await database.collection("checkoutSessions").find({storeId,updatedAt:{$lt:cutoff},convertedAt:{$exists:false},followUpPreparedAt:{$exists:false}},{projection:{_id:0,id:1,updatedAt:1,items:1}}).sort({updatedAt:-1}).limit(limit).toArray();return textResult({count:checkouts.length,checkouts});});

    registerTool("quickcart_prepare_checkout_followup",{title:"Prepare checkout follow-up",description:"Prepare a seller-reviewed abandoned-checkout follow-up. Returns contact and cart details but does not send a message.",inputSchema:z.object({checkoutId:z.string().min(1),confirm:z.boolean()}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},async({checkoutId,confirm})=>{requireWrite();if(confirm!==true)throw new Error("Confirmation required.");const database=await db(),checkouts=database.collection("checkoutSessions"),checkout=await checkouts.findOne({id:checkoutId,storeId,convertedAt:{$exists:false}});if(!checkout)throw new Error("Checkout not found.");const changed=await checkouts.updateOne({id:checkoutId,storeId,followUpPreparedAt:{$exists:false}},{$set:{followUpPreparedAt:new Date().toISOString(),followUpPreparedBy:userId}});if(!changed.modifiedCount)throw new Error("Follow-up already prepared.");return textResult({prepared:true,customerPhone:checkout.customerPhone||"",customerName:checkout.customerName||"",cart:checkout.items||[],note:"No message was sent. Send only through your approved customer communication workflow."});});

    return server;
  }, { responseMode: "json" });

  const nodeHandler = toNodeHandler(handler);
  app.all("/mcp", routeGuard, authenticateMcpToken, (req, res) => void nodeHandler(req, res, req.body));
}
