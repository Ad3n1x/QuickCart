import { randomBytes } from "node:crypto";

export function createPaymentServices({secretKey,businessId,baseUrl="https://apibox.alatpay.ng/bank-transfer"}) {
 const alatPaySecretKey=secretKey,alatPayBusinessId=businessId,alatPayBaseUrl=baseUrl;
 let storeBusinessIds={};
 try {
  const parsed=JSON.parse(process.env.ALATPAY_STORE_BUSINESS_IDS_JSON||"{}");
  if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))storeBusinessIds=parsed;
 } catch { console.error("ALATPAY_STORE_BUSINESS_IDS_JSON is invalid JSON; seller bank-transfer checkout will remain disabled."); }
 function businessIdForOrder(order) {
  if(order?.storeId) {
   const storeKey=String(order.storeId);
   const configured=Object.hasOwn(storeBusinessIds,storeKey)&&typeof storeBusinessIds[storeKey]==="string"
    ? storeBusinessIds[storeKey].trim() : "";
   if(!configured) {
    const error=new Error("This seller has not completed payment settlement setup.");
    error.code="SELLER_SETTLEMENT_NOT_CONFIGURED";
    throw error;
   }
   return configured;
  }
  if(!alatPayBusinessId)throw new Error("ALATPAY_BUSINESS_ID is not configured.");
  return String(alatPayBusinessId);
 }
 function makePaymentReference(){return randomBytes(12).toString("hex").toUpperCase();}
 async function uniquePaymentReference(database){for(let i=0;i<20;i++){const reference=makePaymentReference();if(!await database.collection('users').findOne({$or:[{pendingPlanPaymentReference:reference},{pendingPlanPaymentTransactionId:reference}]}))return reference;}throw new Error('Could not create a unique payment reference.');}

 async function createAlatPayVirtualAccount(order,providerOrderId=order.id) {
  if (!alatPaySecretKey) throw new Error('ALATPAY_SECRET_KEY is not configured.');
  const paymentBusinessId=businessIdForOrder(order);
  const response = await fetch(`${alatPayBaseUrl}/api/v1/bankTransfer/virtualAccount`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Ocp-Apim-Subscription-Key': alatPaySecretKey },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ businessId: paymentBusinessId, businessName: String(order.storeName||'QuickCart Seller'), amount: Number(order.total), currency: 'NGN', orderId: providerOrderId, description: `QuickCart ${order.storeId?'order':'subscription payment'} ${providerOrderId}`, channel: 'WEB', customer: { email: String(order.customerEmail || ''), phone: String(order.customerPhone || ''), firstName: String(order.customerName || 'Customer').split(' ')[0], lastName: String(order.customerName || '').split(' ').slice(1).join(' ') || 'Customer', metadata: JSON.stringify(order.storeId ? { quickCartOrderId: order.id, storeId: order.storeId, paymentReference: providerOrderId } : { quickCartPaymentType: 'subscription', paymentReference: providerOrderId }) } })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status === false) throw new Error(data.message || 'ALATPay payment initialization failed.');
  return { ...(data.data || data), businessId: paymentBusinessId };
 }

 // Never trust callback status fields: fetch the transaction directly from ALATPay.
 async function verifyAlatPayTransaction(transactionId, expectedBusinessId=null) {
  const paymentBusinessId=String(expectedBusinessId||alatPayBusinessId||'').trim();
  if (!alatPaySecretKey || !paymentBusinessId) throw new Error('ALATPay credentials or expected business ID are not configured.');
  if (!transactionId) throw new Error('ALATPay transaction ID is required.');
  const response = await fetch(`${alatPayBaseUrl}/api/v1/bankTransfer/transactions/${encodeURIComponent(transactionId)}`, {
   method: 'GET',
   headers: { 'Content-Type': 'application/json', 'Ocp-Apim-Subscription-Key': alatPaySecretKey },
   signal: AbortSignal.timeout(15000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.status === false || !payload.data) throw new Error(payload.message || 'Unable to verify ALATPay transaction.');
  const transaction = payload.data;
  const returnedTransactionId = String(transaction.transactionId || transaction.id || transaction.nipTransaction?.transactionId || '').trim();
  if (returnedTransactionId !== transactionId) throw new Error('ALATPay returned a different transaction ID.');
  if (String(transaction.businessId || transaction.virtualAccount?.businessId || '') !== paymentBusinessId) throw new Error('ALATPay transaction belongs to a different business.');
  return transaction;
 }
 return { makePaymentReference, uniquePaymentReference, createAlatPayVirtualAccount, verifyAlatPayTransaction };
}
