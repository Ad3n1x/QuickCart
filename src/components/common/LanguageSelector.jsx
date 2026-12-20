import React,{useEffect,useId,useRef,useState} from "react";
import {Languages,X} from "lucide-react";
import {useI18n} from "../../lib/i18n.js";

export default function LanguageSelector({variant="floating"}){
 const {locale,setLocale,languages,t}=useI18n();
 const [open,setOpen]=useState(false),container=useRef(null),selectId=useId();
 useEffect(()=>{
  if(!open)return;
  const onPointerDown=event=>{if(!container.current?.contains(event.target))setOpen(false)};
  const onKeyDown=event=>{if(event.key==="Escape")setOpen(false)};
  document.addEventListener("pointerdown",onPointerDown);
  document.addEventListener("keydown",onKeyDown);
  return()=>{document.removeEventListener("pointerdown",onPointerDown);document.removeEventListener("keydown",onKeyDown)};
 },[open]);
 const selected=languages.find(language=>language.code===locale)||languages[0];
 const selectLanguage=event=>setLocale(event.target.value);

 if(variant==="inline")return <label className="qc-language-inline" title={t("Choose your language")}>
  <Languages size={16} aria-hidden="true"/>
  <span className="qc-language-inline-caption">{t("Language")}</span>
  <select id={selectId} aria-label={t("Language")+": "+selected.nativeName} value={locale} onChange={selectLanguage}>
   {languages.map(language=><option key={language.code} value={language.code}>{language.nativeName}</option>)}
  </select>
 </label>;

 return <div className="qc-language-control qc-language-control--floating" ref={container}>
  {open&&<section className="qc-language-popover" role="dialog" aria-label={t("Choose your language")}>
   <div className="qc-language-popover-heading"><div><strong>{t("Choose your language")}</strong><small>{t("Your choice is saved on this device.")}</small></div><button type="button" className="qc-language-close" onClick={()=>setOpen(false)} aria-label={t("Close")}><X size={17}/></button></div>
   <label htmlFor={selectId}>{t("Language")}</label>
   <select id={selectId} value={locale} autoFocus onChange={event=>{selectLanguage(event);setOpen(false)}}>
    {languages.map(language=><option key={language.code} value={language.code}>{language.nativeName}</option>)}
   </select>
   <small className="qc-language-current">{selected.name}</small>
  </section>}
  <button type="button" className="qc-language-trigger" aria-label={t("Change language")+": "+selected.nativeName} aria-expanded={open} aria-haspopup="dialog" onClick={()=>setOpen(value=>!value)}>
   <Languages size={18} aria-hidden="true"/><span className="qc-language-trigger-label">{t("Language")}</span><b>{locale.split("-")[0].toUpperCase()}</b>
  </button>
 </div>;
}
