import React,{useEffect,useId,useMemo,useRef,useState} from "react";
import { api } from "../../lib/api.js";
import { body } from "../../lib/json.js";
import { fmt,formatDateTime,formatNumber,formatTime } from "../../lib/format.js";
import { useI18n } from "../../lib/i18n.js";
import InterfaceThemePicker,{BUYER_MARKETPLACE_THEME_SCOPE} from "../../components/common/InterfaceThemePicker.jsx";
import { Logo,Modal } from "../../components/common/SharedUI.jsx";
import { BASE,go } from "../../lib/navigation.js";
import { demoCatalog } from "./demoCatalog.js";
import PhoneField from "../../components/forms/PhoneField.jsx";
import PaymentReceiptUpload from "../../components/forms/PaymentReceiptUpload.jsx";
import { submitOrderPaymentReceipt } from "../../lib/payment-receipt-upload.js";
import { isValidInternationalPhone,normalizePhone } from "../../lib/phone.js";
import { clearCheckoutRequestId,getCheckoutRequestId } from "../../lib/checkout-id.js";
import { adjustCartItemQuantity,setCartItemQuantity } from "../../lib/cart-quantity.js";
import { readSharedShoppingCart,subscribeToSharedShoppingCart,writeSharedShoppingCart } from "../../lib/shared-cart.js";
import QuickCartConnect from "../integrations/QuickCartConnect.jsx";
import "../../styles/marketplace.css";
import "../../styles/marketplace-effects.css";
import { Search,ShoppingBag,Store,ArrowUpRight,ChevronDown,Plus,Minus,Trash2,Package,PackageCheck,MapPin,LogIn,LogOut,CheckCircle2,LoaderCircle,RefreshCw,ShieldCheck,SlidersHorizontal,Heart,Palette } from "lucide-react";

const money=value=>fmt(Number(value||0));
const phoneForWhatsApp=value=>{
  let digits=String(value||"").replace(/\D/g,"");
  if(digits.startsWith("00"))digits=digits.slice(2);
  if(digits.startsWith("0"))digits="234"+digits.slice(1);
  else if(digits.length===10)digits="234"+digits;
  return digits.length>=10&&digits.length<=15?digits:"";
};
const sharedWhatsAppUrl=(config,text)=>{
 const phone=config?.sharedNumber===true?phoneForWhatsApp(config.phoneNumber):"";
 if(!phone)throw new Error("QuickCart's shared WhatsApp number is unavailable.");
 return "https://wa.me/"+phone+"?text="+encodeURIComponent(text);
};

function MarketplaceReceiptStatus({result,onRetry,busy}){
 const {t}=useI18n();
 if(result.receiptUploaded)return <small className="market-receipt-upload-success" role="status">{t("Payment receipt sent to {storeName} for seller review. The seller must verify funds independently.",{storeName:result.store.storeName})}</small>;
 if(!result.receiptUploadError)return null;
 return <div className="market-receipt-upload-error" role="alert"><span>{t("Receipt upload did not complete:")} {t(result.receiptUploadError)}</span><button type="button" className="ghost-button" disabled={busy} onClick={()=>onRetry(result)}>{busy?t("Retrying…"):t("Retry receipt upload")}</button></div>;
}

function MarketplaceWhatsAppHandoff({result,onRetry,busy}){
 const {t}=useI18n();
 return <div className="market-whatsapp-handoff">
  {result.url?<a href={result.url} target="_blank" rel="noreferrer">{t("Send order to QuickCart on WhatsApp")} <ArrowUpRight size={14}/></a>:<div><small role="status">{t("Your order is saved. QuickCart's shared WhatsApp number is temporarily unavailable.")}</small><button type="button" className="ghost-button" disabled={busy||!result.text} onClick={()=>onRetry(result)}>{busy?t("Checking QuickCart's shared WhatsApp…"):t("Retry QuickCart WhatsApp handoff")}</button></div>}
  {result.url&&<small className="market-whatsapp-inbox-note">{t("This opens a buyer-initiated chat to QuickCart's shared WhatsApp inbox, not the seller's number. The message includes the order reference and buyer phone so QuickCart can route it to the right store.")}</small>}
 </div>;
}

const terminalOrderStatuses=new Set(["cancelled","delivered","picked_up"]);
const buyerCancellableOrderStatuses=new Set(["new","confirmed"]);
const cancellationLockedPaymentStatuses=new Set(["paid","awaiting_transfer"]);
const orderCancellationBlockReason=order=>{
 const status=String(order?.status||"new").toLowerCase(),paymentStatus=String(order?.paymentStatus||"pending").toLowerCase();
 if(status==="cancelled")return "";
 if(["delivered","picked_up"].includes(status))return "Completed orders cannot be cancelled. Contact the seller to discuss return or refund options.";
 if(!buyerCancellableOrderStatuses.has(status))return "Self-service cancellation closes once the seller starts preparing or dispatches the order. Contact the seller to request a cancellation or return.";
 if(cancellationLockedPaymentStatuses.has(paymentStatus))return "Self-service cancellation is unavailable while payment is verified or an active transfer is pending. Contact the seller to discuss cancellation and refund options.";
 return "";
};
const canCancelMarketplaceOrder=order=>{
 const status=String(order?.status||"new").toLowerCase(),paymentStatus=String(order?.paymentStatus||"pending").toLowerCase();
 return buyerCancellableOrderStatuses.has(status)&&!cancellationLockedPaymentStatuses.has(paymentStatus);
};
const orderTrackingPath=(storeSlug,orderId)=>"/store/"+encodeURIComponent(String(storeSlug||""))+"?trackingOrderId="+encodeURIComponent(String(orderId||""));
const orderTrackingHref=(storeSlug,orderId)=>storeSlug&&orderId?BASE+orderTrackingPath(storeSlug,orderId):"";
const openOrderTracking=(event,storeSlug,orderId)=>{
 if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 event.preventDefault();
 go(orderTrackingPath(storeSlug,orderId));
};
const statusLabel=value=>String(value||"new").replaceAll("_"," ").replace(/\b\w/g,letter=>letter.toUpperCase());
const paymentStatusLabel=value=>value==="paid"?"Payment verified":value==="due_on_delivery"?"Due on delivery":value==="pending"?"Not verified":statusLabel(value||"pending");

function mergeMarketplaceOrders(existing=[],incoming=[]){
 const byId=new Map();
 for(const order of [...existing,...incoming]){
  const id=String(order?.id||order?.orderId||"");
  if(!id)continue;
  byId.set(id,{...(byId.get(id)||{}),...order,id});
 }
 return [...byId.values()].sort((a,b)=>new Date(b.updatedAt||b.createdAt||0)-new Date(a.updatedAt||a.createdAt||0)).slice(0,30);
}

function readMarketplaceGuestOrders(){
 if(typeof window==="undefined")return [];
 const orders=[];
 try{
  for(let index=0;index<localStorage.length;index++){
   const key=localStorage.key(index);
   if(!key?.startsWith("qc_guest_orders:"))continue;
   const fallbackStoreId=key.slice("qc_guest_orders:".length);
   const stored=JSON.parse(localStorage.getItem(key)||"[]");
   if(!Array.isArray(stored))continue;
   for(const order of stored){
    if(order?.id||order?.orderId)orders.push({...order,id:String(order.id||order.orderId),storeId:order.storeId||fallbackStoreId,guestCheckout:true});
   }
  }
 }catch{}
 return mergeMarketplaceOrders([],orders);
}

const marketplaceFavoritesKey="qc_marketplace_favorites";

function readMarketplaceFavorites(){
 if(typeof window==="undefined")return [];
 try{
  const stored=JSON.parse(localStorage.getItem(marketplaceFavoritesKey)||"[]");
  return Array.isArray(stored)?[...new Set(stored.filter(id=>typeof id==="string"||typeof id==="number").map(String).filter(Boolean))].slice(0,300):[];
 }catch{return []}
}

function readMarketplaceCart(customerEmail=""){
 return readSharedShoppingCart(customerEmail);
}

function persistMarketplaceGuestOrder(order){
 if(typeof window==="undefined"||!order?.guestCheckout||!order?.storeId||!order?.id)return;
 const key="qc_guest_orders:"+String(order.storeId);
 try{
  const current=JSON.parse(localStorage.getItem(key)||"[]");
  const previous=Array.isArray(current)?current:[];
  localStorage.setItem(key,JSON.stringify([{...order},...previous.filter(item=>String(item?.id||item?.orderId)!==String(order.id))].slice(0,10)));
 }catch{}
}

const orderTrackingStage=status=>status==="new"?0:status==="confirmed"?1:status==="processing"?2:["ready","shipped"].includes(status)?3:["picked_up","delivered"].includes(status)?4:-1;
const orderTrackingMessage=(status,fulfillment)=>{
 switch(status){
  case "new":return "Your order has been placed and is waiting for the seller.";
  case "confirmed":return "The seller confirmed your order.";
  case "processing":return "The seller is preparing your order.";
  case "ready":return fulfillment==="pickup"?"Your order is ready for pickup.":"The seller has prepared your order.";
  case "shipped":return "Your order is out for delivery.";
  case "picked_up":return "Pickup has been completed.";
  case "delivered":return "Your delivery has been completed.";
  case "cancelled":return "This order was cancelled and will not proceed.";
  default:return "The seller will post updates here as your order moves forward.";
 }
};

