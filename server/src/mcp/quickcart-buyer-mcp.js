import { hash } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import * as z from "zod/v4";
import { ensureLegacyOrderInventoryReservations, releaseOrderInventory } from "../services/inventory.js";
import { CUSTOMER_CANCELABLE_ORDER_STATUSES, CUSTOMER_CANCELLATION_LOCKED_PAYMENT_STATUSES, isCustomerOrderCancellationEligible } from "../utils/order-cancellation-policy.js";

const TOKEN_TTL_DAYS=90;
const MAX_ACTIVE_TOKENS=3;
const BUYER_SCOPES=["quickcart:buyer:profile","quickcart:buyer:profile:write","quickcart:buyer:addresses:write","quickcart:buyer:orders","quickcart:buyer:orders:write","quickcart:buyer:marketplace","quickcart:buyer:checkout:prepare"];
const digest=value=>hash("sha256", String(value), "hex");
const routeGuard=rateLimit({windowMs:60000,limit:1200,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});
const result=value=>({content:[{type:"text",text:JSON.stringify(value,null,2)}]});

export function registerQuickCartBuyerMcp(app,{db,customerAuth,randomUUID,randomBytes}){
 const collection="buyer_mcp_access_tokens";
 app.post("/api/customer/integrations/mcp-tokens",routeGuard,customerAuth,async(req,res)=>{
  try{
   const database=await db(),customer=await database.collection("customer_users").findOne({id:req.customer.sub,emailVerified:true},{projection:{_id:0,id:1}});
   if(!customer)return res.status(401).json({error:"Verified buyer account required.",code:"BUYER_ACCOUNT_UNAVAILABLE"});
   const tokens=database.collection(collection),active=await tokens.countDocuments({customerId:customer.id,revokedAt:{$exists:false},expiresAt:{$gt:new Date().toISOString()}});
   if(active>=MAX_ACTIVE_TOKENS)return res.status(409).json({error:"You already have three active buyer connections. Revoke one before creating another.",code:"BUYER_MCP_TOKEN_LIMIT"});
   const token="qc_buyer_mcp_"+randomBytes(32).toString("base64url"),createdAt=new Date(),expiresAt=new Date(createdAt.getTime()+TOKEN_TTL_DAYS*86400000).toISOString();
   const requested=Array.isArray(req.body?.scopes)?[...new Set(req.body.scopes)]:["quickcart:buyer:profile","quickcart:buyer:orders","quickcart:buyer:marketplace"];
   if(!requested.length||requested.some(scope=>!BUYER_SCOPES.includes(scope)))return res.status(400).json({error:"Select valid buyer permissions.",code:"BUYER_MCP_SCOPE_REQUIRED"});
   const record={id:randomUUID(),customerId:customer.id,name:String(req.body?.name||"QuickCart Buyer Connect").trim().slice(0,60)||"QuickCart Buyer Connect",tokenHash:digest(token),scopes:requested,authVersion:Number(req.customer.authVersion||0),createdAt:createdAt.toISOString(),expiresAt};
   await tokens.insertOne(record);
   res.status(201).json({id:record.id,name:record.name,token,scopes:record.scopes,expiresAt,warning:"This token is shown once. Store it in your MCP client's secure credentials."});
  }catch(error){console.error("Buyer MCP token creation failed:",error?.message||error);res.status(500).json({error:"Unable to create a buyer connection."})}
 });
 app.get("/api/customer/integrations/mcp-tokens",routeGuard,customerAuth,async(req,res)=>{
  try{const database=await db(),tokens=await database.collection(collection).find({customerId:req.customer.sub},{projection:{_id:0,tokenHash:0}}).sort({createdAt:-1}).limit(20).toArray();res.json({tokens})}
  catch(error){console.error(error);res.status(500).json({error:"Unable to load buyer connections."})}
 });
 app.delete("/api/customer/integrations/mcp-tokens/:id",routeGuard,customerAuth,async(req,res)=>{
  try{const database=await db(),updated=await database.collection(collection).updateOne({id:req.params.id,customerId:req.customer.sub,revokedAt:{$exists:false}},{$set:{revokedAt:new Date().toISOString()}});if(!updated.modifiedCount)return res.status(404).json({error:"Active buyer connection not found.",code:"BUYER_MCP_TOKEN_NOT_FOUND"});res.json({revoked:true,id:req.params.id})}
  catch(error){console.error(error);res.status(500).json({error:"Unable to revoke buyer connection."})}
 });
 const authenticate=async(req,res,next)=>{
  try{
   const bearer=String(req.headers.authorization||"").startsWith("Bearer ")?String(req.headers.authorization).slice(7).trim():"";
   if(!bearer.startsWith("qc_buyer_mcp_"))return res.status(401).json({error:"A buyer QuickCart Connect token is required.",code:"BUYER_MCP_AUTH_REQUIRED"});
   const database=await db(),record=await database.collection(collection).findOne({tokenHash:digest(bearer),revokedAt:{$exists:false},expiresAt:{$gt:new Date().toISOString()},scopes:{$in:BUYER_SCOPES}});
   if(!record)return res.status(401).json({error:"Buyer token is invalid, expired or revoked.",code:"BUYER_MCP_INVALID_TOKEN"});
   const customer=await database.collection("customer_users").findOne({id:record.customerId},{projection:{_id:0,id:1,email:1,emailVerified:1,authVersion:1,isActive:1,disabled:1,suspendedAt:1,deletedAt:1,status:1}});
   const unavailable=!customer||customer.emailVerified!==true||customer.isActive===false||customer.disabled===true||Boolean(customer.suspendedAt)||Boolean(customer.deletedAt)||Boolean(customer.status&&customer.status!=="active");
   if(unavailable||Number(record.authVersion||0)!==Number(customer.authVersion||0))return res.status(401).json({error:"The buyer account is unavailable or this connection has been revoked. Reconnect QuickCart Connect.",code:"BUYER_MCP_ACCOUNT_UNAVAILABLE"});
   await database.collection(collection).updateOne({id:record.id},{$set:{lastUsedAt:new Date().toISOString()}});
   req.auth={token:bearer,clientId:record.id,scopes:record.scopes,extra:{customerId:customer.id,email:customer.email}};
   next();
  }catch(error){console.error("Buyer MCP authentication failed:",error?.message||error);res.status(503).json({error:"Buyer Connect is temporarily unavailable.",code:"BUYER_MCP_AUTH_UNAVAILABLE"})}
 };
 const handler=createMcpHandler(({authInfo})=>{
  const customerId=authInfo?.extra?.customerId,email=String(authInfo?.extra?.email||"").toLowerCase(),granted=new Set(authInfo?.scopes||[]),allows=scope=>granted.has(scope);
  const server=new McpServer({name:"quickcart-buyer-connect",version:"1.0.0"},{capabilities:{tools:{}}});
  if(allows("quickcart:buyer:profile")) server.registerTool("quickcart_buyer_profile",{title:"Get buyer profile",description:"Read the authenticated buyer's own QuickCart profile.",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async()=>{
   const database=await db(),customer=await database.collection("customer_users").findOne({id:customerId,emailVerified:true},{projection:{_id:0,id:1,name:1,email:1,phone:1,createdAt:1}});
   if(!customer)throw new Error("Buyer account is no longer available.");
   return result({customer});
  });
  if(allows("quickcart:buyer:orders")) server.registerTool("quickcart_buyer_order_history",{title:"Get buyer order history",description:"Read the authenticated buyer's own order history. Delivery addresses, phone numbers and order confirmation secrets are excluded.",inputSchema:z.object({limit:z.number().int().min(1).max(50).optional().default(20)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({limit})=>{
   const database=await db(),orders=await database.collection("orders").find({$or:[{customerId},{customerEmail:email}]},{projection:{_id:0,id:1,storeId:1,items:1,subtotal:1,deliveryFee:1,discount:1,total:1,status:1,paymentStatus:1,fulfillment:1,createdAt:1,updatedAt:1}}).sort({createdAt:-1}).limit(limit).toArray();
   const storeIds=[...new Set(orders.map(order=>order.storeId).filter(Boolean))],stores=await database.collection("stores").find({id:{$in:storeIds}},{projection:{_id:0,id:1,storeName:1,slug:1}}).toArray(),storeMap=new Map(stores.map(store=>[store.id,store]));
   return result({count:orders.length,orders:orders.map(order=>({...order,store:storeMap.get(order.storeId)||null}))});
  });
  if(allows("quickcart:buyer:marketplace")) server.registerTool("quickcart_marketplace_search",{title:"Search marketplace products",description:"Find currently active products in the public QuickCart marketplace.",inputSchema:z.object({search:z.string().trim().max(100).optional(),limit:z.number().int().min(1).max(30).optional().default(15)}),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async({search,limit})=>{
   const database=await db(),filter={active:{$ne:false}};if(search)filter.name={$regex:search.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),$options:"i"};
   const products=await database.collection("products").find(filter,{projection:{_id:0,id:1,storeId:1,name:1,description:1,price:1,stock:1,category:1,imageUrl:1}}).sort({createdAt:-1}).limit(limit).toArray();
   const storeIds=[...new Set(products.map(product=>product.storeId))],stores=await database.collection("stores").find({id:{$in:storeIds}},{projection:{_id:0,id:1,storeName:1,slug:1}}).toArray(),storeMap=new Map(stores.map(store=>[store.id,store]));
   return result({count:products.length,products:products.map(product=>({...product,store:storeMap.get(product.storeId)||null}))});
  });
  if(allows("quickcart:buyer:checkout:prepare")) server.registerTool("quickcart_prepare_checkout",{
   title:"Prepare a checkout quote",
   description:"Build a read-only checkout quote for one store. Checks active products, stock, fulfilment availability and estimated total. Does not create an order, reserve stock, submit checkout, contact the seller or initiate payment. The buyer must complete checkout in QuickCart.",
   inputSchema:z.object({items:z.array(z.object({productId:z.string().min(1),quantity:z.number().int().min(1).max(50)})).min(1).max(30),fulfillment:z.enum(["pickup","delivery"]).default("pickup")}),
   annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}
  },async({items,fulfillment})=>{
   const database=await db(),ids=[...new Set(items.map(item=>item.productId))];
   const products=await database.collection("products").find({id:{$in:ids},active:{$ne:false}},{projection:{_id:0,id:1,storeId:1,name:1,price:1,stock:1}}).toArray();
   if(products.length!==ids.length)throw new Error("One or more products are unavailable.");
   const storeIds=[...new Set(products.map(product=>product.storeId))];
   if(storeIds.length!==1)throw new Error("Prepare a separate checkout for each store.");
   const store=await database.collection("stores").findOne({id:storeIds[0]},{projection:{_id:0,id:1,storeName:1,deliveryEnabled:1,deliveryFee:1}});
   if(!store)throw new Error("Store is unavailable.");
   if(fulfillment==="delivery"&&store.deliveryEnabled===false)throw new Error("This store does not offer delivery.");
   const lines=items.map(item=>{const product=products.find(row=>row.id===item.productId);if(Number(product.stock)<item.quantity)throw new Error(product.name+" does not have enough stock.");return {productId:product.id,name:product.name,unitPrice:Number(product.price||0),quantity:item.quantity,lineTotal:Math.round(Number(product.price||0)*item.quantity*100)/100};});
   const subtotal=Math.round(lines.reduce((sum,line)=>sum+line.lineTotal,0)*100)/100,deliveryFee=fulfillment==="delivery"?Math.max(0,Number(store.deliveryFee||0)):0;
   return result({quoteOnly:true,store:{id:store.id,name:store.storeName||"QuickCart Store"},items:lines,fulfillment,subtotal,deliveryFee,estimatedTotal:Math.round((subtotal+deliveryFee)*100)/100,currency:"NGN",nextStep:"Review this quote, then complete checkout yourself in the QuickCart marketplace. No order has been placed and no payment has been initiated."});
  });

  if(allows("quickcart:buyer:profile:write")) server.registerTool("quickcart_update_buyer_profile",{
   title:"Update buyer profile",
   description:"Update only the authenticated buyer's own display name and Nigerian phone number. Email, password and verification status cannot be changed through MCP.",
   inputSchema:z.object({name:z.string().trim().min(2).max(60).optional(),phone:z.string().trim().regex(/^(?:\\+234|234|0)[789][01]\\d{8}$/).optional(),confirm:z.literal(true)}),
   annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}
  },async({name,phone})=>{
   if(name===undefined&&phone===undefined)throw new Error("Provide a name or phone number to update.");
   const patch={updatedAt:new Date().toISOString()};if(name!==undefined)patch.name=name;if(phone!==undefined)patch.phone=phone;
   const database=await db(),updated=await database.collection("customer_users").findOneAndUpdate({id:customerId,emailVerified:true},{$set:patch},{returnDocument:"after",projection:{_id:0,id:1,name:1,email:1,phone:1}});
   const customer=updated?.value||updated;
   if(!customer)throw new Error("Buyer account is no longer available.");
   return result({updated:true,customer});
  });
  if(allows("quickcart:buyer:addresses:write")) server.registerTool("quickcart_manage_saved_addresses",{
   title:"Manage saved delivery addresses",
   description:"Add, update, delete or set the default delivery address on the authenticated buyer's own account. Maximum 10 saved addresses. Does not place an order.",
   inputSchema:z.object({
    action:z.enum(["add","update","delete","set_default"]),
    addressId:z.string().optional(),
    label:z.string().trim().min(1).max(30).optional(),
    recipientName:z.string().trim().min(2).max(60).optional(),
    phone:z.string().trim().regex(/^(?:\\+234|234|0)[789][01]\\d{8}$/).optional(),
    address:z.string().trim().min(5).max(250).optional(),
    city:z.string().trim().min(2).max(60).optional(),
    state:z.string().trim().min(2).max(60).optional(),
    isDefault:z.boolean().optional(),
    confirm:z.literal(true)
   }),
   annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}
  },async(input)=>{
   const database=await db(),customers=database.collection("customer_users"),customer=await customers.findOne({id:customerId,emailVerified:true},{projection:{_id:0,savedAddresses:1}});
   if(!customer)throw new Error("Buyer account is no longer available.");
   let addresses=Array.isArray(customer.savedAddresses)?customer.savedAddresses:[];
   if(input.action==="add"){
    if(addresses.length>=10)throw new Error("You can save up to 10 delivery addresses.");
    if(!input.recipientName||!input.phone||!input.address||!input.city||!input.state)throw new Error("Recipient name, phone, street address, city and state are required.");
    const id= randomUUID();
    const entry={id,label:input.label||"Address",recipientName:input.recipientName,phone:input.phone,address:input.address,city:input.city,state:input.state,isDefault:input.isDefault===true,createdAt:new Date().toISOString()};
    if(!addresses.length||entry.isDefault)addresses=addresses.map(item=>({...item,isDefault:false}));
    addresses.push(entry);
   }else{
    const index=addresses.findIndex(item=>item.id===input.addressId);
    if(index<0)throw new Error("Saved address not found.");
    if(input.action==="delete")addresses=addresses.filter(item=>item.id!==input.addressId);
    if(input.action==="set_default")addresses=addresses.map(item=>({...item,isDefault:item.id===input.addressId}));
    if(input.action==="update"){
     const current=addresses[index],next={...current};
     for(const key of ["label","recipientName","phone","address","city","state"])if(input[key]!==undefined)next[key]=input[key];
     if(input.isDefault===true)addresses=addresses.map(item=>({...item,isDefault:false}));
     next.isDefault=input.isDefault===undefined?current.isDefault:input.isDefault;
     addresses[index]=next;
    }
   }
   if(addresses.length&&!addresses.some(item=>item.isDefault))addresses[0]={...addresses[0],isDefault:true};
   await customers.updateOne({id:customerId,emailVerified:true},{$set:{savedAddresses:addresses,updatedAt:new Date().toISOString()}});
   return result({updated:true,addresses});
  });
  if(allows("quickcart:buyer:orders:write")) server.registerTool("quickcart_cancel_order",{
   title:"Cancel an eligible buyer order",
   description:"Cancel only the authenticated buyer's own order while its status is new or confirmed and payment is neither paid nor awaiting transfer confirmation. Restores reserved product stock. Requires confirm=true. Orders already being processed, dispatched, completed, paid or awaiting transfer confirmation must be handled with the seller; no refund is initiated.",
   inputSchema:z.object({orderId:z.string().min(1),confirm:z.literal(true)}),
   annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}
  },async({orderId})=>{
   const database=await db(),orders=database.collection("orders"),ownerFilter={$or:[{customerId},{customerEmail:email}]};
   const settleCancellation=async(current,replayed=true)=>{
    const deliveries=database.collection("deliveries");
    try{await deliveries.deleteMany({storeId:current.storeId,orderId:current.id})}catch(error){console.error("Buyer MCP cancelled-order delivery cleanup failed:",error?.code||error?.message||"unknown error")}
    if(current.inventoryReservationStatus==="released")return result({cancelled:true,orderId:current.id,status:"cancelled",stockRestored:true,inventoryReleasePending:false,refundInitiated:false,replayed:true,message:"The order was cancelled. No refund was initiated."});
    if(current.inventoryReservationStatus!=="release_pending")return result({cancelled:true,orderId:current.id,status:"cancelled",stockRestored:false,inventoryReleasePending:true,inventoryReconciliationRequired:true,refundInitiated:false,replayed:true,message:"The order is cancelled, but its inventory state cannot be safely inferred. Contact the seller."});
    try{
     await releaseOrderInventory(database,current.id,current.storeId);
     await orders.updateOne({id:current.id,storeId:current.storeId,status:"cancelled",inventoryReservationStatus:"release_pending"},{$set:{inventoryReservationStatus:"released",updatedAt:new Date().toISOString()}});
    }catch(error){console.error("Buyer MCP cancelled-order inventory release requires reconciliation:",error?.code||error?.message||"unknown error")}
    const fresh=await orders.findOne({id:current.id,storeId:current.storeId,...ownerFilter});
    const released=fresh?.inventoryReservationStatus==="released";
    return result({cancelled:true,orderId:current.id,status:"cancelled",stockRestored:released,inventoryReleasePending:!released,refundInitiated:false,replayed,message:released?"The order was cancelled. No refund was initiated.":"The order is cancelled, but stock restoration is pending reconciliation. Contact the seller."});
   };
   let order=await orders.findOne({id:orderId,...ownerFilter});
   if(!order)throw new Error("Order not found on this buyer account.");
   if(order.status==="cancelled")return settleCancellation(order);
   if(!isCustomerOrderCancellationEligible(order))throw new Error("This order can no longer be cancelled automatically. Contact the seller.");
   const legacy=await ensureLegacyOrderInventoryReservations(database,order);
   if(legacy.some(item=>item.missingProduct))throw new Error("Some product inventory needs reconciliation before this order can be cancelled. Contact the seller.");
   const updatedAt=new Date().toISOString(),changeId=randomUUID();
   const changed=await orders.updateOne({id:order.id,storeId:order.storeId,...ownerFilter,status:{$in:CUSTOMER_CANCELABLE_ORDER_STATUSES},items:order.items,paymentStatus:{$nin:CUSTOMER_CANCELLATION_LOCKED_PAYMENT_STATUSES},$and:[{$or:[{paymentInitializationLockId:{$exists:false}},{paymentInitializationLockExpiresAt:{$lte:updatedAt}}]},{$or:[{paymentProvider:{$ne:"alatpay"}},{paymentTransactionId:{$exists:false}},{paymentTransactionId:""},{paymentStatus:{$in:["failed","failure","expired","cancelled","canceled"]}}]}]},{$set:{status:"cancelled",inventoryReservationStatus:"release_pending",updatedAt},$push:{statusHistory:{status:"cancelled",at:updatedAt,actor:{type:"customer",id:customerId}},changeHistory:{changeId,action:"cancel",at:updatedAt,actor:{type:"customer",id:customerId},inventoryAdjustmentStatus:"pending"}}});
   if(!changed.modifiedCount){
    order=await orders.findOne({id:orderId,...ownerFilter});
    if(order?.status!=="cancelled")throw new Error("The order changed or can no longer be cancelled. Refresh the order status.");
    return settleCancellation(order,true);
   }
   order={...order,status:"cancelled",inventoryReservationStatus:"release_pending"};
   return settleCancellation(order,false);
  });
  return server;
 },{responseMode:"json"});
 const nodeHandler=toNodeHandler(handler);
 app.all("/buyer-mcp",routeGuard,authenticate,(req,res)=>void nodeHandler(req,res,req.body));
}
