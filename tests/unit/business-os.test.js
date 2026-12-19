import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {randomUUID} from "node:crypto";
import {registerBusinessOsRoutes} from "../../server/src/routes/business-os.js";

function harness(store={id:"store-a",userId:"seller-a"}){
 const records={businessExpenses:[],businessInvoices:[],businessSuppliers:[],stockMovements:[],purchaseOrders:[],deliveries:[],referralCodes:[],recommendationAudit:[],products:[],orders:[]};
 const matches=(row,filter)=>Object.entries(filter||{}).every(([key,value])=>{
  if(key==="$and")return value.every(clause=>matches(row,clause));
  if(key==="$or")return value.some(clause=>matches(row,clause));
  if(value&&typeof value==="object"&&!Array.isArray(value)){
   if("$exists" in value)return (row[key]!==undefined)===value.$exists;
   if("$lte" in value)return row[key]!==undefined&&row[key]<=value.$lte;
   if("$gte" in value)return row[key]!==undefined&&row[key]>=value.$gte;
   if("$ne" in value)return row[key]!==value.$ne;
   if("$in" in value)return value.$in.includes(row[key]);
  }
  return row[key]===value;
 });
 const db={collection(name){const rows=records[name]||(records[name]=[]);return {
  async insertOne(doc){if(name==="stockMovements"&&rows.some(x=>x.storeId===doc.storeId&&x.id===doc.id))throw Object.assign(new Error("Duplicate stock movement"),{code:11000});rows.push(structuredClone(doc));return {insertedId:doc.id}},
  async findOne(filter){return rows.find(x=>matches(x,filter))||null},
  find(filter={}){let selected=rows.filter(x=>matches(x,filter));return {sort(){return this},limit(){return this},project(){return this},async toArray(){return selected}}},
  async updateOne(filter,update){const row=rows.find(x=>matches(x,filter));if(!row)return {matchedCount:0,modifiedCount:0};Object.assign(row,update.$set||{});for(const [key,value] of Object.entries(update.$inc||{}))row[key]=(Number(row[key])||0)+Number(value);for(const [key,value] of Object.entries(update.$push||{}))(row[key]||(row[key]=[])).push(structuredClone(value));return {matchedCount:1,modifiedCount:1}},
  async deleteOne(filter){const index=rows.findIndex(x=>matches(x,filter));if(index<0)return {deletedCount:0};rows.splice(index,1);return {deletedCount:1}}
 }}};
 const app=express();app.use(express.json());
 registerBusinessOsRoutes(app,{db:async()=>db,auth:(req,_res,next)=>{req.user={sub:"seller-a"};next()},getUserStore:async()=>store,randomUUID,now:()=> "2026-11-03T12:00:00.000Z"});
 const server=app.listen(0),url=new Promise(resolve=>server.once("listening",()=>resolve("http://127.0.0.1:"+server.address().port)));
 return {server,url,records};
}

test("expense creation is scoped to the authenticated seller store",async()=>{
 const h=harness();
 try{
  const response=await fetch((await h.url)+"/api/business/expenses",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({amount:1250,category:"Transport",description:"Supplier delivery"})});
  const data=await response.json();
  assert.equal(response.status,201);
  assert.equal(data.expense.storeId,"store-a");
  assert.equal(data.expense.amount,1250);
  assert.equal(h.records.businessExpenses.length,1);
 }finally{h.server.close()}
});

test("expense creation rejects invalid amounts",async()=>{
 const h=harness();
 try{
  const response=await fetch((await h.url)+"/api/business/expenses",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({amount:-5,category:"Transport"})});
  assert.equal(response.status,400);
  assert.equal(h.records.businessExpenses.length,0);
 }finally{h.server.close()}
});

test("business APIs do not operate without an owned store",async()=>{
 const h=harness(null);
 try{
  const response=await fetch((await h.url)+"/api/business/expenses",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({amount:500,category:"Transport"})});
  assert.equal(response.status,404);
  assert.equal(h.records.businessExpenses.length,0);
 }finally{h.server.close()}
});

test("supplier listing excludes records belonging to another store",async()=>{
 const h=harness();
 h.records.businessSuppliers.push(
  {id:"own",storeId:"store-a",name:"Own supplier"},
  {id:"other",storeId:"store-b",name:"Other tenant supplier"}
 );
 try{
  const response=await fetch((await h.url)+"/api/business/suppliers");
  const data=await response.json();
  assert.equal(response.status,200);
  assert.deepEqual(data.suppliers.map(x=>x.id),["own"]);
 }finally{h.server.close()}
});


