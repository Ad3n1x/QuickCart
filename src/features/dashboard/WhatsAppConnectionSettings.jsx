import React,{useCallback,useEffect,useState} from "react";
import { AlertTriangle,CheckCircle2,RefreshCw,Unplug } from "lucide-react";
import { api } from "../../lib/api.js";
import "../../styles/whatsapp-connections.css";

export default function WhatsAppSharedSenderSettings(){
 const [sharedSender,setSharedSender]=useState(null);
 const [legacyConnection,setLegacyConnection]=useState(null);
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");

 const refresh=useCallback(async()=>{
  setLoading(true);
  const [senderResult,connectionResult]=await Promise.allSettled([
   api("/api/whatsapp/public-config"),
   api("/api/whatsapp/connection")
  ]);
  if(senderResult.status==="fulfilled")setSharedSender(senderResult.value);
  else setSharedSender(null);
  if(connectionResult.status==="fulfilled")setLegacyConnection(connectionResult.value);
  else setLegacyConnection(null);
  const failures=[senderResult,connectionResult].filter(result=>result.status==="rejected");
  setError(failures.length===2?"WhatsApp settings could not be loaded.":senderResult.status==="rejected"?(senderResult.reason?.message||"QuickCart's shared WhatsApp sender could not be checked."):"");
  setLoading(false);
 },[]);
 useEffect(()=>{refresh()},[refresh]);

 const removeLegacyAccess=async()=>{
  if(busy||!legacyConnection?.displayPhoneNumber||legacyConnection.status==="locally_disconnected")return;
  const confirmed=window.confirm("Remove QuickCart's stored access to this legacy seller-owned WhatsApp number? This does not disconnect the number from Meta or the WhatsApp Business app. This does not change the QuickCart shared sender used for API messages.");
  if(!confirmed)return;
  setBusy(true);setError("");setNotice("");
  try{
   await api("/api/whatsapp/connection",{method:"DELETE"});
   setNotice("QuickCart's local access to the legacy seller number was removed. The shared QuickCart sender is unchanged.");
   await refresh();
  }catch(removeError){setError(removeError.message||"QuickCart access could not be removed.")}
  finally{setBusy(false)}
 };

 const configured=Boolean(sharedSender?.sharedNumber&&sharedSender?.phoneNumber);
 return <section className="panel whatsapp-connection-panel" aria-labelledby="whatsapp-connection-title">
  <div className="whatsapp-connection-header">
   <div><span className="eyebrow">QUICKCART MESSAGING</span><h2 id="whatsapp-connection-title">QuickCart shared WhatsApp sender</h2><p className="muted">Messages QuickCart sends through its API come from one centrally managed QuickCart Business number. Your store does not need to connect or authorize a WhatsApp Business account.</p></div>
   <span className={configured?"whatsapp-connection-badge connected":"whatsapp-connection-badge"}>{configured?<><CheckCircle2 size={15}/> Ready</>:<><AlertTriangle size={15}/> Unavailable</>}</span>
  </div>
  {loading?<div className="whatsapp-connection-loading"><RefreshCw size={17} className="spin"/> Checking QuickCart's shared sender…</div>:<>
   {configured?<div className="whatsapp-connected-number"><span>API sender · QuickCart</span><strong>{sharedSender.displayPhoneNumber||("+"+sharedSender.phoneNumber)}</strong></div>:<div className="form-note" role="status">QuickCart's shared WhatsApp sender is not available right now. This is configured by QuickCart, not by individual sellers. Contact support if you need an API message sent.</div>}
   <div className="form-note">Seller inbox replies and eligible order updates sent by QuickCart use the shared QuickCart number. Storefront and Marketplace checkout links also open a buyer-initiated chat to this shared number, not the seller's own number. The prefilled order reference and buyer phone help QuickCart route each message to the right store; the buyer still needs to send it. These handoffs are not messages sent automatically by the API.</div>
   {legacyConnection?.displayPhoneNumber&&legacyConnection.status!=="locally_disconnected"&&<div className="form-note"><strong>Previous seller-number connection</strong><p style={{margin:"6px 0 0"}}>A seller-owned number remains linked from an earlier setup ({legacyConnection.displayPhoneNumber}; {legacyConnection.status||"connected"}). It is not used for QuickCart API messages. Inbound chats addressed directly to that number may still appear as legacy, read-only conversations here.</p><button type="button" className="ghost-button whatsapp-remove-connection" disabled={busy} onClick={removeLegacyAccess}><Unplug size={15}/> {busy?"Removing access…":"Remove old QuickCart access"}</button></div>}
  </>}
  {error&&<div className="form-error whatsapp-connection-alert" role="alert">{error}</div>}
  {notice&&<div className="form-success whatsapp-connection-alert" role="status">{notice}</div>}
  <button type="button" className="whatsapp-connection-refresh" disabled={loading||busy} onClick={refresh}><RefreshCw size={14}/> Refresh status</button>
 </section>;
}
