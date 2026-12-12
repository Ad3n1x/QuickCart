import React from "react";

function PhoneField({label="WhatsApp phone",value,onChange,required=false}){
  return <div className="phone-field"><span>{label}</span><div className="phone-input"><input type="tel" inputMode="tel" autoComplete="tel" required={required} value={value||""} onChange={e=>onChange?.(e.target.value)} placeholder="+1 202 555 0123" aria-label={label}/></div><small className="field-hint">Include the international country code, e.g. +1, +44 or +234.</small></div>;
}

export default PhoneField;
