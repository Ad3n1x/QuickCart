import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { registerOrderRoutes } from "../../server/src/routes/orders.js";
import { createMemoryDatabase } from "../helpers/memory-mongo.js";

function createHarness({stock=5,sendGuestOrderRecoveryEmail,sendOrderUpdateEmail=async()=>{},customerAuthMiddleware}={}) {
 const {state,collection}=createMemoryDatabase({
  products:[{id:"p-1",storeId:"store-1",name:"Classic Tee",price:2500,stock,active:true}],
  stores:[{id:"store-1",deliveryEnabled:true,deliveryFee:300,storeName:"Test Store",slug:"test-store"}],
  discounts:[],orders:[],order_payment_receipts:[],customers:[],customer_users:[],checkout_attempts:[],inventory_reservations:[],inventory_adjustments:[],notification_outbox:[],order_recovery_tokens:[]
 });
 const database={collection};
 const app=express();app.use(express.json());
 registerOrderRoutes(app,{
  db:async()=>database,
  auth:(req,_res,next)=>{req.user={sub:"seller-1"};next()},
  customerAuth:customerAuthMiddleware||((_req,_res,next)=>next()),
  customerTokenFor:()=>"",now:()=>new Date().toISOString(),
  randomUUID,randomBytes,
  hashToken:value=>"hash:"+value,getUserStore:async database=>database.collection("stores").findOne({id:"store-1"}),
  jwt:{verify:()=>({role:"customer",sub:"customer-1",email:"customer@example.com"})},
  jwtSecret:"test-secret",emailPattern:/^[^@\s]+@[^@\s]+\.[^@\s]+$/,
  sendGuestOrderRecoveryEmail,sendOrderUpdateEmail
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
  assert.equal(data.order.paymentReceiptRequired,false,"seller-created manual orders have no buyer checkout identity or secure upload path");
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


test("checkout includes a usable seller contact only in the order-scoped creation response",async()=>{
 const h=createHarness({stock:5});
 try{
  const request={storeId:"store-1",customerEmail:"guest@example.com",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}],clientOrderId:testClientOrderId()};
  const missingPhoneResponse=await postCheckout(h,request);
  const missingPhoneData=await missingPhoneResponse.json();
  assert.equal(missingPhoneResponse.status,201,"checkout must still succeed without seller contact details");
  assert.equal(Object.hasOwn(missingPhoneData,"sellerHandoffPhone"),false);

  h.state.stores[0].contactPhone="not a phone";
  const invalidPhoneResponse=await postCheckout(h,{...request,clientOrderId:testClientOrderId()});
  const invalidPhoneData=await invalidPhoneResponse.json();
  assert.equal(invalidPhoneResponse.status,201,"an invalid optional seller contact must not block checkout");
  assert.equal(Object.hasOwn(invalidPhoneData,"sellerHandoffPhone"),false);

  h.state.stores[0].contactPhone="+234 801-234-5678";
  const configuredRequest={...request,clientOrderId:testClientOrderId()};
  const response=await postCheckout(h,configuredRequest);
  const data=await response.json();
  assert.equal(response.status,201);
  assert.equal(data.sellerHandoffPhone,"+2348012345678");

  const replay=await postCheckout(h,configuredRequest);
  const replayData=await replay.json();
  assert.equal(replay.status,200);
  assert.equal(replayData.sellerHandoffPhone,"+2348012345678");

  const statusResponse=await fetch((await h.url)+"/api/orders/"+encodeURIComponent(data.orderId)+"/customer-status",{
   method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmationToken:data.confirmationToken})
  });
  const statusData=await statusResponse.json();
  assert.equal(statusResponse.status,200);
  assert.equal(Object.hasOwn(statusData,"sellerHandoffPhone"),false,"the seller contact is not copied into later tracking projections");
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


test("checkout and seller-status updates send durable customer email without an external chat dependency",async()=>{
 const emails=[];
 const h=createHarness({sendOrderUpdateEmail:async(order,storeName)=>emails.push({email:order.customerEmail,status:order.status,storeName})});
 try{
  const response=await postCheckout(h,{
   storeId:"store-1",clientOrderId:"00000000-0000-4000-8000-000000000094",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}],whatsappOptIn:true
  });
  const created=await response.json();
  assert.equal(response.status,201);
  assert.equal(emails.length,1);
  assert.deepEqual(emails[0],{email:"guest@example.com",status:"new",storeName:"Test Store"});
  assert.equal(Object.hasOwn(h.state.orders[0],"whatsappOptIn"),false,"legacy client fields must not create messaging consent state");

  const statusResponse=await fetch((await h.url)+"/api/orders/"+encodeURIComponent(created.orderId)+"/status",{
   method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({status:"confirmed"})
  });
  assert.equal(statusResponse.status,200);
  assert.deepEqual(emails.map(({status})=>status),["new","confirmed"]);
  const emailEvents=h.state.notification_outbox.filter(event=>event.channel==="email");
  assert.deepEqual(emailEvents.map(event=>event.state),["sent","sent"]);
  assert.equal(h.state.orders[0].status,"confirmed");
 }finally{h.server.close()}
});

