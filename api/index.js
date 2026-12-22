import express from 'express';
import { createWhatsAppWebhookHandlers } from '../server/src/routes/whatsapp-webhook.js';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID,randomBytes } from 'node:crypto';
import { registerCustomerAuthRoutes } from "../server/src/routes/customer-auth.js";
import { registerSellerAuthRoutes } from "../server/src/routes/seller-auth.js";
import { registerStoreRoutes } from "../server/src/routes/store.js";
import { registerPaymentRoutes } from "../server/src/routes/payments.js";
import { registerDiscountRoutes } from "../server/src/routes/discounts.js";
import { registerOrderRoutes } from "../server/src/routes/orders.js";
import { registerBusinessOsRoutes } from "../server/src/routes/business-os.js";
import { registerAdminRoutes } from "../server/src/routes/admin.js";
import { registerAdminSupportRoutes } from "../server/src/routes/admin-support.js";
import { registerAdminRefundRoutes } from "../server/src/routes/admin-refunds.js";
import { registerAdminReconciliationRoutes } from "../server/src/routes/admin-reconciliation.js";
import { registerAccountPasswordRecoveryRoutes } from "../server/src/routes/account-password-recovery.js";
import { registerQuickCartMcp } from "../server/src/mcp/quickcart-connect.js";
import { registerQuickCartBuyerMcp } from "../server/src/mcp/quickcart-buyer-mcp.js";
import { registerQuickCartDeveloperMcp } from "../server/src/mcp/quickcart-developer-mcp.js";
import { createDatabaseConnection } from "../server/src/config/database.js";
import { GridFSBucket, ObjectId } from "mongodb";
import { createAuthServices } from "../server/src/middleware/auth.js";
import { createOriginPolicy } from "../server/src/middleware/origin.js";
import { createDistributedRateLimiter } from "../server/src/middleware/rate-limit.js";
import { createOtp,emailPattern,now,slugify } from "../server/src/utils/identity.js";
import { PLAN_CONFIG,planFor,planStoreLimit } from "../server/src/config/plans.js";
import { createVerificationEmailSender,createOrderUpdateEmailSender,createGuestOrderRecoveryEmailSender,createAdminPasswordResetEmailSender,createAdminInvitationEmailSender,createAccountPasswordResetEmailSender } from "../server/src/services/email.js";
import { createPaymentServices } from "../server/src/services/payments.js";
import { getUserStore } from "../server/src/services/stores.js";
import { describeWebAuthnConfig } from "../server/src/services/webauthn-config.js";
import { createWhatsAppMessageSender, normalizeWhatsAppPhone } from "../server/src/services/whatsapp.js";
import { getWhatsAppConnection, publicWhatsAppConnection } from "../server/src/services/whatsapp-connections.js";
import { registerWhatsAppSettingsRoutes } from "../server/src/routes/whatsapp-settings.js";
import { registerWhatsAppInboxRoutes } from "../server/src/routes/whatsapp-inbox.js";

const app = express();
app.disable('x-powered-by');

const frontendUrl = (process.env.FRONTEND_URL || 'https://quick-cart-ad3n1x.vercel.app').replace(/\/+$/, '');
const adminWebAuthnOrigin = process.env.ADMIN_WEBAUTHN_ORIGIN || frontendUrl;
const adminWebAuthnRPID = process.env.ADMIN_WEBAUTHN_RP_ID || new URL(adminWebAuthnOrigin).hostname;
const { isAllowedOrigin } = createOriginPolicy({ frontendUrl });

app.set('trust proxy',1);
app.use((req,res,next)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'");
  if(req.path.startsWith('/api/') || (req.path==='/mcp' || req.path==='/buyer-mcp' || req.path==='/developer-mcp')) res.setHeader('Cache-Control','no-store');
  if(req.secure||req.headers['x-forwarded-proto']==='https') res.setHeader('Strict-Transport-Security','max-age=31536000; includeSubDomains');
  next();
});
app.use((req,res,next)=>{if((req.path.startsWith('/api/') || (req.path==='/mcp' || req.path==='/buyer-mcp' || req.path==='/developer-mcp')) && process.env.NODE_ENV==='production' && req.headers['x-forwarded-proto']!=='https')return res.status(400).json({error:'HTTPS is required.',code:'HTTPS_REQUIRED'});next();});
app.use(cors({ origin: (origin, callback) => { if (isAllowedOrigin(origin)) return callback(null, true); callback(new Error('Origin not allowed by CORS.')); } }));
app.use(express.json({ limit: '8mb', verify: (req, _res, buffer) => {
  if (req.path === '/api/payments/alatpay/callback' || req.path === '/api/webhooks/whatsapp') req.rawBody = Buffer.from(buffer);
} }));

