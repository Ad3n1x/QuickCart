import test from "node:test";
import assert from "node:assert/strict";
import {LANGUAGE_OPTIONS,LANGUAGE_STORAGE_KEY,getIntlLocale,getLocaleDirection,getOpenGraphLocale,getStoredLocale,normalizeLocale,resolveTranslationRecord,shouldLocalizeDocumentAttribute,shouldSkipDocumentAttributeLocalization,shouldSkipDocumentLocalization,shouldSkipDocumentTextLocalization,translateText} from "../../src/lib/i18n.js";
import {fmt,formatCurrency,formatDate,formatDateTime,formatNumber,formatTime} from "../../src/lib/format.js";
import {landingLocaleSupplementRows} from "../../src/lib/landing-translations.js";
import {appPageLocaleRows} from "../../src/lib/app-page-translations.js";
import {demoPageLocaleRows} from "../../src/lib/demo-page-translations.js";
import {storyExperienceLocaleRows} from "../../src/lib/story-experience-translations.js";
import {pageCopyLocaleRows} from "../../src/lib/page-copy-translations.js";
import {staticPageLocaleRows} from "../../src/lib/static-page-translations.js";
import {pageMetadataLocaleRows} from "../../src/lib/page-metadata-translations.js";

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
 assert.equal(translateText("A seller’s custom product name","fr"),"A seller’s custom product name");
 assert.equal(translateText("Unknown {storeName} — “quoted” copy","fr",{storeName:"Northstar Studio"}),"Unknown Northstar Studio — “quoted” copy");
 assert.equal(translateText("Find something ","fr"),"Trouver un article ");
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

test("document localization translates UI attributes but never rewrites editable or authored values",()=>{
 const actionInput={matches:selector=>selector.includes('input[type="submit"]')};
 const textInput={matches:()=>false};
 assert.equal(shouldLocalizeDocumentAttribute(actionInput,"value"),true);
 assert.equal(shouldLocalizeDocumentAttribute(textInput,"value"),false);
 for(const attribute of ["aria-label","aria-description","aria-placeholder","aria-valuetext","aria-roledescription","placeholder","title","alt"]){
  assert.equal(shouldLocalizeDocumentAttribute(textInput,attribute),true,`${attribute} should be localized`);
 }
 const descriptionMeta={tagName:"META",getAttribute:name=>name==="name"?"description":null};
 const ogTitleMeta={tagName:"META",getAttribute:name=>name==="property"?"og:title":null};
 const machineMeta={tagName:"META",getAttribute:name=>name==="name"?"robots":null};
 assert.equal(shouldLocalizeDocumentAttribute(descriptionMeta,"content"),true);
 assert.equal(shouldLocalizeDocumentAttribute(ogTitleMeta,"content"),true);
 assert.equal(shouldLocalizeDocumentAttribute(machineMeta,"content"),false,"machine-readable metadata must not be rewritten");
 assert.equal(shouldLocalizeDocumentAttribute(textInput,"content"),false,"generic content attributes must not be rewritten");
 assert.equal(shouldLocalizeDocumentAttribute(textInput,"style"),false);
 const textarea={isContentEditable:false,closest:selector=>selector.includes("textarea")?textarea:null};
 const editable={isContentEditable:true,closest:()=>null};
 const optedOut={isContentEditable:false,closest:()=>({})};
 const localizedByReact={isContentEditable:false,hasAttribute:name=>name==="data-no-localize-attributes",closest:()=>null};
 assert.equal(shouldLocalizeDocumentAttribute(textarea,"placeholder"),true);
 assert.equal(shouldLocalizeDocumentAttribute(textarea,"aria-label"),true);
 assert.equal(shouldSkipDocumentLocalization(textarea),false);
 assert.equal(shouldSkipDocumentTextLocalization(textarea),true);
 assert.equal(shouldSkipDocumentLocalization(editable),false);
 assert.equal(shouldSkipDocumentTextLocalization(editable),true);
 assert.equal(shouldSkipDocumentAttributeLocalization(localizedByReact),true);
 assert.equal(shouldSkipDocumentLocalization(localizedByReact),false);
 assert.equal(shouldSkipDocumentTextLocalization(localizedByReact),false);
 assert.equal(shouldSkipDocumentLocalization(optedOut),true);
 assert.equal(shouldSkipDocumentTextLocalization(optedOut),true);
});

