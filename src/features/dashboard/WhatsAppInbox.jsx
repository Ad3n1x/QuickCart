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
 const [sharedSenderConfigured,setSharedSenderConfigured]=useState(false);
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
   setSharedSenderConfigured(result.sharedSender?.configured===true);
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
  if(!sharedSenderConfigured){setError("QuickCart's shared WhatsApp sender is not configured yet. Contact QuickCart support; sellers do not need to connect their own number.");return;}
  if(!active.phone){setError("Meta did not provide a phone number for this conversation. It is visible here but cannot be replied to from QuickCart.");return;}
  if(!active.replyable){setError(active.sender==="legacy_seller_number"?"This conversation belongs to a previously connected seller number. QuickCart replies use the shared QuickCart number and cannot continue that separate chat.":"Free-form replies are available only within 24 hours of the customer's latest live message to QuickCart's shared number.");return;}
  setSending(true);setError("");setNotice("");
  try{
   await api("/api/whatsapp/messages",{method:"POST",body:JSON.stringify({to:active.phone,body:draft.trim()})});
   setDraft("");setNotice("Message accepted by WhatsApp and sent from QuickCart's shared number. Delivery status will update when Meta reports it.");
   await load(true);
  }catch(e){setError(e.message||"Message could not be sent.");}
  finally{setSending(false);}
 };
 const composePlaceholder=!sharedSenderConfigured?"QuickCart's shared WhatsApp sender is not configured…":!active?.phone?"This contact's phone number is unavailable; this thread is read-only.":active.sender==="legacy_seller_number"?"This is a separate seller-number conversation; QuickCart's shared sender cannot reply here.":active.replyable?"Write a reply from QuickCart…":"The 24-hour reply window is closed. Only approved templates and explicit opt-in may be used outside it.";
 return <div className="whatsapp-inbox-page">
  <div className="page-head"><div><span className="eyebrow">CUSTOMER COMMUNICATION</span><h1>WhatsApp Inbox</h1><p>Conversations are scoped to this store. Replies sent through QuickCart use QuickCart's centrally managed WhatsApp number, not a seller-connected account.</p><p className="whatsapp-inbox-connection-label">{sharedSenderConfigured?"Sender: QuickCart shared WhatsApp number":"QuickCart shared sender is not configured"}</p></div><button className="ghost-button" type="button" onClick={()=>load(true)} disabled={refreshing}><RefreshCw size={15} className={refreshing?"spin":""}/> Refresh</button></div>
  {!sharedSenderConfigured&&<div className="form-note whatsapp-inbox-alert">QuickCart's shared WhatsApp sender is unavailable. Sellers do not need to connect or authorize a WhatsApp Business account; ask QuickCart support to configure the platform sender.</div>}
  <div className="whatsapp-inbox-shell">
   <aside className="whatsapp-conversation-list">
    <div className="whatsapp-inbox-list-head"><b>Conversations</b><span>{conversations.length}</span></div>
    <label className="whatsapp-search"><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search phone or customer"/></label>
    {loading?<p className="whatsapp-inbox-empty">Loading conversations…</p>:filtered.length?filtered.map(item=><button type="button" key={item.id} className={"whatsapp-conversation-item"+(active?.id===item.id?" active":"")} onClick={()=>setSelectedConversationId(item.id)}><span className="whatsapp-avatar">{String(item.name||"W").trim().charAt(0).toUpperCase()}</span><span className="whatsapp-conversation-copy"><b>{item.name}</b><small>{item.phone|| (item.username?"@"+item.username:"Phone number unavailable")}</small><em>{item.messages.at(-1)?.body||"No message content"}</em></span><time>{timeLabel(item.lastMessageAt)}</time></button>):<p className="whatsapp-inbox-empty">No conversations yet. A message is added to a store inbox only when QuickCart can safely match the shared-number conversation to this store.</p>}
   </aside>
   <section className="whatsapp-chat-panel">
    {active?<><header className="whatsapp-chat-head"><span className="whatsapp-avatar">{String(active.name||"W").trim().charAt(0).toUpperCase()}</span><div><b>{active.name}</b><small>{active.phone|| (active.username?"@"+active.username:"Phone number unavailable")}</small></div><span className="whatsapp-consent-state">{!active.phone?<>Phone unavailable · read-only</>:active.sender==="legacy_seller_number"?"Legacy seller number · read-only":active.replyable?<><Clock3 size={13}/> 24h reply window</>:<><Clock3 size={13}/> Reply window closed</>}</span><span className="whatsapp-consent-state">{active.whatsappOptIn?<><ShieldCheck size={13}/> Order updates opted in</>:"Order updates not opted in"}</span></header>
     <div className="whatsapp-chat-messages">{active.messages.map((message,index)=><article key={message.id||index} className={"whatsapp-message "+message.direction}><p>{message.body}</p><small>{timeLabel(message.timestamp)}{message.direction==="outbound"?" · "+message.deliveryStatus:""}{message.history?" · Synced history":""}</small></article>)}</div>
     <form className="whatsapp-compose" onSubmit={send}><textarea value={draft} onChange={e=>setDraft(e.target.value)} maxLength={4096} rows={2} placeholder={composePlaceholder} aria-label="WhatsApp message" disabled={!sharedSenderConfigured||!active.phone||!active.replyable}/><button className="primary-button" disabled={!draft.trim()||sending||!active.phone||!active.replyable||!sharedSenderConfigured}>{sending?"Sending…":<><Send size={15}/> Send as QuickCart</>}</button></form>
     <p className="whatsapp-inbox-footnote">QuickCart sends free-form replies from its shared WhatsApp number only within 24 hours of the customer's latest live inbound message to that number. Synced history does not open a reply window. Outside it, QuickCart uses only an approved Utility template and only with explicit customer opt-in.</p>
    </>:<div className="whatsapp-inbox-empty whatsapp-no-chat"><MessageCircle size={32}/><b>Select a conversation</b><span>Choose a customer to view messages and reply.</span></div>}
   </section>
  </div>
  {error&&<div className="form-error whatsapp-inbox-alert" role="alert">{error}</div>}
  {notice&&<div className="form-success whatsapp-inbox-alert" role="status">{notice}</div>}
 </div>;
}
