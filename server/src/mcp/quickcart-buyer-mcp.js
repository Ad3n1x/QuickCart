import { createHash } from "node:crypto";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import * as z from "zod/v4";

const TOKEN_TTL_DAYS=90;
const MAX_ACTIVE_TOKENS=3;
const BUYER_SCOPES=["quickcart:buyer:profile","quickcart:buyer:orders","quickcart:buyer:marketplace","quickcart:buyer:checkout:prepare"];
const LEGACY_SCOPE="quickcart:buyer:read";
const hash=value=>createHash("sha256").update(value).digest("hex");
const result=value=>({content:[{type:"text",text:JSON.stringify(value,null,2)}]});

export function registerQuickCartBuyerMcp(app,{db,customerAuth,randomUUID,randomBytes}){
 const collection="buyer_mcp_access_tokens";
 app.post("/api/customer/integrations/mcp-tokens",customerAuth,async(req,res)=>{
  try{
   const database=await db(),customer=await database.collection("customer_users").findOne({id:req.customer.sub,emailVerified:true},{projection:{_id:0,id:1}});
   if(!customer)return res.status(401).json({error:"Verified buyer account required.",code:"BUYER_ACCOUNT_UNAVAILABLE"});
   const tokens=database.collection(collection),active=await tokens.countDocuments({customerId:customer.id,revokedAt:{$exists:false},expiresAt:{$gt:new Date().toISOString()}});
   if(active>=MAX_ACTIVE_TOKENS)return res.status(409).json({error:"You already have three active buyer connections. Revoke one before creating another.",code:"BUYER_MCP_TOKEN_LIMIT"});
   const token="qc_buyer_mcp_"+randomBytes(32).toString("base64url"),createdAt=new Date(),expiresAt=new Date(createdAt.getTime()+TOKEN_TTL_DAYS*86400000).toISOString();
   const requested=Array.isArray(req.body?.scopes)?[...new Set(req.body.scopes.filter(scope=>BUYER_SCOPES.includes(scope)))]:BUYER_SCOPES.slice(0,3);
   if(!requested.length)return res.status(400).json({error:"Select at least one buyer permission.",code:"BUYER_MCP_SCOPE_REQUIRED"});
   const record={id:randomUUID(),customerId:customer.id,name:String(req.body?.name||"QuickCart Buyer Connect").trim().slice(0,60)||"QuickCart Buyer Connect",tokenHash:hash(token),scopes:requested,createdAt:createdAt.toISOString(),expiresAt};
   await tokens.insertOne(record);
   res.status(201).json({id:record.id,name:record.name,token,scopes:record.scopes,expiresAt,warning:"This token is shown once. Store it in your MCP client's secure credentials."});
  }catch(error){console.error("Buyer MCP token creation failed:",error?.message||error);res.status(500).json({error:"Unable to create a buyer connection."})}
 });
 app.get("/api/customer/integrations/mcp-tokens",customerAuth,async(req,res)=>{
  try{const database=await db(),tokens=await database.collection(collection).find({customerId:req.customer.sub},{projection:{_id:0,tokenHash:0}}).sort({createdAt:-1}).limit(20).toArray();res.json({tokens})}
  catch(error){console.error(error);res.status(500).json({error:"Unable to load buyer connections."})}
 });
 app.delete("/api/customer/integrations/mcp-tokens/:id",customerAuth,async(req,res)=>{
  try{const database=await db(),updated=await database.collection(collection).updateOne({id:req.params.id,customerId:req.customer.sub,revokedAt:{$exists:false}},{$set:{revokedAt:new Date().toISOString()}});if(!updated.modifiedCount)return res.status(404).json({error:"Active buyer connection not found.",code:"BUYER_MCP_TOKEN_NOT_FOUND"});res.json({revoked:true,id:req.params.id})}
  catch(error){console.error(error);res.status(500).json({error:"Unable to revoke buyer connection."})}
 });
 const authenticate=async(req,res,next)=>{
  try{
   const bearer=String(req.headers.authorization||"").startsWith("Bearer ")?String(req.headers.authorization).slice(7).trim():"";
   if(!bearer.startsWith("qc_buyer_mcp_"))return res.status(401).json({error:"A buyer QuickCart Connect token is required.",code:"BUYER_MCP_AUTH_REQUIRED"});
   const database=await db(),record=await database.collection(collection).findOne({tokenHash:hash(bearer),revokedAt:{$exists:false},expiresAt:{$gt:new Date().toISOString()},scopes:{$in:[...BUYER_SCOPES,LEGACY_SCOPE]}});
   if(!record)return res.status(401).json({error:"Buyer token is invalid, expired or revoked.",code:"BUYER_MCP_INVALID_TOKEN"});
   const customer=await database.collection("customer_users").findOne({id:record.customerId,emailVerified:true},{projection:{_id:0,id:1,email:1}});
   if(!customer)return res.status(401).json({error:"The buyer account is unavailable.",code:"BUYER_MCP_ACCOUNT_UNAVAILABLE"});
   await database.collection(collection).updateOne({id:record.id},{$set:{lastUsedAt:new Date().toISOString()}});
   req.auth={token:bearer,clientId:record.id,scopes:record.scopes,extra:{customerId:customer.id,email:customer.email}};
   next();
  }catch(error){console.error("Buyer MCP authentication failed:",error?.message||error);res.status(503).json({error:"Buyer Connect is temporarily unavailable.",code:"BUYER_MCP_AUTH_UNAVAILABLE"})}
 };
 const handler=createMcpHandler(({authInfo})=>{
  const customerId=authInfo?.extra?.customerId,email=String(authInfo?.extra?.email||"").toLowerCase(),granted=new Set(authInfo?.scopes||[]),legacy=granted.has(LEGACY_SCOPE),allows=scope=>legacy||granted.has(scope);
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
  return server;
 },{responseMode:"json"});
 const nodeHandler=toNodeHandler(handler);
 app.all("/buyer-mcp",authenticate,(req,res)=>void nodeHandler(req,res,req.body));
}
