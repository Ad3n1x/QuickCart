import { rateLimit } from "express-rate-limit";
import { requireAdminPermission } from "../middleware/admin-permissions.js";

const adminRouteGuard=rateLimit({windowMs:60000,limit:1200,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});

const REFUND_PERMISSION="refunds:manage";
const MAX_REFUNDS_PER_ORDER=20;
const cleanText=(value,max)=>String(value??"").trim().slice(0,max);
const money=value=>Math.round(Number(value||0)*100)/100;
const isMoney=value=>Number.isFinite(Number(value))&&Number(value)>0;
const refundStatusFor=(refundedTotal,total)=>refundedTotal<=0?"none":refundedTotal+0.001>=money(total)?"full":"partial";
const publicRefund=record=>({
  id:record.id,orderId:record.orderId,amount:record.amount,currency:record.currency||"NGN",
  providerRefundReference:record.providerRefundReference,reason:record.reason,note:record.note||"",
  status:record.status||"recorded",recordedBy:record.recordedBy?.email||null,createdAt:record.createdAt
});

/**
 * Refund records for orders paid through the provider.
 *
 * QuickCart does not move money: the provider dashboard is the system of record for the
 * refund itself. These endpoints record the operator-confirmed refund so the order history
 * is truthful, the totals cannot be over-refunded, and the action is attributable.
 */
export function registerAdminRefundRoutes(app,{db,adminAuth,adminRateLimit=(req,res,next)=>next(),randomUUID}) {
  const audit=async(database,actor,action,targetId,details={})=>{
    try{await database.collection("admin_audit_events").insertOne({actorId:actor.id,actorEmail:actor.email,action,targetId,details,createdAt:new Date()});}
    catch(error){console.error("Admin refund audit event could not be recorded.",error?.message||error);}
  };

  const orderFor=(database,orderId)=>database.collection("orders").findOne({id:String(orderId||"")},{projection:{_id:0,id:1,storeId:1,total:1,subtotal:1,paymentStatus:1,refundedTotal:1,refundStatus:1,currency:1}});

  app.get("/api/admin/refunds",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission(REFUND_PERMISSION),async(req,res)=>{
    try{
      const database=await db();
      const records=await database.collection("order_refunds").find({}).sort({createdAt:-1}).limit(50)
        .project({_id:0,id:1,orderId:1,amount:1,currency:1,providerRefundReference:1,reason:1,note:1,status:1,recordedBy:1,createdAt:1}).toArray();
      res.setHeader("Cache-Control","no-store");
      return res.json({refunds:records.map(publicRefund)});
    }catch(error){console.error("Admin refund list failed:",error?.message||error);return res.status(500).json({error:"Unable to load refund records."});}
  });

  app.get("/api/admin/orders/:id/refunds",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission(REFUND_PERMISSION),async(req,res)=>{
    try{
      const database=await db();
      const order=await orderFor(database,req.params.id);
      if(!order)return res.status(404).json({error:"Order not found."});
      const records=await database.collection("order_refunds").find({orderId:order.id}).sort({createdAt:-1})
        .project({_id:0,id:1,orderId:1,amount:1,currency:1,providerRefundReference:1,reason:1,note:1,status:1,recordedBy:1,createdAt:1}).toArray();
      const refundedTotal=money(records.reduce((sum,record)=>sum+Number(record.amount||0),0));
      res.setHeader("Cache-Control","no-store");
      return res.json({
        orderId:order.id,total:money(order.total),refundedTotal,remaining:money(Math.max(0,money(order.total)-refundedTotal)),
        refundStatus:refundStatusFor(refundedTotal,order.total),paymentStatus:order.paymentStatus||"pending",refunds:records.map(publicRefund)
      });
    }catch(error){console.error("Admin order refund history failed:",error?.message||error);return res.status(500).json({error:"Unable to load order refunds."});}
  });

  app.post("/api/admin/orders/:id/refunds",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission(REFUND_PERMISSION),async(req,res)=>{
    try{
      const amount=money(req.body?.amount);
      const providerRefundReference=cleanText(req.body?.providerRefundReference,120);
      const reason=cleanText(req.body?.reason,300);
      const note=cleanText(req.body?.note,500);
      if(!isMoney(amount))return res.status(400).json({error:"Enter a refund amount greater than zero."});
      if(providerRefundReference.length<3)return res.status(400).json({error:"Enter the provider's refund reference so this record can be reconciled."});
      if(reason.length<3)return res.status(400).json({error:"Enter a reason for the refund."});

      const database=await db();
      const order=await orderFor(database,req.params.id);
      if(!order)return res.status(404).json({error:"Order not found."});
      const refunds=database.collection("order_refunds");
      const existing=await refunds.find({orderId:order.id}).project({_id:0,amount:1}).toArray();
      const refundedTotal=money(existing.reduce((sum,record)=>sum+Number(record.amount||0),0));
      if(!existing.length&&order.paymentStatus!=="paid"){
        return res.status(409).json({error:"Only a paid order can be refunded. Confirm the payment settled before recording a refund.",code:"ORDER_NOT_PAID"});
      }
      if(existing.length>=MAX_REFUNDS_PER_ORDER){
        return res.status(409).json({error:"This order has reached the maximum number of recorded refunds. Reconcile it with the provider.",code:"REFUND_LIMIT"});
      }
      const remaining=money(money(order.total)-refundedTotal);
      if(amount>remaining){
        return res.status(409).json({error:"That refund exceeds the remaining refundable amount of "+remaining+".",code:"REFUND_EXCEEDS_TOTAL",remaining});
      }

      const record={
        id:randomUUID(),orderId:order.id,storeId:order.storeId||null,amount,currency:order.currency||"NGN",
        provider:"alatpay",providerRefundReference,reason,note,status:"recorded",
        recordedBy:{id:String(req.admin.id),email:req.admin.email||"",role:req.admin.role||""},
        createdAt:new Date()
      };
      try{
        await refunds.insertOne(record);
      }catch(error){
        if(error?.code===11000){
          return res.status(409).json({error:"A refund with that provider reference is already recorded for this order.",code:"REFUND_ALREADY_RECORDED"});
        }
        throw error;
      }

      // Optimistic concurrency on the value this request read, so two operators cannot
      // both refund against the same remaining balance.
      const nextTotal=money(refundedTotal+amount);
      const updated=await database.collection("orders").updateOne(
        {id:order.id,refundedTotal:order.refundedTotal??{$exists:false}},
        {$set:{refundedTotal:nextTotal,refundStatus:refundStatusFor(nextTotal,order.total),updatedAt:new Date()}}
      );
      if(!updated.modifiedCount){
        await refunds.deleteOne({id:record.id});
        return res.status(409).json({error:"Another refund was recorded for this order at the same time. Refresh and try again.",code:"REFUND_CONFLICT"});
      }

      await audit(database,req.admin,"order.refund.recorded",order.id,{refundId:record.id,amount,providerRefundReference});
      res.setHeader("Cache-Control","no-store");
      return res.status(201).json({
        refund:publicRefund(record),
        refundedTotal:nextTotal,
        remaining:money(Math.max(0,money(order.total)-nextTotal)),
        refundStatus:refundStatusFor(nextTotal,order.total),
        note:"This records an operator-confirmed provider refund. It does not move money; the provider dashboard remains the system of record."
      });
    }catch(error){console.error("Admin refund recording failed:",error?.message||error);return res.status(500).json({error:"Unable to record the refund."});}
  });
}
