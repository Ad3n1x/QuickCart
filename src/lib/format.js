import {getIntlLocale,getStoredLocale} from "./i18n.js";

const localeFor=locale=>getIntlLocale(locale||getStoredLocale());

export const formatCurrency=(value,currency="NGN",locale)=>new Intl.NumberFormat(localeFor(locale),{style:"currency",currency,maximumFractionDigits:currency==="NGN"?0:2}).format(Number(value)||0);
export const fmt=(value,locale)=>formatCurrency(value,"NGN",locale);
export const formatNumber=(value,locale)=>new Intl.NumberFormat(localeFor(locale)).format(Number(value)||0);

export function formatDate(value,options={day:"numeric",month:"short",year:"numeric"},locale){
 if(!value)return "—";
 const date=value instanceof Date?value:new Date(value);
 return Number.isNaN(date.getTime())?"—":new Intl.DateTimeFormat(localeFor(locale),options).format(date);
}

export function formatTime(value,options={hour:"2-digit",minute:"2-digit"},locale){
 if(!value)return "—";
 const date=value instanceof Date?value:new Date(value);
 return Number.isNaN(date.getTime())?"—":new Intl.DateTimeFormat(localeFor(locale),options).format(date);
}

export function formatDateTime(value,options,locale){
 if(!value)return "—";
 const date=value instanceof Date?value:new Date(value);
 return Number.isNaN(date.getTime())?"—":new Intl.DateTimeFormat(localeFor(locale),options).format(date);
}
