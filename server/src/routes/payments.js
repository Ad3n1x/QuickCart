import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { rateLimit } from "express-rate-limit";

const routeGuard=rateLimit({windowMs:60000,limit:1200,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});

export function verifyAlatPayWebhookSignature(rawBody, receivedSignature, secret) {
 if (!Buffer.isBuffer(rawBody) || typeof secret !== 'string' || secret.length < 32 ||
     typeof receivedSignature !== 'string' || receivedSignature.length > 128) return false;
 const expectedSignature=createHmac('sha256',secret).update(rawBody).digest();
 let suppliedSignature;
 try { suppliedSignature=Buffer.from(receivedSignature,'base64'); } catch { return false; }
 return suppliedSignature.length===expectedSignature.length &&
  suppliedSignature.toString('base64')===receivedSignature &&
  timingSafeEqual(expectedSignature,suppliedSignature);
}

export function registerPaymentRoutes(app,{db,auth,hashToken,uniquePaymentReference,createAlatPayVirtualAccount,verifyAlatPayTransaction,alatPayWebhookSecret,now,PLAN_CONFIG,planFor,planStoreLimit}) {
/* FREE LAUNCH: paid plan checkout is paused. Original ALATPay subscription route preserved below for later reactivation.
app.post('/api/payments/alatpay/plan',auth,async(req,res)=>{try{const database=await db();const plan=String(req.body.plan||'Premium');const plans={Premium:4999,Business:9999};if(!plans[plan])return res.status(400).json({error:'Invalid plan.'});const user=await database.collection('users').findOne({id:req.user.sub});if(!user)return res.status(404).json({error:'User not found.'});const paymentReference=await uniquePaymentReference(database);const paymentId=randomUUID();const paymentContext={id:paymentId,storeName:'AD3N1X',customerName:user.name||'QuickCart Seller',customerEmail:user.email,customerPhone:String(req.body.phone||''),total:plans[plan]};const payment=await createAlatPayVirtualAccount(paymentContext,paymentReference);await database.collection('users').updateOne({id:req.user.sub},{$set:{pendingPlan:plan,pendingPlanPaymentReference:paymentReference,pendingPlanPaymentId:paymentId,pendingPlanPaymentTransactionId:payment.transactionId||payment.id||'',pendingPlanPaymentStatus:'awaiting_transfer',pendingPlanPaymentExpiresAt:payment.expiredAt||null,pendingPlanPaymentUpdatedAt:now()}});res.status(201).json({plan,paymentId,reference:paymentReference,transactionId:payment.transactionId||payment.id||null,accountNumber:payment.virtualBankAccountNumber||null,bankCode:payment.virtualBankCode||null,amount:payment.amount??plans[plan],currency:payment.currency||'NGN',expiresAt:payment.expiredAt||null,status:payment.status||'pending'});}catch(error){console.error(error);res.status(502).json({error:error.message||'Unable to initialize ALATPay plan payment.'});}});
*/
app.post('/api/payments/alatpay',routeGuard,auth,async(req,res)=>{
 try {
  const database=await db(),orders=database.collection('orders'),orderId=String(req.body.orderId||'').trim();
  const order=await orders.findOne({id:orderId});
  if(!order)return res.status(404).json({error:'Order not found.'});
  const ownerStore=await database.collection('stores').findOne({id:order.storeId,userId:req.user.sub});
  if(!ownerStore)return res.status(403).json({error:'You are not allowed to initialize payment for this order.'});
  if(order.paymentStatus==='paid')return res.status(409).json({error:'This order has already been paid.'});
  if(String(order.status||'').toLowerCase()==='cancelled')return res.status(409).json({error:'Cancelled orders cannot be paid.'});

  const expiry=order.paymentExpiresAt?new Date(order.paymentExpiresAt).getTime():null;
  if(order.paymentProvider==='alatpay'&&order.paymentStatus==='awaiting_transfer'&&!order.paymentBusinessId)
   return res.status(409).json({error:'This transfer account predates seller-specific settlement. Do not pay it; wait for expiry and request fresh payment details from the seller.'});
  const existingPaymentIsActive=order.paymentProvider==='alatpay'&&order.paymentStatus==='awaiting_transfer'&&
   Boolean(order.paymentBusinessId)&&Boolean(order.paymentTransactionId)&&(expiry===null||Number.isFinite(expiry)&&expiry>Date.now());
  if(existingPaymentIsActive){
   return res.status(200).json({
    orderId:order.id,transactionId:order.paymentTransactionId,accountNumber:order.paymentAccountNumber||null,
    bankCode:order.paymentBankCode||null,amount:order.total,currency:'NGN',
    expiresAt:order.paymentExpiresAt||null,status:'pending',reused:true
   });
  }

  // Atomically claim payment initialization so concurrent retries cannot create multiple provider accounts.
  const initializationLockId=randomUUID();
  const lockExpiry=new Date(Date.now()+120000).toISOString();
  const lock=await orders.updateOne(
   {id:order.id,storeId:order.storeId,paymentStatus:{$ne:'paid'},$or:[
    {paymentInitializationLockExpiresAt:{$exists:false}},
    {paymentInitializationLockExpiresAt:{$lte:new Date().toISOString()}}
   ]},
   {$set:{paymentInitializationLockId:initializationLockId,paymentInitializationLockExpiresAt:lockExpiry}}
  );
  if(!lock.modifiedCount)return res.status(409).json({error:'Payment initialization is already in progress. Refresh the order shortly and retry.'});

  let payment;
  try {
   payment=await createAlatPayVirtualAccount({...order,storeName:ownerStore.storeName});
  } catch(error) {
   await orders.updateOne({id:order.id,storeId:order.storeId,paymentInitializationLockId:initializationLockId},{$unset:{paymentInitializationLockId:"",paymentInitializationLockExpiresAt:""}});
   throw error;
  }
  const sellerTransactionId=String(payment.transactionId||payment.id||'').trim();
  const sellerAccountNumber=String(payment.virtualBankAccountNumber||'').trim();
  const sellerAmount=Number(payment.amount??order.total);
  const sellerCurrency=String(payment.currency||'NGN').toUpperCase();
  const sellerExpiry=payment.expiredAt?new Date(payment.expiredAt).getTime():NaN;
  if(!payment.businessId||!sellerTransactionId||!sellerAccountNumber||
     !Number.isFinite(sellerAmount)||Math.abs(sellerAmount-Number(order.total))>0.01||
     sellerCurrency!=='NGN'||!Number.isFinite(sellerExpiry)||sellerExpiry<=Date.now()){
   await orders.updateOne({id:order.id,storeId:order.storeId,paymentInitializationLockId:initializationLockId},{$unset:{paymentInitializationLockId:"",paymentInitializationLockExpiresAt:""}});
   console.error('ALATPay seller checkout returned incomplete, expired or mismatched payment details.');
   return res.status(502).json({error:'The payment provider returned incomplete payment details. No payment was started; please retry.'});
  }
  const updated=await orders.updateOne(
   {id:order.id,storeId:order.storeId,paymentInitializationLockId:initializationLockId,paymentStatus:{$ne:'paid'}},
   {$set:{
    paymentProvider:'alatpay',paymentBusinessId:payment.businessId||null,paymentStatus:'awaiting_transfer',
    paymentTransactionId:sellerTransactionId,
    paymentReference:payment.orderId||order.id,
    paymentAccountNumber:sellerAccountNumber,
    paymentBankCode:payment.virtualBankCode||'',
    paymentExpiresAt:payment.expiredAt||null,paymentUpdatedAt:now()
   },$unset:{paymentInitializationLockId:"",paymentInitializationLockExpiresAt:""}}
  );
  if(!updated.modifiedCount) {
   await orders.updateOne({id:order.id,storeId:order.storeId,paymentInitializationLockId:initializationLockId},{$unset:{paymentInitializationLockId:"",paymentInitializationLockExpiresAt:""}});
   return res.status(409).json({error:'The order payment state changed. Refresh the order before trying again.'});
  }
  return res.status(201).json({
   orderId:order.id,transactionId:sellerTransactionId,
   accountNumber:sellerAccountNumber,bankCode:payment.virtualBankCode||null,
   amount:sellerAmount,currency:sellerCurrency,
   expiresAt:payment.expiredAt||null,status:payment.status||'pending'
  });
 } catch(error) {
  if(error?.code==='SELLER_SETTLEMENT_NOT_CONFIGURED')return res.status(409).json({error:'This seller has not enabled direct bank settlement yet. Arrange payment with the seller on WhatsApp.'});
  console.error('ALATPay payment initialization failed:',error?.name||'ProviderError');
  return res.status(502).json({error:'Unable to initialize ALATPay payment. Please retry.'});
 }
});

// Buyer checkout: the order's unguessable confirmation token authorises this
// payment action for both guest and signed-in buyers. Seller-only endpoint above stays intact.
app.post('/api/payments/alatpay/buyer',routeGuard,async(req,res)=>{
 try {
  const database=await db(),orders=database.collection('orders');
  const orderId=String(req.body?.orderId||'').trim();
  const confirmationToken=String(req.body?.confirmationToken||'');
  if(!orderId||!/^[a-f0-9]{64}$/i.test(confirmationToken))
   return res.status(400).json({error:'A valid order and checkout confirmation are required.'});
  const order=await orders.findOne({id:orderId});
  if(!order)return res.status(404).json({error:'Order not found.'});
  if(!order.customerConfirmationTokenHash||hashToken(confirmationToken)!==order.customerConfirmationTokenHash)
   return res.status(403).json({error:'This checkout confirmation is invalid. Reopen your order and try again.'});
  if(order.paymentStatus==='paid')return res.status(409).json({error:'This order has already been paid.'});
  if(String(order.status||'').toLowerCase()==='cancelled')
   return res.status(409).json({error:'Cancelled orders cannot be paid.'});
  if(!Number.isFinite(Number(order.total))||Number(order.total)<=0)
   return res.status(400).json({error:'This order total cannot be paid online.'});
  const expiry=order.paymentExpiresAt?new Date(order.paymentExpiresAt).getTime():null;
  if(order.paymentProvider==='alatpay'&&order.paymentStatus==='awaiting_transfer'&&!order.paymentBusinessId)
   return res.status(409).json({error:'These transfer details predate seller-specific settlement. Do not pay this account; wait for expiry and contact the seller for fresh details.'});
  const active=order.paymentProvider==='alatpay'&&order.paymentStatus==='awaiting_transfer'&&
   Boolean(order.paymentBusinessId)&&Boolean(order.paymentTransactionId)&&Boolean(order.paymentAccountNumber)&&
   (expiry===null||Number.isFinite(expiry)&&expiry>Date.now());
  if(active)return res.json({orderId:order.id,transactionId:order.paymentTransactionId,
   accountNumber:order.paymentAccountNumber,bankName:order.paymentBankName||null,bankCode:order.paymentBankCode||null,
   amount:order.total,currency:'NGN',expiresAt:order.paymentExpiresAt||null,status:'pending',reused:true});
  const lockId=randomUUID(),lockExpiry=new Date(Date.now()+120000).toISOString();
  const lock=await orders.updateOne({id:order.id,paymentStatus:{$nin:['paid']},$or:[
   {paymentInitializationLockExpiresAt:{$exists:false}},
   {paymentInitializationLockExpiresAt:{$lte:new Date().toISOString()}}
  ]},{$set:{paymentInitializationLockId:lockId,paymentInitializationLockExpiresAt:lockExpiry}});
  if(!lock.modifiedCount)return res.status(409).json({error:'Payment setup is already in progress. Refresh shortly.'});
  let payment;
  try{const sellerStore=await database.collection('stores').findOne({id:order.storeId});if(!sellerStore)return res.status(404).json({error:'Store not found.'});payment=await createAlatPayVirtualAccount({...order,storeName:sellerStore.storeName});}
  catch(error){
   await orders.updateOne({id:order.id,paymentInitializationLockId:lockId},{$unset:{paymentInitializationLockId:"",paymentInitializationLockExpiresAt:""}});
   throw error;
  }
  const transactionId=String(payment.transactionId||payment.id||'').trim();
  const accountNumber=String(payment.virtualBankAccountNumber||'').trim();
  const amount=Number(payment.amount??order.total),currency=String(payment.currency||'NGN').toUpperCase();
  const paymentExpiry=payment.expiredAt?new Date(payment.expiredAt).getTime():NaN;
  if(!payment.businessId||!transactionId||!accountNumber||!Number.isFinite(amount)||
     Math.abs(amount-Number(order.total))>0.01||currency!=='NGN'||
     !Number.isFinite(paymentExpiry)||paymentExpiry<=Date.now()){
   await orders.updateOne({id:order.id,paymentInitializationLockId:lockId},{$unset:{paymentInitializationLockId:"",paymentInitializationLockExpiresAt:""}});
   console.error('ALATPay buyer checkout returned incomplete or mismatched payment details.');
   return res.status(502).json({error:'The payment provider returned incomplete payment details. No payment was started; please retry.'});
  }
  const updated=await orders.updateOne({id:order.id,paymentInitializationLockId:lockId,paymentStatus:{$nin:['paid']}},
   {$set:{paymentProvider:'alatpay',paymentBusinessId:payment.businessId||null,paymentMethod:'alatpay_bank_transfer',paymentStatus:'awaiting_transfer',
    paymentTransactionId:transactionId,paymentReference:payment.orderId||order.id,
    paymentAccountNumber:accountNumber,paymentBankName:payment.virtualBankName||payment.bankName||'',paymentBankCode:payment.virtualBankCode||'',
    paymentExpiresAt:payment.expiredAt||null,paymentUpdatedAt:now()},
    $unset:{paymentInitializationLockId:"",paymentInitializationLockExpiresAt:""}});
  if(!updated.modifiedCount){
   await orders.updateOne({id:order.id,paymentInitializationLockId:lockId},{$unset:{paymentInitializationLockId:"",paymentInitializationLockExpiresAt:""}});
   return res.status(409).json({error:'The order changed while payment was being prepared. Refresh and try again.'});
  }
  return res.status(201).json({orderId:order.id,transactionId,accountNumber,
   bankName:payment.virtualBankName||payment.bankName||null,bankCode:payment.virtualBankCode||null,amount,currency,
   expiresAt:payment.expiredAt||null,status:payment.status||'pending'});
 }catch(error){
  if(error?.code==='SELLER_SETTLEMENT_NOT_CONFIGURED')return res.status(409).json({error:'This seller has not enabled direct bank settlement yet. Arrange payment with the seller on WhatsApp.'});
  console.error('ALATPay buyer payment initialization failed:',error?.name||'ProviderError');
  return res.status(502).json({error:'Unable to prepare bank transfer payment. Please retry.'});
 }
});

// Callback payloads are notifications only. Payment state is changed only after a server-to-server ALATPay lookup.
app.post('/api/payments/alatpay/callback',routeGuard,async(req,res)=>{try{
 // ALATPay signs the exact raw request body with HMAC-SHA256 and Base64 in x-signature.
 if(typeof alatPayWebhookSecret!=='string'||alatPayWebhookSecret.length<32){
  console.error('ALATPay webhook secret is not configured.');
  return res.status(503).json({received:false,error:'Webhook verification is temporarily unavailable.'});
 }
 const rawBody=Buffer.isBuffer(req.rawBody)?req.rawBody:null;
 const receivedSignature=req.headers?.['x-signature'];
 // lgtm[js/user-controlled-bypass] A webhook signature is necessarily supplied by the caller; access is granted only after canonical Base64 validation and constant-time HMAC-SHA256 verification with the server-held secret.
 if(!verifyAlatPayWebhookSignature(rawBody,receivedSignature,alatPayWebhookSecret)){
  return res.status(401).json({received:false,error:'Invalid webhook signature.'});
 }
 const database=await db(),payload=req.body||{},data=payload.data||payload;
 const transactionId=String(data.transactionId||data.id||data.nipTransaction?.transactionId||data.virtualAccount?.transactionId||'').trim();
 const callbackOrderId=String(data.orderId||data.virtualAccount?.orderId||'').trim();
 if(!transactionId)return res.status(400).json({received:false,error:'Transaction ID is required.'});
 const orders=database.collection('orders');
 const order=await orders.findOne({paymentProvider:'alatpay',paymentTransactionId:transactionId});
 if(!order)return res.status(202).json({received:true,verified:false});
 // Marketplace orders without a stored seller business ID predate seller-specific
 // settlement routing. Never auto-mark them paid against the platform's default business.
 if(order.storeId&&!order.paymentBusinessId){
  console.warn('ALATPay callback deferred: marketplace order has no seller settlement business ID.');
  return res.status(202).json({received:true,verified:false,reason:'seller_settlement_not_configured'});
 }
 const verified=await verifyAlatPayTransaction(transactionId,order.paymentBusinessId||null);
 const verifiedTransactionId=String(verified.transactionId||verified.id||verified.nipTransaction?.transactionId||'').trim();
 if(verifiedTransactionId!==transactionId){
  console.warn('ALATPay callback rejected: provider transaction identity did not match the requested transaction.');
  return res.status(202).json({received:true,verified:false});
 }
 const verifiedOrderId=String(verified.orderId||verified.virtualAccount?.orderId||'').trim();
 const expectedReference=String(order.paymentReference||order.id);
 const verifiedAmount=Number(verified.amount);
 const expectedAmount=Number(order.total);
 const amountSent=verified.amountSent==null?null:Number(verified.amountSent);
 const currency=String(verified.currency||verified.virtualAccount?.currency||'').toUpperCase();
 if(verifiedOrderId!==expectedReference||
    callbackOrderId&&callbackOrderId!==verifiedOrderId||
    !Number.isFinite(verifiedAmount)||Math.abs(verifiedAmount-expectedAmount)>0.01||
    amountSent!==null&&(!Number.isFinite(amountSent)||Math.abs(amountSent-expectedAmount)>0.01)||
    currency!=='NGN'||verified.isAmountDiscrepant===true){
   console.warn('ALATPay callback rejected: verified transaction does not match the stored order.');
   return res.status(202).json({received:true,verified:false});
 }
 const status=String(verified.status||verified.nipTransaction?.transactionStatus||'').trim().toLowerCase();
 const successful=['success','successful','completed','paid'];
 const unsuccessful=['failed','failure','cancelled','canceled','expired'];
 if(!successful.includes(status)&&!unsuccessful.includes(status)){
  console.warn('ALATPay callback deferred: provider returned an unsupported or non-terminal transaction status.');
  return res.status(202).json({received:true,verified:false});
 }
 let stateTransitionApplied=false;
 if(successful.includes(status)){
  // Only an unsettled payment can transition. This makes provider callbacks idempotent:
  // duplicate/replayed notifications cannot reapply a terminal state or downgrade a paid order.
  const transition=await orders.updateOne(
   {id:order.id,storeId:order.storeId,paymentTransactionId:transactionId,paymentStatus:{$in:['awaiting_transfer','pending','unpaid']}},
   {$set:{
    paymentStatus:'paid',paymentVerifiedAt:now(),paymentUpdatedAt:now(),paymentProviderStatus:status,
    ...(String(order.status||'').toLowerCase()==='cancelled'?{
     paymentReviewRequired:true,paymentReviewReason:'paid_after_order_cancellation'
    }:{})
   }}
  );
  stateTransitionApplied=Boolean(transition.modifiedCount);
 }else if(unsuccessful.includes(status)){
  const transition=await orders.updateOne(
   {id:order.id,storeId:order.storeId,paymentTransactionId:transactionId,paymentStatus:{$in:['awaiting_transfer','pending','unpaid']}},
   {$set:{paymentStatus:status==='expired'?'expired':'failed',paymentUpdatedAt:now(),paymentProviderStatus:status}}
  );
  stateTransitionApplied=Boolean(transition.modifiedCount);
 }
 // Persist after the conditional state transition. If the process stops between
 // these operations, a provider retry can safely complete the receipt write.
 const paymentEventKey=`alatpay:${transactionId}:${status}`;
 try {
  await database.collection('payment_events').insertOne({
   _id:paymentEventKey,provider:'alatpay',transactionId,orderId:order.id,
   verifiedStatus:status,verifiedAmount,verifiedCurrency:currency,
   receivedAt:now()
  });
 } catch(eventError) {
  if(eventError?.code===11000)return res.json({received:true,verified:true,duplicate:true});
  throw eventError;
 }
 res.json({received:true,verified:true,stateTransitionApplied});
}catch(error){console.error('ALATPay callback verification failed:',error?.message||error);res.status(502).json({received:false,error:'Unable to verify ALATPay transaction. Please retry.'});}});

// Monetization and promotion APIs
app.get('/api/plan',auth,async(req,res)=>{try{const database=await db(),user=await database.collection('users').findOne({id:req.user.sub});if(!user)return res.status(404).json({error:'User not found.'});res.json({plan:'Free',subscription:false,active:true,freeLaunch:true,expiresAt:null,price:0,storeLimit:null,features:PLAN_CONFIG.Free.features});}catch(error){res.status(500).json({error:'Unable to load plan.'});}});
app.post('/api/plan/cancel',auth,async(req,res)=>{try{const database=await db(),result=await database.collection('users').updateOne({id:req.user.sub},{$set:{plan:'Free',subscription:false,planExpiresAt:null,planCancelledAt:now()}});if(!result.matchedCount)return res.status(404).json({error:'User not found.'});res.json({plan:'Free',subscription:false});}catch(error){res.status(500).json({error:'Unable to cancel plan.'});}});
}