const mongoUri = process.env.MONGODB_URI;
const jwtSecret = process.env.JWT_SECRET;
const adminJwtSecret = process.env.ADMIN_JWT_SECRET;
const adminEmail = process.env.ADMIN_EMAIL || 'adenix271@gmail.com';
const adminPasswordHash = process.env.ADMIN_PASSWORD_HASH;
if (!adminJwtSecret) console.warn('ADMIN_JWT_SECRET is not configured; private admin sign-in is disabled.');
if (!adminPasswordHash) console.info('ADMIN_PASSWORD_HASH is not configured; the primary admin will be initialized with an inaccessible random password during recovery.');
const brevoApiKey = process.env.BREVO_API_KEY;
const brevoFromEmail = process.env.BREVO_FROM_EMAIL;
const brevoFromName = process.env.BREVO_FROM_NAME || 'QuickCart';
const alatPaySecretKey = process.env.ALATPAY_SECRET_KEY;
const alatPayPublicKey = process.env.ALATPAY_PUBLIC_KEY;
const alatPayBusinessId = process.env.ALATPAY_BUSINESS_ID;
const alatPayWebhookSecret = process.env.ALATPAY_WEBHOOK_SECRET;
const alatPayBaseUrl = process.env.ALATPAY_BASE_URL || 'https://apibox.alatpay.ng/bank-transfer';
if (!mongoUri) console.warn('MONGODB_URI is not configured.');
if (!jwtSecret) console.warn('JWT_SECRET is not configured.');
if (!brevoApiKey) console.warn('BREVO_API_KEY is not configured.');
if (!brevoFromEmail) console.warn('BREVO_FROM_EMAIL is not configured.');
if (!alatPaySecretKey) console.warn('ALATPAY_SECRET_KEY is not configured.');
if (!alatPayBusinessId) console.warn('ALATPAY_BUSINESS_ID is not configured.');


const db = createDatabaseConnection(mongoUri);
const distributedRateLimiter=createDistributedRateLimiter({ db, hashSecret: process.env.RATE_LIMIT_HASH_SECRET || jwtSecret || adminJwtSecret });
app.use((req,res,next)=>req.path.startsWith("/api/admin/")?next():distributedRateLimiter(req,res,next));
// Coarse in-memory ceiling in front of every API route. The MongoDB-backed limiter above and the
// per-route administrator/MCP guards enforce the operational quotas; this guard also bounds
// unauthenticated traffic that has no named policy and backs the static rate-limit analysis.
// Tunable per deployment: raise it when a shared egress address (for example a mobile
// carrier NAT) legitimately carries more traffic than the default permits.
const platformRouteLimit=(()=>{const configured=Number(process.env.API_GLOBAL_RATE_LIMIT);return Number.isInteger(configured)&&configured>=120?configured:1200;})();
const platformRouteGuard=rateLimit({windowMs:60000,limit:platformRouteLimit,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});
app.use('/api',platformRouteGuard);

const { tokenFor, auth, hashToken, customerTokenFor, customerAuth, adminTokenFor, adminAuth:authenticateAdmin } = createAuthServices(jwtSecret, adminJwtSecret, db);

const whatsappWebhook = createWhatsAppWebhookHandlers({ db });
app.get('/api/webhooks/whatsapp', whatsappWebhook.verify);
app.post('/api/webhooks/whatsapp', whatsappWebhook.receive);

// Every API-originated WhatsApp message is sent from QuickCart's centrally configured number.
// Store IDs are used for inbox/consent routing only; sellers do not authorize their own senders.
const platformWhatsAppSender = createWhatsAppMessageSender();
const sharedWhatsAppPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
const sharedWhatsAppSenderConfigured = Boolean(process.env.WHATSAPP_ACCESS_TOKEN && sharedWhatsAppPhoneNumberId);
const requireQuickCartSharedSender = result => {
  if (!sharedWhatsAppPhoneNumberId || String(result?.phoneNumberId || "") !== sharedWhatsAppPhoneNumberId) {
    throw Object.assign(new Error("WhatsApp did not confirm QuickCart's shared sender."), { code: "WHATSAPP_SHARED_SENDER_MISMATCH" });
  }
  return result;
};
const sendWhatsAppText = async payload => requireQuickCartSharedSender(await platformWhatsAppSender(payload));
const sendWhatsAppTemplate = async payload => requireQuickCartSharedSender(await platformWhatsAppSender.sendTemplateMessage(payload));

