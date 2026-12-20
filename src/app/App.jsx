
import React,{lazy,Suspense,useEffect,useState} from "react";
import { api } from "../lib/api.js";
import { body } from "../lib/json.js";
import { emailOf } from "../lib/identity.js";
import { BASE,go } from "../lib/navigation.js";
import { validateRegistration } from "../lib/registration-validation.js";
import { getOpenGraphLocale,LanguageProvider,useI18n } from "../lib/i18n.js";
import LanguageSelector from "../components/common/LanguageSelector.jsx";
import { Logo,Field,Password,Loading,Empty,Notice,Modal } from "../components/common/SharedUI.jsx";
import {BarChart3,Check,ChevronDown,ChevronLeft,Copy,Crown,Download,Edit3,ExternalLink,Eye,EyeOff,FileText,LogIn,LogOut,Menu,MessageCircle,Package,Plus,Save,Search,Settings,Share2,ShoppingBag,Store,Tag,Trash2,TrendingUp,Truck,Upload,UserRound,Users,X,Image as ImageIcon} from "lucide-react";

const lazyNamed=(loader,name)=>lazy(()=>loader().then(module=>({default:module[name]})));
const authViews=()=>import("../features/auth/AuthViews.jsx");
const dashboardViews=()=>import("../features/dashboard/DashboardViews.jsx");
const dualDemoViews=()=>import("../features/demo/DualDemo.jsx");
const Landing=lazy(()=>import("../features/marketing/Landing.jsx"));
const Auth=lazyNamed(authViews,"Auth");
const CustomerAuth=lazyNamed(authViews,"CustomerAuth");
const PasswordRecovery=lazy(()=>import("../features/auth/PasswordRecovery.jsx"));
const PublicStore=lazy(()=>import("../features/storefront/PublicStore.jsx"));
const ReceiptScanner=lazy(()=>import("../features/receipts/ReceiptScanner.jsx"));
const OrderReceiptModal=lazy(()=>import("../features/receipts/OrderReceiptModal.jsx"));
const DashboardShell=lazyNamed(dashboardViews,"DashboardShell");
const StoreSetup=lazyNamed(dashboardViews,"StoreSetup");
const ProductModal=lazyNamed(dashboardViews,"ProductModal");
const FeaturePromo=lazyNamed(dashboardViews,"FeaturePromo");
const Overview=lazyNamed(dashboardViews,"Overview");
const Products=lazyNamed(dashboardViews,"Products");
const Orders=lazyNamed(dashboardViews,"Orders");
const Customers=lazyNamed(dashboardViews,"Customers");
const Analytics=lazyNamed(dashboardViews,"Analytics");
const SettingsPage=lazyNamed(dashboardViews,"SettingsPage");
const Discounts=lazyNamed(dashboardViews,"Discounts");
const Premium=lazyNamed(dashboardViews,"Premium");
const ShareModal=lazyNamed(dashboardViews,"ShareModal");
const BusinessOS=lazy(()=>import("../features/dashboard/BusinessOS.jsx"));
const WhatsAppInbox=lazy(()=>import("../features/dashboard/WhatsAppInbox.jsx"));
const Marketplace=lazy(()=>import("../features/marketplace/Marketplace.jsx"));
const DemoHub=lazyNamed(dualDemoViews,"DemoHub");
const SellerDemo=lazyNamed(dualDemoViews,"SellerDemo");
const StoryExperience=lazy(()=>import("../features/demo/StoryExperience.jsx"));
const StoryFeaturePage=lazy(()=>import("../features/demo/StoryFeaturePage.jsx"));
const AdminDashboard=lazy(()=>import("../features/admin/AdminDashboard.jsx"));
const AdminAuth=lazy(()=>import("../features/admin/AdminAuth.jsx"));
const AdminPasswordRecovery=lazy(()=>import("../features/admin/AdminPasswordRecovery.jsx"));
const AdminAcceptInvitation=lazy(()=>import("../features/admin/AdminAcceptInvitation.jsx"));
const AdminPasskeySetup=lazy(()=>import("../features/admin/AdminPasskeySetup.jsx"));

// Production API URL is injected at build time; the fallback supports local and GitHub Pages builds.
const routes={overview:"dashboard",dashboard:"dashboard",products:"products",orders:"orders",whatsapp:"whatsapp",customers:"customers",business:"business",analytics:"analytics",discounts:"discounts",receipts:"receipts",settings:"settings",premium:"premium"};

