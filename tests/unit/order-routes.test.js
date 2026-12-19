import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { registerOrderRoutes } from "../../server/src/routes/orders.js";
import { createMemoryDatabase } from "../helpers/memory-mongo.js";

function createHarness({stock=5,sellerWhatsApp=false,sendWhatsAppTemplate,sendGuestOrderRecoveryEmail}={}) {
 const {state,collection}=createMemoryDatabase({
  products:[{id:"p-1",storeId:"store-1",name:"Classic Tee",price:2500,stock,active:true}],
  stores:[{id:"store-1",deliveryEnabled:true,deliveryFee:300,vendorPhone:sellerWhatsApp?"2347033455023":"",whatsappOrderNotificationsEnabled:sellerWhatsApp,storeName:"Test Store",slug:"test-store"}],
  discounts:[],orders:[],customers:[],customer_users:[],checkout_attempts:[],inventory_reservations:[],inventory_adjustments:[],notification_outbox:[],order_recovery_tokens:[],whatsapp_webhook_events:[]
 });
 state.events=state.whatsapp_webhook_events;
 const database={collection};
 const app=express();app.use(express.json());
 registerOrderRoutes(app,{
  db:async()=>database,
  auth:(req,_res,next)=>{req.user={sub:"seller-1"};next()},
  customerAuth:(_req,_res,next)=>next(),
  customerTokenFor:()=>"",now:()=>new Date().toISOString(),
  randomUUID,randomBytes,
  hashToken:value=>"hash:"+value,getUserStore:async()=>({id:"store-1",deliveryEnabled:true,deliveryFee:300}),
  jwt:{verify:()=>({role:"customer",sub:"customer-1",email:"customer@example.com"})},
  jwtSecret:"test-secret",emailPattern:/^[^@\s]+@[^@\s]+\.[^@\s]+$/,
  sendWhatsAppTemplate,sendGuestOrderRecoveryEmail,sendOrderUpdateEmail:async()=>{}
 });
 const server=app.listen(0);
 const url=new Promise(resolve=>server.once("listening",()=>resolve("http://127.0.0.1:"+server.address().port)));
 return {state,server,url};
}

let checkoutSequence=0;
function testClientOrderId(){return `00000000-0000-4000-8000-${String(++checkoutSequence).padStart(12,"0")}`}
async function postCheckout(h,request,{authorization=""}={}) {
 const payload={...request,clientOrderId:request.clientOrderId||testClientOrderId()};
 if(!authorization&&!payload.customerEmail)payload.customerEmail="guest@example.com";
 const headers={"content-type":"application/json",...(authorization?{authorization}:{})};
 const quoteResponse=await fetch((await h.url)+"/api/orders/quote",{method:"POST",headers,body:JSON.stringify(payload)});
 const quote=await quoteResponse.json();
 assert.equal(quoteResponse.status,200,"checkout fixture must first obtain a current server quote: "+JSON.stringify(quote));
 return fetch((await h.url)+"/api/orders",{method:"POST",headers,body:JSON.stringify({...payload,quoteVersion:quote.quoteVersion})});
}

test("manual catalogue order reserves stock and records the catalogue product",async()=>{
 const h=createHarness({stock:5});
 try{
  const response=await fetch((await h.url)+"/api/orders/manual",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   clientOrderId:randomUUID(),customerName:"Ada",customerPhone:"08012345678",items:[{name:"Classic Tee",price:2500,quantity:2}]
  })});
  const data=await response.json();
  assert.equal(response.status,201);
  assert.equal(h.state.products[0].stock,3);
  assert.equal(data.order.items[0].id,"p-1");
  assert.equal(data.order.items[0].inventoryTracked,true);
  assert.equal(h.state.orders.length,1);
 }finally{h.server.close()}
});

test("manual order refuses insufficient catalogue stock without creating an order",async()=>{
 const h=createHarness({stock:1});
 try{
  const response=await fetch((await h.url)+"/api/orders/manual",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   clientOrderId:randomUUID(),customerName:"Ada",customerPhone:"08012345678",items:[{name:"Classic Tee",price:2500,quantity:2}]
  })});
  assert.equal(response.status,409);
  assert.equal(h.state.products[0].stock,1);
  assert.equal(h.state.orders.length,0);
 }finally{h.server.close()}
});

test("custom one-off manual lines do not mutate catalogue inventory",async()=>{
 const h=createHarness({stock:5});
 try{
  const response=await fetch((await h.url)+"/api/orders/manual",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   clientOrderId:randomUUID(),customerName:"Ada",customerPhone:"08012345678",items:[{name:"Custom service",price:900,quantity:3}]
  })});
  const data=await response.json();
  assert.equal(response.status,201);
  assert.equal(h.state.products[0].stock,5);
  assert.equal(data.order.items[0].inventoryTracked,false);
 }finally{h.server.close()}
});


