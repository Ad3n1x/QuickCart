// Phone values are stored in international format for WhatsApp compatibility.
export function splitPhone(value){
  return {code:"",number:String(value||"").trim()};
}
export function joinPhone(_code,number){
  return String(number||"").trim();
}
