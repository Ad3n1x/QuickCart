import test from "node:test";
import assert from "node:assert/strict";
import {buildSellerOrderHandoffHref} from "../../src/lib/order-handoff.js";

test("seller order handoff builds a prefilled WhatsApp link from the relevant order only",()=>{
 const href=buildSellerOrderHandoffHref({
  sellerHandoffPhone:"+234 801-234-5678",
  orderId:"order-123",
  storeName:"QuickCart QA Store",
  items:[{name:"Classic Test Shirt",quantity:2},{name:"Canvas Bag",quantity:1}],
  total:6500,
  fulfillment:"delivery"
 });
 const url=new URL(href);
 const message=url.searchParams.get("text");
 assert.equal(url.protocol,"https:");
 assert.equal(url.hostname,"wa.me");
 assert.equal(url.pathname,"/2348012345678");
 assert.match(message,/Hello QuickCart QA Store, I placed an order through QuickCart\./);
 assert.match(message,/Order reference: order-123/);
 assert.match(message,/2 × Classic Test Shirt/);
 assert.match(message,/1 × Canvas Bag/);
 assert.match(message,/Order total:/);
 assert.match(message,/Fulfilment: Delivery/);
 assert.match(message,/Please review the full order/);
});

test("seller order handoff sanitizes line breaks and omits a link when phone or reference is unavailable",()=>{
 const href=buildSellerOrderHandoffHref({
  sellerHandoffPhone:"+2348012345678",
  orderId:"order-456",
  storeName:"Seller\nOrder reference: injected",
  items:[{name:"Item\nFulfilment: Pickup",quantity:1}],
  fulfillment:"pickup"
 });
 const message=new URL(href).searchParams.get("text");
 assert.equal(message.split("\n").filter(line=>line.startsWith("Order reference:")).length,1);
 assert.match(message,/Hello Seller Order reference: injected, I placed an order/);
 assert.match(message,/• 1 × Item Fulfilment: Pickup/);
 assert.doesNotMatch(message,/\nOrder reference: injected/);
 assert.equal(buildSellerOrderHandoffHref({sellerHandoffPhone:"",orderId:"order-1"}),"");
 assert.equal(buildSellerOrderHandoffHref({sellerHandoffPhone:"not a phone",orderId:"order-1"}),"");
 assert.equal(buildSellerOrderHandoffHref({sellerHandoffPhone:"+2348012345678",items:[]}),"");
});