test("guest checkout creates an order without a customer account and reserves catalogue stock",async()=>{
 const h=createHarness({stock:5});
 try{
  const response=await postCheckout(h,{
   storeId:"store-1",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",paymentMethod:"pay_on_delivery",items:[{id:"p-1",quantity:2}]
  });
  const data=await response.json();
  assert.equal(response.status,201);
  assert.equal(data.guestCheckout,true);
  assert.ok(data.confirmationToken);
  assert.equal(h.state.products[0].stock,3);
  assert.equal(h.state.orders.length,1);
  assert.equal(h.state.orders[0].guestCheckout,true);
  assert.equal(h.state.orders[0].customerEmail,"guest@example.com");
 }finally{h.server.close()}
});


test("guest recovery emails a one-time link that restores order tracking and cannot be claimed twice",async()=>{
 const sent=[];
 const h=createHarness({sendGuestOrderRecoveryEmail:async(email,name,token)=>sent.push({email,name,token})});
 try{
  const checkoutResponse=await postCheckout(h,{storeId:"store-1",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]});
  assert.equal(checkoutResponse.status,201);
  const order=await checkoutResponse.json();
  assert.equal(sent[0].email,"guest@example.com");
  const requestResponse=await fetch((await h.url)+"/api/orders/guest-recovery/request",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email:"guest@example.com",phone:"08012345678"})});
  const requestData=await requestResponse.json();
  assert.equal(requestResponse.status,202);
  assert.match(requestData.message,/If matching guest orders were found/);
  assert.equal(sent.length,2);
  const token=sent.at(-1).token;
  const claim=await fetch((await h.url)+"/api/orders/guest-recovery/claim",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token})});
  const claimData=await claim.json();
  assert.equal(claim.status,200);
  assert.equal(claimData.orders.length,1);
  assert.equal(claimData.orders[0].orderId,order.orderId);
  assert.equal(claimData.orders[0].storeSlug,"test-store");
  assert.match(claimData.orders[0].confirmationToken,/^[a-f0-9]{64}$/i);
  const status=await fetch((await h.url)+"/api/orders/"+order.orderId+"/customer-status",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmationToken:claimData.orders[0].confirmationToken})});
  assert.equal(status.status,200);
  const replay=await fetch((await h.url)+"/api/orders/guest-recovery/claim",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token})});
  assert.equal(replay.status,404);
 }finally{h.server.close()}
});

test("checkout requires a UUID client id and a reviewed current quote before reserving inventory",async()=>{
 const h=createHarness();
 const payload={storeId:"store-1",customerEmail:"guest@example.com",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]};
 try{
  const missingId=await fetch((await h.url)+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
  const missingIdData=await missingId.json();
  assert.equal(missingId.status,400);
  assert.equal(missingIdData.code,"INVALID_IDEMPOTENCY_KEY");
  const missingQuote=await fetch((await h.url)+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...payload,clientOrderId:"00000000-0000-4000-8000-000000000094"})});
  const missingQuoteData=await missingQuote.json();
  assert.equal(missingQuote.status,428);
  assert.equal(missingQuoteData.code,"ORDER_QUOTE_REQUIRED");
  assert.equal(h.state.products[0].stock,5);
  assert.equal(h.state.orders.length,0);
 }finally{h.server.close()}
});

test("checkout returns a refreshed server quote when catalogue pricing changed after review",async()=>{
 const h=createHarness();
 const payload={storeId:"store-1",customerEmail:"guest@example.com",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]};
 try{
  const quoteResponse=await fetch((await h.url)+"/api/orders/quote",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
  const quote=await quoteResponse.json();
  assert.equal(quoteResponse.status,200);
  h.state.products[0].price=3000;
  const response=await fetch((await h.url)+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...payload,clientOrderId:"00000000-0000-4000-8000-000000000095",quoteVersion:quote.quoteVersion})});
  const data=await response.json();
  assert.equal(response.status,409);
  assert.equal(data.code,"ORDER_QUOTE_CHANGED");
  assert.equal(data.quote.total,3000);
  assert.equal(h.state.products[0].stock,5);
  assert.equal(h.state.checkout_attempts.length,0);
 }finally{h.server.close()}
});

test("guest order replay cannot disclose an existing confirmation token",async()=>{
 const h=createHarness();
 h.state.orders.push({
  id:"existing-order",storeId:"store-1",clientOrderId:"00000000-0000-4000-8000-000000000091",customerEmail:"guest@example.com",
  customerId:null,subtotal:2500,deliveryFee:0,discount:0,total:2500,
  customerConfirmationTokenHash:"hash:original-secret",status:"new"
 });
 try{
  const response=await postCheckout(h,{
   storeId:"store-1",clientOrderId:"00000000-0000-4000-8000-000000000091",customerEmail:"guest@example.com",
   customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]
  });
  const data=await response.json();
  assert.equal(response.status,409);
  assert.equal(data.code,"ORDER_ALREADY_EXISTS");
  assert.equal(data.confirmationToken,undefined);
  assert.equal(data.orderId,undefined);
 }finally{h.server.close()}
});

