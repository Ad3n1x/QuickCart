import { createHmac, randomBytes as cryptoRandomBytes, timingSafeEqual } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { isValidEmail } from "../utils/email.js";
import { calculateOrderQuote, canonicalOrderRequest, fingerprintOrderRequest, fromMinorUnits, normalizeEmail, normalizePhone, normalizePaymentMethod, toMinorUnits, CheckoutError } from "../services/order-pricing.js";
import { commitOrderInventory, ensureLegacyOrderInventoryReservations, releaseAdditionalInventory, releaseOrderInventory, reserveAdditionalInventory, reserveOrderInventory } from "../services/inventory.js";
import { dispatchNotification, findDueNotifications, markNotificationDeliveryFailed, markNotificationNeedsConfiguration, skipNotification } from "../services/notification-outbox.js";
import { normalizeWhatsAppPhone } from "../services/whatsapp.js";
import { CUSTOMER_CANCELABLE_ORDER_STATUSES, CUSTOMER_CANCELLATION_LOCKED_PAYMENT_STATUSES, hasActiveCustomerPaymentInitialization, isCustomerCancellationPaymentLocked, isCustomerOrderCancellationEligible } from "../utils/order-cancellation-policy.js";

const routeGuard=rateLimit({windowMs:60000,limit:1200,standardHeaders:false,legacyHeaders:false,message:{error:"Too many requests. Please try again shortly.",code:"RATE_LIMITED"}});
const checkoutLimit=rateLimit({windowMs:60000,limit:30,standardHeaders:true,legacyHeaders:false,message:{error:"Too many checkout attempts. Please wait and try again.",code:"CHECKOUT_RATE_LIMITED"}});
const buyerMutationLimit=rateLimit({windowMs:60000,limit:60,standardHeaders:true,legacyHeaders:false,message:{error:"Too many order updates. Please wait and try again.",code:"ORDER_UPDATE_RATE_LIMITED"}});
const recoveryLimit=rateLimit({windowMs:15*60_000,limit:5,standardHeaders:true,legacyHeaders:false,message:{error:"Too many order-recovery requests. Please wait before trying again.",code:"ORDER_RECOVERY_RATE_LIMITED"}});
const UUID_V4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const internalOrderProjection={customerConfirmationTokenHash:0,checkoutOwnerKey:0,orderFingerprint:0,paymentInitializationLockId:0,paymentInitializationLockExpiresAt:0};

async function recordSharedWhatsAppRoute(database,{phoneNumberId,recipient,storeId,orderId,updatedAt}){
 const sender=normalizeWhatsAppPhone(recipient);
 if(!phoneNumberId||!sender||!storeId)return;
 await database.collection("whatsapp_conversation_routes").updateOne(
  {phoneNumberId,sender},
  {$set:{phoneNumberId,sender,storeId:String(storeId),...(orderId?{lastOrderId:String(orderId)}:{}),updatedAt}},
  {upsert:true}
 );
}

function safeLog(prefix,error){console.error(prefix,String(error?.code||error?.name||"REQUEST_FAILED").slice(0,80))}
function validClientRequestId(value){return typeof value==="string"&&UUID_V4.test(value)}
function equalDigest(leftValue,rightValue){
 const left=String(leftValue||""),right=String(rightValue||"");
 if(left.length!==right.length)return false;
 if(/^[a-f0-9]+$/i.test(left)&&/^[a-f0-9]+$/i.test(right))return timingSafeEqual(Buffer.from(left,"hex"),Buffer.from(right,"hex"));
 return left===right;
}
function ownerKeyFor(customer,request,hashToken){
 const identity=customer?.sub?`customer:${String(customer.sub)}`:`guest:${normalizeEmail(request.customerEmail)}:${normalizePhone(request.customerPhone)}`;
 return hashToken(`quickcart-checkout-owner-v1:${identity}`);
}
function safeReceiptData(value){
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const fields=["merchant","date","total","tax","receiptNo"];
 const result=Object.fromEntries(fields.map(field=>[field,String(value[field]||"").trim().slice(0,160)]));
 return Object.values(result).some(Boolean)?result:null;
}
function parsePaymentReceiptUpload(value){
 const raw=String(value?.imageDataUrl||"").trim();
 const match=raw.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
 if(!match)throw new CheckoutError(400,"INVALID_PAYMENT_RECEIPT","Upload a valid JPG, PNG or WebP payment receipt image.");
 const bytes=Buffer.from(match[2],"base64");
 if(!bytes.length||bytes.length>2*1024*1024||bytes.toString("base64")!==match[2])throw new CheckoutError(413,"PAYMENT_RECEIPT_TOO_LARGE","Receipt images must be valid and 2 MB or smaller.");
 const mimeType=match[1];
 const valid=mimeType==="image/jpeg"?bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff:mimeType==="image/png"?bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes.length>=12&&bytes.toString("ascii",0,4)==="RIFF"&&bytes.toString("ascii",8,12)==="WEBP";
 if(!valid)throw new CheckoutError(400,"INVALID_PAYMENT_RECEIPT","The uploaded file contents do not match a JPG, PNG or WebP image.");
 const fileName=String(value?.fileName||"payment-receipt").normalize("NFKC").replace(/[^a-zA-Z0-9._-]/g,"_").slice(-140)||"payment-receipt";
 return {imageDataUrl:raw,mimeType,sizeBytes:bytes.length,fileName};
}
async function savePaymentReceipt(database,order,upload,{actor,now,randomUUID}){
 if(order.paymentReceiptRequired!==true)throw new CheckoutError(409,"PAYMENT_RECEIPT_NOT_REQUIRED","This order does not require a payment receipt.");
 if(order.paymentStatus==="paid")throw new CheckoutError(409,"PAYMENT_ALREADY_VERIFIED","Payment has already been verified for this order.");
 if(["cancelled","delivered","picked_up"].includes(order.status))throw new CheckoutError(409,"PAYMENT_RECEIPT_CLOSED","A receipt cannot be added to a cancelled or completed order.");
 const receiptId=randomUUID(),uploadedAt=now?now():new Date().toISOString();
 const receipt={id:receiptId,orderId:order.id,storeId:order.storeId,fileName:upload.fileName,mimeType:upload.mimeType,sizeBytes:upload.sizeBytes,imageDataUrl:upload.imageDataUrl,uploadedAt,uploadedBy:actor};
 const records=database.collection("order_payment_receipts"),orders=database.collection("orders");
 await records.insertOne(receipt);
 const filter={id:order.id,storeId:order.storeId,status:order.status,paymentStatus:order.paymentStatus,items:order.items};
 if(order.paymentReceipt?.id)filter["paymentReceipt.id"]=order.paymentReceipt.id;
 else filter.paymentReceipt={$exists:false};
 if(actor.type==="customer")filter.customerConfirmationTokenHash=order.customerConfirmationTokenHash;
 if(order.customerId)filter.customerId=order.customerId;
 const paymentReceipt={id:receiptId,fileName:upload.fileName,mimeType:upload.mimeType,sizeBytes:upload.sizeBytes,uploadedAt,uploadedBy:actor};
 const updated=await orders.updateOne(filter,{$set:{paymentReceipt,updatedAt:uploadedAt}});
 if(!updated.modifiedCount){await records.deleteOne({id:receiptId});throw new CheckoutError(409,"ORDER_CHANGED","This order changed while the receipt was uploading. Refresh and try again.");}
 if(order.paymentReceipt?.id)await records.deleteOne({id:order.paymentReceipt.id,orderId:order.id,storeId:order.storeId}).catch(()=>{});
 return paymentReceipt;
}
function checkoutFingerprint(request,ownerKey,receiptData,hashToken){
 return hashToken(`quickcart-order-request-v1:${fingerprintOrderRequest(request,ownerKey)}:${JSON.stringify(receiptData||null)}`);
}
function confirmationTokenFor(order,jwtSecret){
 if(!jwtSecret||!order?.id||!order?.storeId||!order?.clientOrderId||!order?.orderFingerprint||!order?.checkoutOwnerKey)return "";
 return createHmac("sha256",String(jwtSecret)).update(["quickcart-order-confirm-v1",order.storeId,order.id,order.clientOrderId,order.orderFingerprint,order.checkoutOwnerKey].join("\u0000")).digest("hex");
}
function canonicalRequestFromBody(body,customer){
 return canonicalOrderRequest({...body,customerId:customer?.sub||null,customerEmail:customer?.email||body.customerEmail,paymentMethod:body.paymentMethod||"pay_on_delivery",fulfillment:body.fulfillment||"pickup"});
}
function publicQuote(quote){return {storeId:quote.storeId,currency:quote.currency,fulfillment:quote.fulfillment,items:quote.items.map(({id,name,price,quantity})=>({id,name,price,quantity})),subtotal:quote.subtotal,deliveryFee:quote.deliveryFee,discount:quote.discount,total:quote.total,discountDetails:quote.discountDetails,calculation:quote.calculation,quoteVersion:quote.quoteVersion}}
function storedQuote(quote){return {storeId:quote.storeId,currency:quote.currency,fulfillment:quote.fulfillment,items:quote.items.map(item=>({...item})),subtotal:quote.subtotal,deliveryFee:quote.deliveryFee,discount:quote.discount,total:quote.total,subtotalMinor:quote.subtotalMinor,deliveryFeeMinor:quote.deliveryFeeMinor,discountMinor:quote.discountMinor,totalMinor:quote.totalMinor,discountDetails:quote.discountDetails,calculation:quote.calculation,quoteVersion:quote.quoteVersion}}
function publicOrderSummary(order,confirmationToken=""){
 return {orderId:order.id,storeId:order.storeId,items:(order.items||[]).map(({id,name,price,quantity})=>({id,name,price,quantity})),currency:order.currency||"NGN",subtotal:Number(order.subtotal||0),deliveryFee:Number(order.deliveryFee||0),discount:Number(order.discount||0),discountDetails:order.discountDetails||null,total:Number(order.total||0),fulfillment:order.fulfillment,status:order.status,paymentMethod:order.paymentMethod,paymentStatus:order.paymentStatus,paymentReceiptRequired:order.paymentReceiptRequired===true,guestCheckout:order.guestCheckout===true,createdAt:order.createdAt,confirmationToken,replayed:true}
}
function publicOrderDetails(order){
 return {id:order.id,storeId:order.storeId,customerId:order.customerId||null,customerEmail:order.customerEmail||"",customerName:order.customerName||"Customer",customerPhone:order.customerPhone||"",address:order.address||"",fulfillment:order.fulfillment||"pickup",paymentMethod:order.paymentMethod||"seller_direct",paymentStatus:order.paymentStatus||"pending",paymentReceiptRequired:order.paymentReceiptRequired===true,paymentReceipt:order.paymentReceipt||null,paymentVerifiedAt:order.paymentVerifiedAt||null,currency:order.currency||"NGN",items:Array.isArray(order.items)?order.items:[],subtotal:Number(order.subtotal||0),deliveryFee:Number(order.deliveryFee||0),discount:Number(order.discount||0),discountCode:order.discountCode||"",discountDetails:order.discountDetails||null,total:Number(order.total||0),status:order.status||"new",statusHistory:order.statusHistory||[],changeHistory:order.changeHistory||[],inventoryReservationStatus:order.inventoryReservationStatus||"legacy",guestCheckout:order.guestCheckout===true,whatsappSent:order.whatsappSent===true,whatsappSentAt:order.whatsappSentAt||null,receiptData:order.receiptData||null,createdAt:order.createdAt,updatedAt:order.updatedAt||order.createdAt}
}
function modifiedOrderTotals(order,items){
 const subtotalMinor=items.reduce((sum,item)=>sum+toMinorUnits(item.price,"order item price")*Number(item.quantity),0);
 if(!Number.isSafeInteger(subtotalMinor))throw new CheckoutError(409,"ORDER_TOTAL_INVALID","This order total cannot be safely recalculated. Contact the seller.");
 const deliveryFeeMinor=toMinorUnits(order.deliveryFee||0,"delivery fee");
 let discountMinor=0;const details=order.discountDetails;
 if(details?.type==="percent"){
  const percent=Number(details.value);
  if(Number.isFinite(percent)&&percent>0&&percent<=100)discountMinor=Math.min(subtotalMinor,Math.round(subtotalMinor*percent/100));
 }else if(details?.type==="fixed")discountMinor=Math.min(subtotalMinor,toMinorUnits(details.value,"fixed discount"));
 if(Array.isArray(details?.productIds)&&details.productIds.length&&!items.some(item=>details.productIds.map(String).includes(String(item.id))))discountMinor=0;
 if(Number.isSafeInteger(Number(details?.minimumSubtotalMinor))&&subtotalMinor<Number(details.minimumSubtotalMinor))discountMinor=0;
 const totalMinor=Math.max(0,subtotalMinor+deliveryFeeMinor-discountMinor);
 return {subtotal:fromMinorUnits(subtotalMinor),deliveryFee:fromMinorUnits(deliveryFeeMinor),discount:fromMinorUnits(discountMinor),total:fromMinorUnits(totalMinor),calculation:{currency:order.currency||"NGN",precision:2,subtotalMinor,deliveryFeeMinor,discountMinor,totalMinor}};
}
function attemptDocumentId(storeId,clientOrderId,hashToken){return hashToken(`quickcart-checkout-attempt-v1:${storeId}:${clientOrderId}`)}
async function resolveOrderCustomer(req,database,{jwt,jwtSecret}){
 const header=String(req.headers.authorization||"").trim();
 if(!header)return null;
 if(!/^Bearer\s+/i.test(header))throw new CheckoutError(401,"INVALID_CUSTOMER_SESSION","Your customer session is invalid. Sign in again or continue as a guest.");
 const token=header.replace(/^Bearer\s+/i,"").trim();
 if(!token)throw new CheckoutError(401,"INVALID_CUSTOMER_SESSION","Your customer session is invalid. Sign in again or continue as a guest.");
 try{
  const payload=jwt.verify(token,jwtSecret,{algorithms:["HS256"],issuer:"quickcart",audience:"quickcart-customer"});
  if(payload?.role!=="customer"||!payload?.sub)throw new Error("invalid_customer_claims");
  const current=await database.collection("customer_users").findOne({id:payload.sub},{projection:{id:1,email:1,emailVerified:1,authVersion:1,isActive:1,disabled:1,suspendedAt:1,deletedAt:1,status:1}});
  const unavailable=!current||current.emailVerified!==true||current.isActive===false||current.disabled===true||Boolean(current.suspendedAt)||Boolean(current.deletedAt)||Boolean(current.status&&current.status!=="active");
  const email=normalizeEmail(current?.email);
  if(unavailable||Number(payload.authVersion||0)!==Number(current.authVersion||0)||!isValidEmail(email))throw new Error("invalid_customer_account");
  return {...payload,sub:current.id,email,role:"customer"};
 }catch(error){if(error instanceof CheckoutError)throw error;throw new CheckoutError(401,"INVALID_CUSTOMER_SESSION","Your customer session is invalid. Sign in again or continue as a guest.")}
}
async function createAndSendGuestRecoveryLink(database,orders,{hashToken,randomBytes,sendGuestOrderRecoveryEmail,now}){
 const eligible=(orders||[]).filter(order=>order?.guestCheckout===true&&isValidEmail(normalizeEmail(order.customerEmail))&&normalizePhone(order.customerPhone));
 if(!eligible.length||typeof sendGuestOrderRecoveryEmail!=="function")return {skipped:true};
 const email=normalizeEmail(eligible[0].customerEmail),phone=normalizePhone(eligible[0].customerPhone);
 if(eligible.some(order=>normalizeEmail(order.customerEmail)!==email||normalizePhone(order.customerPhone)!==phone))throw new Error("recovery_identity_mismatch");
 const token=randomBytes(32).toString("hex"),tokenHash=hashToken(token),created=new Date(now()),expiresAt=new Date(created.getTime()+30*60_000);
 await database.collection("order_recovery_tokens").insertOne({_id:tokenHash,email,phone,orderIds:[...new Set(eligible.map(order=>String(order.id)))].slice(0,100),createdAt:created,expiresAt});
 try{await sendGuestOrderRecoveryEmail(email,eligible[0].customerName||"Customer",token)}
 catch(error){await database.collection("order_recovery_tokens").updateOne({_id:tokenHash,usedAt:{$exists:false}},{$set:{usedAt:new Date(now()),sendFailed:true}});throw error}
 return {sent:true};
}

