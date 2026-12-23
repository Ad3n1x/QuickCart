import test from "node:test";
import assert from "node:assert/strict";
import {LANGUAGE_OPTIONS,LANGUAGE_STORAGE_KEY,getIntlLocale,getLocaleDirection,getOpenGraphLocale,getStoredLocale,normalizeLocale,resolveTranslationRecord,translateText} from "../../src/lib/i18n.js";
import {fmt,formatCurrency,formatDate,formatDateTime,formatNumber,formatTime} from "../../src/lib/format.js";

test("language catalog contains English, major global languages, and the core Nigerian set",()=>{
 const codes=LANGUAGE_OPTIONS.map(language=>language.code);
 assert.equal(new Set(codes).size,codes.length);
 for(const code of ["en-NG","fr","es","pt","ar","hi","zh-Hans","pcm","ha-NG","yo-NG","ig-NG"])assert.ok(codes.includes(code),`missing ${code}`);
});

test("appearance controls are translated for every configured non-English locale",()=>{
 const labels=[
  "Appearance","Light","Dark","High contrast","Custom",
  "Choose a color and contrast that feels right. Changes save automatically.",
  "Interface theme","Accent color","Accent","Custom accent color",
  "Color theme preview","Your interface","Marketplace appearance",
  "Change marketplace appearance","Choose your language","Change language"
 ];
 for(const language of LANGUAGE_OPTIONS.slice(1)){
  for(const label of labels){
   const translated=translateText(label,language.code);
   assert.ok(translated.length>0,`${language.code} returned empty text for ${label}`);
   assert.notEqual(translated,label,`${language.code} left appearance label in English: ${label}`);
  }
  const accent=translateText("{color} accent color",language.code,{color:"Ocean"});
  assert.ok(accent.includes("Ocean"),`${language.code} lost the preset name in ${accent}`);
  assert.doesNotMatch(accent,/\{color\}/,`${language.code} left the color placeholder in ${accent}`);
  assert.notEqual(accent,"Ocean accent color",`${language.code} left the dynamic accent label in English`);
 }
});

test("language tags normalize common browser and Nigerian locale variants",()=>{
 assert.equal(normalizeLocale("ha"),"ha-NG");
 assert.equal(normalizeLocale("yo_NG"),"yo-NG");
 assert.equal(normalizeLocale("ig"),"ig-NG");
 assert.equal(normalizeLocale("pcm-NG"),"pcm");
 assert.equal(normalizeLocale("pt-BR"),"pt");
 assert.equal(normalizeLocale("fr-FR"),"fr");
 assert.equal(normalizeLocale("es-MX"),"es");
 assert.equal(normalizeLocale("ar-EG"),"ar");
 assert.equal(normalizeLocale("hi-IN"),"hi");
 assert.equal(normalizeLocale("zh-CN"),"zh-Hans");
 assert.equal(normalizeLocale("de-DE"),"en-NG");
});

test("translation lookup covers key buyer, seller, and account actions in every selected language",()=>{
 const samples=["Choose your language","Add to cart","Your cart is empty","Store settings","Create a connection","Payment receipt","Your business at a glance","Create invoice","SHOP LOCAL","See QuickCart from both sides.","Cancel order","Reconciliation","Public store preview","This order is being prepared by the seller. It can no longer be cancelled here.","Checking live catalogue prices…","Preparing","Quote pending","Checkout as guest","Confirm Delivery","Good morning","Create order","Run reconciliation","Ready","Add to bag","Sample order placed"];
 for(const language of LANGUAGE_OPTIONS.slice(1)){
  for(const sample of samples){
   const translated=translateText(sample,language.code);
   assert.equal(typeof translated,"string");
   assert.ok(translated.length>0);
   if(language.code!=="pcm")assert.notEqual(translated,sample,`${language.code} left ${sample} in English`);
  }
 }
 assert.equal(translateText("Your cart is empty","pcm"),"Your cart empty");
});

test("translations preserve surrounding whitespace and leave unknown content unchanged",()=>{
 assert.equal(translateText("  Add to cart  ","fr"),"  Ajouter au panier  ");
 assert.equal(translateText("A custom product name","yo-NG"),"A custom product name");
 assert.equal(translateText(null,"fr"),null);
});

