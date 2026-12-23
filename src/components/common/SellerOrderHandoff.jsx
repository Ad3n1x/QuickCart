import React from "react";
import {ArrowUpRight,MessageCircle} from "lucide-react";
import {buildSellerOrderHandoffHref} from "../../lib/order-handoff.js";
import "../../styles/order-handoff.css";

export default function SellerOrderHandoff({order}){
  const href=buildSellerOrderHandoffHref(order);
  if(!href)return null;
  const message=new URL(href).searchParams.get("text")||"";
  return <div className="seller-order-handoff">
    <details className="seller-order-handoff-preview">
      <summary>Review prefilled message</summary>
      <pre>{message}</pre>
    </details>
    <a className="seller-order-handoff-link" href={href} target="_blank" rel="noopener noreferrer">
      <MessageCircle size={16} aria-hidden="true"/>
      <span>Open in WhatsApp</span>
      <ArrowUpRight size={14} aria-hidden="true"/>
    </a>
    <small className="seller-order-handoff-note">This opens WhatsApp to this seller’s contact number, not a shared QuickCart inbox. Review or edit the message there and choose Send; QuickCart never sends it automatically.</small>
  </div>;
}
