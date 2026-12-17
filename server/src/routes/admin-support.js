import { rateLimit } from "express-rate-limit";
import { adminHasPermission, requireAdminPermission } from "../middleware/admin-permissions.js";

const adminRouteGuard=rateLimit({windowMs:60000,limit:1200,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});

const caseStatuses=new Set(["open","pending","resolved"]);
const casePriorities=new Set(["low","normal","high"]);
const cleanText=(value,max)=>String(value??"").trim().slice(0,max);
const maskEmail=value=>{
  const [local,domain]=String(value||"").split("@");
  return local&&domain?local.slice(0,1)+"***@"+domain:"";
};
const isOwner=admin=>Array.isArray(admin?.permissions)&&admin.permissions.includes("*");
// Case-scoped access: the scope is applied to the database query itself. Only the
// owner role sees every case; every other administrator only sees cases assigned to them.
const caseScope=admin=>isOwner(admin)?{}:{assignedTo:String(admin?.id||"")};
const publicCase=record=>({
  id:record.id,subject:record.subject,status:record.status,priority:record.priority,assignedTo:record.assignedTo,
  buyerId:record.buyerId||null,orderIds:Array.isArray(record.orderIds)?record.orderIds:[],messageCount:Number(record.messageCount||0),
  createdAt:record.createdAt||null,updatedAt:record.updatedAt||null
});