function MarketplaceOrderTrackingDetails({order,storeSlug="",onCancelOrder,cancelling=false,actionBusy=false,uploading=false,actionMessage}){
 const {t,intlLocale}=useI18n();
 const [confirmingCancel,setConfirmingCancel]=useState(false);
 const status=String(order.status||"new").toLowerCase(),fulfillment=order.fulfillment==="delivery"?"delivery":"pickup";
 const currentStage=orderTrackingStage(status),cancelled=status==="cancelled";
 const canCancel=canCancelMarketplaceOrder(order),cancellationBlockReason=orderCancellationBlockReason(order);
 const stages=["Order placed","Seller confirmed","Preparing",fulfillment==="pickup"?"Ready for pickup":"Out for delivery",fulfillment==="pickup"?"Picked up":"Delivered"];
 const items=Array.isArray(order.items)?order.items:[];
 const quantityForItem=item=>{const quantity=Number(item?.quantity);return Number.isFinite(quantity)?Math.max(1,Math.floor(quantity)):1};
 const itemCount=items.reduce((total,item)=>total+quantityForItem(item),0);
 const itemCountLabel=t(itemCount===1?"{itemCount} item":"{itemCount} items",{itemCount:formatNumber(itemCount,intlLocale)});
 const progressLabel=currentStage<0?t("Awaiting update"):t("Step {step} of {total}",{step:formatNumber(currentStage+1,intlLocale),total:formatNumber(stages.length,intlLocale)});
 const created=order.createdAt&&!Number.isNaN(new Date(order.createdAt).getTime())?formatDateTime(order.createdAt):"";
 const updated=order.updatedAt&&!Number.isNaN(new Date(order.updatedAt).getTime())?formatDateTime(order.updatedAt):"";
 return <div className="market-order-tracking-details">
  <div className={"market-order-tracking-current"+(cancelled?" is-cancelled":"")} role="status">
   <span className="market-order-tracking-icon">{currentStage===4&&!cancelled?<PackageCheck size={19}/>:<Package size={19}/>}</span>
   <div className="market-order-tracking-copy"><small>{t(cancelled?"ORDER STATUS":"LIVE ORDER TRACKING")}</small><strong>{t(statusLabel(status))}</strong><p>{t(orderTrackingMessage(status,fulfillment))}</p></div>
   {!cancelled&&<span className="market-order-tracking-live"><i aria-hidden="true"/>{t("Live")}</span>}
  </div>
  {!cancelled&&<><div className="market-order-tracking-progress-head"><small>{t("ORDER PROGRESS")}</small><span>{progressLabel}</span></div><ol className="market-order-tracking-progress" aria-label={t("Order progress")}>{stages.map((label,index)=><li key={label} className={(index<=currentStage?"is-complete ":"")+(index===currentStage?"is-current":"")} aria-current={index===currentStage?"step":undefined}><i aria-hidden="true"/><span>{t(label)}</span></li>)}</ol></>}
  <section className="market-order-tracking-items" aria-label={t("Items in this order")}>
   <div className="market-order-tracking-items-heading"><span><Package size={15}/></span><strong>{t("Items in this order")}</strong><small>{itemCountLabel}</small></div>
   {items.length?items.map((item,index)=>{const quantity=quantityForItem(item);return <div className="market-order-tracking-item" key={String(item.id||item.name||index)+"-"+index}><span><b>{formatNumber(quantity,intlLocale)}×</b> {item.name||t("Item")}</span><strong>{money(Number(item.price||0)*quantity)}</strong></div>}):<p>{t("Item details are unavailable for this order.")}</p>}
   <div className="market-order-tracking-total"><span>{t("Order total")}</span><strong>{money(order.total)}</strong></div>
  </section>
  <div className="market-order-tracking-timestamps">{created&&<span>{t("Placed")} {created}</span>}{updated&&<span>{t("Last update")} {updated}</span>}</div>
  {!cancelled&&(canCancel||cancellationBlockReason)&&<section className="market-order-cancellation" aria-label={t("Order cancellation")}>
   {canCancel?<>
    <div className="market-order-cancellation-copy"><strong>{t("Need to cancel?")}</strong><span>{t("Self-service cancellation is available before the seller starts preparing the order. Paid or transfer-pending orders need seller assistance.")}</span></div>
    {!confirmingCancel?<button className="market-order-cancel-button" type="button" disabled={actionBusy||uploading} onClick={()=>setConfirmingCancel(true)}>{t("Cancel order")}</button>:<div className="market-order-cancel-confirmation" role="group" aria-label={t("Confirm order cancellation")}>
     <span>{t("Cancel this order? This cannot be undone.")}</span>
     <button className="market-order-cancel-confirm" type="button" disabled={actionBusy||uploading} onClick={()=>onCancelOrder?.()}>{cancelling?t("Cancelling…"):t("Yes, cancel order")}</button>
     <button className="market-order-cancel-keep" type="button" disabled={actionBusy||uploading} onClick={()=>setConfirmingCancel(false)}>{t("Keep order")}</button>
    </div>}
   </>:<div className="market-order-cancellation-unavailable" role="status"><span>{t(cancellationBlockReason)}</span>{storeSlug&&<a href={BASE+"/store/"+encodeURIComponent(storeSlug)}>{t("Open seller storefront")}</a>}</div>}
  </section>}
  {actionMessage?.text&&<p className={"market-order-cancellation-message"+(actionMessage.error?" is-error":"")} role={actionMessage.error?"alert":"status"}>{t(actionMessage.text)}</p>}
 </div>;
}

function MarketplaceOrderMonitorCard({order,store,receipt,preparing,uploading,receiptError,trackingExpanded,onTrackingToggle,onReceiptChange,onReceiptPreparingChange,onRetryReceipt,onCancelOrder,cancelling,orderActionBusy,actionMessage}){
 const {t}=useI18n();
 const orderId=String(order.id||order.orderId||"");
 const trackingDetailsId=useId();
 const storeName=order.storeName||store?.storeName||"QuickCart seller";
 const storeSlug=order.storeSlug||store?.slug||"";
 const closed=terminalOrderStatuses.has(String(order.status||""));
 const receiptUploaded=Boolean(order.paymentReceipt?.uploadedAt);
 const needsReceipt=order.paymentReceiptRequired===true&&order.paymentStatus!=="paid"&&!closed;
 const updated=order.updatedAt||order.createdAt;
 const updatedLabel=updated&&!Number.isNaN(new Date(updated).getTime())?formatDateTime(updated):"—";
 return <article className="market-order-monitor-card" data-order-id={orderId}>
  <div className="market-order-monitor-top">
   <div><span className="market-kicker">{storeName}</span><h3>{t("Order #{orderId}",{orderId:orderId.slice(0,10)})}</h3></div>
   <span className={"market-order-status-pill "+(closed?"is-complete":"is-active")}>{t(statusLabel(order.status))}</span>
  </div>
  <div className="market-order-monitor-details">
   <div><small>{t("Fulfilment")}</small><strong>{t(statusLabel(order.fulfillment||"pickup"))}</strong></div>
   <div><small>{t("Payment")}</small><strong>{t(paymentStatusLabel(order.paymentStatus))}</strong></div>
   <div><small>{t("Total")}</small><strong>{money(order.total)}</strong></div>
   <div><small>{t("Last update")}</small><strong>{updatedLabel}</strong></div>
  </div>
  {needsReceipt&&<div className="market-order-monitor-proof">
   <strong>{t(receiptUploaded?"Receipt received — seller review pending":"Paid already? Upload your receipt")}</strong>
   <p>{t(receiptUploaded?"The seller still needs to confirm the funds. An upload or OCR result does not verify payment.":"Attach proof to this order from the buyer side. OCR screens for payment text; the seller must still confirm funds.")}</p>
   <PaymentReceiptUpload value={receipt||null} onChange={onReceiptChange} onPreparingChange={onReceiptPreparingChange} disabled={uploading||preparing} title={t("Buyer payment receipt for order {orderId}",{orderId:orderId.slice(0,10)})} hint={t("This uploads to this order only. OCR checks the image for payment text; it cannot confirm that funds arrived.")}/>
   {receiptError&&<p className="market-order-monitor-error" role="alert">{t(receiptError)}</p>}
   {receiptError&&receipt&&<button className="ghost-button" type="button" disabled={uploading} onClick={onRetryReceipt}>{uploading?t("Retrying…"):t("Retry receipt upload")}</button>}
  </div>}
  <div className="market-order-monitor-actions">
   <button type="button" className="market-order-tracking-toggle" aria-expanded={trackingExpanded} aria-controls={trackingDetailsId} onClick={onTrackingToggle}><span>{t(trackingExpanded?"Hide full order tracking":"Open full order tracking")}</span><ChevronDown size={15} aria-hidden="true"/></button>
   <small>{t("Updates automatically while this page is open.")}</small>
  </div>
  <section id={trackingDetailsId} className="market-order-tracking-panel" aria-label={t("Order tracking details for {orderId}",{orderId})} hidden={!trackingExpanded}>
   <MarketplaceOrderTrackingDetails order={order} storeSlug={storeSlug} onCancelOrder={onCancelOrder} cancelling={cancelling} actionBusy={orderActionBusy} uploading={uploading||preparing} actionMessage={actionMessage}/>
  </section>
 </article>;
}