test("purchase-order receipt records duplicate product lines independently",async()=>{
 const h=harness();
 h.records.businessSuppliers.push({id:"supplier-1",storeId:"store-a",name:"Supplier",active:true});
 h.records.products.push({id:"product-1",storeId:"store-a",name:"Test product",stock:2});
 try{
  const base=await h.url;
  const created=await fetch(base+"/api/business/purchase-orders",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({supplierId:"supplier-1",items:[{productId:"product-1",quantity:3,unitCost:100},{productId:"product-1",quantity:4,unitCost:120}]})});
  assert.equal(created.status,201);
  const {purchaseOrder}=await created.json();
  const received=await fetch(base+"/api/business/purchase-orders/"+purchaseOrder.id+"/receive",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
  assert.equal(received.status,200);
  assert.equal(h.records.products[0].stock,9);
  assert.equal(h.records.stockMovements.length,2);
  const replay=await fetch(base+"/api/business/purchase-orders/"+purchaseOrder.id+"/receive",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
  assert.equal(replay.status,200);
  assert.equal(h.records.products[0].stock,9);
  assert.equal(h.records.stockMovements.length,2);
 }finally{h.server.close()}
});

test("concurrent stock adjustments with the same movement ID apply only once",async()=>{
 const h=harness();
 h.records.products.push({id:"product-once",storeId:"store-a",name:"Stock item",stock:5});
 try{
  const base=await h.url;
  const send=()=>fetch(base+"/api/business/stock-movements/adjust",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({productId:"product-once",quantity:3,reason:"count correction",movementId:"movement-once"})});
  const responses=await Promise.all([send(),send()]);
  const statuses=responses.map(x=>x.status);assert.ok(statuses.includes(201));assert.ok(statuses.some(status=>status===200||status===409));
  assert.equal(h.records.products[0].stock,8);
  assert.equal(h.records.stockMovements.length,1);
  assert.equal(h.records.stockMovements[0].status,"applied");
 }finally{h.server.close()}
});

test("pending stock movement blocks replay until reconciliation",async()=>{
 const h=harness();
 h.records.products.push({id:"product-pending",storeId:"store-a",name:"Stock item",stock:5});
 h.records.stockMovements.push({id:"movement-pending",storeId:"store-a",productId:"product-pending",quantity:3,status:"pending"});
 try{
  const response=await fetch((await h.url)+"/api/business/stock-movements/adjust",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({productId:"product-pending",quantity:3,reason:"retry",movementId:"movement-pending"})});
  assert.equal(response.status,409);
  assert.equal(h.records.products[0].stock,5);
  assert.equal(h.records.stockMovements.length,1);
 }finally{h.server.close()}
});

test("purchase-order stock receipt replay does not duplicate an ambiguous movement",async()=>{
 const h=harness();
 h.records.purchaseOrders.push({id:"po-retry",storeId:"store-a",status:"draft",items:[{productId:"product-1",quantity:4,unitCost:10}]});
 h.records.products.push({id:"product-1",storeId:"store-a",name:"Stock item",stock:9});
 h.records.stockMovements.push({id:"po-retry:0:product-1",storeId:"store-a",productId:"product-1",quantity:4,reason:"purchase_order_received",reference:"po-retry",status:"pending"});
 try{
  const response=await fetch((await h.url)+"/api/business/purchase-orders/po-retry/receive",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
  assert.equal(response.status,409);
  assert.equal(h.records.products[0].stock,9);
  assert.equal(h.records.purchaseOrders[0].status,"draft");
 }finally{h.server.close()}
});

test("cashflow includes paid invoices in net cashflow",async()=>{
 const h=harness();
 h.records.orders.push({id:"order-1",storeId:"store-a",paymentStatus:"paid",total:1000});
 h.records.businessInvoices.push({id:"invoice-1",storeId:"store-a",status:"paid",amount:500});
 h.records.businessExpenses.push({id:"expense-1",storeId:"store-a",amount:200});
 try{
  const response=await fetch((await h.url)+"/api/business/cashflow");
  const data=await response.json();
  assert.equal(response.status,200);
  assert.equal(data.received,1000);
  assert.equal(data.paidInvoices,500);
  assert.equal(data.expenses,200);
  assert.equal(data.netCashflow,1300);
 }finally{h.server.close()}
});


test("paid invoices cannot be reverted to unpaid states",async()=>{
 const h=harness();
 h.records.businessInvoices.push({id:"invoice-paid",storeId:"store-a",status:"paid",amount:900,paidAt:"2026-11-03T10:00:00.000Z"});
 try{
  const response=await fetch((await h.url)+"/api/business/invoices/invoice-paid",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"issued"})});
  assert.equal(response.status,409);
  assert.equal(h.records.businessInvoices[0].status,"paid");
 }finally{h.server.close()}
});

