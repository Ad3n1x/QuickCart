import React,{useEffect,useState} from "react";
import {createPortal} from "react-dom";
import {api} from "../../lib/api.js";
import {Copy,Link2,Plus,RefreshCw,ShieldCheck,Trash2,X,PlugZap} from "lucide-react";

const SERVER_URL="https://quickcart-api-f7x7.onrender.com";
const dateLabel=value=>value?new Date(value).toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"}):"—";

export default function QuickCartConnect({audience="seller",store}){
 const buyer=audience==="buyer";
 const [open,setOpen]=useState(!buyer),[tokens,setTokens]=useState([]),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[name,setName]=useState("My AI assistant"),[created,setCreated]=useState(null);
 const base=buyer?"/api/customer/integrations/mcp-tokens":"/api/integrations/mcp-tokens";
 const headers=buyer?{Authorization:"Bearer "+(localStorage.getItem("quickcart_customer_token")||"")}:undefined;
 const request=(path,options={})=>api(path,{...options,...(headers?{headers}:{} )});
 const load=async()=>{setLoading(true);setError("");try{const data=await request(base);setTokens(data.tokens||[])}catch(e){setError(e.message||"Could not load your connections.")}finally{setLoading(false)}};
 useEffect(()=>{if(open)load()},[open,audience,store?.id]);
 const create=async e=>{e.preventDefault();if(busy)return;setBusy(true);setError("");setNotice("");setCreated(null);try{const data=await request(base,{method:"POST",body:JSON.stringify({name:name.trim()||"My AI assistant",...(store?.id?{storeId:store.id}:{})})});setCreated(data);setNotice("Access token created. Copy it now; it will not be shown again.");await load()}catch(e){setError(e.message||"Could not create an access token.")}finally{setBusy(false)}};
 const revoke=async id=>{if(!window.confirm("Revoke this QuickCart Connect token? Any assistant using it will lose access."))return;setError("");try{await request(base+"/"+encodeURIComponent(id),{method:"DELETE"});setNotice("Access token revoked.");await load()}catch(e){setError(e.message||"Could not revoke this token.")}};
 const copy=async value=>{try{await navigator.clipboard.writeText(value);setNotice("Copied to clipboard.")}catch{setNotice("Copy was blocked by your browser. Select and copy the token manually.")}};
 const panel=<div className="panel" style={{padding:20,display:"grid",gap:16}}>
  <div className="panel-head"><div><span className="eyebrow">AI & AUTOMATIONS</span><h2>QuickCart Connect</h2><p className="muted">Connect an AI assistant to your {buyer?"buyer account":"store"} using a private, store-scoped access token.</p></div><span style={{display:"grid",placeItems:"center",width:42,height:42,borderRadius:12,background:"var(--accent-soft)",color:"var(--accent)"}}><PlugZap size={20}/></span></div>
  <div className="form-note"><b>Server URL</b><br/><code>{SERVER_URL+(buyer?"/buyer-mcp":"/mcp")}</code><br/><small>{buyer?"Buyer connection · Read your account orders and discover marketplace products.":"Seller connection · Read store profile, products, orders and sales summaries."}</small></div>
  <div className="panel" style={{padding:14,display:"grid",gap:10,border:"1px solid var(--border)"}}>
   <div><b>How to connect your assistant</b><p className="muted" style={{margin:"4px 0 0",fontSize:13}}>Generating a token does not connect an app automatically. Add QuickCart as an MCP server in an MCP-compatible AI client.</p></div>
   <ol style={{margin:"0 0 0 18px",padding:0,display:"grid",gap:7,fontSize:13}}>
    <li>Generate a token below and copy it immediately.</li>
    <li>Open your AI client's <b>MCP / Connectors</b> settings and choose <b>Add custom server</b> (wording varies by client).</li>
    <li>Choose <b>Streamable HTTP</b> transport and paste the Server URL shown above.</li>
    <li>Set authentication to <b>Bearer token</b> or paste the token into an API-key field. If your client asks for a header, use <code>Authorization: Bearer YOUR_TOKEN</code> or <code>x-api-key: YOUR_TOKEN</code>.</li>
    <li>Save the connection, approve the requested tools, then ask the assistant to test the connection.</li>
   </ol>
   <button type="button" className="ghost-button" onClick={()=>copy(SERVER_URL+(buyer?"/buyer-mcp":"/mcp"))}><Copy size={15}/> Copy MCP server URL</button>
   <div className="form-note"><b>Try asking:</b><br/>{buyer?'“Show my recent QuickCart orders” or “Find products in the marketplace”.':'“Show my store profile”, “List my products”, “Show my latest orders” or “Summarise my sales for the last 30 days”.'}</div>
  </div>
  <div style={{display:"grid",gap:7}}>
   <b>What this connection can do today</b>
   <div className="muted" style={{fontSize:13,lineHeight:1.6}}>{buyer?"• Read your buyer profile and order history (private delivery/contact details are excluded).\n• Search active marketplace products.":"• Read store profile, product catalogue, order summaries and sales.\n• Create, update and delete products; adjust inventory and manage discounts.\n• Review order details and update allowed fulfilment statuses.\n• Manage invoices, expenses, suppliers, purchase orders and deliveries.\n• Review customers, referrals, abandoned checkouts and business recommendations."}</div>
   <div className="form-note"><b>Access:</b> {buyer?"Buyer access is read-only. It cannot place orders, make payments, send messages or change your account.":"Seller access includes read and write tools. Every write requires an explicit confirm=true argument. MCP cannot access payment-provider secrets, process refunds, initiate payments, change seller credentials, or send customer messages."} Tokens expire after 90 days, are limited to three active tokens, and can be revoked here at any time.</div>
  </div>
  <form className="stack" onSubmit={create}><label className="qc-field"><span>Connection name</span><input value={name} maxLength={60} onChange={e=>setName(e.target.value)} placeholder="My AI assistant"/></label><button className="primary-button" disabled={busy}><Plus size={16}/>{busy?"Creating…":"Generate access token"}</button></form>
  {created&&<div className="form-success" style={{display:"grid",gap:9}}><b>Your new token — shown once</b><code style={{overflowWrap:"anywhere",userSelect:"all"}}>{created.token}</code><button type="button" className="ghost-button" onClick={()=>copy(created.token)}><Copy size={15}/> Copy token</button><small>Save this in your MCP client's secure credentials. Do not share it or paste it into public code.</small></div>}
  {error&&<div className="form-error" role="alert">{error}</div>}{notice&&<div className="form-note" role="status">{notice}</div>}
  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10}}><div><b>Access tokens</b><p className="muted" style={{margin:"3px 0 0",fontSize:12}}>Maximum 3 active tokens · expire after 90 days</p></div><button type="button" className="ghost-button" onClick={load} disabled={loading}><RefreshCw size={14}/> Refresh</button></div>
  {loading?<p className="muted">Loading connections…</p>:tokens.length===0?<p className="muted">No tokens created yet.</p>:<div style={{display:"grid",gap:9}}>{tokens.map(token=>{const active=!token.revokedAt&&new Date(token.expiresAt)>new Date();return <div key={token.id} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,padding:12,border:"1px solid var(--border)",borderRadius:12}}><div style={{minWidth:0}}><b>{token.name}</b><div className="muted" style={{fontSize:12}}>Created {dateLabel(token.createdAt)} · Expires {dateLabel(token.expiresAt)}</div><small style={{color:active?"var(--accent)":"var(--muted)"}}>{active?"Active":token.revokedAt?"Revoked":"Expired"}</small></div>{active&&<button type="button" className="danger-button" onClick={()=>revoke(token.id)}><Trash2 size={14}/> Revoke</button>}</div>})}</div>}
  <div className="form-note"><ShieldCheck size={15} style={{verticalAlign:"middle",marginRight:6}}/> Tokens are stored as hashes and restricted to the selected account/store. Seller tokens include read/write permissions; buyer tokens remain read-only. You can revoke them at any time.</div>
 </div>;
 if(!buyer)return panel;
 return <><button type="button" className="market-signin" onClick={()=>setOpen(true)}><Link2 size={15}/> AI connections</button>{open&&createPortal(<div className="market-overlay market-connect-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)setOpen(false)}}><section className="market-connect-modal" role="dialog" aria-modal="true" aria-labelledby="quickcart-connect-title" style={{maxWidth:760}}><header><div><span className="market-kicker">ACCOUNT INTEGRATIONS</span><h2 id="quickcart-connect-title">AI connections</h2></div><button type="button" className="market-icon-button" onClick={()=>setOpen(false)} aria-label="Close"><X size={18}/></button></header>{panel}</section></div>,document.body)}</>;
}
