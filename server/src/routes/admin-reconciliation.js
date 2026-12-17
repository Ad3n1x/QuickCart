import { rateLimit } from "express-rate-limit";
import { requireAdminPermission } from "../middleware/admin-permissions.js";
import { reconcilePayments } from "../services/reconciliation.js";

const adminRouteGuard=rateLimit({windowMs:60000,limit:1200,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});

const RECONCILE_PERMISSION="payments:reconcile";
const DEFAULT_WINDOW_DAYS=90;
const MAX_WINDOW_DAYS=365;
const MAX_ROWS=5000;

/**
 * Payment reconciliation report for operators.
 *
 * Read-only: it compares the provider-verified receipts we already hold against
 * order state, so it costs no provider calls and cannot mutate a payment.
 */
export function registerAdminReconciliationRoutes(app,{db,adminAuth,adminRateLimit=(req,res,next)=>next()}) {
  app.get("/api/admin/reconciliation/payments",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission(RECONCILE_PERMISSION),async(req,res)=>{
    try{
      const requested=Number(req.query?.windowDays);
      const windowDays=Number.isInteger(requested)&&requested>0&&requested<=MAX_WINDOW_DAYS?requested:DEFAULT_WINDOW_DAYS;
      const cutoff=new Date(Date.now()-windowDays*24*60*60*1000).toISOString();
      const database=await db();
      const [orders,events]=await Promise.all([
        database.collection("orders").find({paymentProvider:"alatpay",createdAt:{$gte:cutoff}}).limit(MAX_ROWS)
          .project({_id:0,id:1,storeId:1,total:1,paymentStatus:1,paymentProvider:1,paymentTransactionId:1,paymentInitializedAt:1,createdAt:1,updatedAt:1}).toArray(),
        database.collection("payment_events").find({receivedAt:{$gte:cutoff}}).limit(MAX_ROWS)
          .project({_id:0,orderId:1,transactionId:1,verifiedStatus:1,verifiedAmount:1,verifiedCurrency:1,receivedAt:1}).toArray()
      ]);
      const report=reconcilePayments({orders,events,now:Date.now()});
      res.setHeader("Cache-Control","no-store");
      return res.json({...report,windowDays,truncated:orders.length>=MAX_ROWS||events.length>=MAX_ROWS});
    }catch(error){
      console.error("Payment reconciliation failed:",error?.message||error);
      return res.status(500).json({error:"Unable to build the reconciliation report."});
    }
  });
}
