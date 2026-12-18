import React,{useEffect,useMemo,useState} from "react";
import { api } from "../../lib/api.js";
import { body } from "../../lib/json.js";
import { fmt } from "../../lib/format.js";
import { Logo } from "../../components/common/SharedUI.jsx";
import { BASE } from "../../lib/navigation.js";
import { demoCatalog } from "./demoCatalog.js";
import PhoneField from "../../components/forms/PhoneField.jsx";
import { isValidInternationalPhone,normalizePhone } from "../../lib/phone.js";
import QuickCartConnect from "../integrations/QuickCartConnect.jsx";
import "../../styles/marketplace.css";
import "../../styles/marketplace-effects.css";
import { Search,ShoppingBag,Store,ArrowUpRight,Plus,Minus,Trash2,Package,MapPin,LogIn,LogOut,CheckCircle2,LoaderCircle,SlidersHorizontal,Heart } from "lucide-react";

const money=value=>fmt(Number(value||0));
const phoneForWhatsApp=value=>{
  let digits=String(value||"").replace(/\D/g,"");
  if(digits.startsWith("00"))digits=digits.slice(2);
  if(digits.startsWith("0"))digits="234"+digits.slice(1);
  else if(digits.length===10)digits="234"+digits;
  return digits.length>=10&&digits.length<=15?digits:"";
};

