import React,{useEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {api} from "../../lib/api.js";
import {formatDate} from "../../lib/format.js";
import {Copy,ChevronDown,Plus,RefreshCw,ShieldCheck,Trash2,X,PlugZap,Check} from "lucide-react";
import "../../styles/quickcart-connect.css";

const SERVER_URL="https://quickcart-api-f7x7.onrender.com";
const dateLabel=value=>value?formatDate(value,{day:"numeric",month:"short",year:"numeric"}):"—";
const SELLER_SCOPE_OPTIONS=[
 ["quickcart:store:read","Store settings","Read basic store profile and delivery settings."],
 ["quickcart:store:write","Change store settings and images","Update permitted store settings and manage store images."],
 ["quickcart:products:read","Product catalogue","Read product details and stock levels."],
 ["quickcart:products:write","Manage products","Create, edit and delete products."],
 ["quickcart:orders:read","Order summaries","Read order summaries without customer contact or delivery details."],
 ["quickcart:orders:details:read","Order fulfilment details","Read buyer contact and delivery details needed to fulfil an order."],
 ["quickcart:orders:write","Manage order fulfilment","Update allowed order statuses."],
 ["quickcart:analytics:read","Sales and recommendations","Read sales summaries and business recommendations."],
 ["quickcart:customers:read","Customer records","Read customer information stored for this shop."],
 ["quickcart:finance:read","Finance and expenses","Read business finance and expense records."],
 ["quickcart:finance:write","Record expenses","Create business expense records."],
 ["quickcart:discounts:read","Discount codes","Read discount codes."],
 ["quickcart:discounts:write","Manage discounts","Create and delete discount codes."],
 ["quickcart:suppliers:read","Suppliers","Read supplier records."],
 ["quickcart:suppliers:write","Manage suppliers","Create supplier records."],
 ["quickcart:inventory:read","Inventory movements","Read stock movement history."],
 ["quickcart:inventory:write","Adjust inventory","Adjust stock and record movements."],
 ["quickcart:purchase-orders:read","Purchase orders","Read purchase orders."],
 ["quickcart:purchase-orders:write","Manage purchase orders","Create and receive purchase orders."],
 ["quickcart:deliveries:read","Deliveries","Read delivery assignments."],
 ["quickcart:deliveries:write","Manage deliveries","Assign couriers and update delivery progress."],
 ["quickcart:referrals:read","Referral codes","Read referral codes."],
 ["quickcart:referrals:write","Manage referrals","Create referral codes."],
 ["quickcart:invoices:read","Invoices","Read invoices."],
 ["quickcart:invoices:write","Manage invoices","Create invoices and update invoice status."],
 ["quickcart:checkout:read","Abandoned checkouts","Read checkout records without customer contact details."],
 ["quickcart:checkout:write","Prepare checkout follow-up","Prepare a follow-up for seller review; no message is sent."]
];
const BUYER_SCOPE_OPTIONS=[
 ["quickcart:buyer:profile","Buyer profile","Read your basic buyer profile."],
 ["quickcart:buyer:profile:write","Update profile","Change your display name and phone number; email and password stay protected."],
 ["quickcart:buyer:addresses:write","Saved addresses","Add, update, delete and choose a default delivery address."],
 ["quickcart:buyer:orders","Order history","Read your orders and statuses; private delivery/contact details are excluded."],
 ["quickcart:buyer:orders:write","Cancel eligible orders","Cancel your own new or confirmed unpaid orders; no refund is initiated."],
 ["quickcart:buyer:marketplace","Marketplace search","Find active public products and stores."],
 ["quickcart:buyer:checkout:prepare","Prepare checkout","Create a read-only quote; you still place the order yourself."]
];

function capabilityDisclaimer(buyer){
 return buyer
  ?"Buyer permissions are selected per connection. Write tools require confirm=true. Order cancellation is limited to your own new or confirmed unpaid orders and does not initiate refunds. Checkout preparation is quote-only: it cannot place orders, reserve stock, send messages or initiate or approve payments."
  :"Seller tools are limited to the permissions selected for this token. Read and write permissions are separate, and every write requires an explicit confirm=true argument. MCP cannot access payment-provider secrets, process refunds, initiate payments, change seller credentials, or send customer messages.";
}

export default function QuickCartConnect({audience="seller",store,customer}){
 const buyer=audience==="buyer";
 const capabilityText=buyer?[
  "Read your buyer profile and order history; private delivery and contact details stay excluded.",
  "Update your display name, phone number and saved delivery addresses.",
  "Cancel your own new or confirmed unpaid orders; no refund is initiated.",
  "Search active marketplace products and prepare a read-only checkout quote."
 ]:[
  "Read store profile, product catalogue, order summaries and sales.",
  "Create, update and delete products; adjust inventory and manage discounts.",
  "Review order details and update allowed fulfilment statuses.",
  "Manage invoices, expenses, suppliers, purchase orders and deliveries.",
  "Review customers, referrals, abandoned checkouts and business recommendations."
 ];
 const [open,setOpen]=useState(!buyer);
 const [tokens,setTokens]=useState([]);
 const [loading,setLoading]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const [name,setName]=useState("My AI assistant");
 const [created,setCreated]=useState(null);
 const [scopes,setScopes]=useState(buyer?["quickcart:buyer:profile","quickcart:buyer:orders","quickcart:buyer:marketplace"]:["quickcart:store:read","quickcart:products:read","quickcart:orders:read"]);
 const triggerRef=useRef(null);
 const dialogRef=useRef(null);
 const closeRef=useRef(null);
 const buyerScopeOptions=buyer?BUYER_SCOPE_OPTIONS:SELLER_SCOPE_OPTIONS;
 const serverUrl=SERVER_URL+(buyer?"/buyer-mcp":"/mcp");
 const base=buyer?"/api/customer/integrations/mcp-tokens":"/api/integrations/mcp-tokens";
 const headers=buyer?{Authorization:"Bearer "+(localStorage.getItem("quickcart_customer_token")||"")}:undefined;
 const request=(path,options={})=>api(path,{...options,...(headers?{headers}:{})});

 const load=async()=>{
  setLoading(true);
  setError("");
  try{
   const data=await request(base);
   setTokens(data.tokens||[]);
  }catch(e){
   setError(e.message||"Could not load your connections.");
  }finally{
   setLoading(false);
  }
 };
 useEffect(()=>{if(open)load()},[open,audience,store?.id,customer?.id,customer?.customerId]);

 useEffect(()=>{
  if(!buyer||!open)return;
  const previousFocus=document.activeElement;
  const previousOverflow=document.body.style.overflow;
  document.body.style.overflow="hidden";
  closeRef.current?.focus();
  const onKeyDown=event=>{
   if(event.key==="Escape"){
    event.preventDefault();
    setOpen(false);
    return;
   }
   if(event.key!=="Tab"||!dialogRef.current)return;
   const focusable=Array.from(dialogRef.current.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])'))
    .filter(element=>element.getClientRects().length>0&&element.getAttribute("aria-hidden")!=="true");
   if(!focusable.length){event.preventDefault();dialogRef.current.focus();return}
   const first=focusable[0],last=focusable[focusable.length-1];
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
  };
  document.addEventListener("keydown",onKeyDown);
  return()=>{
   document.removeEventListener("keydown",onKeyDown);
   document.body.style.overflow=previousOverflow;
   if(triggerRef.current)triggerRef.current.focus();
   else if(previousFocus instanceof HTMLElement&&previousFocus.isConnected)previousFocus.focus();
  };
 },[buyer,open]);

 const create=async event=>{
  event.preventDefault();
  if(busy||scopes.length===0)return;
  setBusy(true);
  setError("");
  setNotice("");
  setCreated(null);
  try{
   const data=await request(base,{method:"POST",body:JSON.stringify({name:name.trim()||"My AI assistant",scopes,...(store?.id?{storeId:store.id}:{})})});
   setCreated(data);
   setNotice("Your token is ready. Copy it now; it will only be shown once.");
   await load();
  }catch(e){
   setError(e.message||"Could not create an access token.");
  }finally{
   setBusy(false);
  }
 };
 const revoke=async id=>{
  if(!window.confirm("Revoke this QuickCart Connect token? Any assistant using it will lose access."))return;
  setError("");
  try{
   await request(base+"/"+encodeURIComponent(id),{method:"DELETE"});
   setNotice("Access token revoked.");
   await load();
  }catch(e){
   setError(e.message||"Could not revoke this token.");
  }
 };
 const copy=async value=>{
  try{
   await navigator.clipboard.writeText(value);
   setNotice("Copied to clipboard.");
  }catch{
   setNotice("Copy was blocked. Select and copy the value manually.");
  }
 };

 const panel=<div className={"qc-connect-panel"+(buyer?" is-buyer":" is-seller")}>
  <div className="qc-connect-overview">
   <div className="qc-connect-overview-mark" aria-hidden="true"><PlugZap size={20}/></div>
   <div className="qc-connect-overview-copy">
    <span className="qc-connect-eyebrow">QUICKCART CONNECT</span>
    <h3>Give your assistant the right access.</h3>
    <p>Choose permissions carefully. You can review or revoke every connection from here.</p>
   </div>
   <span className="qc-connect-private"><ShieldCheck size={14}/> Private by design</span>
  </div>

  <section className="qc-connect-endpoint" aria-label="MCP server endpoint">
   <div className="qc-connect-endpoint-copy">
    <span className="qc-connect-eyebrow">MCP SERVER URL</span>
    <code>{serverUrl}</code>
    <small>{buyer?"Buyer tools · Your profile, eligible orders and marketplace discovery.":"Seller tools · Access is limited to the store and permissions chosen below."}</small>
   </div>
   <button type="button" className="qc-connect-copy-button" onClick={()=>copy(serverUrl)}><Copy size={15}/> Copy URL</button>
  </section>

  <form className="qc-connect-create" onSubmit={create}>
   <div className="qc-connect-section-head">
    <span className="qc-connect-step">01</span>
    <div><h3>Create a connection</h3><p>Name it, choose the least access needed, and generate a private token. You’ll add the server in your AI app separately.</p></div>
   </div>
   <label className="qc-connect-name-field"><span>Connection name</span><input value={name} maxLength={60} onChange={event=>setName(event.target.value)} placeholder="My AI assistant"/></label>
   <fieldset className="qc-connect-permissions">
    <legend>Permissions <small>{scopes.length} selected</small></legend>
    <p className="qc-connect-permission-hint">Select at least one. Read and write access are separate.</p>
    <div className="qc-connect-scope-list">
     {buyerScopeOptions.map(([value,label,description])=>{
      const selected=scopes.includes(value);
      return <label key={value} className={"qc-connect-scope"+(selected?" is-selected":"")}>
       <input type="checkbox" checked={selected} onChange={event=>setScopes(current=>event.target.checked?[...current,value]:current.filter(scope=>scope!==value))}/>
       <span className="qc-connect-scope-copy"><b>{label}</b><small>{description}</small></span>
       {selected&&<Check className="qc-connect-scope-check" size={15} aria-hidden="true"/>}
      </label>;
     })}
    </div>
   </fieldset>
   <button className="qc-connect-generate" type="submit" disabled={busy||scopes.length===0}><Plus size={16}/>{busy?"Creating secure token…":"Generate secure token"}</button>
   <p className="qc-connect-token-note"><ShieldCheck size={14}/> Shown once · Stored as a hash · Up to 3 active tokens · Expires after 90 days</p>
  </form>

  {created&&<section className="qc-connect-new-token" aria-live="polite">
   <div><span className="qc-connect-token-mark"><Check size={16}/></span><div><b>Token created</b><small>Copy and save it in your AI client's secure credentials. You won't be able to view it again.</small></div></div>
   <code>{created.token}</code>
   <small className="qc-connect-secret-note">Do not share this token or paste it into public code.</small>
   <button type="button" className="qc-connect-copy-button" onClick={()=>copy(created.token)}><Copy size={15}/> Copy token</button>
  </section>}
  {error&&<div className="qc-connect-feedback is-error" role="alert">{error}</div>}
  {notice&&<div className="qc-connect-feedback" role="status">{notice}</div>}

  <section className="qc-connect-token-section" aria-labelledby="qc-connect-token-heading">
   <div className="qc-connect-section-head qc-connect-token-heading">
    <span className="qc-connect-step">02</span>
    <div><h3 id="qc-connect-token-heading">Your access tokens</h3><p>Active credentials are limited to this account and can be revoked any time.</p></div>
    <button type="button" className="qc-connect-refresh" onClick={load} disabled={loading} aria-label="Refresh access tokens"><RefreshCw size={14} className={loading?"is-spinning":""}/><span>Refresh</span></button>
   </div>
   {loading?<p className="qc-connect-empty" role="status">Loading your connections…</p>:tokens.length===0?<p className="qc-connect-empty">No tokens yet. Create your first connection above.</p>:<div className="qc-connect-token-list">{tokens.map(token=>{
    const active=!token.revokedAt&&new Date(token.expiresAt)>new Date();
    return <article key={token.id} className="qc-connect-token-card">
     <div className="qc-connect-token-card-main">
      <span className={"qc-connect-token-status"+(active?" is-active":"")}>{active?"Active":token.revokedAt?"Revoked":"Expired"}</span>
      <b data-no-localize>{token.name}</b>
      <small>Created {dateLabel(token.createdAt)} · Expires {dateLabel(token.expiresAt)}</small>
      <span className="qc-connect-token-scopes"><span data-no-localize>{(token.scopes||[]).map(scope=>scope.replace("quickcart:buyer:","").replace("quickcart:","")).join(" · ")}</span>{!(token.scopes||[]).length&&"No permissions listed"}</span>
     </div>
     {active&&<button type="button" className="qc-connect-revoke" onClick={()=>revoke(token.id)}><Trash2 size={14}/> Revoke</button>}
    </article>;
   })}</div>}
  </section>

  <details className="qc-connect-details">
   <summary><span><b>How to connect your AI app</b><small>Setup takes a minute. Wording varies between clients.</small></span><ChevronDown size={17} aria-hidden="true"/></summary>
   <ol>
    <li>Copy the server URL above and generate a token.</li>
    <li>Open your AI client's <b>MCP / Connectors</b> settings and choose <b>Add custom server</b>.</li>
    <li>Choose <b data-no-localize>Streamable HTTP</b> transport. Set authentication to <b data-no-localize>Bearer token</b> and paste your token.</li>
    <li>If a header is requested, use <code>Authorization: Bearer YOUR_TOKEN</code> or <code>x-api-key: YOUR_TOKEN</code>.</li>
    <li>Save the connection, approve the requested tools, then ask your assistant to test it.</li>
   </ol>
   <div className="qc-connect-try-prompts"><b>Try asking</b><p>{buyer?'“Show my recent QuickCart orders” · “Update my phone number” · “Save a delivery address” · “Cancel an eligible unpaid order” · “Find marketplace products” · “Prepare a checkout quote”':'“Show my store profile” · “List my products” · “Summarise my sales for the last 30 days”'}</p></div>
  </details>

  <details className="qc-connect-details">
   <summary><span><b>What can this connection access?</b><small>Review the safety boundaries before you connect.</small></span><ChevronDown size={17} aria-hidden="true"/></summary>
   <ul>{capabilityText.map(item=><li key={item}>{item}</li>)}</ul>
   <div className="qc-connect-safety-note"><ShieldCheck size={16}/><p>{capabilityDisclaimer(buyer)} Tokens are stored as hashes and scoped to this account/store and the selected permissions. They expire after 90 days, are limited to three active tokens, and can be revoked here at any time.</p></div>
  </details>
 </div>;

 if(!buyer)return panel;
 return <>
  <button ref={triggerRef} type="button" className="qc-connect-trigger" aria-haspopup="dialog" aria-expanded={open} aria-controls="qc-connect-dialog" onClick={()=>setOpen(true)}><PlugZap size={16}/><span>AI connections</span></button>
  {open&&createPortal(<div className="qc-connect-overlay" onMouseDown={event=>{if(event.target===event.currentTarget)setOpen(false)}}>
   <section ref={dialogRef} id="qc-connect-dialog" className="qc-connect-dialog" role="dialog" aria-modal="true" aria-labelledby="quickcart-connect-title" aria-describedby="quickcart-connect-description" tabIndex={-1}>
    <header className="qc-connect-dialog-header">
     <div className="qc-connect-dialog-heading">
      <span className="qc-connect-dialog-logo" aria-hidden="true"><PlugZap size={21}/></span>
      <div><span className="qc-connect-eyebrow">ACCOUNT INTEGRATIONS</span><h2 id="quickcart-connect-title">AI connections</h2><p id="quickcart-connect-description">Bring your AI assistant to QuickCart, with your permissions in control.</p></div>
     </div>
     <button ref={closeRef} type="button" className="qc-connect-close" onClick={()=>setOpen(false)} aria-label="Close AI connections"><X size={18}/></button>
    </header>
    <div className="qc-connect-dialog-body">{panel}</div>
   </section>
  </div>,document.body)}
 </>;
}
