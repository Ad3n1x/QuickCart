import React,{useCallback,useEffect,useMemo,useState} from "react";
import { MessageCircle,RefreshCw,Send,Search,Clock3,ShieldCheck } from "lucide-react";
import { api } from "../../lib/api.js";
import {formatDateTime} from "../../lib/format.js";
import "../../styles/whatsapp-inbox.css";
import "../../styles/whatsapp-inbox-connection.css";

function timeLabel(value){
  const date=new Date(value);
  return Number.isFinite(date.getTime())?formatDateTime(date,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}):"";
}

export default function WhatsAppInbox(){
 const [conversations,setConversations]=useState([]);
 const [connection,setConnection]=useState(null);
 const [selectedConversationId,setSelectedConversationId]=useState("");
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
   setConnection(result.connection||null);
   setConversations(next);
   setSelectedConversationId(current=>current&&next.some(item=>item.id===current)?current:(next[0]?.id||""));
   setError("");
  }catch(e){setError(e.message||"WhatsApp inbox could not be loaded.");}
  finally{setLoading(false);setRefreshing(false);}
 },[]);
 useEffect(()=>{load();const timer=setInterval(()=>load(true),15000);return()=>clearInterval(timer)},[load]);

 const filtered=useMemo(()=>conversations.filter(item=>[item.name,item.phone,item.username].join(" ").toLowerCase().includes(query.trim().toLowerCase())),[conversations,query]);
 const active=conversations.find(item=>item.id===selectedConversationId)||filtered[0]||null;
 const send=async event=>{
  event.preventDefault();
  if(!active||!draft.trim()||sending)return;
  if(!connection?.connected){setError("Connect a WhatsApp Business app number in Store settings before replying from this inbox.");return;}
  if(!active.phone){setError("Meta did not provide a phone number for this conversation. It is visible here but cannot be replied to from QuickCart.");return;}
  setSending(true);setError("");setNotice("");
  try{
   await api("/api/whatsapp/messages",{method:"POST",body:JSON.stringify({to:active.phone,body:draft.trim()})});
   setDraft("");setNotice("Message accepted by WhatsApp. Delivery status will update when Meta reports it.");
   await load(true);
  }catch(e){setError(e.message||"Message could not be sent.");}
  finally{setSending(false);}
 };
 return <div className="whatsapp-inbox-page">
  <div className="page-head"><div><span className="eyebrow">CUSTOMER COMMUNICATION</span><h1>WhatsApp Inbox</h1><p>Store-scoped conversations. Seller replies are sent from the connected WhatsApp Business app number.</p><p className="whatsapp-inbox-connection-label">{connection?.connected?"Connected number: "+connection.displayPhoneNumber:"No seller number connected · replies are disabled"}</p></div><button className="ghost-button" type="button" onClick={()=>load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing?"spin":""}/> Refresh</button></div>
  {!connection?.connected&&<div className="form-note whatsapp-inbox-alert">Legacy shared-number conversations may still appear here, but QuickCart will not send seller-inbox replies from the shared number. Connect coexistence in Store settings.</div>}
  <div className="whatsapp-inbox-shell">
   <aside className="whatsapp-conversation-list">
    <div className="whatsapp-inbox-list-head"><b>Conversations</b><span>{conversations.length}</span></div>
    <label className="whatsapp-search"><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search phone or customer"/></label>
    {loading?<p className="whatsapp-inbox-empty">Loading conversations…</p>:filtered.length?filtered.map(item=><button type="button" key={item.id} className={"whatsapp-conversation-item"+(active?.id===item.id?" active":"")} onClick={()=>setSelectedConversationId(item.id)}><span className="whatsapp-avatar">{String(item.name||"W").trim().charAt(0).toUpperCase()}</span><span className="whatsapp-conversation-copy"><b>{item.name}</b><small>{item.phone|| (item.username?"@"+item.username:"Phone number unavailable")}</small><em>{item.messages.at(-1)?.body||"No message content"}</em></span><time>{timeLabel(item.lastMessageAt)}</time></button>):<p className="whatsapp-inbox-empty">No conversations yet. After connecting a WhatsApp Business app number, messages sent to that seller number will appear here.</p>}
   </aside>
   <section className="whatsapp-chat-panel">
    {active?<><header className="whatsapp-chat-head"><span className="whatsapp-avatar">{String(active.name||"W").trim().charAt(0).toUpperCase()}</span><div><b>{active.name}</b><small>{active.phone|| (active.username?"@"+active.username:"Phone number unavailable")}</small></div><span className="whatsapp-consent-state">{!active.phone?<>Phone unavailable · read-only</>:active.replyWindowOpen?<><Clock3 size={13}/> 24h reply window</>:<><Clock3 size={13}/> Reply window closed</>}</span><span className="whatsapp-consent-state">{active.whatsappOptIn?<><ShieldCheck size={13}/> Order updates opted in</>: "Order updates off"}</span></header>
     <div className="whatsapp-chat-messages">{active.messages.map((message,index)=><article key={message.id||index} className={"whatsapp-message "+message.direction}><p>{message.body}</p><small>{timeLabel(message.timestamp)}{message.direction==="outbound"?" · "+message.deliveryStatus:""}{message.history?" · Synced history":""}</small></article>)}</div>
     <form className="whatsapp-compose" onSubmit={send}><textarea value={draft} onChange={e=>setDraft(e.target.value)} maxLength={4096} rows={2} placeholder={!connection?.connected?"Connect a seller WhatsApp number in Store settings to reply…":!active.phone?"This contact's phone number is unavailable; this thread is read-only.":active.replyWindowOpen?"Write a WhatsApp reply…":"The 24-hour reply window is closed. Only approved order notifications can be sent outside it."} aria-label="WhatsApp message" disabled={!connection?.connected||!active.phone}/><button className="primary-button" disabled={!draft.trim()||sending||!active.phone||!active.replyWindowOpen||!connection?.connected}>{sending?"Sending…":<><Send size={15}/> Send</>}</button></form>
     <p className="whatsapp-inbox-footnote">Free-form seller replies are sent from this store's connected Business app number and are available only within 24 hours of the customer's latest live message. Synced history does not open a reply window. Outside it, QuickCart uses only approved templates and explicit opt-in.</p>
    </>:<div className="whatsapp-inbox-empty whatsapp-no-chat"><MessageCircle size={32}/><b>Select a conversation</b><span>Choose a customer to view messages and reply.</span></div>}
   </section>
  </div>
  {error&&<div className="form-error whatsapp-inbox-alert" role="alert">{error}</div>}
  {notice&&<div className="form-success whatsapp-inbox-alert" role="status">{notice}</div>}
 </div>;
}
