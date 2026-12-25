import {LANGUAGE_OPTIONS,LANGUAGE_STORAGE_KEY,getLocaleDirection,getOpenGraphLocale,getStoredLocale,normalizeLocale,resolveTranslationRecord,shouldLocalizeDocumentAttribute,shouldSkipDocumentAttributeLocalization,shouldSkipDocumentTextLocalization,translateText} from "./lib/i18n.js";

const records={text:new WeakMap(),attributes:new WeakMap()};
const attributeNames=["aria-label","aria-description","aria-placeholder","aria-valuetext","aria-roledescription","placeholder","title","alt","content","value"];
let locale=getStoredLocale();

function updateDocumentLanguage(){
 document.documentElement.lang=locale;
 document.documentElement.dir=getLocaleDirection(locale);
 document.documentElement.dataset.language=locale;
 const openGraphLocale=document.querySelector('meta[property="og:locale"]');
 if(openGraphLocale)openGraphLocale.content=getOpenGraphLocale(locale);
}

function translateTextNode(node){
 const current=node.nodeValue||"";
 const record=resolveTranslationRecord(records.text.get(node),current,locale);
 records.text.set(node,record);
 if(record.value!==current)node.nodeValue=record.value;
}

function translateAttribute(element,name){
 if(shouldSkipDocumentAttributeLocalization(element)||!shouldLocalizeDocumentAttribute(element,name))return;
 const current=element.getAttribute(name);
 if(current===null)return;
 let byName=records.attributes.get(element);
 if(!byName){byName=new Map();records.attributes.set(element,byName)}
 const record=resolveTranslationRecord(byName.get(name),current,locale);
 byName.set(name,record);
 if(record.value!==current)element.setAttribute(name,record.value);
}

function visit(node){
 if(node.nodeType===Node.TEXT_NODE){
  if(!shouldSkipDocumentTextLocalization(node.parentElement))translateTextNode(node);
  return;
 }
 if(node.nodeType!==Node.ELEMENT_NODE&&node.nodeType!==Node.DOCUMENT_FRAGMENT_NODE)return;
 const element=node.nodeType===Node.ELEMENT_NODE?node:null;
 if(element&&shouldSkipDocumentTextLocalization(element))return;
 if(element)for(const name of attributeNames)translateAttribute(element,name);
 for(const child of node.childNodes||[])visit(child);
}

function applyLocale(next){
 locale=normalizeLocale(next);
 updateDocumentLanguage();
 visit(document.documentElement);
 const selector=document.querySelector("[data-static-language-select]");
 if(selector)selector.value=locale;
}

function addLanguageControl(){
 const host=document.querySelector("header nav")||document.querySelector("header")||document.body;
 if(!host||document.querySelector("[data-static-language-control]"))return;
 const wrapper=document.createElement("label");
 wrapper.dataset.staticLanguageControl="true";
 wrapper.className="qc-static-language-control";
 wrapper.style.cssText="display:inline-flex;align-items:center;gap:8px;margin:6px;padding:5px 8px;border:1px solid #dce6df;border-radius:9px;background:#fff;color:#315642;font:600 12px/1.2 system-ui,sans-serif;"+(host===document.body?"position:fixed;top:12px;right:12px;z-index:1000;box-shadow:0 4px 18px #1b382a18;":"");
 const label=document.createElement("span");
 label.textContent=translateText("Language",locale);
 const select=document.createElement("select");
 select.dataset.staticLanguageSelect="true";
 select.style.cssText="max-width:170px;padding:5px 8px;border:1px solid #dce6df;border-radius:7px;background:#fff;color:#203a2d;font:inherit";
 select.setAttribute("aria-label",translateText("Choose your language",locale));
 for(const language of LANGUAGE_OPTIONS){
  const option=document.createElement("option");
  option.value=language.code;
  option.textContent=language.nativeName;
  select.append(option);
 }
 select.value=locale;
 select.addEventListener("change",()=>{
  try{localStorage.setItem(LANGUAGE_STORAGE_KEY,select.value)}catch{}
  applyLocale(select.value);
 });
 wrapper.append(label,select);
 host.append(wrapper);
}

function observe(){
 const observer=new MutationObserver(mutations=>{
  for(const mutation of mutations){
   if(mutation.type==="characterData"){
    if(!shouldSkipDocumentTextLocalization(mutation.target.parentElement))translateTextNode(mutation.target);
   }else if(mutation.type==="attributes")translateAttribute(mutation.target,mutation.attributeName);
   else for(const node of mutation.addedNodes)visit(node);
  }
 });
 observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:attributeNames});
 return observer;
}

updateDocumentLanguage();
addLanguageControl();
visit(document.documentElement);
const observer=observe();
window.addEventListener("storage",event=>{
 if(event.key===LANGUAGE_STORAGE_KEY)applyLocale(event.newValue||getStoredLocale());
});
window.addEventListener("pagehide",()=>observer.disconnect(),{once:true});