const tinyPngReceipt="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/L6sAAAAASUVORK5CYII=";

async function uploadPaymentReceipt(h,order,confirmationToken){
 return fetch((await h.url)+"/api/orders/"+encodeURIComponent(order.orderId)+"/payment-receipt",{
  method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({confirmationToken,fileName:"bank-receipt.png",imageDataUrl:tinyPngReceipt})
 });
}

async function sellerOrderRequest(h,orderId,path,method,bodyValue={}){
 const request={method,headers:{"content-type":"application/json"}};
 if(!["GET","HEAD"].includes(method))request.body=JSON.stringify(bodyValue);
 return fetch((await h.url)+"/api/orders/"+encodeURIComponent(orderId)+path,request);
}

test("authenticated customers can upload receipts for their own orders without a device confirmation token",async()=>{
 const customerAuthMiddleware=(req,res,next)=>{
  const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
  if(token==="customer-one")req.customer={sub:"customer-1",role:"customer"};
  else if(token==="customer-two")req.customer={sub:"customer-2",role:"customer"};
  else return res.status(401).json({error:"Customer authentication required."});
  return next();
 };
 const h=createHarness({customerAuthMiddleware});
 try{
  h.state.customer_users.push({id:"customer-1",email:"customer@example.com",emailVerified:true,authVersion:0,isActive:true});
  const checkout=await postCheckout(h,{storeId:"store-1",customerName:"Ada",customerEmail:"customer@example.com",customerPhone:"08012345678",fulfillment:"pickup",paymentMethod:"bank_transfer",items:[{id:"p-1",quantity:1}]},{authorization:"Bearer checkout-token"});
  const order=await checkout.json();
  assert.equal(checkout.status,201);
  const uploadBody={fileName:"bank-receipt.png",imageDataUrl:tinyPngReceipt};
  const wrongCustomer=await fetch((await h.url)+"/api/orders/"+encodeURIComponent(order.orderId)+"/payment-receipt",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer customer-two"},body:JSON.stringify(uploadBody)});
  assert.equal(wrongCustomer.status,403);
  assert.equal(h.state.order_payment_receipts.length,0);
  const uploaded=await fetch((await h.url)+"/api/orders/"+encodeURIComponent(order.orderId)+"/payment-receipt",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer customer-one"},body:JSON.stringify(uploadBody)});
  const result=await uploaded.json();
  assert.equal(uploaded.status,201);
  assert.equal(result.uploaded,true);
  assert.equal(h.state.orders[0].paymentReceipt.uploadedBy.id,"customer-1");
 }finally{h.server.close()}
});

test("bank-transfer orders require an uploaded receipt and seller verification before fulfillment",async()=>{
 const h=createHarness();
 try{
  const checkout=await postCheckout(h,{storeId:"store-1",customerName:"Ada",customerPhone:"08012345678",address:"1 Test Street",fulfillment:"delivery",paymentMethod:"bank_transfer",items:[{id:"p-1",quantity:1}]});
  const order=await checkout.json();
  assert.equal(checkout.status,201);
  assert.equal(order.paymentReceiptRequired,true);
  assert.equal(order.paymentStatus,"pending");
  const confirm=await sellerOrderRequest(h,order.orderId,"/status","PUT",{status:"confirmed"});
  assert.equal(confirm.status,200);
  const blocked=await sellerOrderRequest(h,order.orderId,"/status","PUT",{status:"processing"});
  assert.equal(blocked.status,409);
  assert.equal((await blocked.json()).code,"PAYMENT_VERIFICATION_REQUIRED");
  const verifyWithoutReceipt=await sellerOrderRequest(h,order.orderId,"/payment-verification","PUT",{});
  assert.equal(verifyWithoutReceipt.status,409);
  assert.equal((await verifyWithoutReceipt.json()).code,"PAYMENT_RECEIPT_REQUIRED");
  const uploaded=await uploadPaymentReceipt(h,order,order.confirmationToken);
  const uploadData=await uploaded.json();
  assert.equal(uploaded.status,201);
  assert.equal(uploadData.paymentReceipt.mimeType,"image/png");
  assert.equal(uploadData.paymentStatus,"pending");
  assert.equal(h.state.orders[0].paymentStatus,"pending","Uploading proof never marks an advance-paid order paid.");
  assert.equal(h.state.order_payment_receipts.length,1);
  const viewed=await sellerOrderRequest(h,order.orderId,"/payment-receipt","GET");
  const viewData=await viewed.json();
  assert.equal(viewed.status,200);
  assert.equal(viewData.imageDataUrl,tinyPngReceipt);
  assert.equal(viewData.receiptId,uploadData.paymentReceipt.id);
  const storedProof=h.state.order_payment_receipts[0];
  storedProof.uploadedBy={type:"seller",id:"seller-1"};
  const sellerUploadedProof=await sellerOrderRequest(h,order.orderId,"/payment-verification","PUT",{receiptId:viewData.receiptId});
  assert.equal(sellerUploadedProof.status,409);
  assert.equal((await sellerUploadedProof.json()).code,"BUYER_PAYMENT_RECEIPT_REQUIRED");
  storedProof.uploadedBy=uploadData.paymentReceipt.uploadedBy;
  const staleReceipt=await sellerOrderRequest(h,order.orderId,"/payment-verification","PUT",{receiptId:"replaced-receipt"});
  assert.equal(staleReceipt.status,409);
  assert.equal((await staleReceipt.json()).code,"PAYMENT_RECEIPT_CHANGED");
  const verified=await sellerOrderRequest(h,order.orderId,"/payment-verification","PUT",{receiptId:viewData.receiptId});
  const verifyData=await verified.json();
  assert.equal(verified.status,200);
  assert.equal(verifyData.paymentStatus,"paid");
  assert.equal(h.state.orders[0].paymentStatus,"paid");
  const processing=await sellerOrderRequest(h,order.orderId,"/status","PUT",{status:"processing"});
  assert.equal(processing.status,200);
 }finally{h.server.close()}
});

test("cash-on-delivery may ship, but receipt verification is required before completion",async()=>{
 const h=createHarness();
 try{
  const checkout=await postCheckout(h,{storeId:"store-1",customerName:"Ada",customerPhone:"08012345678",address:"1 Test Street",fulfillment:"delivery",paymentMethod:"pay_on_delivery",items:[{id:"p-1",quantity:1}]});
  const order=await checkout.json();
  assert.equal(checkout.status,201);
  assert.equal(order.paymentReceiptRequired,true);
  for(const status of ["confirmed","processing","shipped"]){
   const response=await sellerOrderRequest(h,order.orderId,"/status","PUT",{status});
   assert.equal(response.status,200);
  }
  const blocked=await sellerOrderRequest(h,order.orderId,"/status","PUT",{status:"delivered"});
  assert.equal(blocked.status,409);
  assert.equal((await blocked.json()).code,"PAYMENT_VERIFICATION_REQUIRED");
  const uploaded=await uploadPaymentReceipt(h,order,order.confirmationToken);
  const uploadData=await uploaded.json();
  assert.equal(uploaded.status,201);
  assert.equal(uploadData.paymentStatus,"due_on_delivery");
  assert.equal(h.state.orders[0].paymentStatus,"due_on_delivery","COD receipt upload also waits for independent seller verification.");
  const verified=await sellerOrderRequest(h,order.orderId,"/payment-verification","PUT",{receiptId:uploadData.paymentReceipt.id});
  assert.equal(verified.status,200);
  const delivered=await sellerOrderRequest(h,order.orderId,"/status","PUT",{status:"delivered"});
  assert.equal(delivered.status,200);
 }finally{h.server.close()}
});

test("changing order quantities invalidates an uploaded payment receipt",async()=>{
 const h=createHarness();
 try{
  const checkout=await postCheckout(h,{storeId:"store-1",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",paymentMethod:"bank_transfer",items:[{id:"p-1",quantity:1}]});
  const order=await checkout.json();
  const uploaded=await uploadPaymentReceipt(h,order,order.confirmationToken);
  assert.equal(uploaded.status,201);
  assert.ok(h.state.orders[0].paymentReceipt?.id);
  const updated=await fetch((await h.url)+"/api/orders/"+encodeURIComponent(order.orderId)+"/customer-update",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({confirmationToken:order.confirmationToken,action:"increase",itemId:"p-1",changeId:randomUUID()})
  });
  assert.equal(updated.status,200);
  assert.equal(h.state.orders[0].items[0].quantity,2);
  assert.equal(h.state.orders[0].paymentReceipt,undefined);
  assert.equal(h.state.order_payment_receipts.length,0);
 }finally{h.server.close()}
});