test("guest order confirmation tokens are random and not derived from client order identifiers",async()=>{
 const h=createHarness();
 try{
  const clientOrderId="00000000-0000-4000-8000-000000000092";
  const response=await postCheckout(h,{
   storeId:"store-1",clientOrderId,customerEmail:"guest@example.com",customerName:"Ada",
   customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]
  });
  const data=await response.json();
  assert.equal(response.status,201);
  assert.ok(data.confirmationToken);
  assert.notEqual(data.confirmationToken,"hash:predictable-client-keytest-secret");
 }finally{h.server.close()}
});

test("pickup orders can be marked picked up after being made ready",async()=>{
 const h=createHarness();
 h.state.orders.push({id:"pickup-1",storeId:"store-1",status:"ready",fulfillment:"pickup",items:[]});
 try{
  const response=await fetch((await h.url)+"/api/orders/pickup-1/status",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({status:"picked_up"})});
  const data=await response.json();
  assert.equal(response.status,200);
  assert.equal(data.status,"picked_up");
  assert.equal(h.state.orders[0].status,"picked_up");
 }finally{h.server.close()}
});

test("delivery orders cannot be marked picked up",async()=>{
 const h=createHarness();
 h.state.orders.push({id:"delivery-1",storeId:"store-1",status:"ready",fulfillment:"delivery",items:[]});
 try{
  const response=await fetch((await h.url)+"/api/orders/delivery-1/status",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({status:"picked_up"})});
  assert.equal(response.status,409);
  assert.equal(h.state.orders[0].status,"ready");
 }finally{h.server.close()}
});


test("customer delivery confirmation is conditional on the order's current tenant, status and token",async()=>{
 const h=createHarness();
 h.state.orders.push({id:"confirm-1",storeId:"store-1",status:"ready",fulfillment:"pickup",items:[],customerConfirmationTokenHash:"hash:valid-token"});
 try{
  const response=await fetch((await h.url)+"/api/orders/confirm-1/customer-confirm",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmationToken:"valid-token"})});
  const data=await response.json();
  assert.equal(response.status,200);
  assert.equal(data.confirmed,true);
  assert.equal(h.state.orders[0].status,"picked_up");
 }finally{h.server.close()}
});

test("customer delivery confirmation requires the seller to have shipped the order",async()=>{
 const h=createHarness();
 h.state.orders.push({id:"confirm-delivery",storeId:"store-1",status:"shipped",fulfillment:"delivery",items:[],customerConfirmationTokenHash:"hash:valid-token"});
 try{
  const response=await fetch((await h.url)+"/api/orders/confirm-delivery/customer-confirm",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmationToken:"valid-token"})});
  const data=await response.json();
  assert.equal(response.status,200);
  assert.equal(data.confirmed,true);
  assert.equal(h.state.orders[0].status,"delivered");
 }finally{h.server.close()}
});


test("marketplace checkout sends an approved WhatsApp order template to an opted-in seller",async()=>{
 const originalTemplate=process.env.WHATSAPP_SELLER_ORDER_TEMPLATE;
 process.env.WHATSAPP_SELLER_ORDER_TEMPLATE="quickcart_seller_new_order";
 const sent=[];
 const h=createHarness({sellerWhatsApp:true,sendWhatsAppTemplate:async payload=>{sent.push(payload);return {messageId:"wamid.seller-order",recipient:payload.to}}});
 try{
  const response=await postCheckout(h,{
   storeId:"store-1",clientOrderId:"00000000-0000-4000-8000-000000000093",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",paymentMethod:"seller_direct",items:[{id:"p-1",quantity:2}]
  });
  const data=await response.json();
  assert.equal(response.status,201);
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,"2347033455023");
  assert.equal(sent[0].name,"quickcart_seller_new_order");
  assert.deepEqual(sent[0].parameters,["Test Store",data.orderId,"Ada","5000"]);
  assert.equal(h.state.events[0].deliveryStatus,"sent");
  assert.equal(h.state.events[0].messageId,"wamid.seller-order");
 }finally{h.server.close();if(originalTemplate===undefined)delete process.env.WHATSAPP_SELLER_ORDER_TEMPLATE;else process.env.WHATSAPP_SELLER_ORDER_TEMPLATE=originalTemplate}
});

test("marketplace checkout never sends a seller WhatsApp alert without seller opt-in",async()=>{
 const originalTemplate=process.env.WHATSAPP_SELLER_ORDER_TEMPLATE;
 process.env.WHATSAPP_SELLER_ORDER_TEMPLATE="quickcart_seller_new_order";
 let calls=0;
 const h=createHarness({sellerWhatsApp:false,sendWhatsAppTemplate:async()=>{calls++;return {messageId:"wamid.unexpected"}}});
 try{
  const response=await postCheckout(h,{
   storeId:"store-1",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]
  });
  assert.equal(response.status,201);
  assert.equal(calls,0);
  assert.equal(h.state.events.length,0);
 }finally{h.server.close();if(originalTemplate===undefined)delete process.env.WHATSAPP_SELLER_ORDER_TEMPLATE;else process.env.WHATSAPP_SELLER_ORDER_TEMPLATE=originalTemplate}
});