test("DOM text records retranslate from their original source when the locale changes",()=>{
 const french=resolveTranslationRecord(null,"Add to cart","fr");
 assert.equal(french.value,"Ajouter au panier");
 const yoruba=resolveTranslationRecord(french,french.value,"yo-NG");
 assert.equal(yoruba.value,translateText("Add to cart","yo-NG"));
 assert.notEqual(yoruba.value,french.value);
 const english=resolveTranslationRecord(yoruba,yoruba.value,"en-NG");
 assert.equal(english.value,"Add to cart");
 const updated=resolveTranslationRecord(english,"Save changes","fr");
 assert.equal(updated.value,"Enregistrer les modifications");
});

test("interpolated text and dynamic order messages translate while preserving inserted values",()=>{
 assert.equal(translateText("Payment verified for order #QC-123.","fr"),"Paiement vérifié pour la commande nº QC-123.");
 assert.equal(translateText("Your payment receipt for Northstar Studio (optional)","es"),"Tu comprobante de pago para Northstar Studio (opcional)");
 const french=resolveTranslationRecord(null,"Order created for Northstar Studio.","fr");
 const yoruba=resolveTranslationRecord(french,french.value,"yo-NG");
 assert.equal(yoruba.value,"A ti ṣẹ̀dá àṣẹ fún Northstar Studio.");
});

test("Marketplace dynamic titles, count plurals, and interpolated checkout copy localize across every configured language",()=>{
 const samples=[
  ["Order tracking details for {orderId}",{orderId:"QC-123"}],
  ["Order #{orderId}",{orderId:"QC-123"}],
  ["Last checked {time}",{time:"9:15 AM"}],
  ["My orders, {orderCount} active orders",{orderCount:"2"}],
  ["Show saved products, {savedCount} saved",{savedCount:"4"}],
  ["Step {step} of {total}",{step:"2",total:"5"}],
  ["{itemCount} item",{itemCount:"1"}],
  ["{itemCount} items",{itemCount:"3"}],
  ["{itemCount} line items",{itemCount:"3"}],
  ["{stockCount} in stock",{stockCount:"5"}],
  ["Quantity of {productName}",{productName:"Sample Tote"}],
  ["View photos of {productName}",{productName:"Sample Tote"}],
  ["View product photos of {productName}",{productName:"Sample Tote"}],
  ["View {imageCount} photos",{imageCount:"3"}],
  ["Increase {productName} quantity",{productName:"Sample Tote"}],
  ["Decrease {productName} quantity",{productName:"Sample Tote"}],
  ["Add one {productName}",{productName:"Sample Tote"}],
  ["Nothing matched “{query}”. Try a different search.",{query:"linen"}],
  ["Order #{orderId} is ready. Collect it from the store, then confirm your pickup below.",{orderId:"QC-123"}],
  ["Remove order #{orderId} from tracking",{orderId:"QC-123"}],
  ["Remove order #{orderId} from your tracking view? This only hides it on this device. It will not cancel the order or delete the seller’s order record.",{orderId:"QC-123"}],
  ["{orderCount} orders and {receiptCount} verified receipts scanned over {dayCount} days",{orderCount:"2",receiptCount:"3",dayCount:"30"}],
  ["{failureCount} payment receipt upload failed; retry from the order result below.",{failureCount:"1"}],
  ["{failureCount} payment receipt uploads failed; retry from the order result below.",{failureCount:"3"}],
  ["Payment receipt sent to {storeName} for seller review. The seller must verify funds independently.",{storeName:"Northstar Studio"}],
  ["🛍️ NEW ORDER — {storeName}",{storeName:"Northstar Studio"}],
 ];
 for(const language of LANGUAGE_OPTIONS){
  for(const [source,values] of samples){
   const translated=translateText(source,language.code,values);
   assert.ok(translated.length>0,`${language.code} returned empty copy for ${source}`);
   assert.doesNotMatch(translated,/\{(?:orderId|orderCount|receiptCount|dayCount|savedCount|step|time|total|itemCount|stockCount|productName|imageCount|query|failureCount|storeName)\}/,`${language.code} left a placeholder in ${translated}`);
   for(const value of Object.values(values))assert.ok(translated.includes(value),`${language.code} lost ${value} in ${translated}`);
  }
 }
 assert.equal(translateText("{itemCount} item","fr",{itemCount:"1"}),"1 article");
 assert.equal(translateText("{itemCount} items","fr",{itemCount:"3"}),"3 articles");
 assert.equal(translateText("{itemCount} items","es",{itemCount:"3"}),"3 artículos");
 assert.equal(translateText("Step {step} of {total}","yo-NG",{step:"2",total:"5"}),"Ìgbésẹ̀ 2 nínú 5");
 assert.equal(translateText("{failureCount} payment receipt upload failed; retry from the order result below.","fr",{failureCount:"1"}),"L’envoi de 1 reçu de paiement a échoué ; réessayez depuis le résultat de la commande ci-dessous.");
 assert.equal(translateText("{failureCount} payment receipt uploads failed; retry from the order result below.","fr",{failureCount:"3"}),"L’envoi de 3 reçus de paiement a échoué ; réessayez depuis le résultat de la commande ci-dessous.");
 assert.equal(translateText("Payment receipt sent to {storeName} for seller review. The seller must verify funds independently.","fr",{storeName:"Northstar Studio"}),"Reçu de paiement envoyé à Northstar Studio pour vérification par le vendeur. Celui-ci doit confirmer lui-même la réception des fonds.");
 assert.equal(translateText("QUICKCART ORDER","fr"),"COMMANDE QUICKCART");
 assert.equal(translateText("Fulfilment","yo-NG"),"Ìmúṣẹ àṣẹ");
});

