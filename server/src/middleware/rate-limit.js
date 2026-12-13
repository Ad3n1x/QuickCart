import { createHash } from "node:crypto";
const hash = value => createHash("sha256").update(String(value)).digest("hex");
const POLICIES = [
 {name:"auth",match:path=>/\/(?:login|register|verify|resend|otp)(?:\/|$)/i.test(path),limit:10,windowMs:600000},
 {name:"recovery",match:path=>/(?:forgot|password-reset|reset-password|account-password-recovery)/i.test(path),limit:5,windowMs:900000},
 {name:"checkout",match:path=>path==="/api/orders",limit:15,windowMs:600000},
 {name:"payment-init",match:path=>path==="/api/payments/alatpay",limit:8,windowMs:600000},
 {name:"customer-order-actions",match:path=>/^\/api\/orders\/[^/]+\/customer-(?:update|confirm|status|whatsapp-sent)$/i.test(path),limit:20,windowMs:600000},
 {name:"mcp",match:path=>["/mcp","/buyer-mcp","/developer-mcp"].includes(path),limit:60,windowMs:60000}
];
export function createDistributedRateLimiter({db,now=()=>Date.now()}){
 if(typeof db!=="function")throw new Error("Database access is required for distributed rate limiting.");
 return async function distributedRateLimiter(req,res,next){
  const policy=POLICIES.find(item=>item.match(req.path));if(!policy)return next();
  try{
   const timestamp=now(),window=Math.floor(timestamp/policy.windowMs),expireAt=new Date((window+3)*policy.windowMs);
   const identity=String(req.ip||req.socket?.remoteAddress||"unknown").slice(0,160),key=hash(policy.name+":"+identity);
   const counters=(await db()).collection("security_rate_limits");
   const result=await counters.findOneAndUpdate({key,window},{$inc:{count:1},$setOnInsert:{expireAt,policy:policy.name,createdAt:new Date(timestamp)}},{upsert:true,returnDocument:"after",projection:{count:1}});
   const count=Number(result?.value?.count??result?.count??0);
   if(count>policy.limit){const retryAfter=Math.max(1,Math.ceil(((window+1)*policy.windowMs-timestamp)/1000));res.setHeader("Retry-After",String(retryAfter));res.setHeader("RateLimit-Limit",String(policy.limit));res.setHeader("RateLimit-Remaining","0");return res.status(429).json({error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED",retryAfter});}
   res.setHeader("RateLimit-Limit",String(policy.limit));res.setHeader("RateLimit-Remaining",String(Math.max(0,policy.limit-count)));return next();
  }catch(error){console.error("Distributed rate limiter unavailable:",error?.message||error);return res.status(503).json({error:"Security controls are temporarily unavailable. Please retry.",code:"RATE_LIMIT_UNAVAILABLE"});}
 };
}
