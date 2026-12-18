import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { randomUUID } from "node:crypto";
import { registerOrderRoutes } from "../../server/src/routes/orders.js";

function createHarness({stock=5,sellerWhatsApp=false,sendWhatsAppTemplate}={}) {
 const state={
  products:[{id:"p-1",storeId:"store-1",name:"Classic Tee",price:2500,stock,active:true}],
  stores:[{id:"store-1",deliveryEnabled:true,deliveryFee:300,vendorPhone:sellerWhatsApp?"2347033455023":"",whatsappOrderNotificationsEnabled:sellerWhatsApp,storeName:"Test Store"}],discounts:[],orders:[],customers:[],events:[]
 };
 const products={
  find(filter){return {toArray:async()=>state.products.filter(p=>p.storeId===filter.storeId&&p.active===true)}},
  async updateOne(filter,update){
   const p=state.products.find(x=>x.id===filter.id&&x.storeId===filter.storeId&&x.active===true&&
    (filter.stock?.$gte===undefined||x.stock>=filter.stock.$gte));
   if(!p)return {modifiedCount:0};
   p.stock+=Number(update.$inc?.stock||0);
   return {modifiedCount:1};
  }
 };
 const orders={
  async insertOne(order){state.orders.push(structuredClone(order));return {insertedId:order.id}},
  async findOne(filter){return state.orders.find(x=>Object.entries(filter).every(([k,v])=>x[k]===v))||null},
  async updateOne(filter,update){const row=state.orders.find(x=>Object.entries(filter).every(([k,v])=>x[k]===v));if(!row)return {modifiedCount:0};Object.assign(row,update.$set||{});return {modifiedCount:1}}
 };
 const customers={async updateOne(filter,update){state.customers.push({filter,update});return {matchedCount:1,modifiedCount:1}}};
 const stores={async findOne(filter){return state.stores.find(x=>Object.entries(filter).every(([k,v])=>x[k]===v))||null}};
 const events={async findOne(filter){return state.events.find(x=>Object.entries(filter).every(([k,v])=>x[k]===v))||null},async insertOne(event){if(state.events.some(x=>x.eventKey===event.eventKey))throw Object.assign(new Error("duplicate"),{code:11000});state.events.push(structuredClone(event));return {insertedId:event.eventKey}},async updateOne(filter,update){const row=state.events.find(x=>Object.entries(filter).every(([k,v])=>x[k]===v));if(!row)return {matchedCount:0,modifiedCount:0};Object.assign(row,update.$set||{});return {matchedCount:1,modifiedCount:1}}};
 const discounts={async findOne(filter){return state.discounts.find(x=>Object.entries(filter).every(([k,v])=>x[k]===v))||null}};
 const database={collection(name){return ({products,orders,customers,stores,discounts,whatsapp_webhook_events:events})[name]}};
 const app=express();app.use(express.json());
 registerOrderRoutes(app,{
  db:async()=>database,
  auth:(req,_res,next)=>{req.user={sub:"seller-1"};next()},
  customerAuth:(_req,_res,next)=>next(),
  customerTokenFor:()=>"",now:()=>new Date().toISOString(),
  randomUUID,randomBytes:()=>Buffer.from("test-confirmation-token"),
  hashToken:value=>"hash:"+value,getUserStore:async()=>({id:"store-1",deliveryEnabled:true,deliveryFee:300}),
  jwt:{verify:()=>({role:"customer",sub:"customer-1",email:"customer@example.com"})},
  jwtSecret:"test-secret",emailPattern:/^[^@\s]+@[^@\s]+\.[^@\s]+$/,sendWhatsAppTemplate
 });
 const server=app.listen(0);
 const url=new Promise(resolve=>server.once("listening",()=>resolve("http://127.0.0.1:"+server.address().port)));
 return {state,server,url};
}