test("localized checkout handoffs consistently name QuickCart's shared inbox, not each seller's WhatsApp",()=>{
 const sharedSummary="Orders created for {sellerCount} sellers. Send each handoff to QuickCart's shared WhatsApp inbox.";
 assert.equal(translateText(sharedSummary,"fr",{sellerCount:"2"}),"Commandes créées pour 2 vendeurs. Envoyez chaque demande à la boîte WhatsApp partagée de QuickCart.");
 const withReceiptFailure="Orders created for {sellerCount} sellers. Send each handoff to QuickCart's shared WhatsApp inbox. {failureCount} payment receipt upload(s) failed; retry from the order result below.";
 assert.match(translateText(withReceiptFailure,"es",{sellerCount:"2",failureCount:"1"}),/bandeja compartida de WhatsApp de QuickCart/);
 const marketplaceDescription="Discover products from participating independent sellers on QuickCart by AD3N1X. Browse storefronts, compare products, create orders and send buyer-initiated handoffs to QuickCart's shared WhatsApp inbox.";
 assert.match(translateText(marketplaceDescription,"pt"),/caixa compartilhada do WhatsApp do QuickCart/);
 const checkoutGuide="Add products to your cart, enter the requested contact details, choose an available fulfilment option and create the order. If a WhatsApp handoff link is offered, review and send the prefilled message to QuickCart's shared inbox.";
 assert.match(translateText(checkoutGuide,"fr"),/boîte partagée de QuickCart/);
 assert.match(translateText(checkoutGuide,"pcm"),/QuickCart shared inbox/);
 assert.doesNotMatch(translateText(sharedSummary,"en-NG"),/each seller's WhatsApp link/i);
});

test("WhatsApp order payload labels have localized equivalents for the storefront and Marketplace",()=>{
 assert.equal(translateText("QUICKCART ORDER","fr"),"COMMANDE QUICKCART");
 assert.equal(translateText("Fulfillment","fr"),"Exécution");
 assert.equal(translateText("Address","es"),"Dirección");
 assert.equal(translateText("Receipt amount","yo-NG"),"Iye owó ìwé ẹ̀rí");
 assert.equal(translateText("Tax/VAT","ig-NG"),"Ụtụ/VAT");
 assert.equal(translateText("Payment","ar"),"الدفع");
 assert.equal(translateText("Pay on delivery","pcm"),"Pay when e reach");
 assert.equal(translateText("Pickup from store","zh-Hans"),"到店自取");
});

test("storefront and admin status summaries localize counts, plurals, and dynamic timestamps",()=>{
 assert.equal(translateText("{itemCount} line items","fr",{itemCount:"3"}),"3 lignes de commande");
 assert.equal(translateText("{stockCount} in stock","fr",{stockCount:"5"}),"5 en stock");
 assert.equal(translateText("Last checked {time}","yo-NG",{time:"9:15 AM"}),"Ìgbà tí a ṣàyẹ̀wò kẹ́yìn: 9:15 AM");
 assert.equal(translateText("{orderCount} orders and {receiptCount} verified receipts scanned over {dayCount} days","fr",{orderCount:"4",receiptCount:"2",dayCount:"30"}),"4 commandes et 2 reçus vérifiés analysés sur 30 jours");
 assert.equal(translateText("window truncated","fr"),"fenêtre tronquée");
 assert.equal(translateText("Order #{orderId} is ready. Collect it from the store, then confirm your pickup below.","zh-Hans",{orderId:"QC-123"}),"订单 #QC-123 已备好。请到店取货，然后在下方确认自取。");
});

test("Arabic uses right-to-left direction and locales map to safe browser and Open Graph tags",()=>{
 assert.equal(getLocaleDirection("ar"),"rtl");
 assert.equal(getLocaleDirection("yo-NG"),"ltr");
 assert.equal(getIntlLocale("pcm"),"en-NG");
 assert.equal(getIntlLocale("ha-NG"),"ha-NG");
 assert.equal(getOpenGraphLocale("en-NG"),"en_NG");
 assert.equal(getOpenGraphLocale("yo-NG"),"yo_NG");
});

test("public page metadata labels are available in the selected locales",()=>{
 for(const locale of ["fr","es","pt","ar","hi","zh-Hans","ha-NG","yo-NG","ig-NG"]){
  assert.notEqual(translateText("Global commerce platform",locale),"Global commerce platform",`${locale} home title`);
  assert.notEqual(translateText("Independent stores and products",locale),"Independent stores and products",`${locale} marketplace title`);
  assert.notEqual(translateText("Online Store",locale),"Online Store",`${locale} storefront title`);
 }
 assert.equal(translateText("Browse products and contact {storeName} through its QuickCart online storefront.","yo-NG",{storeName:"Àpẹẹrẹ"}).includes("Àpẹẹrẹ"),true);
 assert.equal(translateText("Browse products and contact Northstar Studio through its QuickCart online storefront.","fr"),"Parcourez les produits et contactez Northstar Studio via sa boutique en ligne QuickCart.");
});

test("a saved language preference takes precedence over browser language detection",()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
 const values=new Map([[LANGUAGE_STORAGE_KEY,"yo-NG"]]);
 Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value)}});
 try{assert.equal(getStoredLocale(),"yo-NG")}finally{
  if(previous)Object.defineProperty(globalThis,"localStorage",previous);
  else delete globalThis.localStorage;
 }
});