export function registerOrderRoutes(app,{db,auth,customerAuth,customerTokenFor,now,randomUUID,randomBytes,hashToken,getUserStore,jwt,jwtSecret,emailPattern,sendOrderUpdateEmail,sendGuestOrderRecoveryEmail,sendWhatsAppTemplate,whatsappSenderConfigured}) {
app.use('/api/orders',routeGuard);
app.use('/api/customer/orders',routeGuard);
app.use('/api/store/whatsapp-order-alerts',routeGuard);
const optionalCustomerAuth=(req,res,next)=>{
 const authorization=String(req.headers?.authorization||""),token=authorization.slice(0,7).toLowerCase()==="bearer "?authorization.slice(7).trim():"";
 if(!token)return next();
 if(typeof customerAuth!=="function")return res.status(401).json({error:"Customer authentication is unavailable.",code:"CUSTOMER_AUTH_REQUIRED"});
 return customerAuth(req,res,next);
};
const notifyOrderUpdate=async(database,order,storeName)=>{
 if(!order?.id||!order?.storeId||!order?.status)return;
 let resolvedStoreName=storeName||"QuickCart Store";
 try{
  if(!storeName)resolvedStoreName=(await database.collection("stores").findOne({id:order.storeId},{projection:{storeName:1}}))?.storeName||resolvedStoreName;
 }catch(error){safeLog("Order notification store lookup failed:",error)}
 const timestamp=()=>now?now():new Date();
 const eventKey=`order-status:${order.id}:${order.status}`;
 const emailKey=`${eventKey}:email`;
 if(typeof sendOrderUpdateEmail!=="function"||!order.customerEmail){
  await skipNotification(database,{key:emailKey,payload:{channel:"email",orderId:order.id,storeId:order.storeId,status:order.status},reason:order.customerEmail?"not_configured":"no_recipient",now:timestamp}).catch(error=>safeLog("Order email outbox skip could not be recorded:",error));
 }else{
  const result=await dispatchNotification(database,{key:emailKey,payload:{channel:"email",orderId:order.id,storeId:order.storeId,status:order.status},now:timestamp,send:()=>sendOrderUpdateEmail(order,resolvedStoreName)});
  if(result.failed)safeLog("Customer order email is queued for retry:",result.errorCode);
 }
 const whatsappKey=`${eventKey}:whatsapp`;
 const templateName=process.env.WHATSAPP_ORDER_UPDATE_TEMPLATE;
 let optedInCustomer=null;
 if(typeof sendWhatsAppTemplate==="function"&&templateName&&order.whatsappOptIn===true&&order.customerPhone){
  try{
   optedInCustomer=await database.collection("customers").findOne({storeId:order.storeId,phone:order.customerPhone,whatsappOptIn:true},{projection:{phone:1}});
  }catch(error){safeLog("Order WhatsApp consent lookup failed:",error)}
 }
 if(!optedInCustomer){
  const reason=order.whatsappOptIn!==true?"customer_not_opted_in":!templateName?"template_not_configured":typeof sendWhatsAppTemplate!=="function"?"sender_not_configured":"no_matching_consent";
  await skipNotification(database,{key:whatsappKey,payload:{channel:"whatsapp",orderId:order.id,storeId:order.storeId,status:order.status},reason,now:timestamp}).catch(error=>safeLog("Order WhatsApp outbox skip could not be recorded:",error));
  return;
 }
 const result=await dispatchNotification(database,{key:whatsappKey,payload:{channel:"whatsapp",orderId:order.id,storeId:order.storeId,status:order.status,templateName},now:timestamp,send:()=>sendWhatsAppTemplate({
  storeId:order.storeId,
  to:optedInCustomer.phone,
  name:templateName,
  languageCode:process.env.WHATSAPP_TEMPLATE_LANGUAGE||"en_US",
  parameters:[String(order.customerName||"Customer"),String(order.id).slice(0,64),String(order.status).slice(0,80),String(resolvedStoreName).slice(0,160)]
 })});
 if(result.failed)safeLog("Customer WhatsApp order update is queued for retry:",result.errorCode);
 try{
  const outbox=await database.collection("notification_outbox").findOne({_id:whatsappKey});
  const providerResult=outbox?.state==="sent"?outbox.result:null;
  if(providerResult?.messageId){
   const sentAt=new Date(outbox.sentAt||timestamp());
   const phoneNumberId=providerResult.phoneNumberId||process.env.WHATSAPP_PHONE_NUMBER_ID||"";
   const recipient=normalizeWhatsAppPhone(providerResult.recipient||optedInCustomer.phone);
   await database.collection("whatsapp_webhook_events").updateOne(
    {eventKey},
      {$setOnInsert:{eventKey,eventType:"outbound",phoneNumberId,messageId:providerResult.messageId,recipient,storeId:String(order.storeId),content:{type:"template",templateName,status:order.status},sentAt,createdAt:sentAt,deliveryStatus:"sent",expiresAt:new Date(sentAt.getTime()+30*24*60*60*1000)}},
    {upsert:true}
   );
   await recordSharedWhatsAppRoute(database,{phoneNumberId,recipient,storeId:order.storeId,orderId:order.id,updatedAt:sentAt});
  }
 }catch(error){safeLog("Outbound WhatsApp reply-correlation record could not be saved:",error)}
};
const sellerAlertPayload=order=>({channel:"whatsapp",notificationType:"seller_new_order",orderId:String(order?.id||""),storeId:String(order?.storeId||"")});
const sellerSenderIsConfigured=()=>typeof whatsappSenderConfigured==="boolean"?whatsappSenderConfigured:typeof sendWhatsAppTemplate==="function";
const sellerAlertKey=order=>"seller-order-created:"+String(order?.id||"");
const notifySellerOfNewOrder=async(database,order,store,{force=false}={})=>{
 if(!order?.id||!order?.storeId)return {skipped:true};
 const key=sellerAlertKey(order),payload=sellerAlertPayload(order),timestamp=()=>now?now():new Date();
 try{
  if(store?.whatsappOrderNotificationsEnabled!==true){
   await skipNotification(database,{key,payload,reason:"seller_opted_out",now:timestamp});
   return {skipped:true,reason:"seller_opted_out"};
  }
  const recipient=normalizeWhatsAppPhone(store?.vendorPhone||"");
  if(!recipient){
   const reason=store?.vendorPhone?"SELLER_PHONE_INVALID":"SELLER_PHONE_REQUIRED";
   return await markNotificationNeedsConfiguration(database,{key,payload,reason,now:timestamp});
  }
  const templateName=String(process.env.WHATSAPP_SELLER_ORDER_TEMPLATE||"").trim();
  if(!templateName)return await markNotificationNeedsConfiguration(database,{key,payload:{...payload,recipient},reason:"SELLER_ORDER_TEMPLATE_NOT_CONFIGURED",now:timestamp});
  if(!sellerSenderIsConfigured()||typeof sendWhatsAppTemplate!=="function")return await markNotificationNeedsConfiguration(database,{key,payload:{...payload,recipient,templateName},reason:"QUICKCART_WHATSAPP_SENDER_NOT_CONFIGURED",now:timestamp});

  const events=database.collection("whatsapp_webhook_events"),eventKey=key;
  if(await events.findOne({eventKey,deliveryStatus:"sent"}))return {sent:true,skipped:true,legacyAccepted:true};
  const result=await dispatchNotification(database,{
   key,
   payload:{...payload,recipient,templateName},
   now:timestamp,
   force,
   send:()=>sendWhatsAppTemplate({
    storeId:String(store.id),
    useSharedSender:true,
    to:recipient,
    name:templateName,
    languageCode:process.env.WHATSAPP_TEMPLATE_LANGUAGE||"en_US",
    parameters:[String(store.storeName||"QuickCart Store").slice(0,160),String(order.id||"").slice(0,64),String(order.customerName||"Customer").slice(0,160),String(order.total??0).slice(0,64)]
   })
  });
  if(result.failed){
   safeLog("Seller WhatsApp new-order alert is queued for retry:",{code:result.errorCode});
   await events.updateOne({eventKey},{$set:{deliveryStatus:"failed",failureCode:result.errorCode,updatedAt:new Date(timestamp())}}).catch(error=>safeLog("Seller alert event status could not be updated:",error));
   return result;
  }
  if(result.sent&&result.result?.messageId){
   const providerResult=result.result,sentAt=new Date(timestamp());
   const phoneNumberId=providerResult.phoneNumberId||process.env.WHATSAPP_PHONE_NUMBER_ID||"";
   const sentRecipient=normalizeWhatsAppPhone(providerResult.recipient||recipient);
   await events.updateOne({eventKey},{$setOnInsert:{eventKey,eventType:"outbound",notificationType:"seller_new_order",createdAt:sentAt,expiresAt:new Date(sentAt.getTime()+30*24*60*60*1000)},$set:{storeId:String(store.id),phoneNumberId,messageId:providerResult.messageId,recipient:sentRecipient,content:{type:"template",templateName},deliveryStatus:"sent",sentAt,updatedAt:sentAt},$unset:{failureCode:"",deliveryErrors:"",deliveryTimestamp:"",deliveryUpdatedAt:""}},{upsert:true});
   const providerStatuses=await events.find({eventType:"status",phoneNumberId,messageId:providerResult.messageId},{projection:{status:1,timestamp:1,errors:1,receivedAt:1}}).sort({receivedAt:-1}).limit(1).toArray();
   const latestProviderStatus=providerStatuses[0];
   if(latestProviderStatus?.status){
    const deliveryUpdatedAt=latestProviderStatus.receivedAt||sentAt;
    await events.updateOne({eventKey},{$set:{deliveryStatus:latestProviderStatus.status,deliveryTimestamp:latestProviderStatus.timestamp||"",deliveryErrors:Array.isArray(latestProviderStatus.errors)?latestProviderStatus.errors:[],deliveryUpdatedAt,updatedAt:deliveryUpdatedAt}});
    if(latestProviderStatus.status==="failed")await markNotificationDeliveryFailed(database,{key,providerCode:latestProviderStatus.errors?.[0]?.code,now:()=>deliveryUpdatedAt});
   }
  }
  return result;
 }catch(error){
  safeLog("Seller WhatsApp new-order notification could not be processed:",error);
  return {failed:true,errorCode:String(error?.code||"SELLER_ALERT_PROCESSING_FAILED").slice(0,80)};
 }
};
const processSellerAlertRecord=async(database,record,{force=false}={})=>{
 const [order,store]=await Promise.all([
  database.collection("orders").findOne({id:String(record.orderId||""),storeId:String(record.storeId||"")}),
  database.collection("stores").findOne({id:String(record.storeId||"")})
 ]);
 if(!order||!store){
  await skipNotification(database,{key:String(record._id),payload:sellerAlertPayload({id:record.orderId,storeId:record.storeId}),reason:"order_or_store_unavailable",now:()=>now?now():new Date()});
  return {skipped:true,reason:"order_or_store_unavailable"};
 }
 return notifySellerOfNewOrder(database,order,store,{force});
};
const processDueSellerAlerts=async(database,{storeId,force=false,limit=20}={})=>{
 const rows=force
  ?await database.collection("notification_outbox").find({notificationType:"seller_new_order",storeId:String(storeId||""),state:{$in:["failed","needs_configuration"]}}).sort({createdAt:1}).limit(limit).toArray()
  :await findDueNotifications(database,{notificationType:"seller_new_order",now:()=>now?now():new Date(),limit});
 const results=await Promise.all(rows.map(record=>processSellerAlertRecord(database,record,{force})));
 return {
  scanned:rows.length,
  sent:results.filter(result=>result?.sent).length,
  failed:results.filter(result=>result?.failed).length,
  deferred:results.filter(result=>result?.deferred||result?.state==="needs_configuration").length,
  skipped:results.filter(result=>result?.skipped).length
 };
};
app.get('/api/store/whatsapp-order-alerts',auth,async(req,res)=>{
 try{
  const database=await db(),store=await getUserStore(database,req);
  if(!store)return res.status(404).json({error:"Store not found."});
  const filter={storeId:String(store.id),notificationType:"seller_new_order"},outbox=database.collection("notification_outbox");
  const [sent,failed,needsConfiguration,sending,recent]=await Promise.all([
   outbox.countDocuments({...filter,state:"sent"}),
   outbox.countDocuments({...filter,state:"failed"}),
   outbox.countDocuments({...filter,state:"needs_configuration"}),
   outbox.countDocuments({...filter,state:"sending"}),
   outbox.find(filter,{projection:{orderId:1,state:1,attempts:1,lastErrorCode:1,configurationReason:1,createdAt:1,updatedAt:1}}).sort({createdAt:-1}).limit(8).toArray()
  ]);
  const eventKeys=recent.map(record=>"seller-order-created:"+String(record.orderId||""));
  const deliveryEvents=eventKeys.length?await database.collection("whatsapp_webhook_events").find({eventKey:{$in:eventKeys}},{projection:{eventKey:1,deliveryStatus:1,deliveryErrors:1,deliveryTimestamp:1,deliveryUpdatedAt:1}}).toArray():[];
  const deliveryByEventKey=new Map(deliveryEvents.map(event=>[event.eventKey,event]));
  const sellerPhoneConfigured=Boolean(normalizeWhatsAppPhone(store.vendorPhone||""));
  const templateConfigured=Boolean(String(process.env.WHATSAPP_SELLER_ORDER_TEMPLATE||"").trim());
  const sharedSenderConfigured=sellerSenderIsConfigured()&&typeof sendWhatsAppTemplate==="function";
  const enabled=store.whatsappOrderNotificationsEnabled===true;
  const configurationIssues=[];
  if(!enabled)configurationIssues.push("SELLER_ALERTS_DISABLED");
  else{
   if(!sellerPhoneConfigured)configurationIssues.push("SELLER_PHONE_REQUIRED");
   if(!templateConfigured)configurationIssues.push("SELLER_ORDER_TEMPLATE_NOT_CONFIGURED");
   if(!sharedSenderConfigured)configurationIssues.push("QUICKCART_WHATSAPP_SENDER_NOT_CONFIGURED");
  }
  return res.json({
   enabled,
   readiness:{sellerPhoneConfigured,templateConfigured,sharedSenderConfigured,configurationIssues},
   counts:{sent,failed,needsConfiguration,sending,attention:failed+needsConfiguration},
   recent:recent.map(record=>{const delivery=deliveryByEventKey.get("seller-order-created:"+String(record.orderId||""));return {orderId:String(record.orderId||""),state:record.state,attempts:Number(record.attempts)||0,lastErrorCode:record.lastErrorCode||"",configurationReason:record.configurationReason||"",providerDeliveryStatus:delivery?.deliveryStatus||"",providerDeliveryErrors:Array.isArray(delivery?.deliveryErrors)?delivery.deliveryErrors.map(error=>String(error?.code||"").slice(0,32)).filter(Boolean):[],deliveryUpdatedAt:delivery?.deliveryUpdatedAt||null,createdAt:record.createdAt||null,updatedAt:record.updatedAt||null}})
  });
 }catch(error){safeLog("Seller WhatsApp alert status lookup failed:",error);return res.status(503).json({error:"WhatsApp alert status is temporarily unavailable."})}
});
app.post('/api/store/whatsapp-order-alerts/retry',auth,async(req,res)=>{
 try{
  const database=await db(),store=await getUserStore(database,req);
  if(!store)return res.status(404).json({error:"Store not found."});
  if(store.whatsappOrderNotificationsEnabled!==true)return res.status(409).json({error:"Enable WhatsApp new-order alerts and save your store settings before retrying.",code:"SELLER_ALERTS_DISABLED"});
  const result=await processDueSellerAlerts(database,{storeId:String(store.id),force:true,limit:25});
  return res.json({retried:true,...result});
 }catch(error){safeLog("Seller WhatsApp alert retry failed:",error);return res.status(503).json({error:"Seller WhatsApp alerts could not be retried right now."})}
});
app.get('/api/jobs/retry-seller-order-alerts',async(req,res)=>{
 const expected=String(process.env.CRON_SECRET||""),authorization=String(req.headers?.authorization||"");
 const hasBearerScheme=authorization.slice(0,6).toLowerCase()==="bearer"&&/\s/.test(authorization[6]||"");
 const provided=Buffer.from(hasBearerScheme?authorization.slice(7).trim():""),expectedBytes=Buffer.from(expected);
 if(!expected)return res.status(503).json({error:"Scheduled alert retry is not configured.",code:"CRON_SECRET_NOT_CONFIGURED"});
 if(!hasBearerScheme||provided.length!==expectedBytes.length||!timingSafeEqual(provided,expectedBytes))return res.status(401).json({error:"Unauthorized.",code:"CRON_UNAUTHORIZED"});
 try{
  const database=await db(),result=await processDueSellerAlerts(database,{limit:20});
  return res.json({ok:true,...result});
 }catch(error){safeLog("Scheduled seller alert retry failed:",error);return res.status(503).json({error:"Seller alert retry job failed."})}
});
app.post('/api/orders/quote',checkoutLimit,async(req,res)=>{
 try{
  const database=await db();
  const customer=await resolveOrderCustomer(req,database,{jwt,jwtSecret});
  const request=canonicalRequestFromBody(req.body||{},customer);
  if(request.paymentMethod==="alatpay_bank_transfer")throw new CheckoutError(400,"PAYMENT_METHOD_UNAVAILABLE","ALATPay seller settlement is not enabled in buyer checkout. Arrange payment directly with the seller.");
  const quote=await calculateOrderQuote(database,request,{now:now?now():new Date()});
  return res.json(publicQuote(quote));
 }catch(error){
  if(error instanceof CheckoutError)return res.status(error.status).json({error:error.message,code:error.code,...(error.details?{details:error.details}:{})});
  safeLog("Checkout quote failed:",error);
  return res.status(503).json({error:"Checkout pricing is temporarily unavailable. Your cart is unchanged; try again shortly.",code:"CHECKOUT_QUOTE_UNAVAILABLE"});
 }
});

app.post('/api/orders',checkoutLimit,async(req,res)=>{
 let database,attempt,attemptId,request,ownerKey,fingerprint,confirmationToken;
 const timestamp=()=>now?now():new Date().toISOString();
 try{
  database=await db();
  const customer=await resolveOrderCustomer(req,database,{jwt,jwtSecret});
  request=canonicalRequestFromBody(req.body||{},customer);
  const clientOrderId=String(req.body?.clientOrderId||"").trim();
  if(!validClientRequestId(clientOrderId))throw new CheckoutError(400,"INVALID_IDEMPOTENCY_KEY","Checkout needs a secure request identifier. Refresh checkout and try again.");
  if(request.paymentMethod==="alatpay_bank_transfer")throw new CheckoutError(400,"PAYMENT_METHOD_UNAVAILABLE","ALATPay seller settlement is not enabled in buyer checkout. Arrange payment directly with the seller.");
  if(!jwtSecret)throw new CheckoutError(503,"ORDER_CONFIRMATION_UNAVAILABLE","Secure order tracking is temporarily unavailable. Please retry later.");
  ownerKey=ownerKeyFor(customer,request,hashToken);
  const receiptData=safeReceiptData(req.body?.receiptData);
  fingerprint=checkoutFingerprint(request,ownerKey,receiptData,hashToken);
  const orders=database.collection("orders");
  const existing=await orders.findOne({storeId:request.storeId,clientOrderId});
  if(existing){
   const sameRequest=existing.orderFingerprint===fingerprint&&existing.checkoutOwnerKey===ownerKey;
   confirmationToken=confirmationTokenFor(existing,jwtSecret);
   if(!sameRequest||!confirmationToken||!existing.customerConfirmationTokenHash||!equalDigest(hashToken(confirmationToken),existing.customerConfirmationTokenHash)){
    throw new CheckoutError(409,"ORDER_ALREADY_EXISTS","An order with this request identifier already exists but cannot be safely replayed. Use guest recovery or start a new checkout.");
   }
   const store=await database.collection("stores").findOne({id:existing.storeId});
   await notifyOrderUpdate(database,existing,store?.storeName);
   await notifySellerOfNewOrder(database,existing,store);
   return res.status(200).json(publicOrderSummary(existing,confirmationToken));
  }

  attemptId=attemptDocumentId(request.storeId,clientOrderId,hashToken);
  const attempts=database.collection("checkout_attempts");
  attempt=await attempts.findOne({_id:attemptId});
  if(attempt&&(attempt.storeId!==request.storeId||attempt.clientOrderId!==clientOrderId||attempt.ownerKey!==ownerKey||attempt.fingerprint!==fingerprint)){
   throw new CheckoutError(409,"IDEMPOTENCY_KEY_REUSED","This checkout request identifier is already bound to another buyer or cart. Start a new checkout attempt.");
  }
  if(attempt?.state==="failed")throw new CheckoutError(409,attempt.failureCode||"CHECKOUT_ATTEMPT_FAILED",attempt.failureMessage||"This checkout attempt could not be completed. Review the cart and start a new attempt.");

  let quote;
  if(attempt?.quote){
   quote=attempt.quote;
  }else{
   quote=await calculateOrderQuote(database,request,{now:timestamp()});
  }
  const expectedQuoteVersion=String(req.body?.quoteVersion||"").trim();
  if(!/^[a-f0-9]{64}$/i.test(expectedQuoteVersion))throw new CheckoutError(428,"ORDER_QUOTE_REQUIRED","Review the current server-priced order summary before confirming checkout.");
  if(expectedQuoteVersion!==quote.quoteVersion){
   return res.status(409).json({error:"A product price, discount or delivery fee changed. Review this updated order summary before confirming.",code:"ORDER_QUOTE_CHANGED",quote:publicQuote(quote)});
  }

  if(!attempt){
   const candidate={
    _id:attemptId,storeId:request.storeId,clientOrderId,ownerKey,fingerprint,
    orderId:randomUUID(),state:"reserving",quote:storedQuote(quote),
    createdAt:timestamp(),updatedAt:timestamp()
   };
   try{
    await attempts.insertOne(candidate);
    attempt=candidate;
   }catch(error){
    if(error?.code!==11000)throw error;
    attempt=await attempts.findOne({_id:attemptId});
    if(!attempt||attempt.storeId!==request.storeId||attempt.clientOrderId!==clientOrderId||attempt.ownerKey!==ownerKey||attempt.fingerprint!==fingerprint){
     throw new CheckoutError(409,"IDEMPOTENCY_KEY_REUSED","This checkout request identifier is already bound to another buyer or cart. Start a new checkout attempt.");
    }
    quote=attempt.quote||quote;
    if(expectedQuoteVersion!==quote.quoteVersion)return res.status(409).json({error:"A product price, discount or delivery fee changed. Review this updated order summary before confirming.",code:"ORDER_QUOTE_CHANGED",quote:publicQuote(quote)});
   }
  }
  const store=await database.collection("stores").findOne({id:request.storeId});
  if(!store)throw new CheckoutError(404,"STORE_NOT_FOUND","Store not found.");
  const orderId=String(attempt.orderId);
  try{
   for(const item of quote.items)await reserveOrderInventory(database,{orderId,storeId:request.storeId,item,now:timestamp});
  }catch(error){
   if(error instanceof CheckoutError&&["INSUFFICIENT_STOCK","PRODUCT_UNAVAILABLE"].includes(error.code)){
    try{
     await releaseOrderInventory(database,orderId,request.storeId,{now:timestamp});
     await attempts.updateOne({_id:attemptId},{$set:{state:"failed",failureCode:error.code,failureMessage:error.message,updatedAt:timestamp()}});
    }catch(releaseError){
     safeLog("Checkout stock compensation requires reconciliation:",releaseError);
     await attempts.updateOne({_id:attemptId},{$set:{state:"reconciliation_required",lastErrorCode:"INVENTORY_RECONCILIATION_REQUIRED",updatedAt:timestamp()}}).catch(()=>{});
     return res.status(503).json({error:"This checkout needs an inventory reconciliation before it can continue. Contact the seller and do not submit a new order.",code:"INVENTORY_RECONCILIATION_REQUIRED"});
    }
   }
   throw error;
  }

  confirmationToken=confirmationTokenFor({id:orderId,storeId:request.storeId,clientOrderId,orderFingerprint:fingerprint,checkoutOwnerKey:ownerKey},jwtSecret);
  const paymentMethod=normalizePaymentMethod(request.paymentMethod);
  const order={
   id:orderId,storeId:request.storeId,clientOrderId,checkoutOwnerKey:ownerKey,orderFingerprint:fingerprint,
   source:"marketplace",customerId:request.customerId,customerEmail:request.customerEmail,
   customerName:request.customerName,customerPhone:request.customerPhone,whatsappOptIn:request.whatsappOptIn,
   address:request.address,fulfillment:request.fulfillment,paymentMethod,
   paymentArrangement:paymentMethod==="seller_direct"?"Arrange payment directly with the seller.":paymentMethod==="bank_transfer"?"Seller-provided bank transfer; payment is not automatically verified.":"Payment is due to the seller at handoff.",
   items:quote.items.map(({id,name,price,priceMinor,quantity})=>({id,name,price,priceMinor,quantity,inventoryTracked:true})),
   subtotal:quote.subtotal,deliveryFee:quote.deliveryFee,discount:quote.discount,
   discountCode:quote.discountDetails?.code||"",discountDetails:quote.discountDetails,
   currency:quote.currency,calculation:quote.calculation,total:quote.total,
   status:"new",paymentStatus:paymentMethod==="pay_on_delivery"?"due_on_delivery":"pending",paymentReceiptRequired:true,
   paymentProvider:null,inventoryReservationStatus:"reserved",
   receiptData,customerConfirmationTokenHash:hashToken(confirmationToken),customerConfirmedAt:null,
   guestCheckout:!customer,statusHistory:[{status:"new",at:timestamp(),actor:{type:"system",id:"marketplace"}}],changeHistory:[],
   createdAt:timestamp(),updatedAt:timestamp()
  };
  try{
   await orders.insertOne(order);
  }catch(error){
   const committed=await orders.findOne({storeId:request.storeId,clientOrderId});
   if(committed&&committed.orderFingerprint===fingerprint&&committed.checkoutOwnerKey===ownerKey){
    const replayToken=confirmationTokenFor(committed,jwtSecret);
    return res.status(200).json(publicOrderSummary(committed,replayToken));
   }
   if(committed)throw new CheckoutError(409,"ORDER_ALREADY_EXISTS","An order with this request identifier already exists. Use its secure tracking link or guest recovery.");
   // A failed write can be ambiguous. Keep the durable inventory reservations so
   // the same key can finish the exact same order on retry; never compensate stock
   // until the database proves that no order committed.
   await attempts.updateOne({_id:attemptId},{$set:{state:"reserving",lastErrorCode:"ORDER_WRITE_PENDING",updatedAt:timestamp()}}).catch(()=>{});
   return res.status(503).json({error:"The order may already have been saved. Retry with the same request identifier to recover it; do not start another attempt.",code:"ORDER_WRITE_PENDING"});
  }
  await attempts.updateOne({_id:attemptId},{$set:{state:"created",orderId,updatedAt:timestamp()}});
  try{
   const customerCollection=database.collection("customers");
   await customerCollection.updateOne({storeId:request.storeId,customerEmail:request.customerEmail},{$set:{storeId:request.storeId,customerId:request.customerId,customerEmail:request.customerEmail,name:request.customerName,phone:request.customerPhone,address:request.address,updatedAt:timestamp(),...(request.whatsappOptIn?{whatsappOptIn:true,whatsappOptInAt:timestamp(),whatsappConsentSource:"checkout"}:{})},$setOnInsert:{createdAt:timestamp()}},{upsert:true});
  }catch(error){safeLog("Order customer profile update failed:",error)}
  try{await notifyOrderUpdate(database,order,store.storeName)}catch(error){safeLog("Order status notification failed:",error)}
  try{await notifySellerOfNewOrder(database,order,store)}catch(error){safeLog("Seller WhatsApp notification failed:",error)}
  if(!customer&&typeof sendGuestOrderRecoveryEmail==="function")try{await createAndSendGuestRecoveryLink(database,[order],{hashToken,randomBytes:typeof randomBytes==="function"?randomBytes:cryptoRandomBytes,sendGuestOrderRecoveryEmail,now:timestamp})}catch(error){safeLog("Guest order recovery email failed:",error)}
  return res.status(201).json({...publicOrderSummary(order,confirmationToken),replayed:false,quoteVersion:quote.quoteVersion,clientOrderId});
 }catch(error){
  if(error instanceof CheckoutError)return res.status(error.status).json({error:error.message,code:error.code,...(error.details?{details:error.details}:{})});
  safeLog("Marketplace order creation failed:",error);
  return res.status(503).json({error:"The order could not be confirmed. Your checkout request is safe; retry with the same request identifier.",code:"ORDER_CREATE_UNAVAILABLE"});
 }
});
app.post('/api/orders/guest-recovery/request',recoveryLimit,async(req,res)=>{
 try{
  const email=normalizeEmail(req.body?.email),phone=normalizePhone(req.body?.phone);
  if(!isValidEmail(email)||!phone)return res.status(400).json({error:"Enter the checkout email and phone number used for your guest order.",code:"INVALID_RECOVERY_DETAILS"});
  if(typeof sendGuestOrderRecoveryEmail!=="function")return res.status(503).json({error:"Guest order recovery is temporarily unavailable. Contact the seller or try again later.",code:"RECOVERY_UNAVAILABLE"});
  const database=await db();
  const candidates=await database.collection("orders").find({customerEmail:email,guestCheckout:true,$or:[{customerId:null},{customerId:{$exists:false}}]}).sort({createdAt:-1}).limit(500).toArray();
  const matches=candidates.filter(order=>normalizePhone(order.customerPhone)===phone).slice(0,100);
  if(matches.length)try{await createAndSendGuestRecoveryLink(database,matches,{hashToken,randomBytes:typeof randomBytes==="function"?randomBytes:cryptoRandomBytes,sendGuestOrderRecoveryEmail,now:()=>now?now():new Date()})}catch(error){safeLog("Guest order recovery request could not be delivered:",error)}
  return res.status(202).json({accepted:true,message:"If matching guest orders were found, a single-use recovery link was sent to the checkout email. Check your inbox and spam folder."});
 }catch(error){
  if(error instanceof CheckoutError)return res.status(error.status).json({error:error.message,code:error.code});
  safeLog("Guest order recovery request failed:",error);
  return res.status(503).json({error:"Guest order recovery is temporarily unavailable. Contact the seller or try again later.",code:"RECOVERY_UNAVAILABLE"});
 }
});
app.post('/api/orders/guest-recovery/claim',buyerMutationLimit,async(req,res)=>{
 const token=String(req.body?.token||"").trim();
 if(!/^[a-f0-9]{64}$/i.test(token))return res.status(404).json({error:"This recovery link is invalid or expired. Request a new link.",code:"RECOVERY_LINK_INVALID"});
 let database,claimId,tokenHash;
 try{
  database=await db();tokenHash=hashToken(token);claimId=randomUUID();
  const currentTime=new Date(now?now():new Date());
  const tokens=database.collection("order_recovery_tokens");
  const recovery=await tokens.findOne({_id:tokenHash});
  if(!recovery||recovery.usedAt||new Date(recovery.expiresAt).getTime()<=currentTime.getTime())return res.status(404).json({error:"This recovery link is invalid or expired. Request a new link.",code:"RECOVERY_LINK_INVALID"});
  const claimed=await tokens.updateOne({_id:tokenHash,usedAt:{$exists:false},expiresAt:{$gt:currentTime},$or:[{claimId:{$exists:false}},{claimUntil:{$lte:currentTime}}]},{$set:{claimId,claimUntil:new Date(currentTime.getTime()+5*60_000)}});
  if(!claimed.modifiedCount)return res.status(404).json({error:"This recovery link is invalid or expired. Request a new link.",code:"RECOVERY_LINK_INVALID"});
  const orders=await database.collection("orders").find({id:{$in:recovery.orderIds||[]},customerEmail:recovery.email,guestCheckout:true,$or:[{customerId:null},{customerId:{$exists:false}}]}).toArray();
  const recovered=[];
  for(const order of orders){
   if(normalizePhone(order.customerPhone)!==normalizePhone(recovery.phone))continue;
   const confirmationToken=(typeof randomBytes==="function"?randomBytes(32):cryptoRandomBytes(32)).toString("hex");
   const filter={id:order.id,storeId:order.storeId,customerEmail:recovery.email,...(order.customerConfirmationTokenHash?{customerConfirmationTokenHash:order.customerConfirmationTokenHash}:{customerConfirmationTokenHash:{$exists:false}})};
   const rotated=await database.collection("orders").updateOne(filter,{$set:{customerConfirmationTokenHash:hashToken(confirmationToken),updatedAt:now?now():new Date().toISOString()}});
   if(!rotated.modifiedCount)continue;
   let storeName="QuickCart Store";
   let storeSlug="";
   try{const store=await database.collection("stores").findOne({id:order.storeId},{projection:{storeName:1,slug:1}});storeName=store?.storeName||storeName;storeSlug=String(store?.slug||"")}catch{}
   recovered.push({...publicOrderSummary(order,confirmationToken),storeName,storeSlug});
  }
  await tokens.updateOne({_id:tokenHash,claimId},{$set:{usedAt:now?now():new Date().toISOString()},$unset:{claimId:"",claimUntil:""}});
  return res.json({recovered:true,orders:recovered});
 }catch(error){
  if(database&&tokenHash&&claimId)await database.collection("order_recovery_tokens").updateOne({_id:tokenHash,claimId},{$unset:{claimId:"",claimUntil:""}}).catch(()=>{});
  safeLog("Guest order recovery claim failed:",error);
  return res.status(503).json({error:"Unable to recover orders right now. Request a new link and try again.",code:"RECOVERY_CLAIM_UNAVAILABLE"});
 }
});
app.post('/api/orders/:id/customer-update',buyerMutationLimit,async(req,res)=>{
 const clock=()=>now?now():new Date().toISOString();
 try{
  const database=await db(),orders=database.collection("orders"),order=await orders.findOne({id:req.params.id});
  if(!order)return res.status(404).json({error:"Order not found."});
  const rawToken=String(req.body?.confirmationToken||"");
  let authorized=Boolean(rawToken&&order.customerConfirmationTokenHash&&equalDigest(hashToken(rawToken),order.customerConfirmationTokenHash));
  if(!authorized){
   try{
    const customer=await resolveOrderCustomer(req,database,{jwt,jwtSecret});
    if(customer)authorized=order.customerId?String(order.customerId)===String(customer.sub):normalizeEmail(order.customerEmail)===normalizeEmail(customer.email);
   }catch{}
  }
  if(!authorized)return res.status(403).json({error:"Please sign in with the customer account used to place this order, or use the secure order confirmation token."});
  const action=String(req.body?.action||"");
  if(!["cancel","reduce","increase"].includes(action))return res.status(400).json({error:"Unsupported order change."});
  let changeId=String(req.body?.changeId||"").trim();
  if(action==="cancel"&&!validClientRequestId(changeId))changeId=randomUUID();
  if(action!=="cancel"&&!validClientRequestId(changeId))return res.status(400).json({error:"A secure order-change identifier is required. Refresh the order and try again.",code:"INVALID_ORDER_CHANGE_ID"});
  const settleCancellationInventory=async(current,cancellationChangeId="")=>{
   let reconciliationRequired=false;
   if(current?.inventoryReservationStatus==="release_pending"){
    try{
     await releaseOrderInventory(database,current.id,current.storeId,{now:clock});
     await orders.updateOne({id:current.id,storeId:current.storeId,status:"cancelled",inventoryReservationStatus:"release_pending"},{$set:{inventoryReservationStatus:"released",updatedAt:clock()}});
     if(cancellationChangeId)await orders.updateOne({id:current.id,"changeHistory.changeId":cancellationChangeId},{$set:{"changeHistory.$.inventoryAdjustmentStatus":"completed"}});
    }catch(error){reconciliationRequired=error?.code==="INVENTORY_RECONCILIATION_REQUIRED";safeLog("Buyer-cancelled order inventory release requires reconciliation:",error)}
   }else if(current?.inventoryReservationStatus!=="released")reconciliationRequired=true;
   try{await database.collection("deliveries").deleteMany({storeId:current.storeId,orderId:current.id})}catch(error){safeLog("Cancelled-order delivery cleanup failed:",error)}
   const fresh=await orders.findOne({id:current.id,storeId:current.storeId});
   return {order:fresh,inventoryReleasePending:fresh?.inventoryReservationStatus!=="released",inventoryReconciliationRequired:reconciliationRequired};
  };
  const prior=(order.changeHistory||[]).find(event=>event.changeId===changeId);
  if(prior){
   if(prior.action!==action||String(prior.itemId||"")!==String(req.body?.itemId||""))return res.status(409).json({error:"This order-change identifier is already bound to another change."});
   if(prior.action==="reduce"&&prior.inventoryAdjustmentStatus!=="completed"){
    await releaseAdditionalInventory(database,{orderId:order.id,storeId:order.storeId,productId:prior.itemId,quantity:1,changeId,now:clock});
    await orders.updateOne({id:order.id,"changeHistory.changeId":changeId},{$set:{"changeHistory.$.inventoryAdjustmentStatus":"completed"}});
   }
   const fresh=await orders.findOne({id:order.id,storeId:order.storeId});
   if(prior.action==="cancel"&&fresh?.status==="cancelled"){
    const settled=await settleCancellationInventory(fresh,changeId);
    return res.status(settled.inventoryReleasePending?202:200).json({cancelled:true,inventoryReleasePending:settled.inventoryReleasePending,...(settled.inventoryReconciliationRequired?{inventoryReconciliationRequired:true}:{}),order:publicOrderDetails(settled.order),replayed:true});
   }
   return res.json({cancelled:fresh?.status==="cancelled",order:publicOrderDetails(fresh),replayed:true});
  }
  if(order.status==="cancelled"){
   if(action!=="cancel")return res.status(409).json({error:"Cancelled orders cannot be changed."});
   const settled=await settleCancellationInventory(order);
   return res.status(settled.inventoryReleasePending?202:200).json({cancelled:true,inventoryReleasePending:settled.inventoryReleasePending,...(settled.inventoryReconciliationRequired?{inventoryReconciliationRequired:true}:{}),order:publicOrderDetails(settled.order),replayed:true});
  }
  if(action==="cancel"){
   if(["delivered","picked_up"].includes(String(order.status||"")))return res.status(409).json({error:"This order is complete and cannot be cancelled.",code:"ORDER_ALREADY_COMPLETED"});
   if(!CUSTOMER_CANCELABLE_ORDER_STATUSES.includes(String(order.status||"")))return res.status(409).json({error:"Buyer cancellation is only available before seller processing begins. Contact the seller if you need help.",code:"ORDER_CANCELLATION_CLOSED"});
   if(isCustomerCancellationPaymentLocked(order))return res.status(409).json({error:"This order cannot be cancelled here while payment is verified or being confirmed. Contact the seller to arrange next steps.",code:"ORDER_CANCELLATION_PAYMENT_LOCKED"});
   if(hasActiveCustomerPaymentInitialization(order,clock()))return res.status(409).json({error:"Payment setup for this order is still in progress. Wait briefly, refresh tracking and try again.",code:"ORDER_PAYMENT_INITIALIZATION_PENDING"});
  }else if(!isCustomerOrderCancellationEligible(order,clock())){
   return res.status(409).json({error:"This order can no longer be changed because processing has started or payment is being confirmed."});
  }

  if(action==="cancel"){
   const legacy=await ensureLegacyOrderInventoryReservations(database,order,{now:clock});
   if(legacy.some(item=>item.missingProduct))return res.status(409).json({error:"Some catalogue inventory needs reconciliation before this order can be cancelled.",code:"INVENTORY_RECONCILIATION_REQUIRED"});
   const changedAt=clock();
   const result=await orders.updateOne({id:order.id,storeId:order.storeId,status:{$in:CUSTOMER_CANCELABLE_ORDER_STATUSES},items:order.items,paymentStatus:{$nin:CUSTOMER_CANCELLATION_LOCKED_PAYMENT_STATUSES},$and:[{$or:[{paymentInitializationLockId:{$exists:false}},{paymentInitializationLockExpiresAt:{$lte:clock()}}]},{$or:[{paymentProvider:{$ne:"alatpay"}},{paymentTransactionId:{$exists:false}},{paymentTransactionId:""},{paymentStatus:{$in:["failed","failure","expired","cancelled","canceled"]}}]}]},{$set:{status:"cancelled",inventoryReservationStatus:"release_pending",updatedAt:changedAt},$push:{statusHistory:{status:"cancelled",at:changedAt,actor:{type:order.customerId?"customer":"guest",...(order.customerId?{id:order.customerId}:{})}},changeHistory:{changeId,action:"cancel",at:changedAt,inventoryAdjustmentStatus:"pending"}}});
   if(!result.modifiedCount)return res.status(409).json({error:"This order changed elsewhere. Refresh tracking and try again."});
   const settled=await settleCancellationInventory({...order,status:"cancelled",inventoryReservationStatus:"release_pending"},changeId);
   try{await notifyOrderUpdate(database,settled.order)}catch(error){safeLog("Buyer cancellation notification failed:",error)}
   return res.status(settled.inventoryReleasePending?202:200).json({cancelled:true,inventoryReleasePending:settled.inventoryReleasePending,...(settled.inventoryReconciliationRequired?{inventoryReconciliationRequired:true}:{}),order:publicOrderDetails(settled.order)});
  }

  const itemId=String(req.body?.itemId||""),target=(order.items||[]).find(item=>String(item.id)===itemId);
  if(!target)return res.status(404).json({error:"That item is not part of this order."});
  if(target.inventoryTracked===false)return res.status(409).json({error:"Custom items cannot be modified online. Contact the seller to update this order."});
  if(action==="reduce"&&Number(target.quantity)<=1)return res.status(400).json({error:"Each item must stay at quantity one or more. Cancel the whole order if you no longer need it."});
  const legacy=await ensureLegacyOrderInventoryReservations(database,order,{now:clock});
  if(legacy.some(item=>item.missingProduct))return res.status(409).json({error:"Some catalogue inventory needs reconciliation before this order can be changed.",code:"INVENTORY_RECONCILIATION_REQUIRED"});
  if(action==="increase"){
   try{await reserveAdditionalInventory(database,{orderId:order.id,storeId:order.storeId,productId:itemId,quantity:1,changeId,now:clock})}
   catch(error){if(error instanceof CheckoutError)return res.status(error.status).json({error:error.message,code:error.code});throw error}
  }
  const items=(order.items||[]).map(item=>({...item})),changedItem=items.find(item=>String(item.id)===itemId),fromQuantity=Number(changedItem.quantity);
  changedItem.quantity=fromQuantity+(action==="increase"?1:-1);
  const totals=modifiedOrderTotals(order,items),changedAt=clock(),update={$set:{items,...totals,updatedAt:changedAt},$push:{changeHistory:{changeId,action,itemId,fromQuantity,toQuantity:changedItem.quantity,at:changedAt,actor:{type:order.customerId?"customer":"guest",...(order.customerId?{id:order.customerId}:{})},inventoryAdjustmentStatus:action==="reduce"?"pending":"completed"}}};
  if(order.paymentReceipt?.id)update.$unset={paymentReceipt:"",paymentVerifiedAt:"",paymentVerifiedBy:""};
  const updatedOrder=await orders.updateOne({id:order.id,storeId:order.storeId,status:{$in:CUSTOMER_CANCELABLE_ORDER_STATUSES},items:order.items,paymentStatus:{$nin:CUSTOMER_CANCELLATION_LOCKED_PAYMENT_STATUSES},$and:[{$or:[{paymentInitializationLockId:{$exists:false}},{paymentInitializationLockExpiresAt:{$lte:clock()}}]},{$or:[{paymentProvider:{$ne:"alatpay"}},{paymentTransactionId:{$exists:false}},{paymentTransactionId:""},{paymentStatus:{$in:["failed","failure","expired","cancelled","canceled"]}}]}]},update);
  if(!updatedOrder.modifiedCount){
   if(action==="increase")try{await releaseAdditionalInventory(database,{orderId:order.id,storeId:order.storeId,productId:itemId,quantity:1,changeId,now:clock})}catch(error){safeLog("Failed to compensate a rejected order increase:",error)}
   return res.status(409).json({error:"This order changed elsewhere. Refresh and try again."});
  }
  if(order.paymentReceipt?.id)await database.collection("order_payment_receipts").deleteOne({id:order.paymentReceipt.id,orderId:order.id,storeId:order.storeId}).catch(()=>{});
  let inventoryAdjustmentPending=false;
  if(action==="reduce"){
   try{
    await releaseAdditionalInventory(database,{orderId:order.id,storeId:order.storeId,productId:itemId,quantity:1,changeId,now:clock});
    await orders.updateOne({id:order.id,"changeHistory.changeId":changeId},{$set:{"changeHistory.$.inventoryAdjustmentStatus":"completed"}});
   }catch(error){inventoryAdjustmentPending=true;safeLog("Reduced order inventory release requires reconciliation:",error)}
  }
  const updated=await orders.findOne({id:order.id,storeId:order.storeId});
  return res.status(inventoryAdjustmentPending?202:200).json({cancelled:false,inventoryAdjustmentPending,order:publicOrderDetails(updated)});
 }catch(error){
  if(error instanceof CheckoutError)return res.status(error.status).json({error:error.message,code:error.code});
  safeLog("Buyer order update failed:",error);
  return res.status(503).json({error:"Unable to update this order right now. Refresh tracking before retrying.",code:"ORDER_UPDATE_UNAVAILABLE"});
 }
});
app.post('/api/orders/:id/customer-confirm',buyerMutationLimit,async(req,res)=>{
 const clock=()=>now?now():new Date().toISOString();
 try{
  const database=await db(),orders=database.collection("orders"),order=await orders.findOne({id:req.params.id});
  if(!order)return res.status(404).json({error:"Order not found."});
  const confirmationToken=String(req.body?.confirmationToken||"");
  if(!confirmationToken||!order.customerConfirmationTokenHash||!equalDigest(hashToken(confirmationToken),order.customerConfirmationTokenHash))return res.status(403).json({error:"Invalid customer confirmation."});
  const target=order.fulfillment==="pickup"?"picked_up":"delivered";
  if(order.paymentReceiptRequired===true&&order.paymentStatus!=="paid")return res.status(409).json({error:"Payment must be verified by the seller before the order can be completed.",code:"PAYMENT_VERIFICATION_REQUIRED"});
  if(order.status===target)return res.json({confirmed:true,status:target,replayed:true,updatedAt:order.customerConfirmedAt||order.updatedAt||order.createdAt});
  if(["cancelled","picked_up","delivered"].includes(order.status))return res.status(409).json({error:"This order has already been completed or cancelled."});
  if((order.fulfillment==="pickup"&&order.status!=="ready")||(order.fulfillment==="delivery"&&order.status!=="shipped"))return res.status(409).json({error:order.fulfillment==="pickup"?"The seller must mark this pickup as ready before you can confirm it.":"The seller must mark this order as shipped before you can confirm delivery."});
  const legacy=await ensureLegacyOrderInventoryReservations(database,order,{now:clock});
  if(legacy.some(item=>item.missingProduct))return res.status(202).json({error:"Order is complete, but inventory needs reconciliation.",code:"INVENTORY_RECONCILIATION_REQUIRED"});
  const confirmedAt=clock();
  const result=await orders.updateOne({id:order.id,storeId:order.storeId,status:order.status,customerConfirmationTokenHash:order.customerConfirmationTokenHash},{$set:{status:target,customerConfirmedAt:confirmedAt,updatedAt:confirmedAt},$push:{statusHistory:{status:target,at:confirmedAt,actor:{type:order.customerId?"customer":"guest",...(order.customerId?{id:order.customerId}:{})}}}});
  if(!result.modifiedCount)return res.status(409).json({error:"This order changed before confirmation. Refresh its status and try again."});
  let inventoryPending=false;
  try{
   await commitOrderInventory(database,order.id,order.storeId,{now:clock});
   await orders.updateOne({id:order.id,storeId:order.storeId},{$set:{inventoryReservationStatus:"committed",updatedAt:clock()}});
  }catch(error){inventoryPending=true;safeLog("Completed buyer order inventory commit requires reconciliation:",error)}
  const updated=await orders.findOne({id:order.id,storeId:order.storeId});
  try{await notifyOrderUpdate(database,updated)}catch(error){safeLog("Customer completion notification failed:",error)}
  return res.status(inventoryPending?202:200).json({confirmed:true,status:target,inventoryPending,updatedAt:confirmedAt});
 }catch(error){
  safeLog("Buyer order confirmation failed:",error);
  return res.status(503).json({error:"Unable to confirm the order right now.",code:"ORDER_CONFIRM_UNAVAILABLE"});
 }
});
app.post('/api/orders/:id/customer-status',async(req,res)=>{try{const database=await db(),order=await database.collection('orders').findOne({id:req.params.id});if(!order)return res.status(404).json({error:'Order not found.'});if(!req.body?.confirmationToken||!equalDigest(hashToken(String(req.body.confirmationToken)),order.customerConfirmationTokenHash))return res.status(403).json({error:'Invalid customer confirmation token.'});res.json({orderId:order.id,status:order.status,fulfillment:order.fulfillment,total:order.total,currency:order.currency||'NGN',paymentStatus:order.paymentStatus||'pending',paymentMethod:order.paymentMethod||'seller_direct',paymentReceiptRequired:order.paymentReceiptRequired===true,paymentReceipt:order.paymentReceipt||null,paymentVerifiedAt:order.paymentVerifiedAt||null,whatsappSent:order.whatsappSent===true,whatsappSentByBuyer:order.whatsappSentByBuyer===true,whatsappSentAt:order.whatsappSentAt||null,updatedAt:order.updatedAt||order.createdAt});}catch(error){console.error(error);res.status(500).json({error:'Unable to retrieve order status.'});}});
app.post('/api/orders/:id/customer-whatsapp-sent',buyerMutationLimit,async(req,res)=>{
 try{
  const database=await db(),orders=database.collection("orders"),order=await orders.findOne({id:req.params.id});
  if(!order)return res.status(404).json({error:"Order not found."});
  if(!req.body?.confirmationToken||!equalDigest(hashToken(String(req.body.confirmationToken)),order.customerConfirmationTokenHash))return res.status(403).json({error:"Invalid customer confirmation token."});
  if(order.status==="cancelled")return res.status(409).json({error:"This order was cancelled and cannot be marked as sent."});
  if(order.whatsappSent===true)return res.json({orderId:order.id,whatsappSent:true,whatsappSentByBuyer:order.whatsappSentByBuyer===true,whatsappSentAt:order.whatsappSentAt||null,updatedAt:order.updatedAt||order.createdAt,note:"This records the buyer's confirmation only; QuickCart cannot verify WhatsApp delivery."});
  const sentAt=now?now():new Date().toISOString();
  const result=await orders.updateOne({id:order.id,storeId:order.storeId,status:order.status,whatsappSent:{$ne:true}},{$set:{whatsappSent:true,whatsappSentByBuyer:true,whatsappSentAt:sentAt,updatedAt:sentAt}});
  const updated=await orders.findOne({id:order.id,storeId:order.storeId});
  if(!updated)return res.status(404).json({error:"Order not found."});
  if(!result.modifiedCount&&updated.whatsappSent!==true)return res.status(409).json({error:"Order changed while confirming. Refresh and try again."});
  return res.json({orderId:updated.id,whatsappSent:updated.whatsappSent===true,whatsappSentByBuyer:updated.whatsappSentByBuyer===true,whatsappSentAt:updated.whatsappSentAt||null,updatedAt:updated.updatedAt||updated.createdAt,note:"This records the buyer's confirmation only; QuickCart cannot verify WhatsApp delivery."});
 }catch(error){safeLog("Buyer WhatsApp handoff confirmation failed:",error);return res.status(503).json({error:"Unable to save the WhatsApp handoff confirmation."})}
});

app.get('/api/customer/orders',customerAuth,async(req,res)=>{try{const database=await db(),email=String(req.customer.email||'').trim().toLowerCase();if(!isValidEmail(email))return res.status(401).json({error:'Customer email is missing from this session.',code:'INVALID_CUSTOMER_EMAIL'});const orders=await database.collection('orders').find({customerEmail:email}, {projection:internalOrderProjection}).sort({createdAt:-1}).limit(100).toArray();res.json({orders});}catch(error){console.error(error);res.status(500).json({error:'Unable to load customer order history.'});}});
// Seller-created orders: useful for phone, walk-in, Instagram and WhatsApp sales.
// Seller-created orders support catalogue items (with stock reservation) and custom one-off items.
app.post('/api/orders/manual',auth,async(req,res)=>{
 const clock=()=>now?now():new Date().toISOString();
 try{
  const database=await db(),store=await getUserStore(database,req);
  if(!store)return res.status(404).json({error:"Store not found."});
  const customerName=String(req.body?.customerName||"").normalize("NFKC").trim();
  const customerPhone=normalizePhone(req.body?.customerPhone);
  const customerEmail=normalizeEmail(req.body?.customerEmail);
  const address=String(req.body?.address||"").normalize("NFKC").trim();
  const fulfillment=String(req.body?.fulfillment||"pickup");
  const paymentMethod=normalizePaymentMethod(req.body?.paymentMethod||"pay_on_delivery");
  const clientOrderId=String(req.body?.clientOrderId||"").trim();
  const rawItems=Array.isArray(req.body?.items)?req.body.items:[];
  if(!customerName||customerName.length>120||!customerPhone||!rawItems.length||rawItems.length>50)return res.status(400).json({error:"Enter a customer name, valid international phone number and at least one item."});
  if(!validClientRequestId(clientOrderId))return res.status(400).json({error:"A secure request identifier is required for this manual order. Retry the same draft instead of submitting it twice.",code:"INVALID_IDEMPOTENCY_KEY"});
  if(customerEmail&&!isValidEmail(customerEmail))return res.status(400).json({error:"Enter a valid customer email or leave it blank."});
  if(!["pickup","delivery"].includes(fulfillment))return res.status(400).json({error:"Choose pickup or delivery."});
  if(fulfillment==="delivery"&&(store.deliveryEnabled===false||!address||address.length>500))return res.status(400).json({error:"Enable delivery and enter a valid delivery address before creating this order."});
  const catalogue=await database.collection("products").find({storeId:store.id,active:true}).toArray();
  const byId=new Map(catalogue.map(product=>[String(product.id),product]));
  const byName=new Map();
  for(const product of catalogue){const key=String(product.name||"").normalize("NFKC").trim().toLowerCase();if(!byName.has(key))byName.set(key,[]);byName.get(key).push(product)}
  const items=[];let subtotalMinor=0,totalUnits=0;
  for(const raw of rawItems){
   const name=String(raw?.name||"").normalize("NFKC").trim().slice(0,160),quantity=Number(raw?.quantity);
   if(!name||!Number.isSafeInteger(quantity)||quantity<1||quantity>1000)return res.status(400).json({error:"Each item needs a name and a whole-number quantity between one and one thousand."});
   totalUnits+=quantity;if(totalUnits>5000)return res.status(400).json({error:"A manual order cannot contain more than five thousand units."});
   let product=raw?.id?byId.get(String(raw.id)):null;
   if(raw?.id&&!product)return res.status(400).json({error:"A selected catalogue item is no longer available. Refresh and try again."});
   if(!product&&raw?.custom!==true){
    const matching=byName.get(name.toLowerCase())||[];
    if(matching.length===1)product=matching[0];
    if(matching.length>1)return res.status(400).json({error:"Choose a unique catalogue item or mark this line as a custom item."});
   }
   const priceMinor=product?toMinorUnits(product.price,"catalogue product price"):toMinorUnits(raw?.price,"custom item price");
   const lineMinor=priceMinor*quantity;
   if(!Number.isSafeInteger(lineMinor)||subtotalMinor+lineMinor>100_000_000_000)return res.status(400).json({error:"This manual order exceeds the supported total amount."});
   subtotalMinor+=lineMinor;
   items.push({id:product?.id||null,name:product?.name||name,price:fromMinorUnits(priceMinor),priceMinor,quantity,inventoryTracked:Boolean(product)});
  }
  const deliveryFeeMinor=fulfillment==="delivery"?toMinorUnits(store.deliveryFee??0,"delivery fee"):0;
  const totalMinor=subtotalMinor+deliveryFeeMinor;
  if(!Number.isSafeInteger(totalMinor)||totalMinor>100_000_000_000)return res.status(400).json({error:"This manual order exceeds the supported total amount."});
  const whatsappOptIn=req.body?.whatsappOptIn===true;
  const ownerKey=hashToken(`quickcart-manual-order-owner-v1:${store.id}:${String(req.user?.sub||"")}`);
  const fingerprint=hashToken(JSON.stringify({source:"manual",storeId:store.id,ownerKey,customerName,customerPhone,customerEmail,address,fulfillment,paymentMethod,whatsappOptIn,items}));
  const attemptId=hashToken(`quickcart-manual-order-attempt-v1:${store.id}:${clientOrderId}`);
  const orders=database.collection("orders"),attempts=database.collection("checkout_attempts");
  const existing=await orders.findOne({storeId:store.id,clientOrderId});
  if(existing){
   if(existing.source!=="manual"||existing.orderFingerprint!==fingerprint||existing.checkoutOwnerKey!==ownerKey)return res.status(409).json({error:"This manual-order request identifier is already bound to another order."});
   return res.status(200).json({order:publicOrderDetails(existing),replayed:true});
  }
  let attempt=await attempts.findOne({_id:attemptId});
  if(attempt&&(attempt.ownerKey!==ownerKey||attempt.fingerprint!==fingerprint||attempt.storeId!==store.id||attempt.clientOrderId!==clientOrderId))return res.status(409).json({error:"This manual-order request identifier is already bound to another order."});
  if(attempt?.state==="failed")return res.status(409).json({error:attempt.failureMessage||"Inventory changed. Review the draft and start a new manual-order attempt.",code:attempt.failureCode||"MANUAL_ORDER_ATTEMPT_FAILED"});
  const orderId=attempt?.orderId||randomUUID();
  // Seller-created manual orders have no buyer checkout credential for customer receipt uploads.
  const order=attempt?.draftOrder||{
   id:orderId,storeId:store.id,clientOrderId,checkoutOwnerKey:ownerKey,orderFingerprint:fingerprint,source:"manual",
   customerId:null,customerEmail,customerName,customerPhone,whatsappOptIn,
   address:address||"Pickup from store",fulfillment,paymentMethod,
   paymentArrangement:"Payment is arranged directly between the seller and customer.",items,
   subtotal:fromMinorUnits(subtotalMinor),deliveryFee:fromMinorUnits(deliveryFeeMinor),discount:0,discountCode:"",discountDetails:null,
   currency:String(store.currency||"NGN").toUpperCase(),calculation:{currency:String(store.currency||"NGN").toUpperCase(),precision:2,subtotalMinor,deliveryFeeMinor,discountMinor:0,totalMinor},
   total:fromMinorUnits(totalMinor),status:"new",paymentStatus:paymentMethod==="pay_on_delivery"?"due_on_delivery":"pending",paymentReceiptRequired:false,
   inventoryReservationStatus:"reserved",statusHistory:[{status:"new",at:clock(),actor:{type:"seller",id:req.user?.sub||"seller"}}],changeHistory:[],createdAt:clock(),updatedAt:clock()
  };
  if(!attempt){
   const candidate={_id:attemptId,storeId:store.id,clientOrderId,ownerKey,fingerprint,orderId,state:"reserving",draftOrder:order,createdAt:clock(),updatedAt:clock()};
   try{await attempts.insertOne(candidate);attempt=candidate}
   catch(error){
    if(error?.code!==11000)throw error;
    attempt=await attempts.findOne({_id:attemptId});
    if(!attempt||attempt.ownerKey!==ownerKey||attempt.fingerprint!==fingerprint)return res.status(409).json({error:"This manual-order request identifier is already bound to another order."});
   }
  }
  const quantities=new Map();for(const item of order.items)if(item.inventoryTracked)quantities.set(String(item.id),(quantities.get(String(item.id))||0)+item.quantity);
  try{
   for(const [productId,quantity] of quantities){const product=byId.get(productId);await reserveOrderInventory(database,{orderId:order.id,storeId:store.id,item:{id:productId,name:product?.name,quantity},now:clock})}
  }catch(error){
   if(error instanceof CheckoutError&&["INSUFFICIENT_STOCK","PRODUCT_UNAVAILABLE"].includes(error.code)){
    try{await releaseOrderInventory(database,order.id,store.id,{now:clock});await attempts.updateOne({_id:attemptId},{$set:{state:"failed",failureCode:error.code,failureMessage:error.message,updatedAt:clock()}})}
    catch(releaseError){safeLog("Manual order inventory compensation requires reconciliation:",releaseError);return res.status(503).json({error:"Manual order inventory needs reconciliation. Do not retry with a new request identifier.",code:"INVENTORY_RECONCILIATION_REQUIRED"})}
   }
   if(error instanceof CheckoutError)return res.status(error.status).json({error:error.message,code:error.code});
   throw error;
  }
  try{await orders.insertOne(order)}
  catch(error){
   const committed=await orders.findOne({storeId:store.id,clientOrderId});
   if(committed?.source==="manual"&&committed.orderFingerprint===fingerprint&&committed.checkoutOwnerKey===ownerKey)return res.status(200).json({order:publicOrderDetails(committed),replayed:true});
   if(committed)return res.status(409).json({error:"This manual-order request identifier is already bound to another order."});
   await attempts.updateOne({_id:attemptId},{$set:{state:"reserving",lastErrorCode:"ORDER_WRITE_PENDING",updatedAt:clock()}}).catch(()=>{});
   return res.status(503).json({error:"The manual order may already have been saved. Retry the same draft; do not create a new request identifier.",code:"MANUAL_ORDER_WRITE_PENDING"});
  }
  await attempts.updateOne({_id:attemptId},{$set:{state:"created",updatedAt:clock()}});
  try{await database.collection("customers").updateOne({storeId:store.id,phone:customerPhone},{$set:{storeId:store.id,name:customerName,phone:customerPhone,email:customerEmail,address,updatedAt:clock(),...(whatsappOptIn?{whatsappOptIn:true,whatsappOptInAt:clock(),whatsappConsentSource:"seller-recorded"}:{})},$setOnInsert:{createdAt:clock()}},{upsert:true})}catch(error){safeLog("Manual order customer profile update failed:",error)}
  try{await notifyOrderUpdate(database,order,store.storeName)}catch(error){safeLog("Manual order notification failed:",error)}
  return res.status(201).json({order:publicOrderDetails(order),replayed:false});
 }catch(error){
  if(error instanceof CheckoutError)return res.status(error.status).json({error:error.message,code:error.code});
  safeLog("Manual seller order creation failed:",error);
  return res.status(503).json({error:"Unable to confirm the manual order. Check the order queue before trying again.",code:"MANUAL_ORDER_CREATE_UNAVAILABLE"});
 }
});
app.post('/api/orders/:id/payment-receipt',buyerMutationLimit,optionalCustomerAuth,async(req,res)=>{
 try{
  const database=await db(),orders=database.collection("orders"),order=await orders.findOne({id:req.params.id});
  if(!order)return res.status(404).json({error:"Order not found."});
  const confirmationToken=String(req.body?.confirmationToken||"");
  const validConfirmationToken=Boolean(confirmationToken&&order.customerConfirmationTokenHash&&equalDigest(hashToken(confirmationToken),order.customerConfirmationTokenHash));
  const authenticatedCustomerOwnsOrder=Boolean(req.customer?.sub&&order.customerId&&String(req.customer.sub)===String(order.customerId));
  if(!validConfirmationToken&&!authenticatedCustomerOwnsOrder)return res.status(403).json({error:"Sign in to the customer account that placed this order or use its secure tracking token."});
  const upload=parsePaymentReceiptUpload(req.body);
  const paymentReceipt=await savePaymentReceipt(database,order,upload,{actor:{type:"customer",...(req.customer?.sub&&authenticatedCustomerOwnsOrder?{id:req.customer.sub}:order.customerId?{id:order.customerId}:{})},now:()=>now?now():new Date().toISOString(),randomUUID});
  return res.status(201).json({uploaded:true,paymentReceipt,paymentStatus:order.paymentStatus});
 }catch(error){
  if(error instanceof CheckoutError)return res.status(error.status).json({error:error.message,code:error.code});
  safeLog("Customer payment receipt upload failed:",error);
  return res.status(503).json({error:"Unable to save the payment receipt. Please try again.",code:"PAYMENT_RECEIPT_UPLOAD_FAILED"});
 }
});
app.get('/api/orders/:id/payment-receipt',auth,async(req,res)=>{
 try{
  const database=await db(),store=await getUserStore(database,req);
  if(!store)return res.status(404).json({error:"Store not found."});
  const order=await database.collection("orders").findOne({id:req.params.id,storeId:store.id});
  if(!order?.paymentReceipt?.id)return res.status(404).json({error:"No payment receipt has been uploaded for this order."});
  const receipt=await database.collection("order_payment_receipts").findOne({id:order.paymentReceipt.id,orderId:order.id,storeId:store.id});
  if(!receipt)return res.status(404).json({error:"The payment receipt is no longer available."});
  return res.json({receiptId:order.paymentReceipt.id,imageDataUrl:receipt.imageDataUrl,fileName:receipt.fileName,mimeType:receipt.mimeType,sizeBytes:receipt.sizeBytes,uploadedAt:receipt.uploadedAt,uploadedBy:receipt.uploadedBy,paymentStatus:order.paymentStatus,paymentVerifiedAt:order.paymentVerifiedAt||null});
 }catch(error){safeLog("Seller payment receipt lookup failed:",error);return res.status(503).json({error:"Unable to load the payment receipt."})}
});
app.put('/api/orders/:id/payment-verification',auth,buyerMutationLimit,async(req,res)=>{
 const clock=()=>now?now():new Date().toISOString();
 try{
  const database=await db(),store=await getUserStore(database,req);
  if(!store)return res.status(404).json({error:"Store not found."});
  const orders=database.collection("orders"),current=await orders.findOne({id:req.params.id,storeId:store.id});
  if(!current)return res.status(404).json({error:"Order not found."});
  if(current.paymentReceiptRequired!==true)return res.status(409).json({error:"This order does not use payment receipt verification.",code:"PAYMENT_RECEIPT_NOT_REQUIRED"});
  if(current.paymentStatus==="paid")return res.json({paymentStatus:"paid",paymentVerifiedAt:current.paymentVerifiedAt||current.updatedAt,replayed:true});
  if(current.paymentProvider==="alatpay")return res.status(409).json({error:"This payment is verified by the payment provider and cannot be manually marked paid.",code:"PROVIDER_PAYMENT_MANAGED"});
  if(["cancelled","delivered","picked_up"].includes(current.status))return res.status(409).json({error:"Payment cannot be verified after an order is cancelled or completed.",code:"PAYMENT_VERIFICATION_CLOSED"});
  const receiptId=current.paymentReceipt?.id;
  if(!receiptId)return res.status(409).json({error:"Upload and review the payment receipt before marking this order paid.",code:"PAYMENT_RECEIPT_REQUIRED"});
  const reviewedReceiptId=String(req.body?.receiptId||"").trim();
  if(!reviewedReceiptId||reviewedReceiptId!==String(receiptId))return res.status(409).json({error:"The receipt changed or was not opened for review. Open the current receipt and approve it again.",code:"PAYMENT_RECEIPT_CHANGED"});
  const proof=await database.collection("order_payment_receipts").findOne({id:receiptId,orderId:current.id,storeId:store.id});
  if(!proof)return res.status(409).json({error:"The uploaded payment receipt is unavailable. Ask the customer to upload it again.",code:"PAYMENT_RECEIPT_MISSING"});
  if(proof.uploadedBy?.type!=="customer")return res.status(409).json({error:"Payment can only be verified after the buyer uploads a receipt.",code:"BUYER_PAYMENT_RECEIPT_REQUIRED"});
  const verifiedAt=clock(),paymentVerifiedBy=req.user?.sub||"seller";
  const result=await orders.updateOne({id:current.id,storeId:store.id,status:current.status,paymentStatus:current.paymentStatus,"paymentReceipt.id":receiptId},{$set:{paymentStatus:"paid",paymentVerifiedAt:verifiedAt,paymentVerifiedBy,updatedAt:verifiedAt},$push:{paymentHistory:{status:"paid",at:verifiedAt,actor:{type:"seller",id:paymentVerifiedBy},receiptId}}});
  if(!result.modifiedCount){
   const latest=await orders.findOne({id:current.id,storeId:store.id});
   if(latest?.paymentStatus==="paid")return res.json({paymentStatus:"paid",paymentVerifiedAt:latest.paymentVerifiedAt||latest.updatedAt,replayed:true});
   return res.status(409).json({error:"This order changed while payment was being verified. Refresh and try again.",code:"PAYMENT_VERIFICATION_CONFLICT"});
  }
  return res.json({paymentStatus:"paid",paymentVerifiedAt:verifiedAt,paymentVerifiedBy,replayed:false});
 }catch(error){
  safeLog("Seller payment verification failed:",error);
  return res.status(503).json({error:"Unable to verify payment right now. Refresh the order and try again.",code:"PAYMENT_VERIFICATION_UNAVAILABLE"});
 }
});
app.get('/api/orders',auth,async(req,res)=>{const database=await db(),store=await getUserStore(database,req);if(!store)return res.json({orders:[]});res.json({orders:await database.collection('orders').find({storeId:store.id,archivedAt:{$exists:false}},{projection:internalOrderProjection}).sort({createdAt:-1}).limit(500).toArray()});});
app.delete('/api/orders/:id',auth,async(req,res)=>{
 try{
  const database=await db(),store=await getUserStore(database,req);
  if(!store)return res.status(404).json({error:"Store not found."});
  const orders=database.collection("orders"),current=await orders.findOne({id:req.params.id,storeId:store.id});
  if(!current)return res.status(404).json({error:"Order not found."});
  if(current.archivedAt)return res.json({archived:true,replayed:true,orderId:current.id,archivedAt:current.archivedAt,historyRetained:true});
  if(!["cancelled","delivered","picked_up"].includes(current.status))return res.status(409).json({error:"Cancel or complete this order before archiving it."});
  const archivedAt=now?now():new Date().toISOString();
  const result=await orders.updateOne({id:current.id,storeId:store.id,status:current.status,archivedAt:{$exists:false}},{$set:{archivedAt,updatedAt:archivedAt}});
  if(!result.modifiedCount){
   const fresh=await orders.findOne({id:current.id,storeId:store.id});
   if(fresh?.archivedAt)return res.json({archived:true,replayed:true,orderId:fresh.id,archivedAt:fresh.archivedAt,historyRetained:true});
   return res.status(409).json({error:"This order changed elsewhere. Refresh and try again."});
  }
  return res.json({archived:true,orderId:current.id,archivedAt,historyRetained:true});
 }catch(error){safeLog("Seller order archive failed:",error);return res.status(503).json({error:"Unable to archive the order right now."})}
});
app.put('/api/orders/:id/status',auth,async(req,res)=>{
 const clock=()=>now?now():new Date().toISOString();
 try{
  const status=String(req.body?.status||"");
  const allowed=["new","confirmed","processing","ready","picked_up","shipped","delivered","cancelled"];
  if(!allowed.includes(status))return res.status(400).json({error:"Invalid order status."});
  const database=await db(),store=await getUserStore(database,req);
  if(!store)return res.status(404).json({error:"Store not found."});
  const orders=database.collection("orders"),current=await orders.findOne({id:req.params.id,storeId:store.id});
  if(!current)return res.status(404).json({error:"Order not found."});
  if(current.status===status){
   if(status==="cancelled"){
    if(current.inventoryReservationStatus==="release_pending"){
     try{
      await releaseOrderInventory(database,current.id,store.id,{now:clock});
      await orders.updateOne({id:current.id,storeId:store.id,status:"cancelled",inventoryReservationStatus:"release_pending"},{$set:{inventoryReservationStatus:"released",updatedAt:clock()}});
     }catch(error){safeLog("Retry of seller order inventory release requires reconciliation:",error);return res.status(202).json({status,inventoryPending:true})}
    }else if(current.inventoryReservationStatus!=="released"){
     return res.status(202).json({status,inventoryPending:true,inventoryReconciliationRequired:true});
    }
    await database.collection("deliveries").deleteMany({storeId:store.id,orderId:current.id});
   }else if(["delivered","picked_up"].includes(status)){
    try{await commitOrderInventory(database,current.id,store.id,{now:clock});await orders.updateOne({id:current.id,storeId:store.id},{$set:{inventoryReservationStatus:"committed",updatedAt:clock()}})}
    catch(error){safeLog("Retry of completed seller order inventory commit requires reconciliation:",error);return res.status(202).json({status,inventoryPending:true})}
   }
   try{await notifyOrderUpdate(database,current,store.storeName)}catch(error){safeLog("Order notification retry failed:",error)}
   return res.json({status,replayed:true});
  }
  if(current.status==="cancelled")return res.status(409).json({error:"Cancelled orders cannot be reopened. Create a new order instead."});
  if(status==="cancelled"&&isCustomerCancellationPaymentLocked(current))return res.status(409).json({error:current.paymentStatus==="paid"?"This order has a provider-confirmed payment. Resolve the refund or fulfilment with the seller before cancellation.":"This order has a verified or active provider payment. Wait for its terminal state before cancelling."});
  if(hasActiveCustomerPaymentInitialization(current,clock()))return res.status(409).json({error:"Payment initialization is in progress. Refresh and try again shortly.",code:"ORDER_PAYMENT_INITIALIZATION_PENDING"});
  const paymentUnverified=current.paymentReceiptRequired===true&&current.paymentStatus!=="paid";
  if(paymentUnverified){
   const cashAtHandoff=current.paymentMethod==="pay_on_delivery";
   const blocked=cashAtHandoff?["delivered","picked_up"].includes(status):["processing","ready","shipped","delivered","picked_up"].includes(status);
   if(blocked)return res.status(409).json({error:cashAtHandoff?"Upload the payment receipt and verify payment before completing this cash-on-delivery order.":"Upload the payment receipt and verify payment before fulfilment can begin.",code:"PAYMENT_VERIFICATION_REQUIRED"});
  }
  const nextStatuses={new:["confirmed","cancelled"],confirmed:["processing","cancelled"],processing:current.fulfillment==="delivery"?["shipped","cancelled"]:["ready","cancelled"],ready:current.fulfillment==="delivery"?["cancelled"]:["picked_up","cancelled"],shipped:["delivered"],delivered:[],picked_up:[],cancelled:[]};
  if(!nextStatuses[current.status]?.includes(status))return res.status(409).json({error:"That status change is not allowed for this fulfilment type. Refresh the order and choose the next available step."});
  if(["shipped","delivered"].includes(status)&&current.fulfillment!=="delivery")return res.status(409).json({error:"Only delivery orders can be shipped or delivered."});
  if(status==="ready"&&current.fulfillment!=="pickup")return res.status(409).json({error:"Only pickup orders can be marked ready."});
  if(status==="picked_up"&&current.fulfillment!=="pickup")return res.status(409).json({error:"Only pickup orders can be marked picked up."});
  let legacy=[];
  if(["cancelled","delivered","picked_up"].includes(status)){
   legacy=await ensureLegacyOrderInventoryReservations(database,current,{now:clock});
   if(legacy.some(item=>item.missingProduct))return res.status(409).json({error:"Some catalogue inventory needs reconciliation before this order can be completed.",code:"INVENTORY_RECONCILIATION_REQUIRED"});
  }
  const changedAt=clock();
  const inventoryReservationStatus=status==="cancelled"?"release_pending":["delivered","picked_up"].includes(status)?"commit_pending":current.inventoryReservationStatus;
  const result=await orders.updateOne({id:current.id,storeId:store.id,status:current.status,fulfillment:current.fulfillment,paymentStatus:current.paymentStatus,$and:[{$or:[{paymentInitializationLockId:{$exists:false}},{paymentInitializationLockExpiresAt:{$lte:changedAt}}]},...(status==="cancelled"?[{$or:[{paymentProvider:{$ne:"alatpay"}},{paymentTransactionId:{$exists:false}},{paymentTransactionId:""},{paymentStatus:{$in:["failed","failure","expired","cancelled","canceled"]}}]}]:[])]},{$set:{status,updatedAt:changedAt,...(inventoryReservationStatus?{inventoryReservationStatus}:{})},$push:{statusHistory:{status,at:changedAt,actor:{type:"seller",id:req.user?.sub||"seller"}}}});
  if(!result.modifiedCount)return res.status(409).json({error:"This order changed elsewhere. Refresh and try again."});
  let inventoryPending=false;
  if(status==="cancelled"){
   try{
    await releaseOrderInventory(database,current.id,store.id,{now:clock});
    await orders.updateOne({id:current.id,storeId:store.id},{$set:{inventoryReservationStatus:"released",updatedAt:clock()}});
    await database.collection("deliveries").deleteMany({storeId:store.id,orderId:current.id,status:{$ne:"completed"}});
   }catch(error){inventoryPending=true;safeLog("Seller-cancelled order inventory release requires reconciliation:",error)}
  }else if(["delivered","picked_up"].includes(status)){
   try{
    await commitOrderInventory(database,current.id,store.id,{now:clock});
    await orders.updateOne({id:current.id,storeId:store.id},{$set:{inventoryReservationStatus:"committed",updatedAt:clock()}});
   }catch(error){inventoryPending=true;safeLog("Completed seller order inventory commit requires reconciliation:",error)}
  }
  const updated=await orders.findOne({id:current.id,storeId:store.id});
  try{await notifyOrderUpdate(database,updated,store.storeName)}catch(error){safeLog("Order status notification failed:",error)}
  return res.status(inventoryPending?202:200).json({status,inventoryPending});
 }catch(error){
  safeLog("Seller order status update failed:",error);
  return res.status(503).json({error:"Unable to update the order right now. Refresh the queue before retrying."});
 }
});
}