// Browser click-to-chat may use a store contact or the shared fallback. This lookup is not used to select API senders.
async function sharedWhatsAppPublicConfig() {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!accessToken || !phoneNumberId) return null;
  const version = process.env.WHATSAPP_GRAPH_API_VERSION || 'v27.0';
  const response = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number`, {
    headers: { Authorization: 'Bearer ' + accessToken },
    signal: AbortSignal.timeout(10000)
  });
  const metadata = await response.json().catch(() => null);
  const phoneNumber = response.ok ? normalizeWhatsAppPhone(metadata?.display_phone_number) : '';
  return phoneNumber ? { phoneNumber, displayPhoneNumber: metadata.display_phone_number, inboxConnected: true, sharedNumber: true } : null;
}

app.get('/api/whatsapp/public-config', async (req, res) => {
  try {
    const storeSlug = String(req.query?.storeSlug || '').trim();
    if (storeSlug) {
      const database = await db();
      const store = await database.collection('stores').findOne({ slug: storeSlug }, { projection: { id: 1, vendorPhone: 1 } });
      if (!store) return res.status(404).json({ error: 'Store not found.' });
      const connection = await getWhatsAppConnection(database, store.id);
      const connectionStatus = publicWhatsAppConnection(connection);
      const connectedNumber = connectionStatus.connected ? normalizeWhatsAppPhone(connection?.displayPhoneNumber) : '';
      if (connectedNumber) {
        return res.json({ phoneNumber: connectedNumber, displayPhoneNumber: connection.displayPhoneNumber, inboxConnected: true, sharedNumber: false });
      }
      const contactNumber = normalizeWhatsAppPhone(store.vendorPhone);
      if (contactNumber) return res.json({ phoneNumber: contactNumber, displayPhoneNumber: store.vendorPhone, inboxConnected: false, sharedNumber: false });
      const shared = await sharedWhatsAppPublicConfig();
      if (shared) return res.json({ ...shared, inboxConnected: false, sharedNumber: true });
      return res.status(503).json({ error: "No WhatsApp contact or QuickCart shared fallback is available for this store yet.", code: 'STORE_WHATSAPP_NOT_CONFIGURED' });
    }
    const shared = await sharedWhatsAppPublicConfig();
    if (!shared) return res.status(503).json({ error: 'QuickCart WhatsApp is not configured yet.' });
    return res.json(shared);
  } catch (error) {
    console.error('WhatsApp public configuration lookup failed:', error?.code || error?.name || 'REQUEST_FAILED');
    return res.status(503).json({ error: 'WhatsApp number is temporarily unavailable.' });
  }
});
const whatsappMessageRateLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many WhatsApp messages. Try again shortly.', code: 'WHATSAPP_RATE_LIMITED' } });
registerWhatsAppInboxRoutes(app, { db, auth, getUserStore, sendWhatsAppText, whatsappMessageRateLimit, sharedPhoneNumberId: sharedWhatsAppPhoneNumberId, sharedSenderConfigured: sharedWhatsAppSenderConfigured });

// Public, immutable image delivery for product and storefront images stored in MongoDB GridFS.
app.get('/api/media/:id', async (req,res) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(String(req.params.id || ''))) return res.status(404).json({error:'Image not found.'});
    const database = await db();
    const id = new ObjectId(req.params.id);
    const file = await database.collection('quickcart_media.files').findOne({_id:id});
    const allowedTypes = new Set(['image/jpeg','image/png','image/webp','image/gif']);
    const mimeType = file?.metadata?.mimeType;
    if (!file || !allowedTypes.has(mimeType)) return res.status(404).json({error:'Image not found.'});
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Length', String(file.length));
    res.setHeader('Content-Disposition', 'inline; filename="' + String(file.filename || 'quickcart-image').replace(/[^a-zA-Z0-9._-]/g,'_') + '"');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options','nosniff');
    const stream = new GridFSBucket(database,{bucketName:'quickcart_media'}).openDownloadStream(id);
    stream.on('error', error => {
      console.error('QuickCart media stream failed:',error?.message||error);
      if (!res.headersSent) res.status(404).end();
      else res.destroy(error);
    });
    stream.pipe(res);
  } catch(error) {
    console.error('QuickCart media request failed:',error?.message||error);
    if (!res.headersSent) res.status(500).json({error:'Unable to load image.'});
    else res.destroy(error);
  }
});

const requireCurrentAdminSession = (req,res,next)=>authenticateAdmin(req,res,()=>{
  if(req.admin?.mfaSetupOnly)return res.status(403).json({error:"Register a passkey before accessing administrator features.",code:"ADMIN_PASSKEY_SETUP_REQUIRED"});
  return next();
});
const sendVerificationEmail = createVerificationEmailSender({ apiKey: brevoApiKey, fromEmail: brevoFromEmail, fromName: brevoFromName });
const sendOrderUpdateEmail = createOrderUpdateEmailSender({ apiKey: brevoApiKey, fromEmail: brevoFromEmail, fromName: brevoFromName });
const sendGuestOrderRecoveryEmail = createGuestOrderRecoveryEmailSender({ apiKey: brevoApiKey, fromEmail: brevoFromEmail, fromName: brevoFromName, frontendUrl });
const sendAdminPasswordResetEmail = createAdminPasswordResetEmailSender({ apiKey: brevoApiKey, fromEmail: brevoFromEmail, fromName: brevoFromName });
const sendAdminInvitationEmail = createAdminInvitationEmailSender({ apiKey: brevoApiKey, fromEmail: brevoFromEmail, fromName: brevoFromName });
const sendAccountPasswordResetEmail = createAccountPasswordResetEmailSender({ apiKey: brevoApiKey, fromEmail: brevoFromEmail, fromName: brevoFromName });
const { uniquePaymentReference, createAlatPayVirtualAccount, verifyAlatPayTransaction } = createPaymentServices({ secretKey: alatPaySecretKey, businessId: alatPayBusinessId, baseUrl: alatPayBaseUrl });

app.get('/api/_healthcheck',async(_req,res)=>{try{const database=await db();await database.command({ping:1});const adminRecovery={adminJwtSecret:adminJwtSecret?'configured':'unavailable',passwordBootstrap:adminPasswordHash?'configured':'automatic',brevoApiKey:brevoApiKey?'configured':'unavailable',brevoSender:brevoFromEmail?'configured':'unavailable',frontendUrl:frontendUrl?'configured':'unavailable'};const adminReady=Boolean(adminJwtSecret&&brevoApiKey&&brevoFromEmail&&frontendUrl);const ready=Boolean(jwtSecret&&brevoApiKey&&brevoFromEmail&&adminReady);const webauthn=describeWebAuthnConfig({origin:adminWebAuthnOrigin,rpId:adminWebAuthnRPID,storefrontUrl:frontendUrl});const status={webauthn,database:'connected',authentication:jwtSecret?'configured':'unavailable',emailProvider:brevoApiKey&&brevoFromEmail?'configured':'unavailable',adminRecovery:{...adminRecovery,ready:adminReady}};if(!ready)return res.status(503).json({ok:false,...status});res.json({ok:true,...status});}catch(error){console.error('Health check failed:',error?.message||error);res.status(503).json({ok:false,database:'unavailable',error:'Service dependencies are not ready.'});}});

const routeDependencies = { db, auth, customerAuth, customerTokenFor, tokenFor, hashToken, emailPattern, createOtp, sendVerificationEmail, sendOrderUpdateEmail, sendGuestOrderRecoveryEmail, sendWhatsAppTemplate, bcrypt, randomUUID, randomBytes, jwt, jwtSecret, now, slugify, planFor, planStoreLimit, PLAN_CONFIG, uniquePaymentReference, createAlatPayVirtualAccount, verifyAlatPayTransaction, alatPayBusinessId, alatPayWebhookSecret, getUserStore };
registerCustomerAuthRoutes(app, routeDependencies);
registerSellerAuthRoutes(app, routeDependencies);
registerAccountPasswordRecoveryRoutes(app, { db, hashToken, randomBytes, bcrypt, sendAccountPasswordResetEmail });
registerStoreRoutes(app, routeDependencies);
registerWhatsAppSettingsRoutes(app, { db, auth, getUserStore, allowNewConnections: false });
registerPaymentRoutes(app, routeDependencies);
registerDiscountRoutes(app, routeDependencies);
registerOrderRoutes(app, routeDependencies);
registerBusinessOsRoutes(app, routeDependencies);
registerAdminRoutes(app, { db, adminAuth:requireCurrentAdminSession, adminEnrollmentAuth:authenticateAdmin, adminRateLimit:distributedRateLimiter, adminTokenFor, adminEmail, adminPasswordHash, bcrypt, randomBytes, randomUUID, sendAdminPasswordResetEmail, sendAdminInvitationEmail, frontendUrl, webauthnOrigin:adminWebAuthnOrigin, webauthnRPID:adminWebAuthnRPID });
registerAdminSupportRoutes(app, { db, adminAuth:requireCurrentAdminSession, adminRateLimit:distributedRateLimiter, randomUUID });
registerAdminRefundRoutes(app, { db, adminAuth:requireCurrentAdminSession, adminRateLimit:distributedRateLimiter, randomUUID });
registerAdminReconciliationRoutes(app, { db, adminAuth:requireCurrentAdminSession, adminRateLimit:distributedRateLimiter });
registerQuickCartMcp(app, { db, auth, getUserStore, randomUUID, randomBytes });
registerQuickCartBuyerMcp(app, { db, customerAuth, randomUUID, randomBytes });
registerQuickCartDeveloperMcp(app, { db, adminAuth:requireCurrentAdminSession, adminRateLimit:distributedRateLimiter, adminEmail, randomUUID, randomBytes });

export default app;
