import React,{useEffect,useState} from "react";
import {Check,Eye,Moon,Palette,Sun} from "lucide-react";
import {useI18n} from "../../lib/i18n.js";
import "../../styles/interface-theme-picker.css";

export const BUYER_MARKETPLACE_THEME_SCOPE="buyer:marketplace";

export const INTERFACE_COLOR_PRESETS=[
 {name:"Forest",value:"#228b22"},
 {name:"Ocean",value:"#4169e1"},
 {name:"Indigo",value:"#4b0082"},
 {name:"Coral",value:"#ff7f50"},
 {name:"Teal",value:"#008080"},
 {name:"Midnight",value:"#191970"}
];

const MODES=[
 {value:"light",label:"Light",Icon:Sun},
 {value:"dark",label:"Dark",Icon:Moon},
 {value:"contrast",label:"High contrast",Icon:Eye}
];

const NAMED_COLOR_HEX={
 ...Object.fromEntries(INTERFACE_COLOR_PRESETS.map(({name,value})=>[name.toLowerCase(),value])),
 // Match the CSS named colors stored by the original Seller Settings controls.
 forestgreen:"#228b22",
 royalblue:"#4169e1",
 coral:"#ff7f50",
 teal:"#008080",
 midnightblue:"#191970"
};
const readStorage=(key,fallback)=>{try{return localStorage.getItem(key)||fallback}catch{return fallback}};
const toColorInputValue=value=>{
 const color=String(value||"").trim().toLowerCase();
 if(/^#[\da-f]{6}$/.test(color))return color;
 if(/^#[\da-f]{3}$/.test(color))return "#"+color.slice(1).split("").map(part=>part+part).join("");
 return NAMED_COLOR_HEX[color]||"#12392d";
};

export default function InterfaceThemePicker({scope="default",fallbackColor="#12392d",compact=false,onColorChange}){
 const {t}=useI18n();
 const storageScope=String(scope||"default");
 const colorKey="quickcart_ui_color:"+storageScope;
 const modeKey="quickcart_theme_mode:"+storageScope;
 const [color,setColor]=useState(()=>readStorage(colorKey,fallbackColor));
 const [mode,setMode]=useState(()=>readStorage(modeKey,"light"));

 useEffect(()=>{
  setColor(readStorage(colorKey,fallbackColor));
  setMode(readStorage(modeKey,"light"));
 },[colorKey,modeKey,fallbackColor]);

 const updateColor=value=>{
  setColor(value);
  try{localStorage.setItem(colorKey,value)}catch{}
  window.dispatchEvent(new Event("qc-theme"));
  try{const result=onColorChange?.(value);if(result&&typeof result.catch==="function")result.catch(()=>{})}catch{}
 };
 const updateMode=value=>{
  setMode(value);
  try{localStorage.setItem(modeKey,value)}catch{}
  window.dispatchEvent(new Event("qc-theme"));
 };
 const selectedColor=toColorInputValue(color);
 const titleId="interface-theme-title-"+storageScope.replace(/[^a-z0-9_-]/gi,"-");

 return <section className={"interface-theme-picker"+(compact?" is-compact":"")} aria-labelledby={titleId}>
  <div className="interface-theme-heading">
   <span className="interface-theme-icon" aria-hidden="true"><Palette size={17}/></span>
   <div>
    <h3 id={titleId}>{t("Appearance")}</h3>
    <p>{t("Choose a color and contrast that feels right. Changes save automatically.")}</p>
   </div>
  </div>
  <div className="interface-theme-controls">
   <div className="interface-theme-modes" role="group" aria-label={t("Interface theme")}>
    {MODES.map(({value,label,Icon})=><button type="button" key={value} className={mode===value?"is-selected":""} aria-pressed={mode===value} onClick={()=>updateMode(value)}><Icon size={15} aria-hidden="true"/><span>{t(label)}</span></button>)}
   </div>
   <div className="interface-theme-color-row">
    <div className="interface-theme-swatches" role="group" aria-label={t("Accent color")}>
     {INTERFACE_COLOR_PRESETS.map(preset=>{
      const active=selectedColor===preset.value;
      const name=t(preset.name);
      return <button type="button" key={preset.name} className={active?"is-selected":""} aria-label={t("{color} accent color",{color:name})} aria-pressed={active} title={name} onClick={()=>updateColor(preset.value)}>
       <span style={{backgroundColor:preset.value}} aria-hidden="true">{active&&<Check size={14}/>}</span>
       <small>{name}</small>
      </button>;
     })}
    </div>
    <label className="interface-theme-custom">
     <span>{t("Custom")}</span>
     <input type="color" aria-label={t("Custom accent color")} value={selectedColor} onChange={event=>updateColor(event.target.value)}/>
    </label>
   </div>
  </div>
  <div className="interface-theme-preview" style={{"--interface-preview-color":color}} aria-label={t("Color theme preview")}>
   <span className="interface-theme-preview-mark" aria-hidden="true"><i/></span>
   <span className="interface-theme-preview-name">QuickCart</span>
   <span className="interface-theme-preview-caption">{t("Your interface")}</span>
   <b>{t("Accent")}</b>
  </div>
 </section>;
}
