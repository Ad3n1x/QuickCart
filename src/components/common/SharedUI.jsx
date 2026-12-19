import React,{useEffect,useId,useRef,useState} from "react";
import { Eye,EyeOff,Package,ShoppingBag,X } from "lucide-react";

export function Logo({size=36}){return <span className="qc-logo" style={{width:size,height:size}} aria-label="QuickCart" role="img"><ShoppingBag size={Math.round(size*.56)}/></span>}
export function Field({label,...p}){return <label className="qc-field"><span>{label}</span><input {...p}/></label>}
export function Password({value,onChange,label="Password"}){const[s,setS]=useState(false);return <label className="qc-field"><span>{label}</span><div className="qc-password"><input type={s?"text":"password"} value={value} onChange={e=>onChange(e.target.value)} autoComplete="current-password"/><button type="button" onClick={()=>setS(v=>!v)} aria-label={s?"Hide password":"Show password"}>{s?<EyeOff size={17}/>:<Eye size={17}/>}</button></div></label>}
export function Loading({label="Loading QuickCart…"}){return <div className="qc-loading"><span className="qc-spinner"/>{label}</div>}
export function Empty({title,text,action}){return <div className="qc-empty"><Package size={25}/><h3>{title}</h3><p>{text}</p>{action}</div>}
export function Notice({value,onClose}){useEffect(()=>{if(!value)return;const timer=window.setTimeout(()=>onClose?.(),120000);return()=>window.clearTimeout(timer)},[value]);if(!value)return null;return <div className="qc-notice" role="status"><div><strong>{value.title}</strong><span>{value.message}</span></div><button type="button" onClick={onClose}><X size={16}/></button></div>}
export function Modal({open=true,title,subtitle,onClose,children,wide=false,className="",eyebrow="",icon:Icon=null,closeLabel="Close"}){
 const dialogRef=useRef(null),closeRef=useRef(onClose),titleId=useId(),subtitleId=useId();
 closeRef.current=onClose;
 useEffect(()=>{
  if(!open)return;
  const previouslyFocused=document.activeElement,previousOverflow=document.body.style.overflow,dialog=dialogRef.current;
  const selector="a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";
  const focusable=()=>Array.from(dialog?.querySelectorAll(selector)||[]).filter(element=>element.getAttribute("aria-hidden")!=="true"&&element.getClientRects().length>0);
  const frame=requestAnimationFrame(()=>{const first=dialog?.querySelector("[data-modal-autofocus]")||focusable()[0]||dialog;first?.focus({preventScroll:true})});
  document.body.style.overflow="hidden";
  const onKeyDown=event=>{
   if(event.key==="Escape"){event.preventDefault();closeRef.current?.();return}
   if(event.key!=="Tab")return;
   const controls=focusable();
   if(!controls.length){event.preventDefault();dialog?.focus();return}
   if(!dialog?.contains(document.activeElement)){event.preventDefault();(event.shiftKey?controls[controls.length-1]:controls[0]).focus();return}
   if(event.shiftKey&&(document.activeElement===controls[0]||document.activeElement===dialog)){event.preventDefault();controls[controls.length-1].focus()}
   else if(!event.shiftKey&&document.activeElement===controls[controls.length-1]){event.preventDefault();controls[0].focus()}
  };
  window.addEventListener("keydown",onKeyDown);
  return()=>{
   cancelAnimationFrame(frame);
   window.removeEventListener("keydown",onKeyDown);
   document.body.style.overflow=previousOverflow;
   if(previouslyFocused?.isConnected)previouslyFocused.focus({preventScroll:true});
  };
 },[open]);
 if(!open)return null;
 return <div className="qc-modal-backdrop" onMouseDown={event=>event.target===event.currentTarget&&onClose?.()}>
  <section ref={dialogRef} className={"qc-modal"+(wide?" wide":"")+(className?" "+className:"")} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={subtitle?subtitleId:undefined} tabIndex={-1}>
   <header>
    <div className="qc-modal-title-group">{Icon&&<span className="qc-modal-heading-icon" aria-hidden="true"><Icon size={20}/></span>}<div className="qc-modal-title-copy">{eyebrow&&<span className="qc-modal-eyebrow">{eyebrow}</span>}<h2 id={titleId}>{title}</h2>{subtitle&&<p id={subtitleId}>{subtitle}</p>}</div></div>
    <button type="button" className="icon-button" onClick={onClose} aria-label={closeLabel} data-modal-close><X size={18}/></button>
   </header>
   <div className="qc-modal-body">{children}</div>
  </section>
 </div>;
}
