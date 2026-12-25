import React,{useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from "react";
import { createPortal } from "react-dom";
import "../../styles/storefront-polish.css";
import "../../styles/storefront-effects.css";
import "../../styles/storefront-premium.css";
import { BarChart3,Check,ChevronDown,ChevronLeft,Crown,Download,Edit3,ExternalLink,Eye,EyeOff,FileText,LogIn,LogOut,LoaderCircle,Menu,Package,PackageCheck,Plus,RefreshCw,Save,Search,Settings,Share2,ShieldCheck,ShoppingBag,Store,Tag,Trash2,TrendingUp,Truck,Upload,UserRound,Users,X,Image as ImageIcon } from "lucide-react";
import { api } from "../../lib/api.js";
import { BASE,go } from "../../lib/navigation.js";
import { body } from "../../lib/json.js";
import { fmt,formatDateTime,formatNumber,formatTime } from "../../lib/format.js";
import { getLocaleDirection,translateText,useI18n } from "../../lib/i18n.js";
import { emailOf } from "../../lib/identity.js";
import { orderDisplayTotal,dedupeCustomerOrders,mergeCustomerOrderStatus } from "../../lib/order-utils.js";
import { printReceiptDocument } from "../../lib/receipt.js";
import { Logo,Field,Loading,Empty,Notice,Modal } from "../../components/common/SharedUI.jsx";
import ProductArtwork from "../../components/common/ProductArtwork.jsx";
import SellerOrderHandoff from "../../components/common/SellerOrderHandoff.jsx";
import PhoneField from "../../components/forms/PhoneField.jsx";
import PaymentReceiptUpload from "../../components/forms/PaymentReceiptUpload.jsx";
import { isValidInternationalPhone,normalizePhone } from "../../lib/phone.js";
import { clearCheckoutRequestId,getCheckoutRequestId } from "../../lib/checkout-id.js";
import { adjustCartItemQuantity } from "../../lib/cart-quantity.js";
import { readSharedShoppingCart,subscribeToSharedShoppingCart,writeSharedShoppingCart } from "../../lib/shared-cart.js";
import { preparePaymentReceiptFile } from "../../lib/payment-receipt.js";
import { submitOrderPaymentReceipt } from "../../lib/payment-receipt-upload.js";

const PUBLIC_STORE_ACCENT_COLOR_NAMES={forestgreen:"#228b22",royalblue:"#4169e1",coral:"#ff7f50",teal:"#008080",midnightblue:"#191970"};
const getPublicStoreAccentColor=value=>{
 const color=String(value||"").trim().toLowerCase();
 if(/^#[0-9a-f]{6}$/i.test(color)||/^#[0-9a-f]{3}$/i.test(color))return color;
 return PUBLIC_STORE_ACCENT_COLOR_NAMES[color]||"#12392d";
};

function StorefrontBrandMark({store}){
 const {t}=useI18n();
 const[failed,setFailed]=useState(false);
 useEffect(()=>setFailed(false),[store?.id,store?.logo]);
 const logo=String(store?.logo||"").trim();
 return <span className="public-brand-mark">{logo&&!failed?<img src={logo} alt={store?.storeName?t("Logo for {storeName}",{storeName:store.storeName}):t("Store logo")} translate="no" onError={()=>setFailed(true)}/>:<Store size={20} strokeWidth={1.8} aria-hidden="true"/>}</span>;
}
const hideBrokenStorePhoto=event=>{
 event.currentTarget.style.display="none";
 const button=event.currentTarget.parentElement;
 if(button instanceof HTMLButtonElement)button.disabled=true;
 const zoom=button?.querySelector(".qc-shop-image-zoom");
 if(zoom)zoom.hidden=true;
};

function CustomerReceiptScanner({value,onChange}){
 const[open,setOpen]=useState(false),[preview,setPreview]=useState(""),[text,setText]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview)},[preview]);
 const parse=t=>{
  const lines=t.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const money=/[₦N]\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
  const totalLine=lines.find(x=>/total|amount due|grand total|balance due/i.test(x)&&money.test(x));
  const taxLine=lines.find(x=>/tax|vat|v\.a\.t/i.test(x)&&money.test(x));
  const date=(t.match(/\b(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2})\b/)||[])[1]||"";
  const receiptNo=(lines.find(x=>/receipt|invoice|ref|order\s*(no|#)/i.test(x))||"").replace(/^.*?(?:receipt|invoice|ref|order\s*(?:no|#)?)[\s:#-]*/i,"").trim();
  const first=lines.find(x=>/[A-Za-z]{3,}/.test(x)&&!/(receipt|invoice|date|total|tax|vat|cash|change|phone|address)/i.test(x))||lines[0]||"";
  const amount=v=>(v.match(money)||[])[1]||"";
  onChange({merchant:first,date,total:amount(totalLine||""),tax:amount(taxLine||""),receiptNo});
 };
 const scan=async file=>{
  if(!file)return;
  if(!file.type.startsWith("image/")){setError("Choose a receipt image file.");return}
  if(file.size>10*1024*1024){setError("Please choose an image smaller than 10 MB.");return}
  setError("");setText("");setOpen(true);setPreview(URL.createObjectURL(file));setBusy(true);
  let worker;
  try{
   const{createWorker}=await import("tesseract.js");
   worker=await createWorker("eng");
   const result=await worker.recognize(file);
   const raw=result.data.text||"";
   setText(raw);
   parse(raw);
   if(!raw.trim())setError("No readable text was found. Try a clearer, well-lit photo or enter the details manually.");
  }catch(e){setError("Could not read this receipt. Try a clearer image or enter the details manually.")}
  finally{if(worker)try{await worker.terminate()}catch{}setBusy(false)}
 };
 const hasData=Boolean(value.merchant||value.date||value.total||value.tax||value.receiptNo);
 return <details className="checkout-receipt" open={open} onToggle={e=>setOpen(e.currentTarget.open)}><summary><span><b>Optional receipt details (OCR only)</b><small>Text extraction only; it does not upload proof or verify payment. Use the payment receipt upload above to send proof to the seller.</small></span><span>{hasData?"Added":"Optional"}</span></summary><div className="checkout-receipt-body"><div className="receipt-drop"><input id="customer-receipt-file" type="file" accept="image/*" capture="environment" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value="";scan(file)}}/><label htmlFor="customer-receipt-file"><Upload size={18}/><strong>{busy?"Reading receipt…":"Scan for optional details"}</strong><span>This reads text only and does not submit payment proof. Use the dedicated payment receipt upload above.</span></label></div>{preview&&<img className="receipt-preview" src={preview} alt="Receipt preview"/>}{error&&<div className="form-error" role="status">{error}</div>}{hasData&&<div className="form-grid-2"><Field label="Merchant" value={value.merchant} onChange={e=>onChange({...value,merchant:e.target.value})}/><Field label="Date" value={value.date} onChange={e=>onChange({...value,date:e.target.value})}/><Field label="Amount" value={value.total} onChange={e=>onChange({...value,total:e.target.value})}/><Field label="Tax / VAT" value={value.tax} onChange={e=>onChange({...value,tax:e.target.value})}/><Field label="Receipt / reference" value={value.receiptNo} onChange={e=>onChange({...value,receiptNo:e.target.value})}/></div>}{text&&<details className="receipt-raw"><summary>View extracted text</summary><textarea rows="5" value={text} onChange={e=>setText(e.target.value)}/></details>}</div></details>
}
export function saveReceiptImage(order,locale){
 if(!order)return;
 const width=1400,pad=90,line=58,items=Array.isArray(order.items)?order.items:[];
 const height=Math.max(720,430+items.length*line);
 const canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;
 const ctx=canvas.getContext("2d");if(!ctx)return;
 const label=(message,values)=>translateText(message,locale,values),rtl=getLocaleDirection(locale)==="rtl";
 const startX=rtl?width-pad:pad,endX=rtl?pad:width-pad;
 ctx.direction=rtl?"rtl":"ltr";
 ctx.textAlign=rtl?"right":"left";
 ctx.fillStyle="#fff";ctx.fillRect(0,0,width,height);
 ctx.fillStyle="#15221c";ctx.font="700 52px Arial";ctx.fillText(String(order.storeName||"QuickCart Store"),startX,82);
 ctx.font="600 30px Arial";ctx.fillStyle="#68736e";ctx.fillText(label("Customer receipt"),startX,132);
 ctx.fillStyle="#15221c";ctx.font="500 25px Arial";ctx.fillText(label("Order #{orderId}",{orderId:String(order.id||"").slice(0,12)}),startX,210);
 ctx.fillText(order.createdAt?formatDateTime(order.createdAt,undefined,locale):"—",startX,248);
 let y=310;
 items.forEach(item=>{
  const quantity=Number(item.quantity)||1;
  ctx.font="600 30px Arial";
  ctx.textAlign=rtl?"right":"left";
  ctx.fillText(formatNumber(quantity,locale)+"× "+String(item.name||label("Item")).slice(0,55),startX,y);
  ctx.textAlign=rtl?"left":"right";
  ctx.fillText(fmt(Number(item.price||0)*quantity,locale),endX,y);
  y+=line;
 });
 ctx.strokeStyle="#15221c";ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(pad,y+14);ctx.lineTo(width-pad,y+14);ctx.stroke();
 ctx.font="700 40px Arial";ctx.textAlign=rtl?"right":"left";ctx.fillText(label("Total"),startX,y+76);
 ctx.textAlign=rtl?"left":"right";ctx.fillText(fmt(orderDisplayTotal(order),locale),endX,y+76);
 ctx.font="500 24px Arial";ctx.fillStyle="#68736e";ctx.textAlign="center";ctx.fillText(label("Powered by QuickCart"),width/2,y+135);
 const link=document.createElement("a");link.download="quickcart-receipt-"+String(order.id||"receipt").slice(0,12)+".png";link.href=canvas.toDataURL("image/png");link.click();
}
function CustomerReceiptCard({order}){
 const {t,intlLocale}=useI18n();
 const print=()=>printReceiptDocument(order,{storeName:order?.storeName,tagline:t("Customer receipt")});
 if(!order)return null;
 const orderId=String(order.id||"").slice(0,12);
 return <details open className="customer-receipt-card"><summary><FileText size={15}/>{t("Receipt")} <span>#{String(order.id).slice(0,10)}</span></summary><div className="customer-receipt-paper"><div className="receipt-brand"><Logo size={30}/><div><strong translate="no">{order.storeName||"QuickCart Store"}</strong><small>{t("Customer receipt")}</small></div></div><div className="receipt-meta"><span>{t("Order #{orderId}",{orderId})}</span><span>{order.createdAt?formatDateTime(order.createdAt,undefined,intlLocale):"—"}</span></div>{order.items?.map((item,index)=><div className="receipt-line" key={index}><span>{formatNumber(item.quantity||1,intlLocale)}× <span translate="no">{item.name}</span></span><strong>{fmt(Number(item.price||0)*Number(item.quantity||1),intlLocale)}</strong></div>)}<div className="receipt-total"><span>{t("Total")}</span><strong>{fmt(orderDisplayTotal(order),intlLocale)}</strong></div>{order.receiptData&&(order.receiptData.merchant||order.receiptData.total||order.receiptData.receiptNo)&&<div className="receipt-foot">{t("Payment receipt:")} {order.receiptData.merchant?<span translate="no">{order.receiptData.merchant}</span>:t("Uploaded")}{order.receiptData.total?<> · <span translate="no">{order.receiptData.total}</span></>:null}{order.receiptData.receiptNo?<> · {t("Reference")} <span translate="no">{order.receiptData.receiptNo}</span></>:null}</div>}<div className="receipt-actions"><button className="primary-button" type="button" onClick={print}><Download size={15}/> {t("Save PDF / Print")}</button><button className="ghost-button" type="button" onClick={()=>saveReceiptImage(order,intlLocale)}><ImageIcon size={15}/> {t("Save image")}</button></div></div></details>}
function CustomerOrderStatus({orders,loading=false,onClose,onRefresh,onModifyOrder,onDismissOrder,onPaymentReceiptUploaded,pendingReceiptOrderId,pendingReceipt,checkoutReceiptError="",initialExpandedOrderId=""}){
 const {t,intlLocale}=useI18n();
 const trackingDetailsIdPrefix=useId();
 const[busy,setBusy]=useState(""),[busyAction,setBusyAction]=useState(""),[msg,setMsg]=useState(""),[refreshing,setRefreshing]=useState(false),[lastChecked,setLastChecked]=useState(null),[receiptUploading,setReceiptUploading]=useState(""),[receiptStage,setReceiptStage]=useState(""),[receiptError,setReceiptError]=useState(""),[expandedOrderId,setExpandedOrderId]=useState(()=>String(initialExpandedOrderId||""));
 useEffect(()=>{if(!msg)return;const timer=window.setTimeout(()=>setMsg(""),120000);return()=>window.clearTimeout(timer)},[msg]);
 const confirm=async order=>{setBusy(order.id);setBusyAction("confirm");setMsg("");try{const token=localStorage.getItem("qc_order_token:"+order.id);if(!token)throw new Error("This device no longer has the secure order token. Please use the same browser used to place the order.");const d=await api("/api/orders/"+order.id+"/customer-confirm",{method:"POST",body:body({confirmationToken:token})});setMsg(d.status==="picked_up"?"Pickup confirmed successfully.":"Delivery confirmed successfully.");setLastChecked(new Date());onRefresh?.()}catch(e){setMsg(e.message||"Could not confirm the order.")}finally{setBusy("");setBusyAction("")}};
 const modify=async(order,change)=>{if(busy===order.id)return;setBusy(order.id);setBusyAction("update");setMsg("");try{const result=await onModifyOrder?.(order,change);if(!result?.order?.id)throw new Error("The server did not confirm this order update. Refresh tracking and try again.");setMsg(result.cancelled?"Order cancelled. Stock has been restored and tracking has been removed.":"Order updated. Product stock and tracking have been updated.");setLastChecked(new Date());}catch(e){setMsg(e.message||"Could not update this order. Please try again.");}finally{setBusy("");setBusyAction("")}};
 const uploadPaymentReceipt=async(order,file)=>{if(receiptUploading===order.id||!file)return;const alreadyPrepared=Boolean(file.imageDataUrl&&file.fileName);setReceiptUploading(order.id);setReceiptStage(alreadyPrepared?"uploading":"checking");setMsg("");setReceiptError("");try{const token=localStorage.getItem("qc_order_token:"+order.id),customerToken=localStorage.getItem("quickcart_customer_token");const preparedReceipt=alreadyPrepared?file:await preparePaymentReceiptFile(file,{onProgress:()=>setReceiptStage("checking")});setReceiptStage("uploading");const result=await submitOrderPaymentReceipt(order.id,preparedReceipt,{confirmationToken:token||"",customerToken:customerToken||""});onPaymentReceiptUploaded?.(order.id,result);setMsg("Payment receipt submitted. The seller must review and verify it before the order can proceed.");setLastChecked(new Date());}catch(error){setReceiptError(error.message||"Could not upload the payment receipt.")}finally{setReceiptUploading("");setReceiptStage("")}};
 const refresh=async()=>{if(!onRefresh||loading||refreshing)return;setRefreshing(true);setMsg("");try{await onRefresh();setLastChecked(new Date());setMsg("Order status updated.")}catch{setMsg("Could not update the order status. Check your connection and try again.")}finally{setRefreshing(false)}};
 const activeTrackingOrders=orders.filter(order=>order.status!=="cancelled"&&!(order.fulfillment==="pickup"&&order.status==="picked_up"));
 const inProgressCount=activeTrackingOrders.filter(order=>!["delivered","picked_up","cancelled"].includes(String(order.status||""))).length;
 const reviewCount=activeTrackingOrders.filter(order=>Boolean(order.paymentReceipt?.uploadedAt)&&order.paymentStatus!=="paid").length;
 return <Modal title="My orders & updates" eyebrow="ORDER MONITORING" subtitle="Seller progress, payment review and delivery updates in one live view." icon={PackageCheck} closeLabel="Close order monitoring" onClose={onClose} wide className="customer-tracking-modal">
  <section id="customer-order-tracking" className="customer-order-status customer-order-status-popup">
   <div className="customer-tracking-summary" role="group" aria-label="Order summary">
    <div className="customer-tracking-summary-card is-activity"><span className="customer-tracking-summary-symbol"><Package size={17}/></span><small>{t("IN PROGRESS")}</small><strong>{formatNumber(inProgressCount,intlLocale)}</strong><span>{t(inProgressCount===1?"order moving forward":"orders moving forward")}</span></div>
    <div className="customer-tracking-summary-card is-payment"><span className="customer-tracking-summary-symbol"><ShieldCheck size={17}/></span><small>{t("PAYMENT REVIEW")}</small><strong>{formatNumber(reviewCount,intlLocale)}</strong><span>{t(reviewCount===1?"needs seller review":"need seller review")}</span></div>
    <div className="customer-tracking-summary-card is-live"><span className="customer-tracking-summary-symbol"><RefreshCw size={17}/></span><small>{t("TRACKING")}</small><strong>{t("Live")}</strong><span>{t("Automatically refreshed")}</span></div>
   </div>
   <div className="customer-order-status-toolbar"><div><span className="customer-live-indicator"><i/>{t("LIVE UPDATES")}</span><span className="customer-last-checked">{lastChecked?t("Last checked {time}",{time:formatTime(lastChecked,undefined,intlLocale)}):t("Syncing automatically")}</span></div><button className="order-monitor-refresh-button" type="button" onClick={refresh} disabled={loading||refreshing}><RefreshCw size={15} className={refreshing?"is-spinning":""}/>{refreshing?t("Refreshing…"):t("Refresh status")}</button></div>
   {orders.some(order=>order?.guestCheckout)&&<div className="form-note guest-tracking-notice">You’re tracking as a guest. Keep access to your recovery email; this browser also stores a local copy for this device.</div>}
   {loading?<div className="order-monitor-loading" role="status"><LoaderCircle size={24}/><span>Loading your secure order history…</span></div>:activeTrackingOrders.length?<div className="customer-order-list">
   {activeTrackingOrders.map((o,index)=>{
    const isPickup=o.fulfillment==="pickup",cancelled=o.status==="cancelled",ready=isPickup&&o.status==="ready",done=["picked_up","delivered"].includes(o.status),preparing=isPickup&&["new","confirmed","processing"].includes(o.status),paymentReceiptRequired=o.paymentReceiptRequired===true,paymentUnverified=paymentReceiptRequired&&o.paymentStatus!=="paid",receiptUploaded=Boolean(o.paymentReceipt?.uploadedAt),cashAtHandoff=o.paymentMethod==="pay_on_delivery",completionReady=ready||(!isPickup&&o.status==="shipped"),paymentBlocksCompletion=paymentUnverified&&completionReady;
    const stage=done?3:completionReady?2:["new","confirmed","processing"].includes(o.status)?1:0;
    const lineItemCount=Array.isArray(o.items)?o.items.length:0;
    const lineItemCountLabel=t(lineItemCount===1?"{itemCount} line item":"{itemCount} line items",{itemCount:formatNumber(lineItemCount,intlLocale)});
    const orderId=String(o.id),detailsId=`${trackingDetailsIdPrefix}-order-${index}`,expanded=expandedOrderId===orderId;
    const paymentLabel=o.paymentStatus==="paid"?"Payment verified":o.paymentStatus==="due_on_delivery"?"Due on delivery":o.paymentStatus==="pending"?"Not verified":String(o.paymentStatus||"pending").replaceAll("_"," ").replace(/\b\w/g,letter=>letter.toUpperCase());
    const updated=o.updatedAt||o.createdAt,updatedLabel=updated&&!Number.isNaN(new Date(updated).getTime())?formatDateTime(updated):"—";
    const label=cancelled?"Cancelled":done?(isPickup?"Pickup completed":"Delivered"):ready?"Ready for pickup":o.status==="shipped"?"Out for delivery":o.status==="confirmed"?"Order confirmed":o.status==="processing"?"Being prepared":"Order placed";
    const actionable=completionReady;
    const action=ready?"Confirm Pickup":o.status==="shipped"?"Confirm Delivery":"";
    const message=cancelled?"This order was cancelled and will not proceed.":isPickup?(done?"Pickup is complete. This order has been removed from active tracking.":ready?"Your order is ready to collect. Confirm pickup after you have collected it.":"The seller is preparing your order. This status refreshes automatically."):(done?"Your delivery is complete.":o.status==="shipped"?"Your order is on its way. Confirm delivery when it arrives.":o.status==="confirmed"?"The seller has confirmed your order.":"The seller is preparing your order.");
    return <article className={"customer-order-status-card "+(ready?"is-ready ":"")+(done?"is-complete ":"")+"status-stage-"+stage} key={o.id} data-order-id={orderId}>
      <div className="customer-order-top"><div><span className="customer-order-type">{t(isPickup?"PICKUP":"DELIVERY")}</span><strong>#{String(o.id).slice(0,8)}</strong><span>{lineItemCountLabel}</span></div><div className="customer-order-top-actions"><span className={"customer-status-pill stage-"+stage}>{t(label)}</span>{!done&&<button className="customer-dismiss-tracking" type="button" onClick={()=>{const shortOrderId=String(o.id).slice(0,8);if(window.confirm(t("Remove order #{orderId} from your tracking view? This only hides it on this device. It will not cancel the order or delete the seller’s order record.",{orderId:shortOrderId})))onDismissOrder?.(o)}} aria-label={t("Remove order #{orderId} from tracking",{orderId:String(o.id).slice(0,8)})} title={t("Remove from tracking")}><span className="customer-dismiss-icon" aria-hidden="true">×</span><span className="customer-dismiss-label">{t("Remove tracking")}</span><span className="customer-dismiss-hint">{t("Hide this order")}</span></button>}</div></div>
      <div className="customer-order-summary-grid" role="group" aria-label={t("Order overview")}>
       <div className="is-fulfilment"><span className="customer-order-summary-icon" aria-hidden="true">{isPickup?<Store size={15}/>:<Truck size={15}/>}</span><span className="customer-order-summary-copy"><small>{t("Fulfilment")}</small><strong>{t(isPickup?"Pickup":"Delivery")}</strong></span></div>
       <div className={"is-payment"+(paymentUnverified?" is-review":o.paymentStatus==="paid"?" is-paid":"")}><span className="customer-order-summary-icon" aria-hidden="true"><ShieldCheck size={15}/></span><span className="customer-order-summary-copy"><small>{t("Payment")}</small><strong>{t(paymentLabel)}</strong></span></div>
       <div className="is-total"><span className="customer-order-summary-icon" aria-hidden="true"><Package size={15}/></span><span className="customer-order-summary-copy"><small>{t("Total")}</small><strong>{fmt(orderDisplayTotal(o))}</strong></span></div>
       <div className="is-updated"><span className="customer-order-summary-icon" aria-hidden="true"><RefreshCw size={15}/></span><span className="customer-order-summary-copy"><small>{t("Last update")}</small><strong>{updatedLabel}</strong></span></div>
      </div>
      <button className="customer-order-details-toggle" type="button" aria-label={t(expanded?"Hide full order tracking":"Open full order tracking")} aria-expanded={expanded} aria-controls={detailsId} onClick={()=>setExpandedOrderId(current=>current===orderId?"":orderId)}>
       <span className="customer-order-details-leading"><span className="customer-order-details-icon" aria-hidden="true"><Package size={16}/></span><span className="customer-order-details-copy"><strong>{t(expanded?"Full order details":"Order details")}</strong><small>{t(expanded?"Progress, items, payment and seller actions are shown below":"View progress, items, payment and seller actions")}</small></span></span>
       <span className="customer-order-details-action">{t(expanded?"Hide details":"View details")}<ChevronDown size={15} aria-hidden="true"/></span>
      </button>
      <section id={detailsId} className="customer-order-full-details" aria-label={t("Order tracking details for {orderId}",{orderId})} hidden={!expanded}>
      <div className="customer-status-track" aria-label={t(isPickup?"Pickup progress":"Delivery progress")}>
       <div className={stage>=1?"active":""}><span>1</span><small>{t("Order placed")}</small></div><i className={stage>=1?"active":""}/><div className={stage>=2?"active":""}><span>2</span><small>{t(isPickup?"Ready":"Out For Delivery")}</small></div><i className={stage>=2?"active":""}/><div className={stage>=3?"active":""}><span>3</span><small>{t(isPickup?"Picked Up":"Delivered")}</small></div>
      </div>
      <div className="customer-order-message"><strong>{t(label)}</strong><span>{t(message)}</span></div>
      {paymentReceiptRequired&&<div className="form-note customer-payment-proof" role="status"><strong>{paymentUnverified?(receiptUploaded?"Receipt submitted — awaiting seller review":"Payment receipt required"):"Payment verified"}</strong><span>{paymentUnverified?(receiptUploaded?(cashAtHandoff?"Your receipt is submitted. The seller must verify payment before the order can be completed.":"Your receipt is submitted. The seller must verify payment before fulfilment can proceed."):cashAtHandoff?"After paying the seller at pickup or delivery, upload the receipt here. The order cannot be completed until the seller verifies it.":"After paying, upload your transfer or payment receipt here. The seller must verify it before fulfilment can proceed."):"The seller has verified this payment."}</span>{checkoutReceiptError&&String(pendingReceiptOrderId)===String(o.id)&&<span className="payment-receipt-upload-error" role="alert">The checkout receipt upload did not complete: {checkoutReceiptError}</span>}{checkoutReceiptError&&String(pendingReceiptOrderId)===String(o.id)&&pendingReceipt&&!receiptUploaded&&<button className="ghost-button" type="button" disabled={receiptUploading===o.id} onClick={()=>uploadPaymentReceipt(o,pendingReceipt)}>{receiptUploading===o.id?(receiptStage==="checking"?"Checking receipt with OCR…":"Retrying receipt upload…"):"Retry selected receipt upload"}</button>}{!done&&!cancelled&&paymentUnverified&&<label className="ghost-button customer-payment-proof-upload" style={{position:"relative",overflow:"hidden"}}><Upload size={15}/>{receiptUploading===o.id?(receiptStage==="checking"?"Checking receipt with OCR…":"Uploading…"):receiptUploaded?"Replace receipt":"Upload payment receipt"}<input aria-label="Upload payment receipt" type="file" accept="image/jpeg,image/png,image/webp" disabled={receiptUploading===o.id||busy===o.id} style={{position:"absolute",inset:0,width:"100%",height:"100%",opacity:0,cursor:"pointer"}} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value="";if(file)uploadPaymentReceipt(o,file)}}/></label>}</div>}
      {["new","confirmed"].includes(o.status)&&<div className="customer-order-edit-controls"><div><strong>Need to change this order?</strong><span>You can increase or reduce quantities, or cancel before the seller starts processing it.</span></div><div className="customer-order-edit-items">{(o.items||[]).map(item=><div className="customer-order-edit-item" key={item.id}><span translate="no">{item.name}</span><div className="order-quantity-control" data-no-localize><button type="button" aria-label={t("Decrease {productName} quantity",{productName:item.name})} disabled={busy===o.id||Number(item.quantity)<=1} onClick={()=>modify(o,{action:"reduce",itemId:item.id})}>−</button><strong>{item.quantity}</strong><button type="button" aria-label={t("Increase {productName} quantity",{productName:item.name})} disabled={busy===o.id} onClick={()=>modify(o,{action:"increase",itemId:item.id})}>+</button></div></div>)}</div><button className="ghost-button customer-cancel-order" type="button" disabled={busy===o.id} onClick={()=>{if(window.confirm(t("Cancel this order? The item quantities will be returned to store stock.")))modify(o,{action:"cancel"})}}>Cancel order</button></div>}
      {isPickup&&ready&&<div className="customer-pickup-ready-note"><strong>{t("Ready For Pickup")}</strong><span>{t("Order #{orderId} is ready. Collect it from the store, then confirm your pickup below.",{orderId:String(o.id).slice(0,8)})}</span></div>}
      {isPickup&&preparing&&!done&&<div className="customer-pickup-wait-note"><span className="customer-pickup-dot" aria-hidden="true"/><span>{t("We’re waiting for the seller to mark this order ready. This status will update automatically.")}</span></div>}
      <div className="customer-order-actions">
       {cancelled?<strong className="customer-confirmed">Cancelled</strong>:done?<strong className="customer-confirmed">Confirmed ✓</strong>:action&&actionable&&!paymentBlocksCompletion?<button className={"primary-button "+(ready?"pickup-confirm-button":"")} disabled={busy===o.id} onClick={()=>confirm(o)}>{busy===o.id?(busyAction==="update"?"Updating…":"Confirming…"):action}</button>:<span className="customer-order-passive-status"><i/>{paymentBlocksCompletion?"Payment verification required before completion":isPickup?"Preparing Your Order":"Preparing Your Order"}</span>}
       <CustomerReceiptCard order={o}/>
       <SellerOrderHandoff order={o}/>
      </div>
      </section>
    </article>
   })}
   </div>:<div className="customer-tracking-empty"><span><PackageCheck size={22}/></span><strong>No active orders to show</strong><p>When a seller updates your order, it will appear here automatically.</p></div>}
   <div className="customer-tracking-trust-note"><ShieldCheck size={16}/><span>Receipts are screened on this device. Only the seller can verify that funds arrived.</span></div>
   {receiptError&&<div className="form-error customer-status-message" role="alert">{t(receiptError)}</div>}
   {msg&&<div className="form-success customer-status-message" role="status">{t(msg)}</div>}
  </section>
 </Modal>;
}
function PublicStore({data,customer,storeSlug="",trackingOrderId="",onLogin,onStoreRefresh,onSignOut}){
 const {t,intlLocale}=useI18n();
 const[q,setQ]=useState(""),[activeCategory,setActiveCategory]=useState("All"),[sortBy,setSortBy]=useState("featured"),[cart,setCart]=useState(()=>readSharedShoppingCart(customer?.email)),[customerForm,setCustomerForm]=useState({name:customer?.name||"",email:customer?.email||"",phone:"",address:""}),[ful,setFul]=useState("pickup"),[pay,setPay]=useState("pay_on_delivery"),[code,setCode]=useState(""),[disc,setDisc]=useState(null),[receiptData,setReceiptData]=useState({merchant:"",date:"",total:"",tax:"",receiptNo:""}),[msg,setMsg]=useState(""),[busy,setBusy]=useState(false),[orderEditBusy,setOrderEditBusy]=useState(""),[customerOrders,setCustomerOrders]=useState([]),[customerOrdersHydrated,setCustomerOrdersHydrated]=useState(false),[openCheckoutAfterAdd,setOpenCheckoutAfterAdd]=useState(false),[checkoutOpen,setCheckoutOpen]=useState(false),[trackingVisible,setTrackingVisible]=useState(()=>Boolean(trackingOrderId)),[expandedProductImage,setExpandedProductImage]=useState(null),[orderQuote,setOrderQuote]=useState(null),[quoteLoading,setQuoteLoading]=useState(false),[quoteError,setQuoteError]=useState(""),[quoteRefresh,setQuoteRefresh]=useState(0),[guestRecoveryEmail,setGuestRecoveryEmail]=useState(customer?.email||""),[guestRecoveryPhone,setGuestRecoveryPhone]=useState(""),[guestRecoveryBusy,setGuestRecoveryBusy]=useState(false),[guestRecoveryMessage,setGuestRecoveryMessage]=useState("");
 const[paymentReceipt,setPaymentReceipt]=useState(null),[receiptPreparing,setReceiptPreparing]=useState(false),[receiptUploadFailedOrderId,setReceiptUploadFailedOrderId]=useState(""),[checkoutReceiptError,setCheckoutReceiptError]=useState("");
 const publicNavRef=useRef(null);
 useLayoutEffect(()=>{
  const nav=publicNavRef.current,page=nav?.closest(".public-store-page");
  if(!nav||!page)return;
  const syncStickyOffset=()=>page.style.setProperty("--public-store-sticky-nav-height",`${Math.ceil(nav.getBoundingClientRect().height)}px`);
  syncStickyOffset();
  if(typeof ResizeObserver==="undefined"){
   window.addEventListener("resize",syncStickyOffset);
   return()=>{window.removeEventListener("resize",syncStickyOffset);page.style.removeProperty("--public-store-sticky-nav-height")};
  }
  const observer=new ResizeObserver(syncStickyOffset);
  observer.observe(nav);
  return()=>{observer.disconnect();page.style.removeProperty("--public-store-sticky-nav-height")};
 },[]);
 useEffect(()=>{if(!msg)return;const timer=window.setTimeout(()=>setMsg(""),120000);return()=>window.clearTimeout(timer)},[msg]);
 useEffect(()=>{
  const root=document.documentElement;
  const previousAccent=root.style.getPropertyValue("--accent"),previousAccent2=root.style.getPropertyValue("--accent-2");
  const safeColor=getPublicStoreAccentColor(data?.store?.primaryColor);
  if(data?.store){root.style.setProperty("--accent",safeColor);root.style.setProperty("--accent-2",safeColor)}
  return()=>{
   if(previousAccent)root.style.setProperty("--accent",previousAccent);else root.style.removeProperty("--accent");
   if(previousAccent2)root.style.setProperty("--accent-2",previousAccent2);else root.style.removeProperty("--accent-2");
  };
 },[data?.store?.id,data?.store?.primaryColor]);
 useEffect(()=>{setTrackingVisible(Boolean(trackingOrderId))},[trackingOrderId]);

 useEffect(()=>{if(customer?.name||customer?.email)setCustomerForm(v=>({...v,name:customer?.name||v.name,email:customer?.email||v.email}));},[customer?.id,customer?.name,customer?.email]);
 useEffect(()=>{
   setCart(readSharedShoppingCart(customer?.email));
   return subscribeToSharedShoppingCart(setCart,customer?.email);
 },[customer?.email]);
 useEffect(()=>{writeSharedShoppingCart(cart)},[cart]);

 useEffect(()=>{
   if(!data?.store)return;
   setFul(prev=>prev||"pickup");
 },[data?.store?.id,data?.store?.deliveryEnabled]);

 // Order tracking opens on demand, and immediately after checkout; it stays closed on later visits.
 useEffect(()=>{
   const storeId=data?.store?.id,email=emailOf(customer?.email);
   if(!storeId||!email||!customerOrdersHydrated)return;
   let stopped=false,requesting=false;
   const syncOrders=async()=>{
     if(stopped||requesting||document.visibilityState==="hidden")return;
     const token=localStorage.getItem("quickcart_customer_token");
     if(!token)return;
     requesting=true;
     try{
       const result=await api("/api/customer/orders",{headers:{Authorization:"Bearer "+token}});
       if(stopped||!Array.isArray(result.orders))return;
       setCustomerOrders(current=>{
         const currentById=new Map(current.map(order=>[String(order.id),order]));
         return dedupeCustomerOrders(result.orders
           .filter(order=>String(order.storeId)===String(storeId))
           .map(order=>{
             const currentOrder=currentById.get(String(order.id));
             const merged=mergeCustomerOrderStatus(currentOrder||order,order);
             return {...merged,storeName:data?.store?.storeName||"Store"};
           })
         ).slice(0,10);
       });
     }catch{
       // Keep the last confirmed server snapshot visible while offline; retry on focus/interval.
     }finally{requesting=false}
   };
   const onVisible=()=>{if(document.visibilityState==="visible")syncOrders()};
   addEventListener("focus",onVisible);
   document.addEventListener("visibilitychange",onVisible);
   const interval=setInterval(syncOrders,25000);
   return()=>{stopped=true;clearInterval(interval);removeEventListener("focus",onVisible);document.removeEventListener("visibilitychange",onVisible)};
 },[data?.store?.id,customer?.email,customerOrdersHydrated]);
 
 // Guest orders cannot use the signed-in customer order-history endpoint.
 // Poll each guest order through its own confirmation token so seller status
 // changes reach the same device without requiring a manual refresh.
 useEffect(()=>{
   const storeId=data?.store?.id,email=emailOf(customer?.email);
   if(!storeId||email||!customerOrdersHydrated)return;
   let stopped=false,requesting=false;
   const syncGuestOrders=async()=>{
     if(stopped||requesting||document.visibilityState==="hidden")return;
     const guestOrders=customerOrders.filter(order=>String(order?.storeId)===String(storeId)&&(order?.guestCheckout||!order?.customerEmail));
     if(!guestOrders.length)return;
     requesting=true;
     try{
       const results=await Promise.all(guestOrders.map(async order=>{
         const token=localStorage.getItem("qc_order_token:"+order.id);
         if(!token)return null;
         try{
           const result=await api("/api/orders/"+encodeURIComponent(order.id)+"/customer-status",{method:"POST",body:body({confirmationToken:token})});
           return {id:String(order.id),...result};
         }catch{return null}
       }));
       if(stopped)return;
       const byId=new Map(results.filter(Boolean).map(result=>[result.id,result]));
       if(!byId.size)return;
       setCustomerOrders(current=>{
         let changed=false;
         const next=current.map(order=>{
           const update=byId.get(String(order.id));
           if(!update||!update.status)return order;
           const merged=mergeCustomerOrderStatus(order,update);
           if(merged!==order)changed=true;
           return merged;
         });
         return changed?dedupeCustomerOrders(next):current;
       });
     }finally{requesting=false}
   };
   const onVisible=()=>{if(document.visibilityState==="visible")syncGuestOrders()};
   syncGuestOrders();
   const interval=setInterval(syncGuestOrders,12000);
   addEventListener("focus",onVisible);
   document.addEventListener("visibilitychange",onVisible);
   return()=>{stopped=true;clearInterval(interval);removeEventListener("focus",onVisible);document.removeEventListener("visibilitychange",onVisible)};
 },[data?.store?.id,customer?.email,customerOrdersHydrated,customerOrders.map(order=>String(order.id)).join("|")]);

 useEffect(()=>{
   const storeId=data?.store?.id,email=emailOf(customer?.email);
   // Clear the previous storefront's tracking immediately; never flash another store's orders.
   setCustomerOrders([]);
   if(!storeId){setCustomerOrdersHydrated(false);return}
   if(!email){
     let cancelled=false;setCustomerOrdersHydrated(false);
     try{const saved=JSON.parse(localStorage.getItem("qc_guest_orders:"+storeId)||"[]");if(!cancelled)setCustomerOrders(dedupeCustomerOrders(Array.isArray(saved)?saved.filter(o=>o&&String(o.storeId)===String(storeId)):[]).slice(0,10));}
     catch{if(!cancelled)setCustomerOrders([])}
     if(!cancelled)setCustomerOrdersHydrated(true);
     return()=>{cancelled=true};
   }
   let cancelled=false;
   setCustomerOrdersHydrated(false);
   const loadCustomerOrders=async()=>{
     try{
       const d=await api("/api/customer/orders",{headers:{Authorization:"Bearer "+(localStorage.getItem("quickcart_customer_token")||"")}});
       if(cancelled)return;
       const remote=Array.isArray(d.orders)?d.orders.filter(o=>String(o.storeId)===String(storeId)): [];
       let cached=[];
       try{const saved=JSON.parse(localStorage.getItem("qc_customer_orders:"+storeId+":"+email)||"[]");cached=Array.isArray(saved)?saved.filter(o=>o&&o.id!=null&&o.storeId!=null&&String(o.storeId)===String(storeId)):[]}catch{}
       const cachedById=new Map(cached.map(o=>[String(o.id),o]));
       setCustomerOrders(dedupeCustomerOrders(remote.map(order=>{
         const cachedOrder=cachedById.get(String(order.id));
         const merged=mergeCustomerOrderStatus(cachedOrder||order,order);
         return {...merged,storeName:data?.store?.storeName||"Store"};
       }).slice(0,10)));
     }catch{
       if(cancelled)return;
       try{
         const saved=JSON.parse(localStorage.getItem("qc_customer_orders:"+storeId+":"+email)||"[]");
         const matching=Array.isArray(saved)?saved.filter(o=>o&&o.id!=null&&o.storeId!=null&&String(o.storeId)===String(storeId)): [];
         setCustomerOrders(dedupeCustomerOrders(matching).slice(0,10));
       }catch{setCustomerOrders([])}
     }finally{if(!cancelled)setCustomerOrdersHydrated(true)}
   };
   loadCustomerOrders();
   return()=>{cancelled=true};
 },[data?.store?.id,customer?.email]);

 useEffect(()=>{
   const storeId=data?.store?.id,email=emailOf(customer?.email);
   if(!storeId||!customerOrdersHydrated)return;
   try{
     if(email)localStorage.setItem("qc_customer_orders:"+storeId+":"+email,JSON.stringify(customerOrders.slice(0,10)));
     else localStorage.setItem("qc_guest_orders:"+storeId,JSON.stringify(customerOrders.filter(o=>o?.guestCheckout||!o?.customerEmail).slice(0,10)));
   }catch{}
 },[data?.store?.id,customer?.email,customerOrdersHydrated,customerOrders]);

 const s=data?.store||null,p=Array.isArray(data?.products)?data.products:[],deliveryEnabled=s?s.deliveryEnabled!==false:false;
 const dismissedTrackingKey="qc_dismissed_tracking:"+String(s?.id||"")+":"+emailOf(customer?.email);
 let dismissedTrackingIds=[];
 try{const saved=JSON.parse(localStorage.getItem(dismissedTrackingKey)||"[]");if(Array.isArray(saved))dismissedTrackingIds=saved.map(String)}catch{}
 const trackingOrders=customerOrders.filter(order=>order&&order.id!=null&&String(order.storeId)===String(s?.id)&&order.status!=="cancelled"&&!(order.fulfillment==="pickup"&&order.status==="picked_up")&&!dismissedTrackingIds.includes(String(order.id)));
 const displayedTrackingOrders=trackingOrderId?trackingOrders.filter(order=>String(order.id)===String(trackingOrderId)):trackingOrders;
 const activeTrackingCount=trackingOrders.filter(order=>!["delivered","picked_up","cancelled"].includes(order.status)).length;
 const categoryOf=product=>String(product.category||product.categoryName||product.type||"General").trim()||"General";
 const categories=["All",...Array.from(new Set(p.map(categoryOf))).sort((a,b)=>a.localeCompare(b))];
 const visible=p.filter(x=>(activeCategory==="All"||categoryOf(x)===activeCategory)&&(!q||String(x.name||"").toLowerCase().includes(q.trim().toLowerCase()))).sort((a,b)=>sortBy==="price-low"?Number(a.price||0)-Number(b.price||0):sortBy==="price-high"?Number(b.price||0)-Number(a.price||0):sortBy==="name"?String(a.name||"").localeCompare(String(b.name||"")):0);
 const editableOrderLines=customerOrders.filter(o=>["new","confirmed"].includes(o.status)).flatMap(o=>(o.items||[]).map(item=>({...item,orderId:o.id,orderStatus:o.status})));
 const items=p.filter(x=>cart[x.id]).map(x=>({...x,quantity:Math.min(Number(x.stock)||0,Math.max(0,Number(cart[x.id])||0))})).filter(x=>x.quantity>0);
 const subtotal=items.reduce((a,x)=>a+Number(x.price||0)*x.quantity,0);
 const delivery=ful==="delivery"&&deliveryEnabled?Number(s?.deliveryFee||0):0;
 const discount=Number(disc?.amount||0);
 const total=Math.max(0,subtotal+delivery-discount);
 const hasCheckoutItems=items.length>0;
 const cartCount=items.reduce((sum,item)=>sum+item.quantity,0);
 const sharedCartCount=Object.values(cart).reduce((sum,quantity)=>sum+Math.max(0,Number(quantity)||0),0);
 const otherCartCount=Math.max(0,sharedCartCount-cartCount);
 const ready=Boolean(hasCheckoutItems&&ful&&customerForm.name.trim()&&customerForm.phone.trim()&&(ful==="pickup"||customerForm.address.trim()) );
 const checkoutEmail=String(customer?.email||customerForm.email||"").trim().toLowerCase();
 const checkoutPhone=normalizePhone(customerForm.phone);
 const quotePayload={storeId:s?.id,customerName:customerForm.name.trim(),customerPhone:checkoutPhone,customerEmail:checkoutEmail,address:ful==="delivery"?customerForm.address.trim():"Pickup from store",fulfillment:ful,paymentMethod:pay,discountCode:disc?.code||code.trim(),items:items.map(item=>({id:item.id,quantity:item.quantity}))};
 const quoteRequestFingerprint=JSON.stringify(quotePayload);
 const quoteEmailValid=/^[^\s@]{1,128}@[^\s@]{1,190}\.[^\s@]{2,63}$/.test(checkoutEmail);
 const quoteEligible=Boolean(ready&&quoteEmailValid&&isValidInternationalPhone(customerForm.phone));
 const quoteMatches=Boolean(orderQuote?.quoteVersion&&orderQuote.requestFingerprint===quoteRequestFingerprint);

 useEffect(()=>{
  if(!quoteEligible){setOrderQuote(null);setQuoteLoading(false);setQuoteError("");return}
  let cancelled=false;
  const token=(()=>{try{return localStorage.getItem("quickcart_customer_token")||""}catch{return ""}})();
  setOrderQuote(null);setQuoteError("");setQuoteLoading(true);
  const timer=setTimeout(async()=>{
   try{
    const quote=await api("/api/orders/quote",{method:"POST",headers:{Authorization:token?"Bearer "+token:""},body:body(quotePayload)});
    if(!cancelled)setOrderQuote({...quote,requestFingerprint:quoteRequestFingerprint});
   }catch(error){
    if(!cancelled){if(error.code==="ORDER_QUOTE_CHANGED"&&error.quote)setOrderQuote({...error.quote,requestFingerprint:quoteRequestFingerprint});setQuoteError(error.message||"Could not load current catalogue pricing.")}
   }finally{if(!cancelled)setQuoteLoading(false)}
  },350);
  return()=>{cancelled=true;clearTimeout(timer)};
 },[quoteRequestFingerprint,quoteEligible,s?.id,customer?.email,quoteRefresh]);

 useEffect(()=>{if(customer?.email)setGuestRecoveryEmail(customer.email);if(customer?.phone)setGuestRecoveryPhone(customer.phone)},[customer?.email,customer?.phone]);
 useEffect(()=>{
   // Do not prune a restored cart while storefront products are still loading.
   // An undefined products payload is a loading state, not an empty catalog.
   if(!data?.store||!Array.isArray(data?.products))return;
   setCart(prev=>{
     const next={...prev};
     let changed=false;
     for(const x of p){
       const wanted=Number(prev[x.id]||0);
       const stock=Math.max(0,Number(x.stock)||0);
       const qty=Math.min(wanted,stock);
       if(qty>0)next[x.id]=qty;else delete next[x.id];
       if(qty!==wanted)changed=true;
     }
     return changed?next:prev;
   });
 },[data?.store?.id,p.map(x=>x.id+":"+x.stock).join("|")]);

 useEffect(()=>{if(!openCheckoutAfterAdd||!items.length)return;setOpenCheckoutAfterAdd(false);setCheckoutOpen(true)},[openCheckoutAfterAdd,items.length]);
 useEffect(()=>{if(!hasCheckoutItems)setCheckoutOpen(false)},[hasCheckoutItems]);

 useEffect(()=>{
   if(!data?.store?.id||!customerOrders.length)return;
   const refresh=async()=>{
     const updates=await Promise.all(customerOrders.map(async order=>{
       try{
         const token=localStorage.getItem("qc_order_token:"+order.id);
         if(!token)return null;
         const result=await api("/api/orders/"+encodeURIComponent(order.id)+"/customer-status",{method:"POST",body:body({confirmationToken:token})});
         return {id:String(order.id),...result};
       }catch{return null}
     }));
     const byId=new Map(updates.filter(Boolean).map(update=>[String(update.id),update]));
     setCustomerOrders(current=>dedupeCustomerOrders(current.map(order=>{
       const update=byId.get(String(order.id));
       return update?mergeCustomerOrderStatus(order,update):order;
     })));
   };
   const timer=window.setInterval(refresh,10000);
   return()=>window.clearInterval(timer);
 },[data?.store?.id,customerOrders.map(o=>o.id).join("|")]);

 if(!s)return <main className="public-store-page"><Loading label="Loading store…"/></main>;

 const updateCart=(id,delta)=>{
   const adding=Number(delta)>0;
   if(adding&&cartCount===0)setOpenCheckoutAfterAdd(true);
   const product=p.find(x=>x.id===id);
   setCart(prev=>adjustCartItemQuantity(prev,id,delta,product?.stock));
   setDisc(null);
   setMsg("");
 };

 const apply=async()=>{
   setMsg("");setDisc(null);
   const normalized=code.trim().toUpperCase();
   if(!normalized)return;
   if(!items.length){setMsg("Add an item before applying a discount.");return}
   try{
     const result=await api("/api/discounts/validate",{method:"POST",body:body({storeId:s.id,code:normalized,subtotal})});
     setDisc(result);
   }catch(e){setMsg(e.message||"Invalid discount.")}
 };
 const requestGuestRecovery=async event=>{
   event.preventDefault();setGuestRecoveryMessage("");
   const email=String(guestRecoveryEmail||customerForm.email||customer?.email||"").trim().toLowerCase();
   const phone=String(guestRecoveryPhone||customerForm.phone||"");
   if(!/^[^\s@]{1,128}@[^\s@]{1,190}\.[^\s@]{2,63}$/.test(email)){setGuestRecoveryMessage("Enter the email address used at checkout.");return}
   if(!isValidInternationalPhone(phone)){setGuestRecoveryMessage("Enter the phone number with its country code that you used for checkout.");return}
   setGuestRecoveryBusy(true);
   try{const result=await api("/api/orders/guest-recovery/request",{method:"POST",headers:{Authorization:""},body:body({email,phone:normalizePhone(phone)})});setGuestRecoveryMessage(result.message||"If matching guest orders were found, a one-time recovery link was sent.")}
   catch(error){setGuestRecoveryMessage(error.message||"Could not request guest order recovery. Try again later.")}
   finally{setGuestRecoveryBusy(false)}
 };

 const checkout=async()=>{
   if(busy)return;
   if(!ready){setMsg("Enter your name, phone number and any required delivery address before checkout.");return}
   if(!isValidInternationalPhone(customerForm.phone)){setMsg("Enter a valid phone number with its country code.");return}
   if(!quoteEmailValid){setMsg("Enter a valid email address so you can recover guest orders if this device is unavailable.");return}
   if(!quoteMatches){setMsg(quoteLoading?"Checking the current catalogue price. Review the updated summary before confirming.":"Wait for and review the server-priced order summary before checkout.");return}
   const checkoutLockKey="quickcart_checkout_lock:"+String(s.id);
   try{if(sessionStorage.getItem(checkoutLockKey)==="1")return;sessionStorage.setItem(checkoutLockKey,"1")}catch{}
   setBusy(true);setMsg("");
   let clientOrderKey="";
   try{
     clientOrderKey="quickcart_checkout_client_id:"+String(s.id);
     const checkoutFingerprint=JSON.stringify({storeId:s.id,customerEmail:checkoutEmail,customerName:customerForm.name.trim(),customerPhone:checkoutPhone,address:ful==="delivery"?customerForm.address.trim():"Pickup from store",fulfillment:ful,paymentMethod:pay,discountCode:disc?.code||code.trim(),receiptData,items:items.map(item=>({id:item.id,quantity:item.quantity})).sort((a,b)=>String(a.id).localeCompare(String(b.id)))});
     const clientOrderId=getCheckoutRequestId(clientOrderKey,checkoutFingerprint);
     const customerToken=(()=>{try{return localStorage.getItem("quickcart_customer_token")||""}catch{return ""}})();
     let order;
     try{
      order=await api("/api/orders",{
       method:"POST",
       headers:{Authorization:customerToken?"Bearer "+customerToken:""},
       body:body({storeId:s.id,clientOrderId,quoteVersion:orderQuote.quoteVersion,customerName:customerForm.name.trim(),customerPhone:customerForm.phone.trim(),customerEmail:checkoutEmail,address:ful==="delivery"?customerForm.address.trim():"Pickup from store",fulfillment:ful,paymentMethod:pay,discountCode:disc?.code||code.trim(),receiptData,items:items.map(item=>({id:item.id,quantity:item.quantity}))})
      });
     }catch(error){
      if(error.code==="ORDER_QUOTE_CHANGED"&&error.quote){setOrderQuote({...error.quote,requestFingerprint:quoteRequestFingerprint});setQuoteError("Catalogue pricing changed. Review the updated server quote before confirming again.")}
      if(["INSUFFICIENT_STOCK","PRODUCT_UNAVAILABLE"].includes(error.code))clearCheckoutRequestId(clientOrderKey);
      throw error;
     }
     if(order.confirmationToken){try{localStorage.setItem("qc_order_token:"+order.orderId,order.confirmationToken)}catch{}}
     clearCheckoutRequestId(clientOrderKey);
     const checkedOutItemIds=items.map(item=>String(item.id));
     setCart(previous=>{const remaining={...previous};for(const itemId of checkedOutItemIds)delete remaining[itemId];return remaining});
     setCheckoutOpen(false);setDisc(null);setCode("");setReceiptData({merchant:"",date:"",total:"",tax:"",receiptNo:""});
     setTrackingVisible(true);
     setMsg("Order created and saved. Track seller updates in your order monitor.");
     const orderTotal=Number(order.total??orderQuote.total);
     const savedOrder={id:order.orderId,guestCheckout:!customer,storeName:s.storeName,storeId:s.id,fulfillment:ful,total:orderTotal,currency:order.currency||orderQuote.currency,status:order.status||"new",paymentMethod:order.paymentMethod||pay,paymentStatus:order.paymentStatus||(pay==="pay_on_delivery"?"due_on_delivery":"pending"),paymentReceiptRequired:order.paymentReceiptRequired===true,paymentReceipt:null,createdAt:order.createdAt||new Date().toISOString(),...(order.sellerHandoffPhone?{sellerHandoffPhone:order.sellerHandoffPhone}:{}),items:orderQuote.items.map(item=>({id:item.id,name:item.name,price:item.price,quantity:item.quantity}))};
     setCustomerOrders(current=>dedupeCustomerOrders([savedOrder,...current]).slice(0,10));
     if(paymentReceipt){
      try{
       const receiptResult=await submitOrderPaymentReceipt(order.orderId,paymentReceipt,{confirmationToken:order.confirmationToken||"",customerToken:customerToken||""});
       setCustomerOrders(current=>dedupeCustomerOrders(current.map(existing=>String(existing.id)===String(order.orderId)?{...existing,paymentReceiptRequired:true,paymentReceipt:receiptResult.paymentReceipt,paymentStatus:receiptResult.paymentStatus||existing.paymentStatus,checkoutReceiptError:""}:existing)));
       setPaymentReceipt(null);setReceiptUploadFailedOrderId("");setCheckoutReceiptError("");
      }catch(receiptError){
       setReceiptUploadFailedOrderId(String(order.orderId));setCheckoutReceiptError(receiptError.message||"The order was created, but the receipt could not be uploaded. Retry it from order tracking.");
      }
     }
     setGuestRecoveryEmail(checkoutEmail);setGuestRecoveryPhone(customerForm.phone);
   }catch(error){
     setMsg(error.message||"Could not create the order.");
   }finally{try{sessionStorage.removeItem(checkoutLockKey)}catch{}setBusy(false)}
 };

 const modifyCustomerOrder=async(order,change)=>{
    const token=localStorage.getItem("qc_order_token:"+order.id);
    const customerToken=localStorage.getItem("quickcart_customer_token");
    if(!token&&!customerToken)throw new Error("Please sign in to your customer account to change this order.");
    const changeKey="quickcart_order_change:"+String(order.id)+":"+String(change.action||"update")+":"+String(change.itemId||"order");
    const changeId=getCheckoutRequestId(changeKey,JSON.stringify({orderId:String(order.id),action:change.action,itemId:change.itemId||null}));
    const result=await api("/api/orders/"+encodeURIComponent(order.id)+"/customer-update",{method:"POST",headers:customerToken?{Authorization:"Bearer "+customerToken}:{},body:body({...(token?{confirmationToken:token}:{}),...change,changeId})});
    clearCheckoutRequestId(changeKey);
    const updated=result.order;
    if(updated)setCustomerOrders(xs=>dedupeCustomerOrders(xs.map(o=>String(o.id)===String(updated.id)?{...mergeCustomerOrderStatus(o,updated),storeName:s.storeName}:o)));
    // Surface a refreshed stock count on the product cards immediately after a successful server update.
    try{const fresh=await api("/api/storefront/"+encodeURIComponent(s.slug));onStoreRefresh?.(fresh)}catch{}
    try{
      const freshOrders=await api("/api/customer/orders",{headers:{Authorization:"Bearer "+(localStorage.getItem("quickcart_customer_token")||"")}});
      if(Array.isArray(freshOrders.orders))setCustomerOrders(current=>{
        const currentById=new Map(current.map(order=>[String(order.id),order]));
        return dedupeCustomerOrders(freshOrders.orders.filter(order=>String(order.storeId)===String(s.id)).map(order=>{
          const merged=mergeCustomerOrderStatus(currentById.get(String(order.id))||order,order);
          return {...merged,storeName:s.storeName};
        }).slice(0,10));
      });
    }catch{}
    return {cancelled:!!result.cancelled,order:updated};
  };
 const modifyProductCardOrder=async(order,change)=>{
   if(!order||busy||orderEditBusy)return;
   setOrderEditBusy(order.id);setMsg("");
   try{
     const result=await modifyCustomerOrder(order,change);
     if(!result?.order?.id)throw new Error("The server did not confirm this order update. Refresh and try again.");
     setMsg(result.cancelled?"Order cancelled. Stock has been restored and tracking has been removed.":"Order updated. Product stock and tracking have been updated.");
   }catch(e){setMsg(e.message||"Could not update the order. Please refresh and try again.");}
   finally{setOrderEditBusy("")}
 };

 const refreshOrders=async()=>{
   const updates=await Promise.all(customerOrders.map(async order=>{
     try{
       const token=localStorage.getItem("qc_order_token:"+order.id);
       if(!token)return null;
       const result=await api("/api/orders/"+encodeURIComponent(order.id)+"/customer-status",{method:"POST",body:body({confirmationToken:token})});
       return {id:String(order.id),...result};
     }catch{return null}
   }));
   const byId=new Map(updates.filter(Boolean).map(update=>[String(update.id),update]));
   setCustomerOrders(current=>dedupeCustomerOrders(current.map(order=>{
     const update=byId.get(String(order.id));
     return update?mergeCustomerOrderStatus(order,update):order;
   })));
 };
 const dismissTrackedOrder=order=>{
   try{const ids=JSON.parse(localStorage.getItem(dismissedTrackingKey)||"[]");localStorage.setItem(dismissedTrackingKey,JSON.stringify([...new Set([...(Array.isArray(ids)?ids.map(String):[]),String(order.id)])]))}catch{}
   setCustomerOrders(current=>current.filter(item=>String(item.id)!==String(order.id)));
   if(trackingOrders.length<=1)setTrackingVisible(false);
 };
 const closeTracking=()=>{
   setTrackingVisible(false);
   const slug=storeSlug||s?.slug;
   if(trackingOrderId&&slug)go("/store/"+encodeURIComponent(slug),true);
 };
 const markPaymentReceiptUploaded=(id,result)=>{
   setCustomerOrders(current=>dedupeCustomerOrders(current.map(order=>String(order.id)===String(id)?{...order,paymentReceiptRequired:true,paymentReceipt:result.paymentReceipt||null,paymentStatus:result.paymentStatus||order.paymentStatus,checkoutReceiptError:""}:order)));
   if(String(receiptUploadFailedOrderId)===String(id)){setReceiptUploadFailedOrderId("");setCheckoutReceiptError("");setPaymentReceipt(null)}
 };
 const signOut=()=>{
   setCustomerForm({name:"",email:"",phone:"",address:""});setGuestRecoveryEmail("");setGuestRecoveryPhone("");
   setCustomerOrders([]);setCustomerOrdersHydrated(false);setTrackingVisible(false);setCheckoutOpen(false);
   onSignOut?.();
 };
 const openMarketplaceCart=()=>go("/marketplace?cart=1");
 return <>
 <main className="public-store-page">
  <div className="public-store-announcement" aria-label="Store information"><span><Store size={14} aria-hidden="true"/> {t("Welcome to")} <b translate="no">{s.storeName}</b></span><i aria-hidden="true">·</i><span><ShieldCheck size={14} aria-hidden="true"/> Shop directly from this store</span></div>
  <header ref={publicNavRef} className="public-store-nav">
    <div className="public-brand">
      <StorefrontBrandMark store={s}/>
      <div><b translate="no">{s.storeName}</b><small>{s.tagline?<span translate="no">{s.tagline}</span>:t("Your online store")}</small></div>
    </div>
    <div className="public-nav-search">
      <Search size={17}/>
      <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search products…" aria-label="Search products"/>
      {q&&<button type="button" onClick={()=>setQ("")} aria-label="Clear search">×</button>}
    </div>
    <div className="public-nav-actions">{customer?<><span className="public-customer-name"><UserRound size={14}/> <span translate="no">{customer.name}</span></span><button className="public-nav-link public-orders-link" type="button" aria-haspopup="dialog" aria-expanded={trackingVisible} onClick={()=>{setCheckoutOpen(false);setTrackingVisible(true)}}><span>My Orders</span>{activeTrackingCount>0?<b className="customer-orders-count">{activeTrackingCount}</b>:null}</button><button className="public-nav-link" type="button" onClick={signOut}>Sign out</button></>:<button className="public-nav-link public-signin-link" type="button" onClick={()=>onLogin?.("login")}>Sign in</button>}<a className="public-nav-link public-marketplace-link" href={BASE+"/marketplace"} aria-label={t("Browse all stores in the Marketplace")} title={t("Browse all stores in the Marketplace")} onClick={event=>{event.preventDefault();go("/marketplace")}}><Store size={15} aria-hidden="true"/><span className="public-marketplace-desktop-label">Marketplace</span><span className="public-marketplace-mobile-label">Shop</span></a><button className="public-cart-button" type="button" disabled={!sharedCartCount} aria-haspopup={items.length?"dialog":undefined} aria-expanded={items.length?checkoutOpen:undefined} title={items.length?t("Open this store’s order summary"):t("Open your shared Marketplace cart")} aria-label={items.length?t("Open this store’s order summary"):t("Open shared Marketplace cart")} onClick={()=>items.length?setCheckoutOpen(true):openMarketplaceCart()}><ShoppingBag size={17}/><span>{t("Cart")}</span><b>{sharedCartCount}</b></button></div>
  </header>
  <section className="public-store-hero">
    <div className="public-store-hero-copy">
      <span className="public-store-kicker">SHOP THIS STORE</span>
      <h1>Find something <em>you’ll love.</em></h1>
      <p>{s.description?<span translate="no">{s.description}</span>:t("Explore the collection and order directly from this independent seller.")}</p>
      <div className="public-hero-proof"><span><Package size={15}/> {t(p.length===1?"{productCount} product":"{productCount} products",{productCount:formatNumber(p.length,intlLocale)})}</span><span><Check size={15}/> Direct seller ordering</span><span><ShieldCheck size={15}/> Secure order tracking</span></div>
      <a className="public-hero-cta" href="#public-catalog">Explore the collection <ChevronDown size={16} aria-hidden="true"/></a>
    </div>
    <div className={"public-store-featured"+(p.slice(0,2).length===1?" is-single":"")} data-no-localize-attributes aria-label={t("Featured products from {storeName}",{storeName:s.storeName})}>
      {p.slice(0,2).map((product,index)=>{
        const image=product.imageUrl||(Array.isArray(product.imageUrls)?product.imageUrls[0]:"");
        return <article className={"public-featured-card public-featured-card-"+(index+1)} key={product.id}>
          <div className="public-featured-visual"><ProductArtwork product={product} className="product-artwork--hero"/>{image&&<img src={image} alt="" loading="eager" onError={event=>{event.currentTarget.style.display="none"}}/>}<small>LOCAL FIND</small><i aria-hidden="true">0{index+1}</i></div>
          <div className="public-featured-copy"><span translate="no">{s.storeName}</span><strong translate="no">{product.name}</strong><b>{fmt(product.price)}</b></div>
        </article>;
      })}
      {p.length===0&&<article className="public-featured-empty"><span>CURATED FOR YOU</span><strong>Good finds.<br/>From this local store.</strong><Store size={28} aria-hidden="true"/></article>}
    </div>
  </section>
  <nav className="public-category-nav" aria-label={t("Product categories")}>{categories.map(category=><button key={category} type="button" className={activeCategory===category?"active":""} onClick={()=>setActiveCategory(category)}>{category==="All"?t("All"):<span translate="no">{category}</span>}</button>)}</nav>
  <div className="public-store-grid">
   {otherCartCount>0&&<aside className="public-shared-cart-note" role="status"><span className="public-shared-cart-icon" aria-hidden="true"><ShoppingBag size={19}/></span><div className="public-shared-cart-copy"><strong>{t(otherCartCount===1?"{itemCount} more item in your shared QuickCart cart":"{itemCount} more items in your shared QuickCart cart",{itemCount:formatNumber(otherCartCount,intlLocale)})}</strong><span>{t("Review items from other sellers and check out the full bag in Marketplace.")}</span></div><button type="button" className="public-shared-cart-action" onClick={openMarketplaceCart}><span>{t("Review shared cart")}</span><ExternalLink size={15} aria-hidden="true"/></button></aside>}
   <section className="public-catalog" id="public-catalog">
    {msg&&<div className={/could not|cannot|invalid|unable|failed|error/i.test(msg)?"form-error public-store-feedback":"form-success public-store-feedback"} role="status" aria-live="polite">{t(msg)}</div>}
    <div className="public-catalog-head">
      <div><span className="eyebrow">THE COLLECTION</span><h2>{activeCategory==="All"?t("Shop all products"):<span translate="no">{activeCategory}</span>}</h2><p>{t(visible.length===1?"{productCount} product":"{productCount} products",{productCount:formatNumber(visible.length,intlLocale)})} {t("to explore")}{q?<> · {t("matching “{query}”",{query:q})}</>:null}.</p></div>
      <div className="public-catalog-tools">
       <label className="public-sort-control"><span>Sort</span><select value={sortBy} onChange={e=>setSortBy(e.target.value)} aria-label="Sort products"><option value="featured">Featured</option><option value="price-low">Price: low to high</option><option value="price-high">Price: high to low</option><option value="name">Name</option></select></label>
       {customerOrdersHydrated&&trackingOrders.length>0&&<button type="button" className="ghost-button customer-tracking-toggle" aria-haspopup="dialog" aria-expanded={trackingVisible} onClick={()=>setTrackingVisible(value=>!value)}>{trackingVisible?"Close order tracking":"Track my orders"} <span aria-hidden="true">{trackingVisible?"−":"+"}</span></button>}
      </div>
    </div>
    {visible.length?<div className="public-product-grid">{visible.map(x=>{
      const stock=Math.max(0,Number(x.stock)||0),qty=Number(cart[x.id]||0),images=Array.isArray(x.imageUrls)&&x.imageUrls.length?x.imageUrls:(x.imageUrl?[x.imageUrl]:[]),usePhotos=x.visualType?x.visualType==="photos":images.length>0,productCategory=String(x.category||x.categoryName||x.type||"").trim();
      return <article className="qc-shop-card" key={x.id}>
       <div className="qc-shop-image">
        {usePhotos&&images.length?<button type="button" className="qc-shop-image-preview" data-no-localize aria-haspopup="dialog" title={t("View photos of {productName}",{productName:x.name})} onClick={event=>{event.preventDefault();event.stopPropagation();setExpandedProductImage({images:[...images],index:0,name:x.name});}} aria-label={t("View product photos of {productName}",{productName:x.name})}><ProductArtwork product={x} className="product-artwork--store"/><img src={images[0]} alt={x.name} translate="no" onError={hideBrokenStorePhoto}/><span className="qc-shop-image-zoom"><Eye size={15}/> {images.length>1?t("View {imageCount} photos",{imageCount:formatNumber(images.length,intlLocale)}):t("View image")}</span></button>:<ProductArtwork product={x} className="product-artwork--store"/>}
        <span className={"public-stock-pill"+(stock<=0?" is-sold-out":"")}>{stock<=0?t("Sold out"):t("{stockCount} in stock",{stockCount:formatNumber(stock,intlLocale)})}</span>
       </div>
       <div className="qc-shop-info">
        {productCategory&&<span className="qc-shop-category" translate="no">{productCategory}</span>}
        <h3 translate="no">{x.name}</h3><p>{x.description?<span translate="no">{x.description}</span>:t("Available from this store.")}</p>
        <strong className="qc-shop-price">{fmt(x.price)}</strong>
       </div>
       <div className="qc-shop-actions">
        {stock>0?<div className="qc-shop-stepper" data-no-localize aria-label={t("Quantity of {productName}",{productName:x.name})}>
          <button type="button" onClick={()=>updateCart(x.id,-1)} disabled={qty<=0} aria-label={t("Decrease {productName} quantity",{productName:x.name})}>−</button>
          <strong aria-live="polite" aria-atomic="true">{formatNumber(qty,intlLocale)}</strong>
          <button type="button" onClick={()=>updateCart(x.id,1)} disabled={qty>=stock} aria-label={t("Increase {productName} quantity",{productName:x.name})}>+</button>
        </div>:<span className="public-sold-out" role="status">Sold out</span>}
       </div>
      </article>
    })}</div>:<Empty title="No products found" text={q?"Nothing matched “"+q+"”. Try a different search.":"This store has no products available yet."}/>}
   </section>
   {trackingVisible&&<CustomerOrderStatus orders={displayedTrackingOrders} loading={!customerOrdersHydrated} onClose={closeTracking} onRefresh={refreshOrders} onModifyOrder={modifyCustomerOrder} onDismissOrder={dismissTrackedOrder} onPaymentReceiptUploaded={markPaymentReceiptUploaded} pendingReceiptOrderId={receiptUploadFailedOrderId} pendingReceipt={paymentReceipt} checkoutReceiptError={checkoutReceiptError} initialExpandedOrderId={trackingOrderId}/>}
 </div>
 <section className="panel guest-recovery-panel"><details><summary>Already placed a guest order? Recover your tracking</summary><p className="muted">Use the email and phone number from checkout. If an order matches, QuickCart emails a one-time link that restores tracking on this browser.</p><form className="stack" onSubmit={requestGuestRecovery}><Field label="Email used at checkout" type="email" value={guestRecoveryEmail} onChange={event=>setGuestRecoveryEmail(event.target.value)} autoComplete="email" required/><PhoneField label="Phone used at checkout" value={guestRecoveryPhone} onChange={setGuestRecoveryPhone} required/><button type="submit" className="primary-button" disabled={guestRecoveryBusy}>{guestRecoveryBusy?"Sending recovery link…":"Email me a recovery link"}</button></form>{guestRecoveryMessage&&<div className="form-note" role="status">{t(guestRecoveryMessage)}</div>}</details></section>
 {checkoutOpen&&hasCheckoutItems&&<Modal title="Order summary" eyebrow="YOUR ORDER" subtitle="Review your cart and checkout details before placing your order." icon={ShoppingBag} closeLabel="Close order summary" onClose={()=>setCheckoutOpen(false)} wide className="public-store-checkout-modal">
  <section id="public-checkout" className="public-checkout">
   <div className="checkout-heading"><h2>{customer?"Complete your order":"Checkout as guest"}</h2><p className="muted">{customer?"Place your order and follow seller progress in secure tracking.":"No account required. Place your order here and follow seller updates in secure tracking."}</p></div>
   {!customer&&<div className="form-note public-guest-checkout-note"><ShieldCheck size={17} aria-hidden="true"/><div><strong>Your order is saved before any seller contact.</strong><span>Tracking stays in this browser. To recover it on another device, use the email and phone number from checkout.</span><details><summary>How seller contact works</summary><p>If this seller has shared a WhatsApp number, you can review a prefilled message addressed to them after checkout and choose whether to open it. QuickCart never sends messages automatically.</p></details></div></div>}
   <>
     {(quoteMatches?orderQuote.items:items).map(x=><div className="checkout-line" key={x.id}><span><b>{formatNumber(x.quantity,intlLocale)}×</b> <span translate="no">{x.name}</span></span><div><button type="button" data-no-localize aria-label={t("Decrease {productName} quantity",{productName:x.name})} onClick={()=>updateCart(x.id,-1)}>−</button><strong>{fmt(x.price*x.quantity)}</strong><button type="button" data-no-localize aria-label={t("Add one {productName}",{productName:x.name})} disabled={x.quantity>=Number(p.find(product=>product.id===x.id)?.stock||0)} onClick={()=>updateCart(x.id,1)}>+</button></div></div>)}
     <div className="choice-block"><b>How would you like to receive your order?</b><div className="choice-grid">{deliveryEnabled&&<button type="button" className={ful==="delivery"?"choice active":"choice"} onClick={()=>setFul("delivery")}><Truck size={15}/> Delivery</button>}<button type="button" className={ful==="pickup"?"choice active":"choice"} onClick={()=>setFul("pickup")}><Store size={15}/> Pickup</button></div>{!deliveryEnabled&&<p className="muted">This seller offers pickup only.</p>}</div>
     <Field label="Your name" value={customerForm.name} onChange={e=>setCustomerForm({...customerForm,name:e.target.value})} placeholder="Full name" autoComplete="name"/>
     {customer?<Field label="Account email" type="email" value={customer.email||customerForm.email||""} readOnly autoComplete="email"/>:<Field label="Email for guest order recovery" type="email" value={customerForm.email||""} onChange={e=>setCustomerForm({...customerForm,email:e.target.value})} placeholder="you@example.com" translate="no" autoComplete="email" required/>}
     <PhoneField label="Phone number" value={customerForm.phone} onChange={v=>setCustomerForm({...customerForm,phone:v})} required/>
     {ful==="delivery"&&<Field label="Delivery address" value={customerForm.address} onChange={e=>setCustomerForm({...customerForm,address:e.target.value})} placeholder="Full address" autoComplete="street-address"/>}
     <div className="choice-block"><b>Payment</b><div className="choice-grid"><button type="button" className={pay==="pay_on_delivery"?"choice active":"choice"} onClick={()=>setPay("pay_on_delivery")}>Pay on delivery</button><button type="button" className={pay==="bank_transfer"?"choice active":"choice"} onClick={()=>setPay("bank_transfer")}>Bank transfer</button></div>{pay==="bank_transfer"&&<div className="payment-box">{s.paymentQrUrl&&<img src={s.paymentQrUrl} alt="Payment QR"/>}<strong>Transfer details</strong><span>{s.paymentDetails?<span translate="no">{s.paymentDetails}</span>:t("Seller has not added transfer instructions yet.")}</span></div>}</div>
     <PaymentReceiptUpload value={paymentReceipt} onChange={setPaymentReceipt} onPreparingChange={setReceiptPreparing} disabled={busy}/>
     <div className="discount-row"><input value={code} onChange={e=>{setCode(e.target.value.toUpperCase());setDisc(null)}} placeholder="Discount code" aria-label="Discount code"/><button type="button" className="ghost-button" disabled={!code.trim()||!items.length} onClick={apply}>Apply</button></div>
     {quoteError&&<div className="form-error" role="status">{t(quoteError)} <button type="button" className="ghost-button" onClick={()=>setQuoteRefresh(value=>value+1)}>{t("Refresh quote")}</button></div>}
     {msg&&<div className={msg.startsWith("Order")?"form-success":"form-error"} role="status">{t(msg)}</div>}
     <CustomerReceiptScanner value={receiptData} onChange={setReceiptData}/>
     <div className="checkout-pricing-summary" aria-live="polite" aria-label={t(quoteMatches?"Server-priced order summary":"Estimated order summary")}>
      <div><span>{quoteMatches?"Subtotal":"Estimated subtotal"}</span><strong>{fmt(quoteMatches?orderQuote.subtotal:subtotal)}</strong></div>
      {(quoteMatches?Number(orderQuote.deliveryFee):delivery)>0&&<div><span>{quoteMatches?"Delivery fee":"Estimated delivery fee"}</span><strong>{fmt(quoteMatches?orderQuote.deliveryFee:delivery)}</strong></div>}
      {(quoteMatches?Number(orderQuote.discount):discount)>0&&<div><span>{quoteMatches?"Discount":"Estimated discount"}</span><strong>−{fmt(quoteMatches?orderQuote.discount:discount)}</strong></div>}
      <div className="checkout-total"><span>{quoteMatches?"Total":"Estimated total"}</span><strong>{fmt(quoteMatches?orderQuote.total:total)}</strong></div>
      {!quoteMatches&&<p className="muted checkout-quote-pending" role="status">{quoteLoading?"Checking current server prices…":quoteEligible?"This estimate is not confirmed. Refresh the server quote before placing your order.":"Estimate only. Complete valid checkout details to receive the current server-priced total."}</p>}
     </div>
     <button className="primary-button big full" disabled={!ready||busy||receiptPreparing||!quoteMatches||quoteLoading} onClick={checkout}>{receiptPreparing?"Preparing receipt…":busy?(paymentReceipt?"Creating order & uploading receipt…":"Creating order…"):quoteLoading?"Checking current quote…":!quoteMatches?"Review order quote":"Place order"} <PackageCheck size={18}/></button>
   </>
  </section>
 </Modal>}
 </main>

 {expandedProductImage&&createPortal(<div className="qc-image-lightbox" data-no-localize-attributes role="dialog" aria-modal="true" aria-label={t("Product photos: {productName}",{productName:expandedProductImage.name})} onClick={()=>setExpandedProductImage(null)}>
  <div className="qc-image-lightbox-panel qc-product-gallery-lightbox" onClick={event=>event.stopPropagation()}>
   <button type="button" className="qc-image-lightbox-close" onClick={()=>setExpandedProductImage(null)} aria-label="Close enlarged image"><X size={21}/></button>
   <img src={expandedProductImage.images[expandedProductImage.index]} data-no-localize-attributes alt={t("Product photo {imageNumber} of {productName}",{imageNumber:formatNumber(expandedProductImage.index+1,intlLocale),productName:expandedProductImage.name})}/>
   <div className="qc-gallery-controls"><button type="button" onClick={()=>setExpandedProductImage(v=>({...v,index:(v.index-1+v.images.length)%v.images.length}))} disabled={expandedProductImage.images.length<2} aria-label="Previous image">‹</button><p><span translate="no">{expandedProductImage.name}</span> · {formatNumber(expandedProductImage.index+1,intlLocale)} / {formatNumber(expandedProductImage.images.length,intlLocale)}</p><button type="button" onClick={()=>setExpandedProductImage(v=>({...v,index:(v.index+1)%v.images.length}))} disabled={expandedProductImage.images.length<2} aria-label="Next image">›</button></div>
   {expandedProductImage.images.length>1&&<div className="qc-gallery-thumbnails">{expandedProductImage.images.map((url,index)=><button type="button" key={index} className={index===expandedProductImage.index?"active":""} onClick={()=>setExpandedProductImage(v=>({...v,index}))} aria-label={t("Show image {imageNumber}",{imageNumber:formatNumber(index+1,intlLocale)})}><img src={url} alt=""/></button>)}</div>}
  </div>
 </div>,document.body)}
 </>;
}

export default PublicStore;