test("manual catalogue order reserves stock and records the catalogue product",async()=>{
 const h=createHarness({stock:5});
 try{
  const response=await fetch((await h.url)+"/api/orders/manual",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   customerName:"Ada",customerPhone:"08012345678",items:[{name:"Classic Tee",price:2500,quantity:2}]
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
   customerName:"Ada",customerPhone:"08012345678",items:[{name:"Classic Tee",price:2500,quantity:2}]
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
   customerName:"Ada",customerPhone:"08012345678",items:[{name:"Custom service",price:900,quantity:3}]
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
  const response=await fetch((await h.url)+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   storeId:"store-1",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",paymentMethod:"pay_on_delivery",items:[{id:"p-1",quantity:2}]
  })});
  const data=await response.json();
  assert.equal(response.status,201);
  assert.equal(data.guestCheckout,true);
  assert.ok(data.confirmationToken);
  assert.equal(h.state.products[0].stock,3);
  assert.equal(h.state.orders.length,1);
  assert.equal(h.state.orders[0].guestCheckout,true);
  assert.equal(h.state.orders[0].customerEmail,"");
 }finally{h.server.close()}
});


test("guest checkout retry with the same random request key recovers the order confirmation token",async()=>{
 const h=createHarness();
 const clientOrderId="8b5f3e21-9f64-4e9a-8c31-2a7f0c5d9e11";
 h.state.orders.push({id:"existing-order",storeId:"store-1",clientOrderId,customerEmail:"",customerId:null,subtotal:2500,deliveryFee:0,discount:0,total:2500,customerConfirmationTokenHash:"hash:original-secret",status:"new"});
 try{
  const response=await fetch((await h.url)+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({storeId:"store-1",clientOrderId,customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]})});
  const data=await response.json();
  assert.equal(response.status,200);assert.equal(data.orderId,"existing-order");assert.equal(data.replayed,true);assert.ok(data.confirmationToken);assert.equal(h.state.orders.length,1);assert.equal(h.state.orders[0].customerConfirmationTokenHash,"hash:"+data.confirmationToken);
 }finally{h.server.close()}
});

test("guest order replay with a predictable request key cannot disclose an existing confirmation token",async()=>{
 const h=createHarness();
 h.state.orders.push({id:"existing-order",storeId:"store-1",clientOrderId:"client-key-1",customerEmail:"guest@example.com",customerId:null,subtotal:2500,deliveryFee:0,discount:0,total:2500,customerConfirmationTokenHash:"hash:original-secret",status:"new"});
 try{
  const response=await fetch((await h.url)+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({storeId:"store-1",clientOrderId:"client-key-1",customerEmail:"guest@example.com",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]})});
  const data=await response.json();assert.equal(response.status,409);assert.equal(data.code,"ORDER_ALREADY_EXISTS");assert.equal(data.confirmationToken,undefined);assert.equal(data.orderId,undefined);
 }finally{h.server.close()}
});

test("guest order confirmation tokens are random and not derived from client order identifiers",async()=>{
 const h=createHarness();
 try{
  const response=await fetch((await h.url)+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   storeId:"store-1",clientOrderId:"predictable-client-key",customerName:"Ada",
   customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]
  })});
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
  const response=await fetch((await h.url)+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   storeId:"store-1",clientOrderId:"seller-alert-1",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",paymentMethod:"seller_direct",items:[{id:"p-1",quantity:2}]
  })});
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
  const response=await fetch((await h.url)+"/api/orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   storeId:"store-1",customerName:"Ada",customerPhone:"08012345678",fulfillment:"pickup",items:[{id:"p-1",quantity:1}]
  })});
  assert.equal(response.status,201);
  assert.equal(calls,0);
  assert.equal(h.state.events.length,0);
 }finally{h.server.close();if(originalTemplate===undefined)delete process.env.WHATSAPP_SELLER_ORDER_TEMPLATE;else process.env.WHATSAPP_SELLER_ORDER_TEMPLATE=originalTemplate}
});
