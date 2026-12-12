import React,{useEffect,useState} from "react";
import { COUNTRY_CODES,joinPhone,splitPhone } from "../../lib/phone.js";

function PhoneField({label="WhatsApp phone",value,onChange,required=false,disabled=false,autoComplete="tel"}){
  const parsed=splitPhone(value);
  const [code,setCode]=useState(parsed.code);
  useEffect(()=>{if(String(value||"").startsWith("+"))setCode(parsed.code)},[value]);
  const localNumber=parsed.number;
  const changeCode=next=>{setCode(next);onChange?.(joinPhone(next,localNumber))};
  const changeNumber=next=>onChange?.(joinPhone(code,next));
  return <div className="phone-field"><span>{label}</span><div className="phone-input phone-input-country"><select aria-label={label+" country calling code"} value={code} onChange={e=>changeCode(e.target.value)} disabled={disabled}>{COUNTRY_CODES.map(([country,iso,callingCode])=><option key={iso+callingCode} value={callingCode.replace(/\\s/g,"")}>{country} ({callingCode})</option>)}</select><input type="tel" inputMode="tel" autoComplete={autoComplete} required={required} disabled={disabled} value={localNumber} onChange={e=>changeNumber(e.target.value)} placeholder="Phone number" aria-label={label+" local number"}/></div><small className="field-hint">Choose a country code, then enter the phone number without the country code.</small></div>;
}

export default PhoneField;