test("browser language detection keeps supported regional variants",()=>{
 const previousStorage=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
 const previousNavigator=Object.getOwnPropertyDescriptor(globalThis,"navigator");
 Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null}});
 Object.defineProperty(globalThis,"navigator",{configurable:true,value:{languages:["fr-FR"],language:"fr-FR"}});
 try{assert.equal(getStoredLocale(),"fr")}finally{
  if(previousStorage)Object.defineProperty(globalThis,"localStorage",previousStorage);
  else delete globalThis.localStorage;
  if(previousNavigator)Object.defineProperty(globalThis,"navigator",previousNavigator);
  else delete globalThis.navigator;
 }
});

test("currency, number, and date formatters respect the chosen locale",()=>{
 const amount=fmt(1234500,"hi");
 assert.match(amount,/1,234,500|₹|NGN|₦/);
 assert.match(formatNumber(1234567,"en-NG"),/1,234,567/);
 assert.match(formatNumber(1234567,"hi"),/12,34,567/);
 const instant=new Date("2026-06-15T13:05:00.000Z");
 assert.notEqual(formatDate(instant,{day:"numeric",month:"long",year:"numeric"},"fr"),formatDate(instant,{day:"numeric",month:"long",year:"numeric"},"zh-Hans"));
 assert.equal(formatTime("not-a-date"),"—");
 assert.equal(formatDateTime(null),"—");
 assert.ok(formatDateTime(instant,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"},"yo-NG"));
 assert.ok(formatDate(instant,{weekday:"short"},"ha-NG"));
 assert.notEqual(formatCurrency(1234.5,"USD","en-NG"),formatCurrency(1234.5,"USD","fr"));
});
