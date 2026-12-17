import React,{useCallback,useEffect,useMemo,useState} from "react";
import { MessageCircle,RefreshCw,Send,Search,ShieldCheck,Clock3 } from "lucide-react";
import { api } from "../../lib/api.js";
import "../../styles/whatsapp-inbox.css";

function timeLabel(value){
  const date=new Date(value);
  return Number.isFinite(date.getTime())?date.toLocaleString([], {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}):"";
}

export default function WhatsAppInbox(){
 const [conversations,setConversations]=useState([]);
 const [selectedPhone,setSelectedPhone]=useState("");
 const [draft,setDraft]=useState("");
 const [query,setQuery]=useState("");
 const [loading,setLoading]=useState(true);
 const [refreshing,setRefreshing]=useState(false);
 const [sending,setSending]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");

 const load=useCallback(async(silent=false)=>{
  if(silent)setRefreshing(true);else setLoading(true);
  try{
   const result=await api("/api/whatsapp/conversations");
   const next=Array.isArray(result.conversations)?result.conversations:[];
   setConversations(next);
   setSelectedPhone(current=>current&&next.some(item=>item.phone===current)?current:(next[0]?.phone||""));
   setError("");
  }catch(e){setError(e.message||"WhatsApp inbox could not be loaded.");}
  finally{setLoading(false);setRefreshing(false);}
 },[]);
 useEffect(()=>{load();const timer=setInterval(()=>load(true),15000);return()=>clearInterval(timer)},[load]);

 const filtered=useMemo(()=>conversations.filter(item=>[item.name,item.phone].join(" ").toLowerCase().includes(query.trim().toLowerCase())),[conversations,query]);
 const active=conversations.find(item=>item.phone===selectedPhone)||filtered[0]||null;
 const send=async event=>{
  event.preventDefault();
  if(!active||!draft.trim()||sending)return;
  setSending(true);setError("");setNotice("");
  try{
   await api("/api/whatsapp/messages",{method:"POST",body:JSON.stringify({to:active.phone,body:draft.trim()})});
   setDraft("");setNotice("Message accepted by WhatsApp. Delivery status will update when Meta reports it.");
   await load(true);
  }catch(e){setError(e.message||"Message could not be sent.");}
  finally{setSending(false);}
 };
 return <div className="whatsapp-inbox-page">
  <div className="page-head"><div><span className="eyebrow">CUSTOMER COMMUNICATION</span><h1>WhatsApp Inbox</h1><p>Reply to customer conversations and follow delivery updates from your connected WhatsApp number.</p></div><button className="ghost-button" type="button" onClick={()=>load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing?"spin":""}/> Refresh</button></div>
  <div className="whatsapp-inbox-shell">
   <aside className="whatsapp-conversation-list">
    <div className="whatsapp-inbox-list-head"><b>Conversations</b><span>{conversations.length}</span></div>
    <label className="whatsapp-search"><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search phone or customer"/></label>
    {loading?<p className="whatsapp-inbox-empty">Loading conversations…</p>:filtered.length?filtered.map(item=><button type="button" key={item.phone} className={"whatsapp-conversation-item"+(active?.phone===item.phone?" active":"")} onClick={()=>setSelectedPhone(item.phone)}><span className="whatsapp-avatar">{String(item.name||"W").trim().charAt(0).toUpperCase()}</span><span className="whatsapp-conversation-copy"><b>{item.name}</b><small>{item.phone}</small><em>{item.messages.at(-1)?.body||"No message content"}</em></span><time>{timeLabel(item.lastMessageAt)}</time></button>):<p className="whatsapp-inbox-empty">No conversations yet. When a customer messages your connected WhatsApp number and QuickCart can safely match them to this store, the conversation appears here.</p>}
   </aside>
   <section className="whatsapp-chat-panel">
    {active?<><header className="whatsapp-chat-head"><span className="whatsapp-avatar">{String(active.name||"W").trim().charAt(0).toUpperCase()}</span><div><b>{active.name}</b><small>{active.phone}</small></div><span className="whatsapp-consent-state">{active.replyWindowOpen?<><Clock3 size={13}/> 24h reply window</>:active.whatsappOptIn&&active.templateAvailable?<><ShieldCheck size={13}/> Template replies enabled</>:<><Clock3 size={13}/> Template required</>}</span></header>
     <div className="whatsapp-chat-messages">{active.messages.map((message,index)=><article key={message.id||index} className={"whatsapp-message "+message.direction}><p>{message.body}</p><small>{timeLabel(message.timestamp)}{message.direction==="outbound"?" · "+message.deliveryStatus:""}</small></article>)}</div>
     <form className="whatsapp-compose" onSubmit={send}><textarea value={draft} onChange={e=>setDraft(e.target.value)} maxLength={4096} rows={2} placeholder={active.replyWindowOpen?"Write a WhatsApp reply…":active.whatsappOptIn&&active.templateAvailable?"Write a message to send with the approved template…":"The 24-hour reply window is closed. Customer consent and an approved template are required."} aria-label="WhatsApp message"/><button className="primary-button" disabled={!draft.trim()||sending||(!active.replyWindowOpen&&!(active.whatsappOptIn&&active.templateAvailable))}>{sending?"Sending…":<><Send size={15}/> Send</>}</button></form>
     <p className="whatsapp-inbox-footnote">Free-form replies use the 24-hour customer-service window. Outside it, QuickCart can send your text through the approved seller-message template only when the customer has opted in.</p>
    </>:<div className="whatsapp-inbox-empty whatsapp-no-chat"><MessageCircle size={32}/><b>Select a conversation</b><span>Choose a customer to view messages and reply.</span></div>}
   </section>
  </div>
  {error&&<div className="form-error whatsapp-inbox-alert" role="alert">{error}</div>}
  {notice&&<div className="form-success whatsapp-inbox-alert" role="status">{notice}</div>}
 </div>;
}