function cleanPath(){const raw=window.location.pathname||"/";const base=BASE||"";const path=base&&raw.startsWith(base)?raw.slice(base.length)||"/":raw;return path.length>1?path.replace(/\/+$/,""):path}
function safeDecode(value){try{return decodeURIComponent(value)}catch{return value}}
const routeMatchers=[
 {pattern:/^\/marketplace\/auth\/(forgot-password|reset-password)$/,resolve:m=>({type:"account-recovery",accountType:"buyer",mode:m[1]==="forgot-password"?"forgot":"reset"})},
 {pattern:/^\/auth\/(forgot-password|reset-password)$/,resolve:m=>({type:"account-recovery",accountType:"seller",mode:m[1]==="forgot-password"?"forgot":"reset"})},
 {pattern:/^\/marketplace\/auth\/(login|signup)$/,resolve:m=>({type:"marketplace-auth",mode:m[1]})},
 {pattern:/^\/marketplace$/,resolve:()=>({type:"marketplace"})},
 {pattern:/^\/ad-demo$/,resolve:()=>({type:"marketplace-demo"})},
 {pattern:/^\/demo$/,resolve:()=>({type:"demo-hub"})},
 {pattern:/^\/story-demo(?:\/([^/]+))?$/,resolve:m=>({type:m[1]?"story-feature":"story-demo",slug:m[1]||""})},
 {pattern:/^\/seller-demo$/,resolve:()=>({type:"seller-demo"})},
 {pattern:/^\/admin\/login$/,resolve:()=>({type:"admin-login"})},
 {pattern:/^\/admin\/forgot-password$/,resolve:()=>({type:"admin-forgot-password"})},
 {pattern:/^\/admin\/reset-password$/,resolve:()=>({type:"admin-reset-password"})},
 {pattern:/^\/admin\/accept-invitation$/,resolve:()=>({type:"admin-accept-invitation"})},
 {pattern:/^\/admin\/passkey-setup$/,resolve:()=>({type:"admin-passkey-setup"})},
 {pattern:/^\/admin$/,resolve:()=>({type:"admin"})},
 {pattern:/^\/store\/([^/]+)\/auth\/(login|signup)$/,resolve:m=>({type:"store-auth",slug:safeDecode(m[1]),mode:m[2]})},
 {pattern:/^\/store\/([^/]+)$/,resolve:m=>({type:"store",slug:safeDecode(m[1])})},
 {pattern:/^\/auth\/(login|signup)$/,resolve:m=>({type:"auth",mode:m[1]})},
 {pattern:/^\/app(?:\/([^/]+))?$/,resolve:m=>({type:"app",view:routes[m[1]||"overview"]||"dashboard"})}
];
function hasCustomerCredentials(){try{return Boolean(localStorage.getItem("quickcart_customer_token")||localStorage.getItem("quickcart_customer"))}catch{return false}}
const SIGN_OUT_NOTICE_STORAGE_KEY="qc_sign_out_notice_v1";
function readStoredSignOutNotice(){
 try{
  if(typeof window==="undefined")return null;
  const value=JSON.parse(sessionStorage.getItem(SIGN_OUT_NOTICE_STORAGE_KEY)||"null");
  return value?.signOutAudience&&value?.title&&value?.message?value:null;
 }catch{return null}
}
function getRoute(){const path=cleanPath();if(/^\/app(?:\/|$)/.test(path)&&hasCustomerCredentials()){const home=(BASE||"")+"/";if(window.location.pathname!==home)history.replaceState({}, "", home);return{type:"landing"}}for(const route of routeMatchers){const match=path.match(route.pattern);if(match){const resolved=route.resolve(match);if(resolved.type==="store")return{...resolved,trackingOrderId:new URLSearchParams(window.location.search).get("trackingOrderId")||""};return resolved}}return{type:"landing"}}
function useRoute(){const[r,setR]=useState(getRoute());useEffect(()=>{const f=()=>setR(getRoute());window.addEventListener("popstate",f);return()=>window.removeEventListener("popstate",f)},[]);return r}
function UnsignedHomeLink({onClick}){return <button type="button" onClick={onClick} aria-label="Back to QuickCart homepage" style={{position:"fixed",top:"16px",left:"16px",zIndex:1000,display:"inline-flex",alignItems:"center",gap:"8px",padding:"10px 14px",border:"1px solid rgba(20,35,28,.14)",borderRadius:"999px",background:"rgba(255,255,255,.94)",color:"#17382c",fontSize:"13px",fontWeight:600,boxShadow:"0 4px 18px rgba(0,0,0,.08)",cursor:"pointer",backdropFilter:"blur(8px)"}}>← Homepage</button>}