export default function Marketplace({customer,onLogin,onSignOut,demoMode=false}){
 const {t,intlLocale}=useI18n();
 const [appearanceOpen,setAppearanceOpen]=useState(false);
 const [catalog,setCatalog]=useState({stores:[],products:[]});
 const [loading,setLoading]=useState(true),[error,setError]=useState("");
 const [query,setQuery]=useState(""),[category,setCategory]=useState("All"),[sort,setSort]=useState("recent");
 const [cart,setCart]=useState(()=>readMarketplaceCart(customer?.email)),[cartOpen,setCartOpen]=useState(()=>typeof window!=="undefined"&&new URLSearchParams(window.location.search).get("cart")==="1");
 const [buyer,setBuyer]=useState({name:customer?.name||"",email:customer?.email||"",phone:customer?.phone||"",address:"",whatsappOptIn:false});
 const [fulfillment,setFulfillment]=useState({});
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[demoNotice,setDemoNotice]=useState(""),[results,setResults]=useState([]),[whatsappRetrying,setWhatsAppRetrying]=useState("");
 const [showStores,setShowStores]=useState(false),[inStockOnly,setInStockOnly]=useState(false),[favorites,setFavorites]=useState(readMarketplaceFavorites),[savedOnly,setSavedOnly]=useState(false);
 const [quotes,setQuotes]=useState({}),[quoteLoading,setQuoteLoading]=useState({}),[quoteRefresh,setQuoteRefresh]=useState(0);
 const [paymentReceipts,setPaymentReceipts]=useState({}),[receiptPreparing,setReceiptPreparing]=useState({}),[receiptUploading,setReceiptUploading]=useState("");
 const [marketplaceOrders,setMarketplaceOrders]=useState([]),[ordersLoading,setOrdersLoading]=useState(!demoMode),[ordersRefreshing,setOrdersRefreshing]=useState(false),[ordersLastChecked,setOrdersLastChecked]=useState(null),[ordersError,setOrdersError]=useState(""),[orderMonitorOpen,setOrderMonitorOpen]=useState(false),[expandedTrackingOrderId,setExpandedTrackingOrderId]=useState("");
 const [orderReceiptSelections,setOrderReceiptSelections]=useState({}),[orderReceiptPreparing,setOrderReceiptPreparing]=useState({}),[orderReceiptUploading,setOrderReceiptUploading]=useState(""),[orderReceiptErrors,setOrderReceiptErrors]=useState({});
 const [orderCancellationBusy,setOrderCancellationBusy]=useState(""),[orderActionMessages,setOrderActionMessages]=useState({});
 const orderRefreshRef=useRef(null);
 const cartPanelRef=useRef(null);
 const recoveryClaimStarted=useRef("");
 const locallyCancelledOrderIds=useRef(new Set());
 const [recoveryEmail,setRecoveryEmail]=useState(customer?.email||""),[recoveryPhone,setRecoveryPhone]=useState(customer?.phone||""),[recoveryBusy,setRecoveryBusy]=useState(false),[recoveryMessage,setRecoveryMessage]=useState(""),[recoveredOrders,setRecoveredOrders]=useState([]),[claimBusy,setClaimBusy]=useState(false);

 useEffect(()=>{
  const root=document.documentElement;
  const previousAccent=root.style.getPropertyValue("--accent"),previousAccent2=root.style.getPropertyValue("--accent-2"),previousTheme=root.dataset.theme;
  const applyTheme=()=>{
   let color="#12392d",mode="light";
   try{
    color=localStorage.getItem("quickcart_ui_color:"+BUYER_MARKETPLACE_THEME_SCOPE)||color;
    mode=localStorage.getItem("quickcart_theme_mode:"+BUYER_MARKETPLACE_THEME_SCOPE)||mode;
   }catch{}
   if(!/^#[0-9a-f]{6}$/i.test(color))color="#12392d";
   if(!["light","dark","contrast"].includes(mode))mode="light";
   root.style.setProperty("--accent",color);
   root.style.setProperty("--accent-2",color);
   root.dataset.theme=mode;
  };
  applyTheme();
  window.addEventListener("qc-theme",applyTheme);
  return()=>{
   window.removeEventListener("qc-theme",applyTheme);
   if(previousAccent)root.style.setProperty("--accent",previousAccent);else root.style.removeProperty("--accent");
   if(previousAccent2)root.style.setProperty("--accent-2",previousAccent2);else root.style.removeProperty("--accent-2");
   if(previousTheme)root.dataset.theme=previousTheme;else delete root.dataset.theme;
  };
 },[]);

 const load=async()=>{
  setLoading(true);setError("");
  try{
   const data=await api("/api/marketplace");
   if(!Array.isArray(data?.stores)||!Array.isArray(data?.products))throw new Error("Marketplace returned an invalid catalogue. Please try again.");
   const stores=data.stores.filter(store=>store&&store.id!=null);
   const storesById=new Map(stores.map(store=>[String(store.id),store]));
   const products=data.products.flatMap(product=>{
    if(!product||product.id==null)return [];
    const store=storesById.get(String(product.store?.id??product.storeId))||product.store;
    if(!store||store.id==null)return [];
    const stock=Number(product.stock),price=Number(product.price);
    return [{...product,store,stock:Number.isFinite(stock)?Math.max(0,stock):0,price:Number.isFinite(price)?Math.max(0,price):0}];
   });
   setCatalog({stores,products});
  }catch(e){setError(e.message||"Marketplace could not be loaded.");}
  finally{setLoading(false)}
 };
 useEffect(()=>{if(demoMode){setCatalog(demoCatalog);setLoading(false);return}load()},[demoMode]);
 useEffect(()=>{
  setCart(readMarketplaceCart(customer?.email));
  return subscribeToSharedShoppingCart(setCart,customer?.email);
 },[customer?.email]);
 useEffect(()=>{writeSharedShoppingCart(cart)},[cart]);
 useEffect(()=>{try{localStorage.setItem(marketplaceFavoritesKey,JSON.stringify(favorites))}catch{}},[favorites]);
 useEffect(()=>{if(customer?.name||customer?.email)setBuyer(x=>({...x,name:x.name||customer?.name||"",email:customer?.email||x.email}))},[customer?.name,customer?.email]);
 useEffect(()=>{
  if(!cartOpen)return;
  const panel=cartPanelRef.current,previouslyFocused=document.activeElement,previousOverflow=document.body.style.overflow;
  const selector="a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";
  const focusable=()=>Array.from(panel?.querySelectorAll(selector)||[]).filter(element=>element.getAttribute("aria-hidden")!=="true"&&element.getClientRects().length>0);
  const frame=requestAnimationFrame(()=>{const first=panel?.querySelector("[data-cart-autofocus]")||focusable()[0]||panel;first?.focus({preventScroll:true})});
  document.body.style.overflow="hidden";
  const onKeyDown=event=>{
   if(event.key==="Escape"){event.preventDefault();setCartOpen(false);return}
   if(event.key!=="Tab")return;
   const controls=focusable();
   if(!controls.length){event.preventDefault();panel?.focus();return}
   if(!panel?.contains(document.activeElement)){event.preventDefault();(event.shiftKey?controls[controls.length-1]:controls[0]).focus();return}
   if(event.shiftKey&&(document.activeElement===controls[0]||document.activeElement===panel)){event.preventDefault();controls[controls.length-1].focus()}
   else if(!event.shiftKey&&document.activeElement===controls[controls.length-1]){event.preventDefault();controls[0].focus()}
  };
  window.addEventListener("keydown",onKeyDown);
  return()=>{
   cancelAnimationFrame(frame);window.removeEventListener("keydown",onKeyDown);document.body.style.overflow=previousOverflow;
   if(previouslyFocused?.isConnected)previouslyFocused.focus({preventScroll:true});
  };
 },[cartOpen]);
 const categories=useMemo(()=>["All",...Array.from(new Set(catalog.products.map(p=>p.category||"General"))).sort()], [catalog.products]);
 const filtered=useMemo(()=>catalog.products.filter(p=>(category==="All"||(p.category||"General")===category)&&(!inStockOnly||Number(p.stock)>0)&&(!savedOnly||favorites.includes(String(p.id)))&&(!query.trim()||[p.name,p.description,p.store?.storeName,p.category].join(" ").toLowerCase().includes(query.trim().toLowerCase()))).sort((a,b)=>sort==="low"?Number(a.price)-Number(b.price):sort==="high"?Number(b.price)-Number(a.price):new Date(b.createdAt||0)-new Date(a.createdAt||0)),[catalog.products,category,query,sort,inStockOnly,savedOnly,favorites]);
 const cartLines=useMemo(()=>Object.entries(cart).map(([id,quantity])=>{const p=catalog.products.find(x=>x.id===id);return p?{...p,quantity:Math.min(Number(quantity)||0,Number(p.stock)||0)}:null}).filter(x=>x&&x.quantity>0),[cart,catalog.products]);
 const groups=useMemo(()=>{const map=new Map();for(const item of cartLines){const key=item.store.id;if(!map.has(key))map.set(key,{store:item.store,items:[]});map.get(key).items.push(item)}return Array.from(map.values())},[cartLines]);
 const cartCount=cartLines.reduce((n,x)=>n+x.quantity,0);
 const activeMarketplaceOrders=marketplaceOrders.filter(order=>!terminalOrderStatuses.has(String(order.status||"")));
 const activeMarketplaceOrderCount=activeMarketplaceOrders.length;
 const storeCountLabel=t(catalog.stores.length===1?"{storeCount} store":"{storeCount} stores",{storeCount:formatNumber(catalog.stores.length,intlLocale)});
 const productCountLabel=t(catalog.products.length===1?"{productCount} product":"{productCount} products",{productCount:formatNumber(catalog.products.length,intlLocale)});
 const productResultCountLabel=t(filtered.length===1?"{productCount} product":"{productCount} products",{productCount:formatNumber(filtered.length,intlLocale)});
 const productResultContext=query?t("matching “{query}”",{query}):category!=="All"?t("in {category}",{category:t(category)}):t("to explore");
 const setQty=(id,qty)=>{const product=catalog.products.find(item=>item.id===id);setCart(prev=>setCartItemQuantity(prev,id,qty,product?.stock))};
 const adjustQty=(id,delta)=>{const product=catalog.products.find(item=>item.id===id);setCart(prev=>adjustCartItemQuantity(prev,id,delta,product?.stock))};
 const add=(product)=>{adjustQty(product.id,1);setMessage("")};
 const toggleFavorite=id=>{const productId=String(id);setFavorites(current=>current.includes(productId)?current.filter(value=>value!==productId):[productId,...current].slice(0,300))};
 const clearMarketplaceFilters=()=>{setQuery("");setCategory("All");setInStockOnly(false);setSavedOnly(false)};
 const signOut=()=>{
  setBuyer({name:"",email:"",phone:"",address:"",whatsappOptIn:false});setRecoveryEmail("");setRecoveryPhone("");
  setMarketplaceOrders(current=>current.filter(order=>order.guestCheckout));setOrderMonitorOpen(false);setExpandedTrackingOrderId("");
  onSignOut?.();
 };
 const total=group=>group.items.reduce((n,x)=>n+Number(x.price||0)*x.quantity,0);
 const setMode=(storeId,value)=>setFulfillment(x=>({...x,[storeId]:value}));
 const setPaymentReceiptForStore=(storeId,receipt)=>setPaymentReceipts(current=>{const next={...current};if(receipt)next[String(storeId)]=receipt;else delete next[String(storeId)];return next});
 const setStoreReceiptPreparing=(storeId,value)=>setReceiptPreparing(current=>({...current,[String(storeId)]:value}));
 const checkoutEmail=String(customer?.email||buyer.email||"").trim().toLowerCase();
 const checkoutPhone=normalizePhone(buyer.phone);
 const checkoutEmailValid=/^[^\s@]{1,128}@[^\s@]{1,190}\.[^\s@]{2,63}$/.test(checkoutEmail);
 const quoteRequestFor=group=>({storeId:group.store.id,customerName:buyer.name.trim(),customerPhone:checkoutPhone,customerEmail:checkoutEmail,whatsappOptIn:buyer.whatsappOptIn===true,address:(fulfillment[group.store.id]||"pickup")==="delivery"?buyer.address.trim():"Pickup from store",fulfillment:fulfillment[group.store.id]||"pickup",paymentMethod:"seller_direct",items:group.items.map(item=>({id:item.id,quantity:item.quantity}))});
 const quoteMatches=group=>{const quote=quotes[String(group.store.id)];return Boolean(quote?.quoteVersion&&quote.requestFingerprint===JSON.stringify(quoteRequestFor(group)))};

 useEffect(()=>{
  if(demoMode||!groups.length||!buyer.name.trim()||!isValidInternationalPhone(buyer.phone)||!checkoutEmailValid){setQuotes({});setQuoteLoading({});return}
  let cancelled=false;
  const customerToken=(()=>{try{return localStorage.getItem("quickcart_customer_token")||""}catch{return ""}})();
  setQuotes({});setQuoteLoading(Object.fromEntries(groups.map(group=>[String(group.store.id),true])));
  const timer=setTimeout(()=>{
   Promise.all(groups.map(async group=>{
    const storeId=String(group.store.id),payload=quoteRequestFor(group),requestFingerprint=JSON.stringify(payload);
    try{
     const quote=await api("/api/orders/quote",{method:"POST",headers:{Authorization:customerToken?"Bearer "+customerToken:""},body:body(payload)});
     return [storeId,{...quote,requestFingerprint},null];
    }catch(error){return [storeId,null,error.message||"Current pricing is unavailable. Try again shortly."]}
   })).then(results=>{
    if(cancelled)return;
    setQuotes(Object.fromEntries(results.filter(([,quote])=>quote).map(([id,quote])=>[id,quote])));
    setQuoteLoading(Object.fromEntries(results.map(([id])=>[id,false])));
    const failed=results.find(([,quote,error])=>!quote&&error);
    if(failed)setMessage(failed[2]);
   });
  },350);
  return()=>{cancelled=true;clearTimeout(timer)};
 },[demoMode,groups,buyer.name,buyer.phone,checkoutEmail,buyer.address,buyer.whatsappOptIn,checkoutEmailValid,fulfillment,quoteRefresh]);

 useEffect(()=>{if(customer?.email)setRecoveryEmail(customer.email);if(customer?.phone)setRecoveryPhone(customer.phone)},[customer?.email,customer?.phone]);
 useEffect(()=>{
  if(demoMode||typeof window==="undefined")return;
  const claimRecoveryLink=()=>{
   const hash=window.location.hash;
   if(!hash.startsWith("#recover="))return;
   const token=new URLSearchParams(hash.slice(1)).get("recover")||"";
   history.replaceState(history.state,"",window.location.pathname+window.location.search);
   if(token&&recoveryClaimStarted.current===token)return;
   if(!/^[a-f0-9]{64}$/i.test(token)){setRecoveryMessage("This recovery link is invalid or expired. Request a new link.");return}
   recoveryClaimStarted.current=token;setClaimBusy(true);setRecoveryMessage("Validating your one-time recovery link…");
   api("/api/orders/guest-recovery/claim",{method:"POST",headers:{Authorization:""},body:body({token})}).then(result=>{
    const orders=Array.isArray(result.orders)?result.orders:[];let savedCount=0;
    for(const order of orders){
     if(!order?.orderId||!/^[a-f0-9]{64}$/i.test(String(order.confirmationToken||"")))continue;
     try{
      localStorage.setItem("qc_order_token:"+String(order.orderId),String(order.confirmationToken));
      const key="qc_guest_orders:"+String(order.storeId);let previous=[];
      try{previous=JSON.parse(localStorage.getItem(key)||"[]")}catch{}
      const summary={id:order.orderId,guestCheckout:true,storeName:order.storeName||"QuickCart Store",storeSlug:order.storeSlug||"",storeId:order.storeId,fulfillment:order.fulfillment,paymentMethod:order.paymentMethod||"seller_direct",paymentStatus:order.paymentStatus||"pending",paymentReceiptRequired:order.paymentReceiptRequired===true,paymentReceipt:order.paymentReceipt||null,total:Number(order.total||0),currency:order.currency||"NGN",status:order.status||"new",createdAt:order.createdAt,updatedAt:order.createdAt,items:Array.isArray(order.items)?order.items.map(({id,name,price,quantity})=>({id,name,price,quantity})):[]};
      localStorage.setItem(key,JSON.stringify([summary,...(Array.isArray(previous)?previous.filter(item=>String(item?.id)!==String(summary.id)):[])].slice(0,10)));
      savedCount++;
     }catch{}
    }
    setRecoveredOrders(orders.filter(order=>order?.orderId));
    setMarketplaceOrders(current=>mergeMarketplaceOrders(current,readMarketplaceGuestOrders()));
    setRecoveryMessage(savedCount?`Recovered ${savedCount} guest order${savedCount===1?"":"s"}. You can monitor them here and upload receipts from the buyer order cards.`:orders.length?"Orders were recovered, but this browser could not save the secure tracking tokens. Enable local storage and request a fresh recovery link.":"No eligible guest orders were found for this recovery link.");
   }).catch(error=>{setRecoveryMessage(error.message||"This recovery link could not be used. Request a new link.")}).finally(()=>setClaimBusy(false));
  };
  window.addEventListener("hashchange",claimRecoveryLink);
  claimRecoveryLink();
  return()=>window.removeEventListener("hashchange",claimRecoveryLink);
 },[demoMode]);

 useEffect(()=>{
  if(demoMode){setOrdersLoading(false);setMarketplaceOrders([]);return}
  let active=true,inFlight=false,interval;
  const refresh=async(initial=false)=>{
   if(inFlight)return;
   inFlight=true;
   if(initial)setOrdersLoading(true);else setOrdersRefreshing(true);
   let accountOrders=[],accountError="";
   try{
    if(customer){
     const token=(()=>{try{return localStorage.getItem("quickcart_customer_token")||""}catch{return ""}})();
     if(!token)accountError="Sign in again to load your account orders.";
     else{
      const response=await api("/api/customer/orders",{headers:{Authorization:"Bearer "+token}});
      accountOrders=Array.isArray(response.orders)?response.orders:[];
     }
    }
   }catch(error){accountError=error.message||"Could not load your account order history."}
   try{
    const candidates=mergeMarketplaceOrders(accountOrders,readMarketplaceGuestOrders()).slice(0,30);
    const updated=await Promise.all(candidates.map(async order=>{
     if(!order.guestCheckout||terminalOrderStatuses.has(String(order.status||"")))return order;
     const id=String(order.id||order.orderId||"");
     const token=(()=>{try{return localStorage.getItem("qc_order_token:"+id)||""}catch{return ""}})();
     if(!id||!token)return order;
     try{
      const status=await api("/api/orders/"+encodeURIComponent(id)+"/customer-status",{method:"POST",headers:{Authorization:""},body:body({confirmationToken:token})});
      return {...order,...status,id,storeId:order.storeId,storeName:order.storeName,storeSlug:order.storeSlug,guestCheckout:true};
     }catch{return order}
    }));
    if(!active)return;
    const reconciled=updated.map(order=>locallyCancelledOrderIds.current.has(String(order.id||order.orderId||""))?{...order,status:"cancelled"}:order);
    reconciled.forEach(persistMarketplaceGuestOrder);
    setMarketplaceOrders(current=>{
     const retained=current.filter(order=>order.guestCheckout||(customer?.id&&order.customerId&&String(order.customerId)===String(customer.id)));
     return mergeMarketplaceOrders(retained,reconciled);
    });
    setOrdersError(accountError&&!accountOrders.length&&!updated.length?accountError:"");
   }catch(error){if(active)setOrdersError(error.message||"Could not refresh order monitoring.")}
   finally{
    inFlight=false;
    if(active){setOrdersLoading(false);setOrdersRefreshing(false);setOrdersLastChecked(new Date())}
   }
  };
  const refreshNow=()=>refresh(false);
  orderRefreshRef.current=refreshNow;
  refresh(true);
  interval=window.setInterval(refreshNow,12000);
  const refreshVisible=()=>{if(document.visibilityState==="visible")refreshNow()};
  window.addEventListener("focus",refreshVisible);
  document.addEventListener("visibilitychange",refreshVisible);
  return()=>{
   active=false;window.clearInterval(interval);window.removeEventListener("focus",refreshVisible);document.removeEventListener("visibilitychange",refreshVisible);
   if(orderRefreshRef.current===refreshNow)orderRefreshRef.current=null;
  };
 },[demoMode,customer?.id]);

 const requestRecovery=async event=>{
  event.preventDefault();setRecoveryMessage("");
  if(!isValidInternationalPhone(recoveryPhone)){setRecoveryMessage("Enter the phone number with its country code that you used for checkout.");return}
  setRecoveryBusy(true);
  try{const result=await api("/api/orders/guest-recovery/request",{method:"POST",headers:{Authorization:""},body:body({email:recoveryEmail.trim().toLowerCase(),phone:normalizePhone(recoveryPhone)})});setRecoveryMessage(result.message||"If matching guest orders were found, a recovery link was sent to the checkout email.")}
  catch(error){setRecoveryMessage(error.message||"Could not request guest order recovery. Try again later.")}
  finally{setRecoveryBusy(false)}
 };

 const retryPaymentReceipt=async orderResult=>{
  const storeKey=String(orderResult.store.id),receipt=paymentReceipts[storeKey];
  if(receiptUploading===String(orderResult.orderId))return;
  if(!receipt){setMessage("Choose the payment receipt again from the seller checkout to retry this upload.");return}
  setReceiptUploading(String(orderResult.orderId));
  try{
   const confirmationToken=(()=>{try{return localStorage.getItem("qc_order_token:"+orderResult.orderId)||""}catch{return ""}})();
   const customerToken=(()=>{try{return localStorage.getItem("quickcart_customer_token")||""}catch{return ""}})();
   const uploaded=await submitOrderPaymentReceipt(orderResult.orderId,receipt,{confirmationToken,customerToken});
   setMarketplaceOrders(current=>current.map(order=>String(order.id||order.orderId)===String(orderResult.orderId)?{...order,paymentReceiptRequired:true,paymentReceipt:uploaded.paymentReceipt||order.paymentReceipt,paymentStatus:uploaded.paymentStatus||order.paymentStatus}:order));
   setResults(current=>current.map(result=>String(result.orderId)===String(orderResult.orderId)?{...result,receiptUploaded:true,receiptUploadError:""}:result));
   setPaymentReceipts(current=>{const next={...current};delete next[storeKey];return next});
  }catch(error){
   setResults(current=>current.map(result=>String(result.orderId)===String(orderResult.orderId)?{...result,receiptUploadError:error.message||"Receipt upload failed. Try again."}:result));
  }finally{setReceiptUploading("")}
 };

 const retryWhatsAppHandoff=async orderResult=>{
  const orderId=String(orderResult?.orderId||"");
  if(!orderId||!orderResult?.text||whatsappRetrying===orderId)return;
  setWhatsAppRetrying(orderId);
  try{
   const config=await api("/api/whatsapp/public-config");
   const url=sharedWhatsAppUrl(config,orderResult.text);
   setResults(current=>current.map(result=>String(result.orderId)===orderId?{...result,url,whatsappError:""}:result));
  }catch(error){
   setResults(current=>current.map(result=>String(result.orderId)===orderId?{...result,whatsappError:error.message||"QuickCart's shared WhatsApp number is unavailable. Retry shortly."}:result));
  }finally{setWhatsAppRetrying("")}
 };

 const uploadMarketplaceOrderReceipt=async(order,receipt=orderReceiptSelections[String(order?.id||order?.orderId||"")])=>{
  const orderId=String(order?.id||order?.orderId||"");
  if(!orderId||!receipt||orderReceiptUploading===orderId)return;
  setOrderReceiptUploading(orderId);setOrderReceiptErrors(current=>({...current,[orderId]:""}));
  try{
   const confirmationToken=(()=>{try{return localStorage.getItem("qc_order_token:"+orderId)||""}catch{return ""}})();
   const customerToken=(()=>{try{return localStorage.getItem("quickcart_customer_token")||""}catch{return ""}})();
   const uploaded=await submitOrderPaymentReceipt(orderId,receipt,{confirmationToken,customerToken});
   const updated={...order,paymentReceiptRequired:true,paymentReceipt:uploaded.paymentReceipt||null,paymentStatus:uploaded.paymentStatus||order.paymentStatus};
   setMarketplaceOrders(current=>mergeMarketplaceOrders(current,[updated]));
   persistMarketplaceGuestOrder(updated);
   setOrderReceiptSelections(current=>{const next={...current};delete next[orderId];return next});
   setOrderReceiptErrors(current=>{const next={...current};delete next[orderId];return next});
  }catch(error){
   setOrderReceiptErrors(current=>({...current,[orderId]:error.message||"Receipt upload failed. Try again."}));
  }finally{setOrderReceiptUploading("")}
 };

 const cancelMarketplaceOrder=async order=>{
  const orderId=String(order?.id||order?.orderId||"");
  if(!orderId||orderCancellationBusy||!canCancelMarketplaceOrder(order))return;
  const confirmationToken=(()=>{try{return localStorage.getItem("qc_order_token:"+orderId)||""}catch{return ""}})();
  const customerToken=(()=>{try{return localStorage.getItem("quickcart_customer_token")||""}catch{return ""}})();
  if(!confirmationToken&&!customerToken){
   setOrderActionMessages(current=>({...current,[orderId]:{error:true,text:"Sign in to the customer account that placed this order or recover its secure guest-order link before cancelling."}}));
   return;
  }
  setOrderCancellationBusy(orderId);
  setOrderActionMessages(current=>{const next={...current};delete next[orderId];return next});
  const changeKey="quickcart_order_change:"+orderId+":cancel:order";
  try{
   const changeId=getCheckoutRequestId(changeKey,JSON.stringify({orderId,action:"cancel",itemId:null}));
   const result=await api("/api/orders/"+encodeURIComponent(orderId)+"/customer-update",{
    method:"POST",
    headers:{Authorization:customerToken?"Bearer "+customerToken:""},
    body:body({...(confirmationToken?{confirmationToken}:{}),action:"cancel",changeId})
   });
   clearCheckoutRequestId(changeKey);
   if(!result.cancelled||result.order?.status!=="cancelled")throw new Error("The order was not confirmed as cancelled. Refresh tracking before trying again.");
   const updated={...order,...result.order,id:orderId,storeId:order.storeId,storeName:order.storeName||"",storeSlug:order.storeSlug||"",guestCheckout:order.guestCheckout===true};
   locallyCancelledOrderIds.current.add(orderId);
   setMarketplaceOrders(current=>mergeMarketplaceOrders(current,[updated]));
   persistMarketplaceGuestOrder(updated);
   setOrderActionMessages(current=>({...current,[orderId]:{error:false,text:result.inventoryReleasePending?"Order cancelled. Stock release is pending reconciliation; the seller will be notified.":"Order cancelled. The seller’s stock has been restored."}}));
  }catch(error){
   setOrderActionMessages(current=>({...current,[orderId]:{error:true,text:error.message||"Could not cancel this order. Refresh tracking and try again."}}));
  }finally{setOrderCancellationBusy("")}
 };

 const checkout=async targetGroup=>{
  if(demoMode){setMessage("Demo checkout only — no order or payment will be submitted.");return}
  if(busy)return;
  if(!buyer.name.trim()||!buyer.phone.trim()){setMessage("Enter your name and phone number before checkout.");return}
  if(!isValidInternationalPhone(buyer.phone)){setMessage("Enter a valid phone number with its country code.");return}
  if(!checkoutEmailValid){setMessage("Enter a valid email address so you can recover guest orders if this device is unavailable.");return}
  const targets=targetGroup?[targetGroup]:groups;
  if(!targets.length)return;
  for(const group of targets){
   const mode=fulfillment[group.store.id]||"pickup";
   if(mode==="delivery"&&!buyer.address.trim()){setMessage("Enter a delivery address before checking out.");return}
   const quote=quotes[String(group.store.id)],fingerprint=JSON.stringify(quoteRequestFor(group));
   if(!quote?.quoteVersion||quote.requestFingerprint!==fingerprint){
    setMessage(quoteLoading[String(group.store.id)]?"Checking current catalogue prices. Review the quote before confirming.":"Fetch and review the latest server-priced order summary before checking out.");
    return;
   }
  }
  setBusy(true);setMessage("");
  let completed=0,receiptUploadFailures=0;
  const createdOrderResults=[];
  const attachQuickCartHandoffs=async()=>{
   if(!createdOrderResults.length)return;
   try{
    const config=await api("/api/whatsapp/public-config");
    const urls=new Map(createdOrderResults.map(result=>[String(result.orderId),sharedWhatsAppUrl(config,result.text)]));
    setResults(current=>current.map(result=>urls.has(String(result.orderId))?{...result,url:urls.get(String(result.orderId)),sharedNumber:true,whatsappError:""}:result));
   }catch(error){
    const orderIds=new Set(createdOrderResults.map(result=>String(result.orderId)));
    setResults(current=>current.map(result=>orderIds.has(String(result.orderId))?{...result,whatsappError:error.message||"QuickCart's shared WhatsApp number is unavailable. Retry shortly."}:result));
   }
  };
  try{
   for(const group of targets){
    const mode=fulfillment[group.store.id]||"pickup";
    const quote=quotes[String(group.store.id)];
    const storeKey=String(group.store.id),receipt=paymentReceipts[storeKey]||null;
    const internationalPhone=normalizePhone(buyer.phone);
    const fingerprint=JSON.stringify({storeId:group.store.id,customerEmail:checkoutEmail,customerName:buyer.name.trim(),customerPhone:internationalPhone,whatsappOptIn:buyer.whatsappOptIn===true,address:mode==="delivery"?buyer.address.trim():"Pickup from store",fulfillment:mode,items:group.items.map(item=>({id:item.id,quantity:item.quantity})).sort((a,b)=>String(a.id).localeCompare(String(b.id)))});
    const idempotencyKey="quickcart_marketplace_checkout:"+group.store.id;
    const clientOrderId=getCheckoutRequestId(idempotencyKey,fingerprint);
    const customerToken=(()=>{try{return localStorage.getItem("quickcart_customer_token")||""}catch{return ""}})();
    let response;
    try{
     response=await api("/api/orders",{method:"POST",headers:{Authorization:customerToken?"Bearer "+customerToken:""},body:body({storeId:group.store.id,clientOrderId,quoteVersion:quote.quoteVersion,customerName:buyer.name.trim(),customerPhone:internationalPhone,customerEmail:checkoutEmail,whatsappOptIn:buyer.whatsappOptIn===true,address:mode==="delivery"?buyer.address.trim():"Pickup from store",fulfillment:mode,paymentMethod:"seller_direct",items:group.items.map(item=>({id:item.id,quantity:item.quantity}))})});
    }catch(error){
     if(error.code==="ORDER_QUOTE_CHANGED"&&error.quote){setQuotes(current=>({...current,[String(group.store.id)]:{...error.quote,requestFingerprint:JSON.stringify(quoteRequestFor(group))}}));setMessage(t("Catalogue pricing changed. Review the updated seller total and confirm again."));}
     if(["INSUFFICIENT_STOCK","PRODUCT_UNAVAILABLE"].includes(error.code))clearCheckoutRequestId(idempotencyKey);
     throw error;
    }
    clearCheckoutRequestId(idempotencyKey);
    if(response.confirmationToken){try{localStorage.setItem("qc_order_token:"+response.orderId,response.confirmationToken)}catch{}}

    const orderResult={store:group.store,orderId:response.orderId,total:Number(response.total??quote.total),status:"created",url:""};
    if(receipt){
     try{
      const receiptResult=await submitOrderPaymentReceipt(response.orderId,receipt,{confirmationToken:response.confirmationToken||"",customerToken:customerToken||""});
      orderResult.receiptUploaded=true;orderResult.paymentReceipt=receiptResult.paymentReceipt||null;orderResult.paymentStatus=receiptResult.paymentStatus||response.paymentStatus||"pending";
      setPaymentReceipts(current=>{const next={...current};delete next[storeKey];return next});
     }catch(error){
      orderResult.receiptUploadError=error.message||"The order was created, but this receipt could not be uploaded.";
      receiptUploadFailures++;
     }
    }
    const monitorOrder={id:response.orderId,customerId:customer?.id||response.customerId||null,guestCheckout:!customer,storeName:group.store.storeName,storeSlug:group.store.slug||"",storeId:group.store.id,fulfillment:mode,total:orderResult.total,currency:response.currency||quote.currency,status:response.status||"new",paymentMethod:response.paymentMethod||"seller_direct",paymentStatus:orderResult.paymentStatus||response.paymentStatus||"pending",paymentReceiptRequired:response.paymentReceiptRequired===true,paymentReceipt:orderResult.paymentReceipt||null,createdAt:response.createdAt||new Date().toISOString(),updatedAt:response.updatedAt||response.createdAt||new Date().toISOString(),items:quote.items.map(item=>({id:item.id,name:item.name,price:item.price,quantity:item.quantity}))};
    if(!customer)persistMarketplaceGuestOrder(monitorOrder);
    setMarketplaceOrders(current=>mergeMarketplaceOrders(current,[monitorOrder]));
    const lines=quote.items.map(item=>formatNumber(item.quantity,intlLocale)+" × "+item.name+" — "+money(item.price*item.quantity));
    orderResult.text=[t("QUICKCART ORDER"),t("Store")+": "+group.store.storeName,t("Customer")+": "+buyer.name,t("Phone")+": "+internationalPhone,t("Fulfilment")+": "+t(mode==="delivery"?"Delivery":"Pickup"),mode==="delivery"?t("Address")+": "+buyer.address:t("Pickup from store"),t("Payment")+": "+t("Arrange directly with seller"),"",...lines,"",t("Subtotal")+": "+money(quote.subtotal),...(Number(quote.deliveryFee)>0?[t("Delivery")+": "+money(quote.deliveryFee)]:[]),...(Number(quote.discount)>0?[t("Discount")+": −"+money(quote.discount)]:[]),t("Total").toLocaleUpperCase(intlLocale)+": "+money(orderResult.total),t("Order ID")+": "+response.orderId,"QuickCart Order Reference: "+response.orderId].join("\n");
    createdOrderResults.push(orderResult);
    setResults(previous=>[orderResult,...previous.filter(item=>String(item.orderId)!==String(orderResult.orderId))]);
    setCart(previous=>{const next={...previous};for(const item of group.items)delete next[item.id];return next});
    completed++;
   }
   const completedMessage=targetGroup?t("Order created for {storeName}. Send the order handoff to QuickCart on WhatsApp.",{storeName:targetGroup.store.storeName}):t("Orders created for {sellerCount} sellers. Send each handoff to QuickCart's shared WhatsApp inbox.",{sellerCount:formatNumber(completed,intlLocale)});
   const receiptFailureMessage=receiptUploadFailures?(receiptUploadFailures===1?t("{failureCount} payment receipt upload failed; retry from the order result below.",{failureCount:formatNumber(receiptUploadFailures,intlLocale)}):t("{failureCount} payment receipt uploads failed; retry from the order result below.",{failureCount:formatNumber(receiptUploadFailures,intlLocale)})):"";
   setMessage(completedMessage+(receiptFailureMessage?" "+receiptFailureMessage:""));
  }catch(error){
   const prefix=completed?(completed===1?t("{completedCount} seller order was created.",{completedCount:formatNumber(completed,intlLocale)}):t("{completedCount} seller orders were created.",{completedCount:formatNumber(completed,intlLocale)}))+" ":"";
   const text=error.code==="ORDER_QUOTE_CHANGED"?t("Catalogue pricing changed. Review the updated quote before retrying."):t(error.message||"Checkout could not be completed.");
   setMessage(prefix+text);
  }finally{
   await attachQuickCartHandoffs();
   setBusy(false);
   if(completed){setCartOpen(false);setOrderMonitorOpen(true)}
  }
 };

 return <main className="marketplace-page">
  {demoMode&&<div className="demo-banner">QUICKCART BUYER MARKETPLACE <span>· POPULATED PREVIEW</span><a href={BASE+"/demo"} style={{marginLeft:"auto",color:"inherit",fontWeight:800,textDecoration:"underline"}}>View seller demo ↗</a></div>}
  {demoNotice&&<div className="market-demo-notice" role="status">{demoNotice}</div>}
  <header className="market-nav"><a className="market-brand" href={BASE + "/"}><Logo size={34}/><span>QuickCart</span><small>MARKETPLACE</small></a><div className="market-nav-actions"><button type="button" className="market-appearance-button" aria-label={t("Change marketplace appearance")} title={t("Change marketplace appearance")} aria-haspopup="dialog" aria-expanded={appearanceOpen} onClick={()=>setAppearanceOpen(true)}><Palette size={16}/><span>{t("Appearance")}</span></button>{!demoMode&&<button className="market-orders-button" type="button" aria-label={t(activeMarketplaceOrderCount===1?"My orders, {orderCount} active order":"My orders, {orderCount} active orders",{orderCount:formatNumber(activeMarketplaceOrderCount,intlLocale)})} aria-haspopup="dialog" aria-expanded={orderMonitorOpen} onClick={()=>setOrderMonitorOpen(true)}><Package size={16}/><span>{t("My orders")}</span><b>{formatNumber(activeMarketplaceOrderCount,intlLocale)}</b></button>}<button type="button" className="market-cart-button" aria-label={t(cartCount===1?"Open shopping cart, {itemCount} item":"Open shopping cart, {itemCount} items",{itemCount:formatNumber(cartCount,intlLocale)})} aria-haspopup="dialog" aria-expanded={cartOpen} onClick={()=>setCartOpen(true)}><ShoppingBag size={17}/> {t("Cart")} <b>{formatNumber(cartCount,intlLocale)}</b></button>{customer?<><span className="market-account">{customer.name}</span>{!demoMode&&<QuickCartConnect audience="buyer" customer={customer}/>}<button type="button" className="market-icon-button" onClick={signOut} aria-label="Sign out"><LogOut size={17}/></button></>:<button type="button" className="market-signin" aria-label={t("Sign in")} title={t("Sign in")} onClick={()=>demoMode?setDemoNotice("Sign-in is not part of this preview."):onLogin("login")}><LogIn size={16}/> {t("Sign in")}</button>}</div></header>
  <section className="market-hero"><div className="market-hero-copy"><span className="market-kicker">ONE MARKETPLACE. MANY LOCAL BUSINESSES.</span><h1>Find your next favourite thing.</h1><p>Explore products from independent sellers, compare options and shop directly with the businesses behind them.</p><div className="market-search"><Search size={19} aria-hidden="true"/><input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search products, stores or categories..." aria-label="Search marketplace"/>{query&&<button type="button" onClick={()=>setQuery("")}>Clear</button>}</div><div className="market-proof"><span><Store size={14}/> {storeCountLabel}</span><span><Package size={14}/> {productCountLabel}</span><span><MapPin size={14}/> {t("Independent Nigerian sellers")}</span></div></div><div className="market-hero-art"><div className="market-art-card market-art-one"><span>DISCOVER</span><strong>Good finds.<br/>Great sellers.</strong><ShoppingBag size={34}/></div><div className="market-art-card market-art-two"><span>SHOP LOCAL</span><strong>Support small<br/>businesses.</strong><Store size={30}/></div></div></section>
  <section className="market-content">
   <div className="market-section-head"><div><span className="market-kicker">THE MARKET</span><h2>Explore products</h2><p>Browse across stores or open a seller's full storefront.</p></div><button type="button" className="market-store-toggle" onClick={()=>setShowStores(v=>!v)}><Store size={16}/>{showStores?"Hide stores":"Browse stores"} <ArrowUpRight size={15}/></button></div>
   <div className="market-toolbar"><div className="market-categories" role="group" aria-label="Filter products by category">{categories.map(c=><button type="button" key={c} className={category===c?"active":""} aria-pressed={category===c} onClick={()=>setCategory(c)}>{c}</button>)}</div><button type="button" className={"market-stock-toggle"+(inStockOnly?" active":"")} aria-pressed={inStockOnly} onClick={()=>setInStockOnly(value=>!value)}>In stock only</button><button type="button" className={"market-saved-toggle"+(savedOnly?" active":"")} aria-label={t("Show saved products, {savedCount} saved",{savedCount:formatNumber(favorites.length,intlLocale)})} aria-pressed={savedOnly} onClick={()=>setSavedOnly(value=>!value)}><Heart size={15} aria-hidden="true"/> {t("Saved")} <b>{formatNumber(favorites.length,intlLocale)}</b></button><label className="market-sort"><SlidersHorizontal size={15} aria-hidden="true"/><span>Sort by</span><select aria-label="Sort marketplace products" value={sort} onChange={e=>setSort(e.target.value)}><option value="recent">Recently added</option><option value="low">Price: low to high</option><option value="high">Price: high to low</option></select></label></div><div className="market-results-summary" aria-live="polite" aria-atomic="true"><span>{productResultCountLabel} {productResultContext}</span><span>{t("{savedCount} saved",{savedCount:formatNumber(favorites.length,intlLocale)})}</span></div>
   {showStores&&<div className="market-store-grid">{catalog.stores.map(s=><a className="market-store-card" key={s.id} href={demoMode||!s.slug?"#":BASE+"/store/"+encodeURIComponent(s.slug)} onClick={event=>{if(demoMode||!s.slug)event.preventDefault()}}><div className="market-store-avatar">{s.logo?<img src={s.logo} alt=""/>:<Store size={22}/>}</div><div><b>{s.storeName}</b><span>{s.tagline||"Independent seller"}</span><small>{t((s.productCount||0)===1?"{productCount} product":"{productCount} products",{productCount:formatNumber(s.productCount||0,intlLocale)})}</small></div><ArrowUpRight size={16}/></a>)}</div>}
   {loading?<div className="market-empty" role="status">Loading the marketplace…</div>:error?<div className="market-empty" role="alert"><b>Marketplace unavailable</b><p>{error}</p><button type="button" onClick={load}>Try again</button></div>:filtered.length?<div className="market-product-grid">{filtered.map(p=><article className="market-product-card" key={p.id}><button type="button" className={"market-favorite-button"+(favorites.includes(String(p.id))?" is-saved":"")} aria-label={favorites.includes(String(p.id))?"Remove "+p.name+" from saved products":"Save "+p.name} aria-pressed={favorites.includes(String(p.id))} onClick={()=>toggleFavorite(p.id)}><Heart size={17} fill={favorites.includes(String(p.id))?"currentColor":"none"}/></button><a className="market-product-visual" href={demoMode||!p.store.slug?"#":BASE+"/store/"+encodeURIComponent(p.store.slug)} onClick={event=>{if(demoMode||!p.store.slug)event.preventDefault()}}>{p.imageUrl?<img src={p.imageUrl} alt={p.name}/>:<span>{p.emoji||"🛍️"}</span>}</a><div className="market-product-info"><a href={demoMode||!p.store.slug?"#":BASE+"/store/"+encodeURIComponent(p.store.slug)} onClick={event=>{if(demoMode||!p.store.slug)event.preventDefault()}} className="market-seller-name">{p.store.storeName}<ArrowUpRight size={12}/></a><h3>{p.name}</h3><p>{p.description||"Available from this seller."}</p><div className="market-product-bottom"><strong>{money(p.price)}</strong><span>{p.stock>0?"In stock":"Out of stock"}</span></div>{Number(cart[p.id]||0)>0&&Number(p.stock)>0?<div className="market-product-quantity" role="group" aria-label={t("Quantity of {productName} in cart",{productName:p.name})}><button type="button" onClick={()=>adjustQty(p.id,-1)} aria-label={t("Decrease {productName} quantity",{productName:p.name})}><Minus size={15}/></button><span aria-live="polite" aria-atomic="true"><b>{formatNumber(Math.min(Number(cart[p.id]||0),Number(p.stock)||0),intlLocale)}</b><small>{t("In your bag")}</small></span><button type="button" onClick={()=>adjustQty(p.id,1)} disabled={Number(cart[p.id]||0)>=Number(p.stock||0)} aria-label={t("Increase {productName} quantity",{productName:p.name})}><Plus size={15}/></button></div>:<button type="button" className="market-add-button" disabled={Number(p.stock)<=0} onClick={()=>add(p)}><Plus size={16}/> Add to cart</button>}</div></article>)}</div>:<div className="market-empty"><b>{savedOnly&&!favorites.length?"No saved products yet":"No matching products yet"}</b><p>{savedOnly&&!favorites.length?"Tap a product’s heart to save it here.":"Try a different search, category or filter."}</p>{(query.trim()||category!=="All"||inStockOnly||savedOnly)&&<button type="button" className="ghost-button" onClick={clearMarketplaceFilters}>Clear filters</button>}</div>}
  </section>
  {!demoMode&&<Modal open={orderMonitorOpen} onClose={()=>{setOrderMonitorOpen(false);setExpandedTrackingOrderId("")}} title="My orders & tracking" subtitle="Seller fulfilment and payment status refresh automatically while you’re here." eyebrow="ORDER MONITORING" icon={PackageCheck} closeLabel="Close order monitoring" wide className="order-monitor-modal marketplace-order-monitor-modal">
   <div className="order-monitor-toolbar"><div className="order-monitor-live"><span className={"order-monitor-live-dot"+(ordersLoading||ordersRefreshing?" is-refreshing":"")}/><div><b>{ordersLoading?"Loading orders":ordersRefreshing?"Refreshing orders":"Live order status"}</b><small>{ordersLastChecked?"Last checked "+formatTime(ordersLastChecked):"Status checks automatically while you shop"}</small></div></div><button className="order-monitor-refresh-button" type="button" disabled={ordersLoading||ordersRefreshing} onClick={()=>orderRefreshRef.current?.()}><RefreshCw size={15} className={ordersRefreshing?"is-spinning":""}/>{ordersRefreshing?"Refreshing…":"Refresh orders"}</button></div>
   {ordersError&&<p className="order-monitor-error" role="alert">{ordersError}</p>}
   {ordersLoading?<div className="order-monitor-loading" role="status"><LoaderCircle size={24}/><span>Loading your orders…</span></div>:marketplaceOrders.length?<div className="market-order-monitor-list">{marketplaceOrders.map(order=>{const orderId=String(order.id||order.orderId||"");const store=catalog.stores.find(item=>String(item.id)===String(order.storeId));return <MarketplaceOrderMonitorCard key={orderId} order={order} store={store} trackingExpanded={expandedTrackingOrderId===orderId} onTrackingToggle={()=>setExpandedTrackingOrderId(current=>current===orderId?"":orderId)} receipt={orderReceiptSelections[orderId]} preparing={orderReceiptPreparing[orderId]===true} uploading={orderReceiptUploading===orderId} receiptError={orderReceiptErrors[orderId]} onCancelOrder={()=>cancelMarketplaceOrder(order)} cancelling={orderCancellationBusy===orderId} orderActionBusy={Boolean(orderCancellationBusy)} actionMessage={orderActionMessages[orderId]} onReceiptChange={receipt=>{if(receipt){setOrderReceiptSelections(current=>({...current,[orderId]:receipt}));uploadMarketplaceOrderReceipt(order,receipt)}else setOrderReceiptSelections(current=>{const next={...current};delete next[orderId];return next})}} onReceiptPreparingChange={preparing=>setOrderReceiptPreparing(current=>({...current,[orderId]:preparing}))} onRetryReceipt={()=>uploadMarketplaceOrderReceipt(order,orderReceiptSelections[orderId])}/>})}</div>:<div className="order-monitor-empty"><span className="order-monitor-empty-icon"><Package size={24}/></span><h3>No orders to monitor yet</h3><p>Orders you place here will appear automatically. To restore a guest order from another device, use the recovery form below.</p></div>}
   <div className="order-monitor-trust"><ShieldCheck size={17}/><span>Order information is private to this browser or your signed-in account. Payment verification remains with each seller.</span></div>
  </Modal>}
  <section className="market-content market-faq" aria-labelledby="market-faq-title"><div className="market-section-head"><div><span className="market-kicker">SHOPPING HELP</span><h2 id="market-faq-title">How shopping on QuickCart works</h2><p>Quick answers about browsing stores, orders and seller handoff.</p></div></div><div className="market-faq-list"><details><summary>What is the QuickCart Marketplace?</summary><p>It is a place to discover products from participating independent sellers. Each seller has a public storefront with its own product catalogue.</p></details><details><summary>Can I shop without creating an account?</summary><p>Guest checkout is available without an account. Enter your name, recovery email and WhatsApp phone number so a one-time email link can restore order tracking if you change devices.</p></details><details><summary>How do I complete an order?</summary><p>Add products to your cart, enter the requested contact details, choose an available fulfilment option and create the order. The WhatsApp handoff opens QuickCart's shared inbox, not the seller's number. Send the prefilled message with its order reference and buyer phone so QuickCart can route it to the right store.</p></details><details><summary>How do payments work?</summary><p>Payment is arranged directly with each seller. If you have paid already, upload your JPG, PNG or WebP receipt (2 MiB maximum) in the buyer checkout or order tracking. QuickCart runs OCR on your device to check for payment text and block obvious unrelated images; this is only a screening aid. The seller must independently confirm that funds arrived before marking payment paid. Cash-on-delivery orders may be prepared or dispatched, but cannot be completed until the seller verifies payment.</p></details><details><summary>What if my cart contains products from multiple sellers?</summary><p>QuickCart creates a separate order for each seller, because each business manages its own products, payment arrangements and fulfilment.</p></details><details><summary>Who handles delivery?</summary><p>Each seller controls whether pickup or delivery is available. Confirm delivery coverage, fees and estimated timing with the seller.</p></details></div></section>
  {!demoMode&&<section className="market-content market-recovery" id="market-guest-recovery" aria-labelledby="market-recovery-title"><div className="market-section-head"><div><span className="market-kicker">ORDER ACCESS</span><h2 id="market-recovery-title">Recover guest orders</h2><p>Enter the email and phone number used at checkout. We’ll send a one-time link if matching orders are found.</p></div></div><form className="market-recovery-form" onSubmit={requestRecovery}><label>Email used at checkout<input type="email" value={recoveryEmail} onChange={event=>setRecoveryEmail(event.target.value)} autoComplete="email" required/></label><PhoneField label="Phone used at checkout" value={recoveryPhone} onChange={setRecoveryPhone} required/><button className="market-checkout-button" type="submit" disabled={recoveryBusy||claimBusy}>{recoveryBusy?"Sending recovery link…":"Email me a recovery link"}</button></form>{recoveryMessage&&<p className="market-message" role="status">{recoveryMessage}</p>}{recoveredOrders.length>0&&<div className="market-checkout-results"><b>Recovered orders</b>{recoveredOrders.map(order=>{const orderId=String(order.orderId||order.id||""),trackingHref=orderTrackingHref(order.storeSlug,orderId);return <article key={orderId}><span>{order.storeName||"QuickCart Store"} · {money(order.total)} · {String(order.status||"new").replaceAll("_"," ")}</span>{trackingHref?<a href={trackingHref} onClick={event=>openOrderTracking(event,order.storeSlug,orderId)}>Open secure order tracking <ArrowUpRight size={13}/></a>:<small>Order tracking restored for this browser.</small>}</article>})}</div>}</section>}
  {cartOpen&&<div className="market-overlay" onMouseDown={event=>{if(event.target===event.currentTarget)setCartOpen(false)}}><section ref={cartPanelRef} className="market-cart-panel" role="dialog" aria-modal="true" aria-labelledby="market-cart-title" tabIndex={-1}><header><div><span className="market-kicker">{t("YOUR BAG")}</span><h2 id="market-cart-title">{t("Shopping cart")} <small>({formatNumber(cartCount,intlLocale)})</small></h2></div><button type="button" className="market-icon-button" aria-label="Close shopping cart" data-cart-autofocus onClick={()=>setCartOpen(false)}>×</button></header>{demoMode&&<p className="market-hint">Preview cart only. This demo cannot accept receipts or create monitored orders. <a className="market-demo-live-link" href={BASE+"/marketplace"}>Open the live buyer Marketplace</a>.</p>}{cartLines.length===0?(results.length>0?<div className="market-checkout-results"><b>{t("Order created — send handoff to QuickCart")}</b>{results.map(x=><article key={x.orderId}><div><span>{x.store.storeName} · {money(x.total)}</span><MarketplaceReceiptStatus result={x} onRetry={retryPaymentReceipt} busy={receiptUploading===String(x.orderId)}/></div><MarketplaceWhatsAppHandoff result={x} onRetry={retryWhatsAppHandoff} busy={whatsappRetrying===String(x.orderId)}/></article>)}</div>:<div className="market-empty"><ShoppingBag size={30}/><b>Your cart is empty</b><p>Add products from a seller to see checkout and attach a receipt to that seller’s order.</p></div>):<><div className="market-buyer-fields"><label>Your name<input value={buyer.name} onChange={e=>setBuyer({...buyer,name:e.target.value})} placeholder="Full name" autoComplete="name" required/></label>{customer?<label>Account email<input type="email" value={customer.email||buyer.email||""} readOnly autoComplete="email"/></label>:<label>Email for guest order recovery<input type="email" value={buyer.email||""} onChange={e=>{setBuyer({...buyer,email:e.target.value});setRecoveryEmail(e.target.value)}} placeholder="you@example.com" autoComplete="email" required/></label>}<PhoneField label="WhatsApp phone" value={buyer.phone} onChange={value=>{setBuyer({...buyer,phone:value});setRecoveryPhone(value)}} required/><label>Delivery address (if needed)<input value={buyer.address} onChange={e=>setBuyer({...buyer,address:e.target.value})} placeholder="Street, area, city"/></label><label className="market-whatsapp-consent"><input type="checkbox" checked={buyer.whatsappOptIn===true} onChange={e=>setBuyer({...buyer,whatsappOptIn:e.target.checked})}/><span><b>Receive order updates on WhatsApp</b><small>Optional. QuickCart may send order and fulfilment updates for each seller in this checkout from QuickCart's shared number. Reply STOP to opt out. You can still place your order without selecting this.</small></span></label></div>{!demoMode&&<div className="market-hint market-cart-receipt-notice"><p><strong>Buyer receipt upload:</strong> each seller has a separate optional receipt picker. A receipt is attached only to that seller’s order.</p><div className="market-cart-receipt-shortcuts" aria-label="Find a seller receipt picker">{groups.map(group=><button key={group.store.id} type="button" onClick={()=>{const panel=cartPanelRef.current,target=document.getElementById("market-cart-receipt-"+String(group.store.id));if(!panel||!target)return;const panelRect=panel.getBoundingClientRect(),targetRect=target.getBoundingClientRect(),targetTop=panel.scrollTop+targetRect.top-panelRect.top,centerOffset=Math.max(0,(panel.clientHeight-targetRect.height)/2);panel.scrollTo({top:Math.max(0,targetTop-centerOffset),behavior:"auto"})}}>Receipt upload for {group.store.storeName}</button>)}</div></div>}{!demoMode&&<div className="market-hint market-order-cancellation-policy">You can cancel online before the seller starts preparing your order. Once preparation begins—or payment is verified or a bank transfer is pending—use My orders &amp; tracking to contact the seller about cancellation or refund options.</div>}{groups.length>1&&<button type="button" className="market-checkout-all" disabled={busy||groups.some(group=>receiptPreparing[String(group.store.id)]===true)||(!demoMode&&groups.some(group=>!quoteMatches(group)||quoteLoading[String(group.store.id)]))} onClick={()=>checkout(null)}>{demoMode?"Preview checkout":busy?"Creating orders & uploading receipts…":"Checkout all sellers"} <ArrowUpRight size={16}/></button>}{groups.map(group=><section className="market-cart-group" key={group.store.id}><header><b>{group.store.storeName}</b><span>{demoMode?money(total(group)):quoteMatches(group)?money(quotes[String(group.store.id)].total):quoteLoading[String(group.store.id)]?"Checking quote…":"Quote pending"}</span></header>{!demoMode&&<div className="market-cart-receipt-picker" id={"market-cart-receipt-"+String(group.store.id)}><PaymentReceiptUpload value={paymentReceipts[String(group.store.id)]||null} onChange={receipt=>setPaymentReceiptForStore(group.store.id,receipt)} onPreparingChange={preparing=>setStoreReceiptPreparing(group.store.id,preparing)} disabled={busy} title={"Your payment receipt for "+group.store.storeName+" (optional)"} hint={"Buyer upload: attach proof you already paid this seller. OCR checks this image on your device for payment text and catches obvious unrelated pictures. It cannot confirm funds; the seller still reviews it. The receipt links to this seller’s order after checkout, or upload it later from order tracking."}/></div>}{group.items.map(item=><div className="market-cart-line" key={item.id}><span>{item.name}<small>{money(item.price)} each</small></span><div><button type="button" onClick={()=>adjustQty(item.id,-1)} aria-label="Decrease quantity"><Minus size={13}/></button><b>{formatNumber(item.quantity,intlLocale)}</b><button type="button" onClick={()=>adjustQty(item.id,1)} disabled={item.quantity>=item.stock} aria-label="Increase quantity"><Plus size={13}/></button><button type="button" onClick={()=>setQty(item.id,0)} aria-label="Remove item"><Trash2 size={13}/></button></div></div>)}{quoteLoading[String(group.store.id)]&&<p className="market-hint" role="status">Checking live catalogue prices…</p>}{quoteMatches(group)&&<div className="market-quote-summary" aria-label="Server-priced order summary"><div><span>Subtotal</span><b>{money(quotes[String(group.store.id)].subtotal)}</b></div>{Number(quotes[String(group.store.id)].deliveryFee)>0&&<div><span>Delivery</span><b>{money(quotes[String(group.store.id)].deliveryFee)}</b></div>}{Number(quotes[String(group.store.id)].discount)>0&&<div><span>Discount</span><b>−{money(quotes[String(group.store.id)].discount)}</b></div>}<div className="market-quote-total"><span>Total</span><b>{money(quotes[String(group.store.id)].total)}</b></div></div>}{!demoMode&&!quoteLoading[String(group.store.id)]&&!quoteMatches(group)&&<p className="market-hint" role="status">Current server pricing is not ready yet. Review the quote before placing this order.</p>}{!demoMode&&!quoteLoading[String(group.store.id)]&&!quoteMatches(group)&&buyer.name.trim()&&isValidInternationalPhone(buyer.phone)&&checkoutEmailValid&&<button className="ghost-button" type="button" onClick={()=>setQuoteRefresh(value=>value+1)}>Refresh current price quote</button>}<label className="market-fulfilment">Fulfilment<select value={fulfillment[group.store.id]||"pickup"} onChange={e=>setMode(group.store.id,e.target.value)}><option value="pickup">Pickup</option>{group.store.deliveryEnabled&&<option value="delivery">Delivery</option>}</select></label><button type="button" className="market-checkout-button" disabled={busy||receiptPreparing[String(group.store.id)]===true||(!demoMode&&(!quoteMatches(group)||quoteLoading[String(group.store.id)]))} onClick={()=>checkout(group)}>{demoMode?"Preview checkout":busy?(paymentReceipts[String(group.store.id)]?"Creating order & uploading receipt…":"Creating order…"):"Checkout this seller"} <ArrowUpRight size={16}/></button></section>)}<p className="market-hint">A combined checkout creates a separate order for each seller. Payments and fulfilment are arranged directly with each business.</p>{message&&<div className="market-message" role="status">{message}</div>}{results.length>0&&<div className="market-checkout-results"><b>{t("QuickCart WhatsApp order handoffs")}</b>{results.map(x=><article key={x.orderId}><div><span>{x.store.storeName} · {money(x.total)}</span><MarketplaceReceiptStatus result={x} onRetry={retryPaymentReceipt} busy={receiptUploading===String(x.orderId)}/></div><MarketplaceWhatsAppHandoff result={x} onRetry={retryWhatsAppHandoff} busy={whatsappRetrying===String(x.orderId)}/></article>)}</div>}</>}</section></div>}
  {results.length>0&&<section className="market-results"><span className="market-kicker">RECENT CHECKOUTS</span><h2>{t("Your QuickCart WhatsApp handoffs")}</h2>{results.map(x=><article key={x.orderId}><div><b>{x.store.storeName}</b><span>Order {x.orderId.slice(0,10)} · {money(x.total)}</span><MarketplaceReceiptStatus result={x} onRetry={retryPaymentReceipt} busy={receiptUploading===String(x.orderId)}/></div><MarketplaceWhatsAppHandoff result={x} onRetry={retryWhatsAppHandoff} busy={whatsappRetrying===String(x.orderId)}/></article>)}</section>}
  {appearanceOpen&&<Modal title={t("Marketplace appearance")} subtitle={t("Choose a color and contrast that feels right. Changes save automatically.")} closeLabel={t("Close")} onClose={()=>setAppearanceOpen(false)}><InterfaceThemePicker scope={BUYER_MARKETPLACE_THEME_SCOPE} fallbackColor="#12392d" compact/></Modal>}
  <footer className="market-footer"><Logo size={27}/><span>QuickCart Marketplace</span><small>{demoMode?"Sample catalogue preview · Not live inventory":"Discover independent sellers. Shop directly."}</small>{demoMode?<a href={BASE+"/marketplace"}>Open live marketplace</a>:<a href={BASE+"/"}>For sellers: create your store</a>}</footer>
 </main>;
}