test("ARIA labels retranslate from their original message across language changes",()=>{
 const french=resolveTranslationRecord(null,"Decrease Sample Tote quantity","fr");
 assert.equal(french.value,"Réduire la quantité de Sample Tote");
 const yoruba=resolveTranslationRecord(french,french.value,"yo-NG");
 assert.equal(yoruba.value,"Dín iye Sample Tote kù");
 const english=resolveTranslationRecord(yoruba,yoruba.value,"en-NG");
 assert.equal(english.value,"Decrease Sample Tote quantity");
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
  ["Scanning receipt text… {progress}%",{progress:"47"}],
  ["OCR found {detectedSignals}. This is only a text screen; the seller must still confirm the funds.",{detectedSignals:"amount and transaction"}],
  ["Buyer uploaded {fileName}",{fileName:"my-receipt.png"}],
  ["🛍️ NEW ORDER — {storeName}",{storeName:"Northstar Studio"}],
 ];
 for(const language of LANGUAGE_OPTIONS){
  for(const [source,values] of samples){
   const translated=translateText(source,language.code,values);
   assert.ok(translated.length>0,`${language.code} returned empty copy for ${source}`);
   assert.doesNotMatch(translated,/\{(?:orderId|orderCount|receiptCount|dayCount|savedCount|step|time|total|itemCount|stockCount|productName|imageCount|query|failureCount|storeName|progress|detectedSignals|fileName)\}/,`${language.code} left a placeholder in ${translated}`);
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
 assert.equal(translateText("Scanning receipt text… {progress}%","yo-NG",{progress:"47"}),"A ń ṣàyẹ̀wò ọ̀rọ̀ inú risiti… 47%");
 assert.equal(translateText("OCR found {detectedSignals}. This is only a text screen; the seller must still confirm the funds.","fr",{detectedSignals:"amount and transaction"}),"L’OCR a trouvé amount and transaction. Il s’agit uniquement d’un contrôle du texte ; le vendeur doit tout de même confirmer la réception des fonds.");
 assert.equal(translateText("Buyer uploaded {fileName}","yo-NG",{fileName:"my-receipt.png"}),"Oníbàárà ti gbé my-receipt.png sókè");
 assert.equal(translateText("QUICKCART ORDER","fr"),"COMMANDE QUICKCART");
 assert.equal(translateText("Fulfilment","yo-NG"),"Ìmúṣẹ àṣẹ");
});

test("buyer Marketplace and order-tracking labels stay localized across every supported language",()=>{
 const labels=[
  "Global commerce platform","Independent stores and products","Close","Language","Retrying…",
  "Order progress","Item","Order total","Last update","Confirm order cancellation","Cancelling…",
  "Keep order","Fulfilment","Payment","Total","My orders","Cart","Sign in",
  "Independent Nigerian sellers","Browse products","Featured products from independent sellers","LOCAL FIND",
  "Independent seller","Shopping cart","Order created — track seller progress",
  "Your orders are saved. Track seller progress below.","Your recent orders","Refreshing…","Refresh status",
  "Enter the email and phone number used at checkout. We’ll send a one-time link if matching orders are found.",
  "Add products from a seller to see checkout and attach a receipt to that seller’s order.","Marketplace",
  "Remove from tracking","Remove tracking","Hide this order","Order overview",
  "Browse all stores in the Marketplace","Open your shared Marketplace cart","Open shared Marketplace cart",
  "Review items from other sellers and check out the full bag in Marketplace.","Review shared cart","Customer",
  "Open this store’s order summary","We’re waiting for the seller to mark this order ready. This status will update automatically.",
  "New","Confirmed","Processing","Shipped","Delivered","Refunded","Awaiting Transfer","Declined","Disputed","Seller Direct"
 ];
 for(const language of LANGUAGE_OPTIONS.slice(1)){
  for(const label of labels){
   const translated=translateText(label,language.code);
   assert.ok(translated.length>0,`${language.code} returned empty text for ${label}`);
   assert.notEqual(translated,label,`${language.code} left buyer copy untranslated: ${label}`);
  }
 }
});

test("landing navigation, hero, preview, features, FAQ, and footer copy localize in every supported language",()=>{
 const existingLandingCopy=[
  "SELLING ONLINE, SIMPLIFIED","Everything you need to sell simply.",
  "Give your social audience somewhere better to buy.",
  "Commerce for everyone, with practical tools that help small businesses sell and grow.",
  "QuickCart by AD3N1X is an independent project, separate from quickcart.ng.",
  "Explore marketplace","Create my store","Secure order tracking","Free to start",
  "Mobile-first","FAQ","View source","Marketplace","Sign in",
  "Clear answers for sellers and shoppers."
 ];
 const sources=new Set([...landingLocaleSupplementRows.map(([source])=>source),...existingLandingCopy]);
 for(const language of LANGUAGE_OPTIONS.slice(1)){
  for(const source of sources){
   const translated=translateText(source,language.code);
   assert.notEqual(translated,source,`${language.code} left landing copy in English: ${source}`);
  }
 }
});

test("public storefront headline localizes its emphasis and preserves smart punctuation when unchanged",()=>{
 assert.equal(translateText("you’ll love.","en-NG"),"you’ll love.");
 const original=resolveTranslationRecord(null,"you’ll love.","en-NG");
 const french=resolveTranslationRecord(original,original.value,"fr");
 assert.equal(french.value,"qui vous plaira.");
 assert.equal(resolveTranslationRecord(french,french.value,"en-NG").value,"you’ll love.");
 assert.equal(translateText("Marketplace","pt"),"Mercado");
 assert.equal(translateText("QuickCart Marketplace","fr"),"QuickCart Marketplace");
 for(const language of LANGUAGE_OPTIONS.slice(1)){
  assert.notEqual(translateText("you’ll love.",language.code),"you’ll love.",`${language.code} left the emphasized storefront headline in English`);
 }
 assert.equal(`${translateText("Find something","pcm")} ${translateText("you’ll love.","pcm")}`,"Find wetin you go like.");
});

test("buyer tracking status and payment labels localize after status values are humanized",()=>{
 const values=["new","confirmed","processing","ready","shipped","picked_up","delivered","cancelled","pay_on_delivery","bank_transfer","seller_direct","paid","due_on_delivery","pending","awaiting_transfer","declined","disputed","refunded"];
 for(const language of LANGUAGE_OPTIONS.slice(1)){
  for(const value of values){
   const source=value.replaceAll("_"," ").replace(/\b\w/g,letter=>letter.toUpperCase());
   assert.notEqual(translateText(source,language.code),source,`${language.code} left status ${source} in English`);
  }
 }
});

test("dynamic buyer accessibility labels retain product and store names after localization",()=>{
 const samples=[
  ["Receipt upload for {storeName}",{storeName:"Northstar Studio"}],
  ["Remove {productName} from saved products",{productName:"Sample Tote"}],
  ["Save {productName} to saved products",{productName:"Sample Tote"}],
  ["Featured products from {storeName}",{storeName:"Northstar Studio"}],
  ["Product photos: {productName}",{productName:"Sample Tote"}],
  ["Product photo {imageNumber} of {productName}",{imageNumber:"2",productName:"Sample Tote"}],
  ["Show image {imageNumber}",{imageNumber:"2"}],
  ["in {category}",{category:"Clothing"}]
 ];
 for(const language of LANGUAGE_OPTIONS.slice(1)){
  for(const [source,values] of samples){
   const localized=translateText(source,language.code,values);
   assert.notEqual(localized,source,`${language.code} left accessibility text untranslated: ${source}`);
   for(const value of Object.values(values))assert.ok(localized.includes(value),`${language.code} lost ${value} in ${localized}`);
   assert.doesNotMatch(localized,/\{(?:storeName|productName|imageNumber)\}/,`${language.code} left an interpolation token in ${localized}`);
  }
  assert.notEqual(translateText("per item",language.code),"per item",`${language.code} left the order unit untranslated`);
  assert.notEqual(translateText("Welcome to",language.code),"Welcome to",`${language.code} left the storefront welcome untranslated`);
 }
});

test("buyer phone, secure tracking, and receipt-review labels stay localized",()=>{
 assert.equal(translateText("Phone number","fr"),"Numéro de téléphone");
 assert.equal(translateText("My orders & tracking","es"),"Mis pedidos y seguimiento");
 assert.equal(translateText("Payment receipt","fr"),"Reçu de paiement");
 assert.equal(translateText("Payment verified","fr"),"Paiement vérifié");
 assert.equal(translateText("Order status updated.","fr"),"Statut de la commande mis à jour.");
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

test("supplemental page translation catalogs are well-formed and cover critical page copy",()=>{
 const indexedRows=[...appPageLocaleRows,...demoPageLocaleRows,...storyExperienceLocaleRows];
 assert.ok(indexedRows.length>0);
 for(const [source,translations] of indexedRows){
  assert.equal(translations.length,10,`expected 10 locale values for ${source}`);
  assert.ok(translations.every(value=>typeof value==="string"&&value.trim()),`empty translation for ${source}`);
 }
 const knownLanguages=new Set(LANGUAGE_OPTIONS.map(({code})=>code));
 for(const rows of [pageCopyLocaleRows,staticPageLocaleRows,pageMetadataLocaleRows]){
  for(const [source,translations] of rows){
   assert.ok(source.trim(),"translation row has an empty source");
   for(const [language,value] of Object.entries(translations)){
    assert.ok(knownLanguages.has(language),`unknown locale ${language} for ${source}`);
    assert.ok(typeof value==="string"&&value.trim(),`empty ${language} translation for ${source}`);
   }
  }
 }
 const sources=[
  "Create your first store.","This opens WhatsApp to this seller’s contact number, not a shared QuickCart inbox. Review or edit the message there and choose Send; QuickCart never sends it automatically.",
  "Open seller workspace","Your administrator account is active. Sign in to continue.","This reset link is missing or invalid. Request a new one.",
  "Give your assistant the right access.","Search products or SKU","Customer next step","Add expense",
  "Verification code","Category","Customer name","Customer phone","Catalogue product ID","Reference (optional)","Supplier name","Supplier phone","Supplier ID","Product ID","Unit cost (NGN)","Courier name","Courier phone","Tracking reference","Discount percentage (max 30)","Store name","Store URL slug","Price (NGN)","Variants","Product emoji","Customer phone number","Customer email (optional)","Unit price (NGN)","Store slug","Tagline","Store contact phone (optional)","Delivery fee","Payment / bank details","Payment QR image URL","Create your first code above.","SELLER WORKSPACE PREVIEW","Price (USD)","Units","New today","This month","Courier / delivery contact","Entries","New expense amount (USD)","Draft","Invoice amount (USD)","Suppliers","Open purchase orders","Active codes","Referral visits","Discount (%)","Recorded sales","Seller fulfilment and payment status refresh automatically while you’re here.","YOUR ORDER","Review your cart and checkout details before placing your order.",
  "QuickCart by AD3N1X — Frequently asked questions","What the product currently supports",
  "Meet QuickCart by AD3N1X: an independent business and shopping platform connecting shoppers with sellers and giving businesses practical storefront and order tools.","About QuickCart by AD3N1X",
  "A global commerce platform for shoppers, independent sellers and businesses of every size. Created by AD3N1X, with practical tools for small businesses.",
  "Answers about QuickCart by AD3N1X: seller storefronts, marketplace discovery, product and order management, secure order tracking, payments and fulfilment.",
  "QuickCart by AD3N1X is a global commerce platform connecting shoppers with independent sellers and giving businesses tools for storefronts, product catalogues and order management.",
  "QuickCart by AD3N1X — Global commerce platform","Discover participating independent sellers and give your business a shareable storefront with practical product, inventory and order-management tools.",
  "A global commerce platform for independent sellers, shoppers and businesses of every size. Created by AD3N1X.",
  "QuickCart by AD3N1X — global commerce for shoppers, sellers and businesses of every size",
  "Save expense","Referral codes","Referral links","Approve suggestion","Clear product search","Print receipt","Small, Medium, Large","from ATLAPay","or","Interactive product showcase","Full order details","Order details","Progress, items, payment and seller actions are shown below","View progress, items, payment and seller actions","Hide details","View details","Estimated order summary","LIVE ORDER TRACKING","Hide full order tracking","Open full order tracking","Pickup progress","Delivery progress","Order","Password","· SAMPLE DATA","· Public store preview","· 1 item ·","Country calling code","Local phone number","Buyer uploaded {fileName}","Main navigation",
  "QuickCart by AD3N1X is a web-based commerce platform. Sellers can create shareable online storefronts, manage product catalogues and customer orders, and update fulfilment status. Shoppers can discover products, place orders and track seller progress.",
  "Does QuickCart process or hold customer payments?","Opening your storefront…"
 ];
 for(const language of LANGUAGE_OPTIONS.slice(1)){
  for(const source of sources){
   const value=translateText(source,language.code);
   assert.ok(value&&typeof value==="string",`${language.code} returned empty copy for ${source}`);
   assert.notEqual(value,source,`${language.code} left critical page copy untranslated: ${source}`);
  }
  const stock=translateText("Selected product · {stockCount} units currently recorded",language.code,{stockCount:"12"});
  assert.ok(stock.includes("12"),`${language.code} lost the quantity in ${stock}`);
  const featureName=translateText("Product catalogue",language.code);
  const heading=translateText("Step inside the {featureName} experience.",language.code,{featureName});
  assert.ok(heading.includes(featureName),`${language.code} lost the feature name in ${heading}`);
  assert.ok(translateText("Payment receipt sent to {storeName} for seller review. The seller must verify funds independently.",language.code,{storeName:"Northstar Studio"}).includes("Northstar Studio"),`${language.code} changed a store name`);
 }
 assert.equal(translateText("QuickCart by AD3N1X","fr"),"QuickCart by AD3N1X");
 assert.equal(translateText("Noma Fashion House","yo-NG"),"Noma Fashion House");
 assert.equal(translateText("Northstar Studio","fr"),"Northstar Studio");
 assert.equal(translateText("QC-2048","fr"),"QC-2048");
 assert.equal(translateText("Streamable HTTP","fr"),"Streamable HTTP");
 assert.ok(translateText("the Ad3n1x/QuickCart repository","fr").includes("Ad3n1x/QuickCart"));
});