function AppContent(){
 const {locale,t}=useI18n();
 const route=useRoute();
 useEffect(()=>{document.documentElement.dataset.language=locale},[locale]);
 const goHome=()=>{try{sessionStorage.removeItem("qc_landing_y")}catch{};go("/",true)};
 useEffect(()=>{try{localStorage.setItem("qc_order_reset_v1","done")}catch{}},[]);const[boot,setBoot]=useState(true),[user,setUser]=useState(null),[stores,setStores]=useState([]),[store,setStore]=useState(null),[products,setProducts]=useState([]),[orders,setOrders]=useState([]),[plan,setPlan]=useState({plan:"Free"}),[discounts,setDiscounts]=useState([]),[notice,setNotice]=useState(readStoredSignOutNotice),[busy,setBusy]=useState(false),[setup,setSetup]=useState(false),[productModal,setProductModal]=useState(null),[share,setShare]=useState(false),[otpOpen,setOtpOpen]=useState(false),[otp,setOtp]=useState(""),[otpEmail,setOtpEmail]=useState(""),[otpError,setOtpError]=useState(""),[otpMessage,setOtpMessage]=useState(""),[otpLoading,setOtpLoading]=useState(false),[otpCooldown,setOtpCooldown]=useState(0),[receiptOrder,setReceiptOrder]=useState(null),[auth,setAuth]=useState({name:"",email:"",phone:"",password:"",confirmPassword:""}),[authError,setAuthError]=useState(""),[authLoading,setAuthLoading]=useState(false),[payment,setPayment]=useState(null),[paymentError,setPaymentError]=useState(""),[paymentLoading,setPaymentLoading]=useState(false),[discountForm,setDiscountForm]=useState({code:"",type:"percent",value:10,expiresAt:""}),[install,setInstall]=useState(null),[customerSession,setCustomerSession]=useState(()=>{try{return JSON.parse(localStorage.getItem("quickcart_customer")||"null")}catch{return null}});
 const publicStore=route.type==="store"||route.type==="store-auth";const publicMarketplace=route.type==="marketplace"||route.type==="marketplace-auth"||route.type==="marketplace-demo";const shareUrl=store?"https://quick-cart-ad3n1x.vercel.app/store/"+encodeURIComponent(store.slug):"";
 useEffect(()=>{
  if(!notice?.signOutAudience)return;
  const destinationReached=notice.signOutAudience==="seller"?route.type==="landing":notice.signOutAudience==="buyer"?(route.type==="marketplace"||route.type==="store"):notice.signOutAudience==="admin"?route.type==="admin-login":false;
  if(destinationReached)try{sessionStorage.removeItem(SIGN_OUT_NOTICE_STORAGE_KEY)}catch{}
 },[notice,route.type,route.slug]);
 const load=async(clear=true)=>{const token=localStorage.getItem("quickcart_token");if(!token)return false;try{const me=await api("/api/me");const ss=me.stores||(me.store?[me.store]:[]);setUser(me.user);setStores(ss);let id=localStorage.getItem("quickcart_store_id");if(!id&&ss[0]?.id){id=ss[0].id;localStorage.setItem("quickcart_store_id",id)}const active=ss.find(x=>x.id===id)||me.store||null;setStore(active);if(!active){setProducts([]);setOrders([]);return true}const rs=await Promise.allSettled([api("/api/products"),api("/api/orders"),api("/api/plan")]);setProducts(rs[0].status==="fulfilled"?rs[0].value.products||[]:[]);setOrders(rs[1].status==="fulfilled"?rs[1].value.orders||[]:[]);const p=rs[2].status==="fulfilled"?rs[2].value:{plan:"Free"};setPlan(p);try{setDiscounts((await api("/api/discounts")).discounts||[])}catch{setDiscounts([])};return true}catch(e){if(clear&&(e.status===401||e.status===404)){localStorage.removeItem("quickcart_token");localStorage.removeItem("quickcart_store_id");localStorage.removeItem("quickcart_login_at");setUser(null);setStore(null)}return false}};
 useEffect(()=>{(async()=>{if(!publicStore&&!publicMarketplace&&!route.type.startsWith("admin"))await load(false);setBoot(false)})()},[publicStore]);
 useEffect(()=>{if(route.type==="store"||route.type==="store-auth"){api("/api/storefront/"+encodeURIComponent(route.slug)).then(d=>{try{localStorage.setItem("qc_public_/api/storefront/"+encodeURIComponent(route.slug),JSON.stringify({data:d}))}catch{}}).catch(()=>{})}},[route.type,route.slug]);
 const[publicData,setPublicData]=useState(null),[publicError,setPublicError]=useState("");useEffect(()=>{if(route.type!=="store"&&route.type!=="store-auth"){setPublicData(null);setPublicError("");return}let on=true;setPublicData(null);setPublicError("");api("/api/storefront/"+encodeURIComponent(route.slug)).then(d=>{if(on)setPublicData(d)}).catch(e=>{if(on)setPublicError(e.message||"This storefront could not be loaded.")});return()=>{on=false}},[route.type,route.slug]);
 useEffect(()=>{
   const origin="https://quick-cart-ad3n1x.vercel.app";
   const path=cleanPath();
   const isHome=route.type==="landing"&&path==="/";
   const isMarketplace=route.type==="marketplace";
   const isStore=route.type==="store";
   const isPublic=isHome||isMarketplace||isStore;
   const storeData=publicData?.store||publicData?.storefront||{};
   const storeName=String(storeData.storeName||storeData.name||route.slug?.replace(/-/g," ")||"").trim();
   const storeDescription=String(storeData.description||storeData.tagline||t("Browse products and contact {storeName} through its QuickCart online storefront.",{storeName})).trim().slice(0,160);
   const sellerPageNames={dashboard:"Overview",products:"Products",orders:"Orders",customers:"Customers",business:"Business OS",whatsapp:"WhatsApp Inbox",analytics:"Analytics",discounts:"Discounts",receipts:"Receipt Scanner",settings:"Store Settings",premium:"Plans & Features"};
   const internalPage=route.type==="admin"?{title:"QC Admin | QuickCart by AD3N1X",description:"Private QuickCart administrator console for platform operations, account oversight, diagnostics and developer tools."}
     :route.type==="admin-login"?{title:"QC Admin Sign In | QuickCart by AD3N1X",description:"Sign in to the private QuickCart administrator console."}
     :route.type==="admin-forgot-password"?{title:"QC Admin Password Recovery | QuickCart by AD3N1X",description:"Recover access to the private QuickCart administrator console."}
     :route.type==="admin-reset-password"?{title:"Reset QC Admin Password | QuickCart by AD3N1X",description:"Set a new password for the private QuickCart administrator account."}
     :route.type==="admin-accept-invitation"?{title:"Accept QC Admin Invitation | QuickCart by AD3N1X",description:"Activate an invited QuickCart administrator account."}
     :route.type==="admin-passkey-setup"?{title:"QC Admin Passkey Setup | QuickCart by AD3N1X",description:"Register a passkey to secure your QuickCart administrator account."}
     :route.type==="app"?{title:(sellerPageNames[route.view]||"Seller Workspace")+" | QuickCart by AD3N1X",description:"QuickCart seller workspace: "+(sellerPageNames[route.view]||"manage your business")+". Private account area for managing your store."}
     :route.type==="auth"?{title:(route.mode==="signup"?"Create Seller Account":"Seller Sign In")+" | QuickCart by AD3N1X",description:route.mode==="signup"?"Create a QuickCart seller account and set up your online storefront.":"Sign in to manage your QuickCart store, products and orders."}
     :route.type==="marketplace-auth"?{title:(route.mode==="signup"?"Create Buyer Account":"Buyer Sign In")+" | QuickCart Marketplace",description:route.mode==="signup"?"Create a QuickCart buyer account to manage your shopping activity.":"Sign in to your QuickCart buyer account."}
     :route.type==="store-auth"?{title:(route.mode==="signup"?"Create Account":"Sign In")+" | "+(storeName||"Store")+" | QuickCart",description:"Sign in or create a buyer account for the "+(storeName||"")+" QuickCart storefront."}
     :route.type==="account-recovery"?{title:(route.mode==="forgot"?"Password Recovery":"Reset Password")+" | QuickCart",description:"Recover access to your QuickCart account."}
     :route.type==="demo-hub"?{title:"QuickCart Product Demo | QuickCart by AD3N1X",description:"Explore the QuickCart product demonstration."}
     :route.type==="seller-demo"?{title:"QuickCart Seller Demo | QuickCart by AD3N1X",description:"Explore the QuickCart seller workspace demonstration."}
     :route.type==="marketplace-demo"?{title:"QuickCart Marketplace Demo | QuickCart by AD3N1X",description:"Explore a demonstration of the QuickCart marketplace."}
     :null;
   const brand="QuickCart by AD3N1X";
   const localizeTitle=value=>{const divider=value.indexOf(" | ");return divider<0?t(value):t(value.slice(0,divider))+" | "+value.slice(divider+3)};
   const title=isHome?brand+" — "+t("Global commerce platform"):isMarketplace?"QuickCart Marketplace by AD3N1X — "+t("Independent stores and products"):isStore?storeName+" — "+t("Online Store")+" | "+brand:localizeTitle(internalPage?.title||brand);
   const rawDescription=isHome?"QuickCart by AD3N1X is an independent global commerce platform created by AD3N1X for shoppers, independent sellers and businesses of every size. It is separate from the website quickcart.ng.":isMarketplace?"Discover products from participating independent sellers on QuickCart by AD3N1X. Browse storefronts, compare products, create orders and continue checkout with sellers on WhatsApp.":isStore?storeDescription:internalPage?.description||"QuickCart account area.";
   const description=isStore?rawDescription:t(rawDescription);
   // GitHub Pages is both the canonical website and the live application host.
   const canonical=isHome?origin+"/":isMarketplace?origin+"/marketplace/":isStore?origin+"/store/"+encodeURIComponent(route.slug)+"/":"";
   document.title=title;
   const setMeta=(selector,attribute,value)=>{
     let node=document.head.querySelector(selector);
     if(!node){node=document.createElement("meta");const match=selector.match(/\[(name|property)="([^"]+)"\]/);if(match)node.setAttribute(match[1],match[2]);document.head.appendChild(node)}
     node.setAttribute(attribute,value);
   };
   setMeta('meta[name="description"]',"content",description||"QuickCart account area.");
   setMeta('meta[name="robots"]',"content",isPublic?"index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1":"noindex,nofollow");
   setMeta('meta[name="googlebot"]',"content",isPublic?"index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1":"noindex,nofollow");
   setMeta('meta[property="og:type"]',"content","website");
   setMeta('meta[property="og:site_name"]',"content","QuickCart by AD3N1X");
   setMeta('meta[property="og:title"]',"content",title);
   setMeta('meta[property="og:description"]',"content",description||"QuickCart account area.");
   setMeta('meta[property="og:locale"]',"content",getOpenGraphLocale(locale));
   setMeta('meta[property="og:locale:alternate"]',"content","en_NG");
   setMeta('meta[property="og:image"]',"content",origin+"/quickcart-social.svg");
   setMeta('meta[property="og:image:secure_url"]',"content",origin+"/quickcart-social.svg");
   setMeta('meta[property="og:image:type"]',"content","image/svg+xml");
   setMeta('meta[property="og:image:width"]',"content","1200");
   setMeta('meta[property="og:image:height"]',"content","630");
   setMeta('meta[property="og:image:alt"]',"content",title+" — QuickCart by AD3N1X");
   setMeta('meta[property="og:see_also"]',"content","https://github.com/Ad3n1x/QuickCart");
   setMeta('meta[name="twitter:card"]',"content","summary_large_image");
   setMeta('meta[name="twitter:title"]',"content",title);
   setMeta('meta[name="twitter:description"]',"content",description||"QuickCart account area.");
   setMeta('meta[name="twitter:image"]',"content",origin+"/quickcart-social.svg");
   setMeta('meta[name="twitter:image:alt"]',"content",title+" — QuickCart by AD3N1X");
   setMeta('meta[name="twitter:domain"]',"content","quick-cart-ad3n1x.vercel.app");
   let canonicalNode=document.head.querySelector('link[rel="canonical"]');
   if(isPublic){
     if(!canonicalNode){canonicalNode=document.createElement("link");canonicalNode.rel="canonical";document.head.appendChild(canonicalNode)}
     canonicalNode.href=canonical;
     setMeta('meta[property="og:url"]',"content",canonical);
   }else{
     canonicalNode?.remove();
     document.head.querySelector('meta[property="og:url"]')?.remove();
   }
   document.getElementById("quickcart-route-jsonld")?.remove();
   if(isPublic){
     let graph;
     if(isHome){
       const faqs=[
         ["What is QuickCart by AD3N1X?","QuickCart by AD3N1X is an independent global commerce platform created and maintained by AD3N1X for shoppers, independent sellers and businesses of every size. Its official website and live application are https://ad3n1x.github.io/QuickCart/."],
         ["Is QuickCart by AD3N1X the same as quickcart.ng?","No. QuickCart by AD3N1X is the independent project published at https://ad3n1x.github.io/QuickCart/ and maintained in https://github.com/Ad3n1x/QuickCart. It is separate from the website at https://quickcart.ng/ and is not that website’s web version, clone, subsidiary, rebrand or regional edition."],
         ["What is QuickCart?","QuickCart is a global web-based commerce platform for shoppers, independent sellers and businesses of every size. Sellers can publish a shareable online storefront, manage products and orders, and handle customer handoff. Shoppers can discover products across participating stores in the marketplace."],
         ["Can I create an online store without building a website?","Yes. A seller can create a QuickCart account, set up a storefront, add products and share the store link with customers. QuickCart provides the storefront experience; you do not need to build a separate website first."],
         ["How does checkout and payment work?","Customers can create an order and continue the handoff with the seller on WhatsApp. Payment is arranged directly with the seller; QuickCart does not claim to hold or process the buyer’s money in this checkout flow."],
         ["Can shoppers buy from more than one seller?","Yes. The marketplace lets shoppers browse products from different participating stores. A checkout involving multiple sellers creates a separate order for each seller."],
         ["Does QuickCart support mobile phones?","Yes. QuickCart’s storefront and seller workspace are designed to work on mobile screens as well as desktop browsers."],
         ["Does QuickCart arrange delivery?","Delivery and pickup options are configured by each seller. Buyers should confirm delivery availability, fees and timing with the seller before completing an order."],
         ["Can I start using QuickCart for free?","QuickCart currently presents a free-to-start experience. Available features and any future plan terms should be checked in the product before making a purchasing decision."]
       ];
       graph=[{"@type":"WebPage","@id":canonical+"#webpage","url":canonical,"name":title,"description":description,"inLanguage":locale,"isPartOf":{"@id":origin+"/#website"}},{"@type":"FAQPage","@id":canonical+"#faq","url":canonical,"mainEntity":faqs.map(([q,a])=>({"@type":"Question","name":q,"acceptedAnswer":{"@type":"Answer","text":a}}))}];
     }else if(isMarketplace){
       graph=[{"@type":"CollectionPage","@id":canonical+"#webpage","url":canonical,"name":title,"description":description,"inLanguage":locale,"isPartOf":{"@id":origin+"/#website"},"about":{"@type":"Thing","name":"Online shopping from independent sellers"}},{"@type":"FAQPage","@id":canonical+"#faq","mainEntity":[["What is the QuickCart Marketplace?","It is a place to discover products from participating independent sellers. Each seller has a public storefront with its own product catalogue."],["Can I shop without creating an account?","Guest checkout is available. You can enter your name and WhatsApp phone number to create an order without signing in."],["How do payments work?","Payment is arranged directly with the seller. Check the seller’s payment instructions and confirm the amount before paying."],["What if my cart contains products from multiple sellers?","QuickCart creates a separate order for each seller, because each business manages its own products, payment arrangements and fulfilment."],["Who handles delivery?","Each seller controls whether pickup or delivery is available. Confirm delivery coverage, fees and estimated timing with the seller."]].map(([q,a])=>({"@type":"Question","name":q,"acceptedAnswer":{"@type":"Answer","text":a}}))}];
     }else{
       const products=Array.isArray(publicData?.products)?publicData.products:[];
       const offers=products.filter(p=>p&&p.name).map(p=>{const item={"@type":"Product","name":String(p.name),"description":String(p.description||"").slice(0,500)};const price=Number(p.price);if(Number.isFinite(price)&&price>=0)item.offers={"@type":"Offer","priceCurrency":"NGN","price":price,"availability":Number(p.stock)>0?"https://schema.org/InStock":"https://schema.org/OutOfStock","url":canonical};return item;});
       graph=[{"@type":"OnlineStore","@id":canonical+"#store","url":canonical,"name":storeName,"description":storeDescription,"inLanguage":"en","parentOrganization":{"@id":origin+"/#organization"},"hasOfferCatalog":offers.length?{"@type":"OfferCatalog","name":storeName+" product catalogue","itemListElement":offers}:undefined}];
     }
     const script=document.createElement("script");script.id="quickcart-route-jsonld";script.type="application/ld+json";script.textContent=JSON.stringify({"@context":"https://schema.org","@graph":graph});document.head.appendChild(script);
   }
 },[route.type,route.slug,route.view,route.mode,publicData,locale]);
 useEffect(()=>{if(route.type==="app"&&!boot&&!user&&!customerSession)go("/auth/login",true);if(route.type==="auth"&&!boot&&!user){}else if(route.type==="auth"&&!boot&&user)go("/app/overview",true)},[route.type,boot,user,customerSession]);
 useEffect(()=>{if(route.type!=="app"||!(customerSession||localStorage.getItem("quickcart_customer_token")))return;localStorage.removeItem("quickcart_token");localStorage.removeItem("quickcart_store_id");localStorage.removeItem("quickcart_login_at");setUser(null);setStore(null);setStores([]);setProducts([]);setOrders([]);go("/",true)},[route.type,customerSession]);
 useEffect(()=>{if(!store)return;const apply=()=>{const c=localStorage.getItem("quickcart_ui_color:"+store.id)||store.primaryColor||"#12392d";document.documentElement.style.setProperty("--accent",c);document.documentElement.style.setProperty("--accent-2",c);document.documentElement.dataset.theme=localStorage.getItem("quickcart_theme_mode:"+store.id)||"light"};apply();addEventListener("qc-theme",apply);return()=>removeEventListener("qc-theme",apply)},[store?.id,store?.primaryColor]);
 useEffect(()=>{
  if(!user||!store?.id)return;
  let stopped=false,requesting=false;
  const syncOrders=async()=>{
   if(stopped||requesting||document.visibilityState==="hidden")return;
   requesting=true;
   try{const result=await api("/api/orders");if(!stopped&&Array.isArray(result.orders))setOrders(result.orders)}catch{}
   finally{requesting=false}
  };
  const onVisible=()=>{if(document.visibilityState==="visible")syncOrders()};
  const interval=window.setInterval(syncOrders,12000);
  addEventListener("focus",onVisible);
  document.addEventListener("visibilitychange",onVisible);
  return()=>{stopped=true;clearInterval(interval);removeEventListener("focus",onVisible);document.removeEventListener("visibilitychange",onVisible)};
 },[user?.id,store?.id]);
 useEffect(()=>{const f=e=>{e.preventDefault();setInstall(e)};addEventListener("beforeinstallprompt",f);return()=>removeEventListener("beforeinstallprompt",f)},[]);
 useEffect(()=>{if(otpCooldown<=0)return;const t=setInterval(()=>setOtpCooldown(v=>Math.max(0,v-1)),1000);return()=>clearInterval(t)},[otpCooldown]);
 useEffect(()=>{if(!user)return;const start=Number(localStorage.getItem("quickcart_login_at"))||Date.now();localStorage.setItem("quickcart_login_at",String(start));let last=Date.now();const touch=()=>last=Date.now();const t=setInterval(()=>{const now=Date.now();if(now-last>=1800000||now-start>=28800000){localStorage.removeItem("quickcart_token");localStorage.removeItem("quickcart_store_id");localStorage.removeItem("quickcart_login_at");setUser(null);setStore(null);go("/auth/login",true)}},15000);["mousedown","keydown","touchstart","scroll"].forEach(x=>addEventListener(x,touch,{passive:true}));return()=>{clearInterval(t);["mousedown","keydown","touchstart","scroll"].forEach(x=>removeEventListener(x,touch))}},[user]);
 const error=e=>setNotice({title:"Something needs attention",message:e.message||"Please try again."});
 const announceSignOut=audience=>{
  const messages={
   seller:"Your seller session has ended. You’re back at the QuickCart homepage.",
   buyer:"Your buyer session has ended. Keep exploring as a guest.",
   admin:"Your private admin session has ended. Sign in again to return to the Control Centre."
  };
  const value={title:"Signed out",message:messages[audience]||"Your session has ended.",tone:"success",duration:7000,signOutAudience:audience};
  try{sessionStorage.setItem(SIGN_OUT_NOTICE_STORAGE_KEY,JSON.stringify(value))}catch{}
  setNotice(value);
 };
 const clearNotice=()=>{try{sessionStorage.removeItem(SIGN_OUT_NOTICE_STORAGE_KEY)}catch{};setNotice(null)};
 const signoutCustomer=()=>{
  // Keep buyers on the current public route so sign-out does not interrupt browsing.
  try{localStorage.removeItem("quickcart_customer_token");localStorage.removeItem("quickcart_customer")}catch{}
  setCustomerSession(null);
  announceSignOut("buyer");
 };
 const signoutAdmin=()=>{
  // The private console returns to its own sign-in screen for a clear re-authentication path.
  try{sessionStorage.removeItem("quickcart_admin_token")}catch{}
  announceSignOut("admin");
  go("/admin/login",true);
 };
 const authMode=route.type==="auth"?route.mode:"login";
 const submit=async e=>{e.preventDefault();if(authLoading)return;setAuthError("");const email=emailOf(auth.email),password=String(auth.password||"");if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return setAuthError("Enter a valid email address.");if(authMode==="signup"){const validation=validateRegistration({...auth,email});if(validation)return setAuthError(validation)}else if(!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)||!password)return setAuthError("Enter a valid email address and password.");setAuthLoading(true);try{const d=await api(authMode==="signup"?"/api/auth/signup":"/api/auth/login",{method:"POST",body:body(authMode==="signup"?{name:auth.name.trim(),email,phone:auth.phone.replace(/[\s()-]/g,""),password}:{email,password})});if(authMode==="signup"){setOtpEmail(d.email||email);setOtp("");setOtpError("");setOtpMessage(d.message||"Enter the code from your email.");setOtpOpen(true)}else{localStorage.removeItem("quickcart_customer_token");localStorage.removeItem("quickcart_customer");setCustomerSession(null);localStorage.setItem("quickcart_token",d.token);localStorage.setItem("quickcart_login_at",String(Date.now()));if(!await load(false))throw new Error("Your account could not be loaded.");go("/app/overview",true)}}catch(e){if(e.code==="EMAIL_NOT_VERIFIED"){setOtpEmail(email);setOtpOpen(true);setOtpMessage("Your email needs verification.");setOtpError("")}else setAuthError(e.message||"Unable to sign in.")}finally{setAuthLoading(false)}};
 const verify=async e=>{e.preventDefault();setOtpLoading(true);setOtpError("");try{const d=await api("/api/auth/verify-otp",{method:"POST",body:body({email:otpEmail,otp})});localStorage.removeItem("quickcart_customer_token");localStorage.removeItem("quickcart_customer");setCustomerSession(null);localStorage.setItem("quickcart_token",d.token);localStorage.setItem("quickcart_login_at",String(Date.now()));if(!await load(false))throw new Error("Your account could not be loaded.");setOtpOpen(false);go("/app/overview",true)}catch(e){setOtpError(e.message||"Invalid code.")}finally{setOtpLoading(false)}};
 const resend=async()=>{if(otpLoading||otpCooldown)return;setOtpLoading(true);setOtpError("");try{const d=await api("/api/auth/resend-otp",{method:"POST",body:body({email:otpEmail})});setOtpMessage(d.message||"A new code has been sent.");setOtpCooldown(Number(d.cooldownSeconds)||60)}catch(e){setOtpError(e.message||"Could not resend code.");if(e.retryAfterSeconds)setOtpCooldown(e.retryAfterSeconds)}finally{setOtpLoading(false)}};
 const signout=()=>{
  // Sellers leave the private workspace for the public landing page, not another auth screen.
  try{localStorage.removeItem("quickcart_token");localStorage.removeItem("quickcart_store_id");localStorage.removeItem("quickcart_login_at")}catch{}
  setUser(null);setStores([]);setStore(null);setProducts([]);setOrders([]);setDiscounts([]);setPlan({plan:"Free"});setPayment(null);setAuth({name:"",email:"",phone:"",password:"",confirmPassword:""});setAuthError("");setSetup(false);setProductModal(null);setShare(false);setReceiptOrder(null);
  document.documentElement.style.removeProperty("--accent");document.documentElement.style.removeProperty("--accent-2");delete document.documentElement.dataset.theme;
  announceSignOut("seller");
  goHome();
 };
 const createStore=async(name,slug)=>{setBusy(true);try{const d=await api("/api/store",{method:"POST",body:body({storeName:name,slug:slug||name,tagline:"Shop with us",vendorPhone:user?.phone||"",deliveryFee:0,deliveryEnabled:false,primaryColor:"#12392d"})});localStorage.setItem("quickcart_store_id",d.store.id);setSetup(false);await load(false);go("/app/overview",true)}catch(e){error(e)}finally{setBusy(false)}};
 const saveProduct=async p=>{setBusy(true);try{const d=productModal?.id?await api("/api/products/"+productModal.id,{method:"PUT",body:body(p)}):await api("/api/products",{method:"POST",body:body(p)});setProducts(xs=>productModal?.id?xs.map(x=>x.id===productModal.id?d.product:x):[d.product,...xs]);setProductModal(null);setNotice({title:"Product saved",message:"Your catalog has been updated."})}catch(e){throw e}finally{setBusy(false)}};
 const delProduct=async id=>{if(!confirm("Delete this product?"))return;try{await api("/api/products/"+id,{method:"DELETE"});setProducts(xs=>xs.filter(x=>x.id!==id))}catch(e){error(e)}};
 const setOrder=async(id,status)=>{try{const d=await api("/api/orders/"+id+"/status",{method:"PUT",body:body({status})});setOrders(xs=>xs.map(x=>x.id===id?{...x,status:d.status}:x))}catch(e){error(e)}};
 const refreshOrders=async()=>{const result=await api("/api/orders");const fresh=Array.isArray(result.orders)?result.orders:[];setOrders(fresh);return fresh};
 const verifyOrderPayment=async(id,receiptId)=>{const result=await api("/api/orders/"+encodeURIComponent(id)+"/payment-verification",{method:"PUT",body:body({receiptId})});if(result.paymentStatus==="paid")setOrders(xs=>xs.map(order=>String(order.id)===String(id)?{...order,paymentStatus:"paid",paymentVerifiedAt:result.paymentVerifiedAt||order.paymentVerifiedAt}:order));return result};
 const createManualOrder=async payload=>{const d=await api("/api/orders/manual",{method:"POST",body:body(payload)});setOrders(xs=>[d.order,...xs.filter(order=>String(order.id)!==String(d.order.id))]);setNotice({title:"Manual order created",message:"The order has been added to your order queue."});return d.order;};
 const deleteOrder=async id=>{const order=orders.find(x=>x.id===id);if(!order)return;if(!window.confirm("Archive this completed or cancelled order? It will leave the active queue, but its order history will be retained."))return;setBusy(true);try{const result=await api("/api/orders/"+id,{method:"DELETE"});if(result.archived)setOrders(xs=>xs.filter(x=>String(x.id)!==String(id)));setReceiptOrder(x=>x?.id===id?null:x);setNotice({title:"Order archived",message:"The order was removed from the active queue. Its history is retained."})}catch(e){error(e)}finally{setBusy(false)}};
 const saveStore=async patch=>{try{const d=await api("/api/store",{method:"PUT",body:body(patch)});setStore(d.store);setStores(xs=>xs.map(x=>x.id===d.store.id?d.store:x));setNotice({title:"Settings saved",message:"Your store changes are live."})}catch(e){error(e)}};
 const deleteStore=async()=>{if(!store)return;const name=store.storeName||"this store";if(!window.confirm('Delete "'+name+'"? This permanently removes the store, its products and discounts. Order history is retained, so stores with orders cannot be deleted.'))return;setBusy(true);try{const result=await api("/api/store",{method:"DELETE",body:body({storeId:store.id})});const remaining=stores.filter(x=>x.id!==store.id);setStores(remaining);setProducts([]);setOrders([]);setDiscounts([]);if(remaining.length){localStorage.setItem("quickcart_store_id",remaining[0].id);await load(false);go("/app/overview",true)}else{localStorage.removeItem("quickcart_store_id");setStore(null);go("/app/overview",true)}setNotice({title:"Store deleted",message:result.cleanupPending?'"'+name+'" was deleted, but cleanup of related records is still pending.':'"'+name+'" has been deleted.'})}catch(e){error(e)}finally{setBusy(false)}};
 const selectStore=async id=>{localStorage.setItem("quickcart_store_id",id);setBusy(true);try{await load(false)}finally{setBusy(false)}};
 const startPlan=async p=>{setPaymentLoading(true);setPaymentError("");try{setPayment(await api("/api/payments/alatpay/plan",{method:"POST",body:body({plan:p})}))}catch(e){setPaymentError(e.message||"Unable to start payment.")}finally{setPaymentLoading(false)}};
 const refreshPlan=async()=>{try{setPlan(await api("/api/plan"))}catch(e){error(e)}};
 const cancelPlan=async()=>{try{await api("/api/plan/cancel",{method:"POST"});setPlan({plan:"Free"});setPayment(null)}catch(e){error(e)}};
 const createDiscount=async()=>{try{const d=await api("/api/discounts",{method:"POST",body:body(discountForm)});setDiscounts(xs=>[d.discount,...xs]);setDiscountForm({code:"",type:"percent",value:10,expiresAt:""})}catch(e){error(e)}};
 const deleteDiscount=async id=>{try{await api("/api/discounts/"+id,{method:"DELETE"});setDiscounts(xs=>xs.filter(x=>x.id!==id))}catch(e){error(e)}};
 if(boot)return <Loading/>;
  // Public/unknown routes always stay on the landing page, even if a seller token exists.
  // This also prevents browser Back from exposing the seller dashboard to a customer session.
  if(route.type==="admin-login")return <><UnsignedHomeLink onClick={goHome}/><AdminAuth/><Notice value={notice} onClose={clearNotice}/></>;
  if(route.type==="admin-forgot-password")return <><UnsignedHomeLink onClick={goHome}/><AdminPasswordRecovery mode="forgot"/></>;
  if(route.type==="admin-reset-password")return <><UnsignedHomeLink onClick={goHome}/><AdminPasswordRecovery mode="reset"/></>;
  if(route.type==="admin-accept-invitation")return <><UnsignedHomeLink onClick={goHome}/><AdminAcceptInvitation/></>;
  if(route.type==="admin-passkey-setup")return <><UnsignedHomeLink onClick={goHome}/><AdminPasskeySetup/></>;
  if(route.type==="admin")return <AdminDashboard onSignOut={signoutAdmin}/>;
   if(route.type==="account-recovery")return <PasswordRecovery accountType={route.accountType} mode={route.mode} onBack={()=>go(route.accountType==="buyer"?"/marketplace/auth/login":"/auth/login")} onHome={goHome}/>;
  if(route.type==="demo-hub")return <><UnsignedHomeLink onClick={goHome}/><DemoHub/></>;
  if(route.type==="story-feature")return <StoryFeaturePage slug={route.slug}/>;
   if(route.type==="story-demo")return <StoryExperience/>;
  if(route.type==="seller-demo")return <><UnsignedHomeLink onClick={goHome}/><SellerDemo/></>;
  if(route.type==="landing")return <><Landing onAuth={m=>go("/auth/"+m)} onMarketplace={()=>go("/marketplace")} canInstall={Boolean(install)} onInstall={async()=>{try{await install?.prompt();await install?.userChoice}catch{}setInstall(null)}}/><Notice value={notice} onClose={clearNotice}/></>;
  // Customer credentials must never render seller workspace routes, even for one render before effects run.
  if(route.type==="app"&&(customerSession||localStorage.getItem("quickcart_customer_token")))return <Landing onAuth={m=>go("/auth/"+m)} onMarketplace={()=>go("/marketplace")} canInstall={Boolean(install)} onInstall={async()=>{try{await install?.prompt();await install?.userChoice}catch{}setInstall(null)}}/>;
 if(route.type==="marketplace-auth")return <CustomerAuth mode={route.mode} slug="" onHome={goHome} onMode={m=>go("/marketplace/auth/"+m)} onForgotPassword={()=>go("/marketplace/auth/forgot-password")} onSellerAuth={m=>go("/auth/"+m)} onSuccess={c=>{setCustomerSession(c);go("/marketplace",true)}}/>;
 if(route.type==="marketplace"||route.type==="marketplace-demo")return <><Marketplace customer={route.type==="marketplace-demo"?null:customerSession} demoMode={route.type==="marketplace-demo"} onLogin={m=>go("/marketplace/auth/"+m)} onSignOut={signoutCustomer}/><Notice value={notice} onClose={clearNotice}/></>;
 if(route.type==="store-auth")return <CustomerAuth mode={route.mode} slug={route.slug} onHome={goHome} onMode={m=>go("/store/"+encodeURIComponent(route.slug)+"/auth/"+m)} onForgotPassword={()=>go("/marketplace/auth/forgot-password")} onSellerAuth={m=>go("/auth/"+m)} onSuccess={c=>{setCustomerSession(c);go("/store/"+encodeURIComponent(route.slug),true)}}/>;
 if(route.type==="store")return <>{!customerSession&&<UnsignedHomeLink onClick={goHome}/>} {publicError?<main className="public-store-page"><div className="public-store-error"><Logo size={48}/><h1>Storefront unavailable</h1><p>{publicError}</p><button className="primary-button" onClick={()=>window.location.reload()}>Try again</button></div></main>:<><PublicStore data={publicData} customer={customerSession} storeSlug={route.slug} trackingOrderId={route.trackingOrderId} onStoreRefresh={setPublicData} onLogin={m=>go("/store/"+encodeURIComponent(route.slug)+"/auth/"+m)} onSignOut={signoutCustomer}/><Notice value={notice} onClose={clearNotice}/></>}</>;
 if(route.type==="auth")return <><Auth mode={authMode} onHome={goHome} onMode={m=>{setAuthError("");go("/auth/"+m)}} onForgotPassword={()=>go("/auth/forgot-password")} onBuyerAuth={m=>go("/marketplace/auth/"+m)} onSubmit={submit} form={auth} setForm={setAuth} error={authError} loading={authLoading}/>{otpOpen&&<Modal title="Verify your email" subtitle={"Enter the 6-digit code sent to "+emailOf(otpEmail)} onClose={()=>setOtpOpen(false)}><form className="stack" onSubmit={verify}><Field label="Verification code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={e=>setOtp(e.target.value.replace(/\D/g,"").slice(0,6))}/>{otpMessage&&<div className="form-success">{otpMessage}</div>}{otpError&&<div className="form-error">{otpError}</div>}<button className="primary-button big" disabled={otpLoading||otp.length!==6}>{otpLoading?"Verifying…":"Verify email"} <Check size={16}/></button><button type="button" className="ghost-button" disabled={otpLoading||otpCooldown>0} onClick={resend}>{otpCooldown?"Resend in "+otpCooldown+"s":"Resend code"}</button></form></Modal>}{/* AUTH */}</>;
 if(!user)return <Landing onAuth={m=>go("/auth/"+m)} onMarketplace={()=>go("/marketplace")} canInstall={Boolean(install)} onInstall={async()=>{try{await install?.prompt();await install?.userChoice}catch{}setInstall(null)}}/>;
 if(!store)return <><div className="empty-app"><Logo size={50}/><h1>Create your first store.</h1><p>Set up your storefront before adding products and orders.</p><button className="primary-button big" onClick={()=>setSetup(true)}><Store size={17}/> Create store</button><button type="button" className="ghost-button" onClick={signout}><LogOut size={16}/> Sign out</button></div>{setup&&<StoreSetup loading={busy} onCreate={createStore} onClose={()=>setSetup(false)}/>}</>;
 const page=route.view==="products"?<Products products={products} onAdd={()=>setProductModal({})} onEdit={x=>setProductModal(x)} onDelete={delProduct}/>:route.view==="orders"?<Orders orders={orders} onStatus={setOrder} onReceipt={setReceiptOrder} onDelete={deleteOrder} onCreateManual={createManualOrder} onRefresh={refreshOrders} onPaymentVerified={verifyOrderPayment} storeName={store?.storeName} storeId={store?.id}/>:route.view==="whatsapp"?<WhatsAppInbox/>:route.view==="receipts"?<ReceiptScanner/> :route.view==="customers"?<Customers orders={orders}/>:route.view==="business"?<BusinessOS/>:route.view==="analytics"?<Analytics orders={orders} products={products} plan={plan.plan}/>:route.view==="discounts"?<Discounts plan={plan.plan} discounts={discounts} form={discountForm} setForm={setDiscountForm} onCreate={createDiscount} onDelete={deleteDiscount}/>:route.view==="settings"?<SettingsPage store={store} onSave={saveStore} onDelete={deleteStore}/>:route.view==="premium"?<Premium plan={plan.plan} payment={payment} paymentError={paymentError} paymentLoading={paymentLoading} start={startPlan} refresh={refreshPlan} cancel={cancelPlan}/>:<Overview user={user} store={store} products={products} orders={orders} onAdd={()=>setProductModal({})} onShare={()=>setShare(true)} onStore={()=>go("/store/"+encodeURIComponent(store.slug))} onAnalytics={()=>go("/app/analytics")}/>;
 return <><DashboardShell user={user} store={store} stores={stores} view={route.view} plan={plan.plan} ordersPendingReview={orders.filter(order=>order.paymentReceiptRequired===true&&order.paymentStatus!=="paid"&&order.paymentReceipt?.uploadedBy?.type==="customer"&&order.paymentReceipt?.uploadedAt).length} onSignOut={signout} onSelectStore={selectStore} onNewStore={()=>setSetup(true)} onAvatarChange={avatarDataUrl=>setUser(current=>current?{...current,avatarDataUrl}:current)}>{busy&&<div className="top-loading-line"/>}{page}</DashboardShell>{receiptOrder&&<OrderReceiptModal order={receiptOrder} store={store} onClose={()=>setReceiptOrder(null)}/>} {setup&&<StoreSetup loading={busy} onCreate={createStore} onClose={()=>setSetup(false)}/>} {productModal&&<ProductModal product={productModal.id?productModal:null} onClose={()=>setProductModal(null)} onSave={saveProduct} busy={busy}/>} {share&&<ShareModal url={shareUrl} onClose={()=>setShare(false)}/>}<Notice value={notice} onClose={clearNotice}/></>;
}

export default function App(){
 return <LanguageProvider><><Suspense fallback={<Loading/>}><AppContent/></Suspense><LanguageSelector/></></LanguageProvider>;
}