export function registerAdminSupportRoutes(app,{db,adminAuth,adminRateLimit=(req,res,next)=>next(),randomUUID}) {
  const audit=async(database,actor,action,targetId,details={})=>{
    try{await database.collection("admin_audit_events").insertOne({actorId:actor.id,actorEmail:actor.email,action,targetId,details,createdAt:new Date()});}
    catch(error){console.error("Admin support audit event could not be recorded.",error?.message||error);}
  };

  app.get("/api/admin/support/cases",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission("support:cases:read"),async(req,res)=>{
    try{
      const database=await db();
      const cases=await database.collection("support_cases").find({...caseScope(req.admin)}).sort({updatedAt:-1}).limit(50)
        .project({_id:0,id:1,subject:1,status:1,priority:1,assignedTo:1,buyerId:1,orderIds:1,messageCount:1,createdAt:1,updatedAt:1}).toArray();
      res.setHeader("Cache-Control","no-store");
      return res.json({cases,scope:isOwner(req.admin)?"all":"assigned",canReply:adminHasPermission(req.admin,"support:cases:reply")});
    }catch(error){console.error("Admin support case list failed:",error?.message||error);return res.status(500).json({error:"Unable to load support cases."});}
  });

  app.post("/api/admin/support/cases",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission("support:cases:reply"),async(req,res)=>{
    try{
      const subject=cleanText(req.body?.subject,160),message=cleanText(req.body?.message,2000);
      const buyerId=cleanText(req.body?.buyerId,120)||null;
      const orderIds=Array.isArray(req.body?.orderIds)?[...new Set(req.body.orderIds.map(id=>cleanText(id,120)).filter(Boolean))].slice(0,10):[];
      const requestedPriority=cleanText(req.body?.priority,20).toLowerCase();
      const priority=casePriorities.has(requestedPriority)?requestedPriority:"normal";
      if(subject.length<3||!message)return res.status(400).json({error:"Enter a case subject of at least three characters and an initial message."});
      if(orderIds.length&&!buyerId)return res.status(400).json({error:"Link a buyer account before attaching orders to a support case."});
      if(buyerId&&!adminHasPermission(req.admin,"buyers:read_limited"))return res.status(403).json({error:"Your administrator role does not permit linking buyer accounts.",code:"ADMIN_PERMISSION_DENIED"});
      if(orderIds.length&&!adminHasPermission(req.admin,"orders:read_limited"))return res.status(403).json({error:"Your administrator role does not permit linking orders.",code:"ADMIN_PERMISSION_DENIED"});
      const database=await db();
      if(buyerId){
        const buyer=await database.collection("customer_users").findOne({id:buyerId},{projection:{_id:0,id:1}});
        if(!buyer)return res.status(404).json({error:"Buyer account not found."});
      }
      if(orderIds.length){
        const owned=await database.collection("orders").countDocuments({id:{$in:orderIds},customerId:buyerId});
        if(owned!==orderIds.length)return res.status(400).json({error:"Every linked order must belong to the linked buyer."});
      }
      const now=new Date();
      const record={
        id:randomUUID(),subject,priority,status:"open",assignedTo:String(req.admin.id),createdBy:String(req.admin.id),
        buyerId,orderIds,
        messages:[{id:randomUUID(),authorId:String(req.admin.id),authorEmail:req.admin.email||"",authorRole:req.admin.role||"support",body:message,createdAt:now}],
        messageCount:1,createdAt:now,updatedAt:now
      };
      await database.collection("support_cases").insertOne(record);
      await audit(database,req.admin,"support.case.created",record.id,{priority,hasBuyer:Boolean(buyerId),orderCount:orderIds.length});
      res.setHeader("Cache-Control","no-store");
      return res.status(201).json({case:publicCase(record)});
    }catch(error){console.error("Admin support case creation failed:",error?.message||error);return res.status(500).json({error:"Unable to create the support case."});}
  });

  app.get("/api/admin/support/cases/:id",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission("support:cases:read"),async(req,res)=>{
    try{
      const database=await db();
      const record=await database.collection("support_cases").findOne({id:String(req.params.id||""),...caseScope(req.admin)});
      if(!record)return res.status(404).json({error:"Support case not found."});
      const context={};
      if(record.buyerId&&adminHasPermission(req.admin,"buyers:read_limited")){
        const buyer=await database.collection("customer_users").findOne({id:record.buyerId},{projection:{_id:0,id:1,name:1,email:1,emailVerified:1,status:1,isActive:1}});
        context.buyer=buyer?{id:buyer.id,name:buyer.name||"Buyer",email:maskEmail(buyer.email),emailVerified:buyer.emailVerified===true,status:buyer.status||"active"}:null;
      }
      if(record.buyerId&&Array.isArray(record.orderIds)&&record.orderIds.length&&adminHasPermission(req.admin,"orders:read_limited")){
        context.orders=await database.collection("orders").find({id:{$in:record.orderIds},customerId:record.buyerId}).limit(10)
          .project({_id:0,id:1,storeId:1,status:1,paymentStatus:1,total:1,fulfillment:1,createdAt:1}).toArray();
      }
      res.setHeader("Cache-Control","no-store");
      return res.json({case:record,context});
    }catch(error){console.error("Admin support case read failed:",error?.message||error);return res.status(500).json({error:"Unable to load the support case."});}
  });

  app.post("/api/admin/support/cases/:id/replies",adminRateLimit,adminRouteGuard,adminAuth,requireAdminPermission("support:cases:reply"),async(req,res)=>{
    try{
      const message=cleanText(req.body?.message,2000);
      if(!message)return res.status(400).json({error:"Enter a reply message."});
      const database=await db();
      const now=new Date();
      const reply={id:randomUUID(),authorId:String(req.admin.id),authorEmail:req.admin.email||"",authorRole:req.admin.role||"support",body:message,createdAt:now};
      const update={$push:{messages:reply},$inc:{messageCount:1},$set:{updatedAt:now}};
      const requestedStatus=cleanText(req.body?.status,20).toLowerCase();
      if(caseStatuses.has(requestedStatus))update.$set.status=requestedStatus;
      const result=await database.collection("support_cases").updateOne({id:String(req.params.id||""),...caseScope(req.admin)},update);
      if(!result.matchedCount)return res.status(404).json({error:"Support case not found."});
      await audit(database,req.admin,"support.case.replied",String(req.params.id),{status:update.$set.status||null});
      return res.status(201).json({reply,status:update.$set.status||null});
    }catch(error){console.error("Admin support case reply failed:",error?.message||error);return res.status(500).json({error:"Unable to send the support reply."});}
  });
}