test("cancelled orders cannot receive new delivery assignments",async()=>{
 const h=harness();
 h.records.orders.push({id:"cancelled-order",storeId:"store-a",status:"cancelled",fulfillment:"delivery"});
 try{
  const response=await fetch((await h.url)+"/api/business/deliveries",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({orderId:"cancelled-order",courierName:"Courier"})});
  assert.equal(response.status,409);
  assert.equal(h.records.deliveries.length,0);
 }finally{h.server.close()}
});

test("delivery status cannot move backwards after delivery",async()=>{
 const h=harness();
 h.records.orders.push({id:"order-1",storeId:"store-a",status:"delivered",fulfillment:"delivery"});
 h.records.deliveries.push({id:"delivery-1",storeId:"store-a",orderId:"order-1",status:"delivered",timeline:[{status:"delivered"}]});
 try{
  const response=await fetch((await h.url)+"/api/business/deliveries/delivery-1",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"in_transit"})});
  assert.equal(response.status,409);
  assert.equal(h.records.deliveries[0].status,"delivered");
  assert.equal(h.records.deliveries[0].timeline.length,1);
 }finally{h.server.close()}
});

test("delivery tracking cannot reopen a cancelled order",async()=>{
 const h=harness();
 h.records.orders.push({id:"cancelled-order",storeId:"store-a",status:"cancelled",fulfillment:"delivery"});
 h.records.deliveries.push({id:"cancelled-delivery",storeId:"store-a",orderId:"cancelled-order",status:"in_transit",timeline:[{status:"in_transit"}]});
 try{
  const response=await fetch((await h.url)+"/api/business/deliveries/cancelled-delivery",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"delivered"})});
  assert.equal(response.status,409);
  assert.equal(h.records.orders[0].status,"cancelled");
  assert.equal(h.records.deliveries[0].status,"in_transit");
 }finally{h.server.close()}
});

test("delivery dispatch cannot bypass payment verification",async()=>{
 const h=harness();
 h.records.orders.push({id:"unpaid-order",storeId:"store-a",status:"processing",fulfillment:"delivery",paymentReceiptRequired:true,paymentStatus:"pending",paymentMethod:"seller_direct"});
 h.records.deliveries.push({id:"unpaid-delivery",storeId:"store-a",orderId:"unpaid-order",status:"assigned",timeline:[{status:"assigned"}]});
 try{
  const response=await fetch((await h.url)+"/api/business/deliveries/unpaid-delivery",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"in_transit"})});
  assert.equal(response.status,409);
  assert.equal(h.records.orders[0].status,"processing");
  assert.equal(h.records.deliveries[0].status,"assigned");
 }finally{h.server.close()}
});

test("delivery dispatch advances order status with an atomic payment-lock check",async()=>{
 const h=harness();
 h.records.orders.push({id:"dispatch-order",storeId:"store-a",status:"processing",fulfillment:"delivery",paymentStatus:"paid"});
 h.records.deliveries.push({id:"dispatch-delivery",storeId:"store-a",orderId:"dispatch-order",status:"assigned",timeline:[{status:"assigned"}]});
 try{
  const response=await fetch((await h.url)+"/api/business/deliveries/dispatch-delivery",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"in_transit"})});
  assert.equal(response.status,200);
  assert.equal(h.records.orders[0].status,"shipped");
  assert.equal(h.records.deliveries[0].status,"in_transit");
  assert.equal(h.records.orders[0].statusHistory[0].status,"shipped");
 }finally{h.server.close()}
});

test("delivery dispatch waits for an active payment initialization",async()=>{
 const h=harness();
 h.records.orders.push({id:"initializing-order",storeId:"store-a",status:"processing",fulfillment:"delivery",paymentStatus:"pending",paymentInitializationLockId:"active-init",paymentInitializationLockExpiresAt:new Date(Date.now()+120000).toISOString()});
 h.records.deliveries.push({id:"initializing-delivery",storeId:"store-a",orderId:"initializing-order",status:"assigned",timeline:[{status:"assigned"}]});
 try{
  const response=await fetch((await h.url)+"/api/business/deliveries/initializing-delivery",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"in_transit"})});
  assert.equal(response.status,409);
  assert.equal(h.records.orders[0].status,"processing");
  assert.equal(h.records.deliveries[0].status,"assigned");
 }finally{h.server.close()}
});
