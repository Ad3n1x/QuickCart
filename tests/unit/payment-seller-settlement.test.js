import test from "node:test";
import assert from "node:assert/strict";
import { createPaymentServices } from "../../server/src/services/payments.js";

const originalFetch=globalThis.fetch;

test("seller order payment fails closed without a seller settlement business mapping", async()=>{
  process.env.ALATPAY_STORE_BUSINESS_IDS_JSON="{}";
  const services=createPaymentServices({secretKey:"test-secret",businessId:"platform-business"});
  await assert.rejects(
    services.createAlatPayVirtualAccount({id:"order-1",storeId:"store-1",total:1500}),
    error=>error.code==="SELLER_SETTLEMENT_NOT_CONFIGURED"
  );
});

test("seller order virtual account uses the mapped seller settlement business", async()=>{
  process.env.ALATPAY_STORE_BUSINESS_IDS_JSON=JSON.stringify({"store-1":"seller-business-1"});
  let sent=null;
  globalThis.fetch=async(_url,options)=>{
    sent=JSON.parse(options.body);
    return {ok:true,json:async()=>({status:true,data:{transactionId:"tx-1",virtualBankAccountNumber:"0123456789",amount:1500,currency:"NGN"}})};
  };
  try{
    const services=createPaymentServices({secretKey:"test-secret",businessId:"platform-business"});
    const payment=await services.createAlatPayVirtualAccount({id:"order-1",storeId:"store-1",storeName:"Seller One",total:1500});
    assert.equal(sent.businessId,"seller-business-1");
    assert.equal(sent.businessName,"Seller One");
    assert.equal(payment.businessId,"seller-business-1");
  }finally{globalThis.fetch=originalFetch;}
});

test("transaction verification rejects a different seller business ID", async()=>{
  globalThis.fetch=async()=>({ok:true,json:async()=>({status:true,data:{transactionId:"tx-1",businessId:"seller-business-2"}})});
  try{
    const services=createPaymentServices({secretKey:"test-secret",businessId:"platform-business"});
    await assert.rejects(services.verifyAlatPayTransaction("tx-1","seller-business-1"),/different business/);
  }finally{globalThis.fetch=originalFetch;}
});