export default function Marketplace({customer,onLogin,onSignOut,demoMode=false}){
 const [catalog,setCatalog]=useState({stores:[],products:[]});
 const [loading,setLoading]=useState(true),[error,setError]=useState("");
 const [query,setQuery]=useState(""),[category,setCategory]=useState("All"),[sort,setSort]=useState("recent");
 const [cart,setCart]=useState({}),[cartOpen,setCartOpen]=useState(false);
 const [buyer,setBuyer]=useState({name:customer?.name||"",phone:customer?.phone||"",address:"",whatsappOptIn:false});
 const [fulfillment,setFulfillment]=useState({});
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[results,setResults]=useState([]);
 const [showStores,setShowStores]=useState(false),[inStockOnly,setInStockOnly]=useState(false),[favorites,setFavorites]=useState([]);

 const load=async()=>{setLoading(true);setError("");try{const data=await api("/api/marketplace");setCatalog({stores:data.stores||[],products:data.products||[]});}catch(e){setError(e.message||"Marketplace could not be loaded.");}finally{setLoading(false)}};
 useEffect(()=>{if(demoMode){setCatalog(demoCatalog);setLoading(false);return}load()},[demoMode]);
 useEffect(()=>{if(customer?.name)setBuyer(x=>({...x,name:x.name||customer.name}))},[customer?.name]);
 const categories=useMemo(()=>["All",...Array.from(new Set(catalog.products.map(p=>p.category||"General"))).sort()], [catalog.products]);
 const filtered=useMemo(()=>catalog.products.filter(p=>(category==="All"||(p.category||"General")===category)&&(!inStockOnly||Number(p.stock)>0)&&(!query||[p.name,p.description,p.store?.storeName,p.category].join(" ").toLowerCase().includes(query.toLowerCase()))).sort((a,b)=>sort==="low"?Number(a.price)-Number(b.price):sort==="high"?Number(b.price)-Number(a.price):new Date(b.createdAt||0)-new Date(a.createdAt||0)),[catalog.products,category,query,sort,inStockOnly]);
 const cartLines=useMemo(()=>Object.entries(cart).map(([id,quantity])=>{const p=catalog.products.find(x=>x.id===id);return p?{...p,quantity:Math.min(Number(quantity)||0,Number(p.stock)||0)}:null}).filter(x=>x&&x.quantity>0),[cart,catalog.products]);
 const groups=useMemo(()=>{const map=new Map();for(const item of cartLines){const key=item.store.id;if(!map.has(key))map.set(key,{store:item.store,items:[]});map.get(key).items.push(item)}return Array.from(map.values())},[cartLines]);
 const cartCount=cartLines.reduce((n,x)=>n+x.quantity,0);
 const setQty=(id,qty)=>setCart(prev=>{const next={...prev};const value=Math.max(0,Number(qty)||0);if(value)next[id]=value;else delete next[id];return next});
 const add=(p)=>{setQty(p.id,Math.min(Number(p.stock)||0,Number(cart[p.id]||0)+1));setMessage("")};
 const toggleFavorite=id=>setFavorites(current=>current.includes(id)?current.filter(value=>value!==id):[...current,id]);
 const total=group=>group.items.reduce((n,x)=>n+Number(x.price||0)*x.quantity,0);
 const setMode=(storeId,value)=>setFulfillment(x=>({...x,[storeId]:value}));

 const checkout=async targetGroup=>{
  if(demoMode){setMessage("Demo checkout only — no order or payment will be submitted.");return}
  if(busy)return;
   if(!buyer.name.trim()||!buyer.phone.trim()){setMessage("Enter your name and phone number before checkout.");return}
   if(!isValidInternationalPhone(buyer.phone)){setMessage("Enter a valid phone number with its country code.");return}
   const internationalPhone=normalizePhone(buyer.phone);
  const targets=targetGroup?[targetGroup]:groups;
  if(!targets.length)return;
  for(const group of targets){const mode=fulfillment[group.store.id]||"pickup";if(mode==="delivery"&&!buyer.address.trim()){setMessage("Enter a delivery address before checking out.");return}}
  setBusy(true);setMessage("");
  let completed=0;
  try{
   for(const group of targets){
    const mode=fulfillment[group.store.id]||"pickup";
    const fingerprint=JSON.stringify({storeId:group.store.id,customerEmail:customer?.email||"",customerName:buyer.name.trim(),customerPhone:internationalPhone,whatsappOptIn:buyer.whatsappOptIn===true,address:mode==="delivery"?buyer.address.trim():"Pickup from store",fulfillment:mode,items:group.items.map(x=>({id:x.id,quantity:x.quantity})).sort((a,b)=>String(a.id).localeCompare(String(b.id)))});
    const idempotencyKey="quickcart_marketplace_checkout:"+group.store.id;
    let saved=null;try{saved=JSON.parse(localStorage.getItem(idempotencyKey)||"null")}catch{}
    const createClientOrderId=()=>{if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();const bytes=new Uint8Array(16);if(globalThis.crypto?.getRandomValues)globalThis.crypto.getRandomValues(bytes);else for(let i=0;i<bytes.length;i++)bytes[i]=Math.floor(Math.random()*256);bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;const hex=Array.from(bytes,b=>b.toString(16).padStart(2,"0"));return hex.slice(0,4).join("")+"-"+hex.slice(4,6).join("")+"-"+hex.slice(6,8).join("")+"-"+hex.slice(8,10).join("")+"-"+hex.slice(10).join("");};
    const clientOrderId=saved&&saved.fingerprint===fingerprint&&saved.id?saved.id:createClientOrderId();
    try{localStorage.setItem(idempotencyKey,JSON.stringify({id:clientOrderId,fingerprint}))}catch{}
    const response=await api("/api/orders",{method:"POST",headers:{Authorization:localStorage.getItem("quickcart_customer_token")?"Bearer "+localStorage.getItem("quickcart_customer_token"):""},body:body({storeId:group.store.id,clientOrderId,customerName:buyer.name.trim(),customerPhone:internationalPhone,customerEmail:customer?.email||"",whatsappOptIn:buyer.whatsappOptIn===true,address:mode==="delivery"?buyer.address.trim():"Pickup from store",fulfillment:mode,paymentMethod:"seller_direct",items:group.items.map(x=>({id:x.id,quantity:x.quantity}))})});
    if(response.confirmationToken){try{localStorage.setItem("qc_order_token:"+response.orderId,response.confirmationToken)}catch{}}
    try{localStorage.removeItem(idempotencyKey)}catch{}
    const orderResult={store:group.store,orderId:response.orderId,total:Number(response.total||total(group)),status:"created",url:""};
    if(!customer){
     const guestOrder={id:response.orderId,guestCheckout:true,storeName:group.store.storeName,storeId:group.store.id,fulfillment:mode,total:orderResult.total,status:"new",createdAt:new Date().toISOString(),items:group.items.map(x=>({id:x.id,name:x.name,price:x.price,quantity:x.quantity}))};
     const guestKey="qc_guest_orders:"+group.store.id;let previous=[];try{previous=JSON.parse(localStorage.getItem(guestKey)||"[]")}catch{}
     try{localStorage.setItem(guestKey,JSON.stringify([guestOrder,...(Array.isArray(previous)?previous:[])].slice(0,10)))}catch{}
    }
    const phone=phoneForWhatsApp(group.store.vendorPhone);
    if(phone){
     const lines=group.items.map(x=>x.quantity+" × "+x.name+" — "+money(x.price*x.quantity));
     const text=["🛍️ QUICKCART ORDER","Store: "+group.store.storeName,"Customer: "+buyer.name,"Phone: "+internationalPhone,"Fulfilment: "+(mode==="delivery"?"Delivery":"Pickup"),mode==="delivery"?"Address: "+buyer.address:"Pickup from store","Payment: Arrange directly with seller","",...lines,"","TOTAL: "+money(orderResult.total),"Order ID: "+response.orderId].join("\n");
     orderResult.url="https://wa.me/"+phone+"?text="+encodeURIComponent(text);
    }
    setResults(prev=>[orderResult,...prev]);
    setCart(prev=>{const next={...prev};for(const item of group.items)delete next[item.id];return next});
    completed++;
   }
   setMessage(targetGroup?"Order created for "+targetGroup.store.storeName+".":"Orders created for "+completed+" sellers. Open each seller's WhatsApp link to complete the handoff.");
  }catch(e){setMessage((completed?completed+" seller order(s) were created. ":"")+ (e.message||"Checkout could not be completed."));}
  finally{setBusy(false)}
 };

 return <main className="marketplace-page">
  {demoMode&&<div className="demo-banner">QUICKCART BUYER MARKETPLACE <span>· POPULATED PREVIEW</span><a href={BASE+"/demo"} style={{marginLeft:"auto",color:"inherit",fontWeight:800,textDecoration:"underline"}}>View seller demo ↗</a></div>}
  <header className="market-nav"><a className="market-brand" href={BASE + "/"}><Logo size={34}/><span>QuickCart</span><small>MARKETPLACE</small></a><div className="market-nav-actions"><button className="market-cart-button" onClick={()=>setCartOpen(true)}><ShoppingBag size={17}/> Cart <b>{cartCount}</b></button>{customer?<><span className="market-account">{customer.name}</span>{!demoMode&&<QuickCartConnect audience="buyer"/>}<button className="market-icon-button" onClick={onSignOut} aria-label="Sign out"><LogOut size={17}/></button></>:<button className="market-signin" onClick={()=>demoMode?setMessage("Sign-in is not part of this preview."):onLogin("login")}><LogIn size={16}/> Sign in</button>}</div></header>
  <section className="market-hero"><div className="market-hero-copy"><span className="market-kicker">ONE MARKETPLACE. MANY LOCAL BUSINESSES.</span><h1>Find your next favourite thing.</h1><p>Explore products from independent sellers, compare options and shop directly with the businesses behind them.</p><div className="market-search"><Search size={19}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search products, stores or categories..." aria-label="Search marketplace"/>{query&&<button onClick={()=>setQuery("")}>Clear</button>}</div><div className="market-proof"><span><Store size={14}/> {catalog.stores.length} stores</span><span><Package size={14}/> {catalog.products.length} products</span><span><MapPin size={14}/> Independent Nigerian sellers</span></div></div><div className="market-hero-art"><div className="market-art-card market-art-one"><span>DISCOVER</span><strong>Good finds.<br/>Great sellers.</strong><ShoppingBag size={34}/></div><div className="market-art-card market-art-two"><span>SHOP LOCAL</span><strong>Support small<br/>businesses.</strong><Store size={30}/></div></div></section>
  <section className="market-content">
   <div className="market-section-head"><div><span className="market-kicker">THE MARKET</span><h2>Explore products</h2><p>Browse across stores or open a seller's full storefront.</p></div><button className="market-store-toggle" onClick={()=>setShowStores(v=>!v)}><Store size={16}/>{showStores?"Hide stores":"Browse stores"} <ArrowUpRight size={15}/></button></div>
   <div className="market-toolbar"><div className="market-categories">{categories.map(c=><button key={c} className={category===c?"active":""} onClick={()=>setCategory(c)}>{c}</button>)}</div><button type="button" className={"market-stock-toggle"+(inStockOnly?" active":"")} aria-pressed={inStockOnly} onClick={()=>setInStockOnly(value=>!value)}>In stock only</button><label className="market-sort"><SlidersHorizontal size={15}/><select value={sort} onChange={e=>setSort(e.target.value)}><option value="recent">Recently added</option><option value="low">Price: low to high</option><option value="high">Price: high to low</option></select></label></div><div className="market-results-summary"><span><strong>{filtered.length}</strong> {filtered.length===1?"product":"products"} {query?`matching “${query}”`:category!=="All"?`in ${category}`:"to explore"}</span><span>{favorites.length} saved</span></div>
   {showStores&&<div className="market-store-grid">{catalog.stores.map(s=><a className="market-store-card" key={s.id} href={demoMode?"#":BASE + "/store/"+encodeURIComponent(s.slug)} onClick={demoMode?e=>e.preventDefault():undefined}><div className="market-store-avatar">{s.logo?<img src={s.logo} alt=""/>:<Store size={22}/>}</div><div><b>{s.storeName}</b><span>{s.tagline||"Independent seller"}</span><small>{s.productCount||0} products</small></div><ArrowUpRight size={16}/></a>)}</div>}
   {loading?<div className="market-empty">Loading the marketplace…</div>:error?<div className="market-empty"><b>Marketplace unavailable</b><p>{error}</p><button onClick={load}>Try again</button></div>:filtered.length?<div className="market-product-grid">{filtered.map(p=><article className="market-product-card" key={p.id}><button type="button" className={"market-favorite-button"+(favorites.includes(p.id)?" is-saved":"")} aria-label={favorites.includes(p.id)?"Remove "+p.name+" from saved products":"Save "+p.name} aria-pressed={favorites.includes(p.id)} onClick={()=>toggleFavorite(p.id)}><Heart size={17} fill={favorites.includes(p.id)?"currentColor":"none"}/></button><a className="market-product-visual" href={demoMode?"#":BASE + "/store/"+encodeURIComponent(p.store.slug)} onClick={demoMode?e=>e.preventDefault():undefined}>{p.imageUrl?<img src={p.imageUrl} alt={p.name}/>:<span>{p.emoji||"🛍️"}</span>}</a><div className="market-product-info"><a href={demoMode?"#":"/store/"+encodeURIComponent(p.store.slug)} onClick={demoMode?e=>e.preventDefault():undefined} className="market-seller-name">{p.store.storeName}<ArrowUpRight size={12}/></a><h3>{p.name}</h3><p>{p.description||"Available from this seller."}</p><div className="market-product-bottom"><strong>{money(p.price)}</strong><span>{p.stock>0?"In stock":"Out of stock"}</span></div><button className="market-add-button" disabled={!p.stock} onClick={()=>add(p)}><Plus size={16}/> Add to cart</button></div></article>)}</div>:<div className="market-empty"><b>No matching products yet</b><p>Try another search or category.</p></div>}
  </section>
  <section className="market-content market-faq" aria-labelledby="market-faq-title"><div className="market-section-head"><div><span className="market-kicker">SHOPPING HELP</span><h2 id="market-faq-title">How shopping on QuickCart works</h2><p>Quick answers about browsing stores, orders and seller handoff.</p></div></div><div className="market-faq-list"><details><summary>What is the QuickCart Marketplace?</summary><p>It is a place to discover products from participating independent sellers. Each seller has a public storefront with its own product catalogue.</p></details><details><summary>Can I shop without creating an account?</summary><p>Guest checkout is available. You can enter your name and WhatsApp phone number to create an order without signing in.</p></details><details><summary>How do I complete an order?</summary><p>Add products to your cart, enter the requested contact details, choose an available fulfilment option and create the order. Continue to the seller on WhatsApp when a handoff link is provided.</p></details><details><summary>How do payments work?</summary><p>Payment is arranged directly with the seller. Check the seller’s payment instructions and confirm the amount before paying.</p></details><details><summary>What if my cart contains products from multiple sellers?</summary><p>QuickCart creates a separate order for each seller, because each business manages its own products, payment arrangements and fulfilment.</p></details><details><summary>Who handles delivery?</summary><p>Each seller controls whether pickup or delivery is available. Confirm delivery coverage, fees and estimated timing with the seller.</p></details></div></section>
  {cartOpen&&<div className="market-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)setCartOpen(false)}}><section className="market-cart-panel"><header><div><span className="market-kicker">YOUR BAG</span><h2>Shopping cart <small>({cartCount})</small></h2></div><button className="market-icon-button" onClick={()=>setCartOpen(false)}>×</button></header>{demoMode&&<p className="market-hint">Preview cart only. Checkout will not create a real order or payment.</p>}{cartLines.length===0?(results.length>0?<div className="market-checkout-results"><b>Order created — continue to WhatsApp</b>{results.map(x=><article key={x.orderId}><span>{x.store.storeName} · {money(x.total)}</span>{x.url?<a href={x.url} target="_blank" rel="noreferrer">Open WhatsApp to send order <ArrowUpRight size={13}/></a>:<small>WhatsApp contact unavailable on this store</small>}</article>)}</div>:<div className="market-empty"><ShoppingBag size={30}/><b>Your cart is empty</b><p>Add products from any seller to get started.</p></div>):<><div className="market-buyer-fields"><label>Your name<input value={buyer.name} onChange={e=>setBuyer({...buyer,name:e.target.value})} placeholder="Full name"/></label><PhoneField label="WhatsApp phone" value={buyer.phone} onChange={v=>setBuyer({...buyer,phone:v})} required/><label>Delivery address (if needed)<input value={buyer.address} onChange={e=>setBuyer({...buyer,address:e.target.value})} placeholder="Street, area, city"/></label><label className="market-whatsapp-consent"><input type="checkbox" checked={buyer.whatsappOptIn===true} onChange={e=>setBuyer({...buyer,whatsappOptIn:e.target.checked})}/><span><b>Receive order updates on WhatsApp</b><small>Optional. Each seller included in this checkout may send order and fulfilment updates. Reply STOP to opt out. You can still place your order without selecting this.</small></span></label></div>{groups.length>1&&<button className="market-checkout-all" disabled={busy} onClick={()=>checkout(null)}>{demoMode?"Preview checkout":busy?"Creating seller orders…":"Checkout all sellers"} <ArrowUpRight size={16}/></button>}{groups.map(group=><section className="market-cart-group" key={group.store.id}><header><b>{group.store.storeName}</b><span>{money(total(group))}</span></header>{group.items.map(item=><div className="market-cart-line" key={item.id}><span>{item.name}<small>{money(item.price)} each</small></span><div><button onClick={()=>setQty(item.id,item.quantity-1)} aria-label="Decrease quantity"><Minus size={13}/></button><b>{item.quantity}</b><button onClick={()=>setQty(item.id,item.quantity+1)} disabled={item.quantity>=item.stock} aria-label="Increase quantity"><Plus size={13}/></button><button onClick={()=>setQty(item.id,0)} aria-label="Remove item"><Trash2 size={13}/></button></div></div>)}<label className="market-fulfilment">Fulfilment<select value={fulfillment[group.store.id]||"pickup"} onChange={e=>setMode(group.store.id,e.target.value)}><option value="pickup">Pickup</option>{group.store.deliveryEnabled&&<option value="delivery">Delivery</option>}</select></label><button className="market-checkout-button" disabled={busy} onClick={()=>checkout(group)}>{demoMode?"Preview checkout":busy?"Creating order…":"Checkout this seller"} <ArrowUpRight size={16}/></button></section>)}<p className="market-hint">A combined checkout creates a separate order for each seller. Payments and fulfilment are arranged directly with each business.</p>{message&&<div className="market-message" role="status">{message}</div>}{results.length>0&&<div className="market-checkout-results"><b>Seller order links</b>{results.map(x=><article key={x.orderId}><span>{x.store.storeName} · {money(x.total)}</span>{x.url?<a href={x.url} target="_blank" rel="noreferrer">Open WhatsApp to send order <ArrowUpRight size={13}/></a>:<small>WhatsApp contact unavailable on this store</small>}</article>)}</div>}</>}</section></div>}
  {results.length>0&&<section className="market-results"><span className="market-kicker">RECENT CHECKOUTS</span><h2>Your seller order links</h2>{results.map(x=><article key={x.orderId}><div><b>{x.store.storeName}</b><span>Order {x.orderId.slice(0,10)} · {money(x.total)}</span></div>{x.url?<a href={x.url} target="_blank" rel="noreferrer">Open WhatsApp to send order <ArrowUpRight size={14}/></a>:<span>Contact seller through their store</span>}</article>)}</section>}
  <footer className="market-footer"><Logo size={27}/><span>QuickCart Marketplace</span><small>{demoMode?"Sample catalogue preview · Not live inventory":"Discover independent sellers. Shop directly."}</small>{demoMode?<a href={BASE+"/marketplace"}>Open live marketplace</a>:<a href="/">For sellers: create your store</a>}</footer>
 </main>;
}
