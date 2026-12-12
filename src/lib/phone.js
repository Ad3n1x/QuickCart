// Phone values are stored as E.164 numbers for WhatsApp and cross-border checkout.
export const COUNTRY_CODES=[
  ["Nigeria","NG","+234"],["United States","US","+1"],["Canada","CA","+1"],["United Kingdom","GB","+44"],["Ireland","IE","+353"],["Ghana","GH","+233"],["South Africa","ZA","+27"],["Kenya","KE","+254"],["Uganda","UG","+256"],["Tanzania","TZ","+255"],["Rwanda","RW","+250"],["Egypt","EG","+20"],["Morocco","MA","+212"],["Algeria","DZ","+213"],["Ethiopia","ET","+251"],["Cameroon","CM","+237"],["Senegal","SN","+221"],["Côte d’Ivoire","CI","+225"],["Benin","BJ","+229"],["Togo","TG","+228"],["Sierra Leone","SL","+232"],["Liberia","LR","+231"],["Australia","AU","+61"],["New Zealand","NZ","+64"],["India","IN","+91"],["Pakistan","PK","+92"],["Bangladesh","BD","+880"],["China","CN","+86"],["Japan","JP","+81"],["South Korea","KR","+82"],["Singapore","SG","+65"],["Malaysia","MY","+60"],["Indonesia","ID","+62"],["Philippines","PH","+63"],["Thailand","TH","+66"],["Vietnam","VN","+84"],["United Arab Emirates","AE","+971"],["Saudi Arabia","SA","+966"],["Qatar","QA","+974"],["Turkey","TR","+90"],["Germany","DE","+49"],["France","FR","+33"],["Spain","ES","+34"],["Italy","IT","+39"],["Netherlands","NL","+31"],["Belgium","BE","+32"],["Switzerland","CH","+41"],["Austria","AT","+43"],["Sweden","SE","+46"],["Norway","NO","+47"],["Denmark","DK","+45"],["Finland","FI","+358"],["Poland","PL","+48"],["Portugal","PT","+351"],["Greece","GR","+30"],["Ukraine","UA","+380"],["Russia","RU","+7"],["Brazil","BR","+55"],["Mexico","MX","+52"],["Argentina","AR","+54"],["Chile","CL","+56"],["Colombia","CO","+57"],["Jamaica","JM","+1876"],["Trinidad and Tobago","TT","+1868"]
];
const codes=COUNTRY_CODES.map(([,country,code])=>({country,code})).sort((a,b)=>b.code.length-a.code.length);
export function splitPhone(value){
  const raw=String(value||"").trim();
  if(raw.startsWith("+")){
    const digits="+"+raw.slice(1).replace(/\D/g,"");
    const match=codes.find(item=>digits.startsWith(item.code));
    if(match)return {code:match.code,number:digits.slice(match.code.length)};
  }
  return {code:"+234",number:raw.replace(/\D/g,"").replace(/^0+/,"")};
}
export function joinPhone(code,number){
  const local=String(number||"").replace(/\D/g,"").replace(/^0+/,"");
  return local?String(code||"+234").replace(/\s/g,"")+local:"";
}
export function normalizePhone(value,defaultCode="+234"){
  const raw=String(value||"").trim();
  if(!raw)return "";
  if(raw.startsWith("+"))return "+"+raw.slice(1).replace(/\D/g,"");
  if(raw.startsWith("00"))return "+"+raw.slice(2).replace(/\D/g,"");
  return joinPhone(defaultCode,raw);
}
export function isValidInternationalPhone(value){
  const raw=String(value||"").trim();
  if(!raw)return false;
  if(raw.startsWith("+")||raw.startsWith("00")){
    const digits=normalizePhone(raw).replace(/\D/g,"");
    return digits.length>=7&&digits.length<=15;
  }
  const digits=raw.replace(/\D/g,"");
  return /^(?:0[789][01]\d{8}|234[789][01]\d{8})$/.test(digits);
}
