import React,{useEffect,useRef,useState} from "react";
import { Check,ChevronLeft,Download,Menu,Package,Settings,ShoppingBag,Store,Tag,TrendingUp,X } from "lucide-react";
import { Logo } from "../../components/common/SharedUI.jsx";
import { BASE } from "../../lib/navigation.js";
import {fmt,formatNumber} from "../../lib/format.js";
import {useI18n} from "../../lib/i18n.js";
import "../../styles/landing-navigation.css";

const LANDING_SCROLL_KEY="qc_landing_y";
const HOME_HREF=(BASE||"")+"/";
const MARKETPLACE_HREF=(BASE||"")+"/marketplace";
const LIVE_DEMO_HREF=(BASE||"")+"/story-demo";
const isPlainLeftClick=event=>event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey;

const FEATURES=[
 ["Storefronts","Create a branded store and share one memorable link.",Store],
 ["Products","Manage price, stock, variants and images.",Package],
 ["Orders","Track orders from new to delivered.",ShoppingBag],
 ["Analytics","See revenue, orders and product performance.",TrendingUp],
 ["Discounts","Create promotional codes on eligible plans.",Tag],
 ["Settings","Control branding, theme, delivery and payment details.",Settings]
];
const STEPS=[
 ["01","Create your account","Sign up and verify your email."],
 ["02","Add your products","Set prices, stock and details."],
 ["03","Share and sell","Send your store link to customers."]
];
const FAQS=[
 ["What is QuickCart by AD3N1X?","QuickCart by AD3N1X is a commerce platform for everyone: shoppers, independent sellers and businesses of every size. It also gives small businesses practical tools to create storefronts, manage products and handle orders."],
 ["Is QuickCart by AD3N1X the same as quickcart.ng?","No. QuickCart by AD3N1X is a separate project maintained in the Ad3n1x/QuickCart repository. It is not a web version, clone, subsidiary, rebrand or regional edition of the website quickcart.ng."],
 ["What is QuickCart?","QuickCart is a web-based commerce platform for shoppers, independent sellers and businesses of every size, with practical tools that help small businesses sell and grow. Sellers can publish a shareable online storefront, manage products and orders, and track fulfilment progress. Shoppers can discover products across participating stores in the marketplace."],
 ["Can I create an online store without building a website?","Yes. A seller can create a QuickCart account, set up a storefront, add products and share the store link with customers. QuickCart provides the storefront experience; you do not need to build a separate website first."],
 ["How does checkout and payment work?","Customers can place an order through a seller’s storefront or the Marketplace, then follow seller progress in secure order tracking. Payment is arranged directly with each seller; QuickCart does not claim to hold or process buyer funds in this checkout flow."],
 ["Can shoppers buy from more than one seller?","Yes. The marketplace lets shoppers browse products from different participating stores. A checkout involving multiple sellers creates a separate order for each seller."],
 ["Does QuickCart support mobile phones?","Yes. QuickCart’s storefront and seller workspace are designed to work on mobile screens as well as desktop browsers."],
 ["Does QuickCart arrange delivery?","Delivery and pickup options are configured by each seller. Buyers should confirm delivery availability, fees and timing with the seller before completing an order."],
 ["Can I start using QuickCart for free?","QuickCart currently presents a free-to-start experience. Available features and any future plan terms should be checked in the product before making a purchasing decision."]
];

function Landing({onAuth,onMarketplace,canInstall,onInstall}){
 const{t,intlLocale}=useI18n();
 const[menuOpen,setMenuOpen]=useState(false);
 const navRef=useRef(null),menuToggleRef=useRef(null);
 useEffect(()=>{
  try{
   history.scrollRestoration="manual";
   const y=Number(sessionStorage.getItem(LANDING_SCROLL_KEY)||0);
   if(y)requestAnimationFrame(()=>scrollTo(0,y));
  }catch{}
  const save=()=>{try{sessionStorage.setItem(LANDING_SCROLL_KEY,String(Math.round(window.scrollY)))}catch{}};
  addEventListener("pagehide",save);
  addEventListener("beforeunload",save);
  return()=>{removeEventListener("pagehide",save);removeEventListener("beforeunload",save)};
 },[]);
 useEffect(()=>{
  if(!menuOpen)return;
  const closeOnEscape=event=>{
   if(event.key!=="Escape")return;
   event.preventDefault();
   setMenuOpen(false);
   menuToggleRef.current?.focus();
  };
  const closeOnOutsidePointer=event=>{
   if(!navRef.current?.contains(event.target))setMenuOpen(false);
  };
  document.addEventListener("keydown",closeOnEscape);
  document.addEventListener("pointerdown",closeOnOutsidePointer);
  return()=>{
   document.removeEventListener("keydown",closeOnEscape);
   document.removeEventListener("pointerdown",closeOnOutsidePointer);
  };
 },[menuOpen]);
 const closeMenu=()=>setMenuOpen(false);
 const handleHomeClick=event=>{
  if(!isPlainLeftClick(event))return;
  event.preventDefault();
  closeMenu();
  try{
   sessionStorage.removeItem(LANDING_SCROLL_KEY);
   const homePath=HOME_HREF;
   if(window.location.pathname!==homePath||window.location.search||window.location.hash)history.replaceState(history.state||{},"",homePath);
  }catch{}
  window.scrollTo({top:0,behavior:"smooth"});
 };
 const handleSectionClick=(event,id)=>{
  if(!isPlainLeftClick(event))return;
  const wasOpen=menuOpen;
  closeMenu();
  if(wasOpen)requestAnimationFrame(()=>document.getElementById(id)?.focus({preventScroll:true}));
 };
 const handleMarketplaceClick=event=>{
  if(!isPlainLeftClick(event))return;
  if(typeof onMarketplace!=="function"){closeMenu();return}
  event.preventDefault();
  closeMenu();
  onMarketplace();
 };
 const handleAuth=mode=>{closeMenu();onAuth?.(mode)};
 return <div className="landing-redesign" data-no-localize>
  <a className="landing-skip-link" href="#landing-main-content">{t("Skip to main content")}</a>
  <nav ref={navRef} className="landing-primary-nav" aria-label={t("Primary navigation")}>
   <a className="landing-primary-brand" href={HOME_HREF} aria-label={t("QuickCart homepage")} onClick={handleHomeClick}>
    <span className="landing-primary-logo" aria-hidden="true"><Logo size={36}/></span>
    <span className="landing-primary-brand-name" translate="no">QuickCart</span>
    <span className="landing-primary-credit"><span>{t("by")}</span> <span translate="no">AD3N1X</span></span>
   </a>
   <div id="landing-primary-links" className={"landing-primary-links"+(menuOpen?" is-open":"")}>
    <a className="landing-primary-link" href={LIVE_DEMO_HREF} onClick={closeMenu}>{t("Live demo")}</a>
    <a className="landing-primary-link" href="#features" onClick={event=>handleSectionClick(event,"features")}>{t("Features")}</a>
    <a className="landing-primary-link" href="#how" onClick={event=>handleSectionClick(event,"how")}>{t("How it works")}</a>
    <a className="landing-primary-link" href="#faq" onClick={event=>handleSectionClick(event,"faq")}>{t("FAQ")}</a>
    <a className="landing-primary-link" href={MARKETPLACE_HREF} onClick={handleMarketplaceClick}>{t("Marketplace")}</a>
   </div>
   <div className="landing-primary-actions">
    <button type="button" className="ghost-button landing-sign-in" onClick={()=>handleAuth("login")}>{t("Sign in")}</button>
    <button type="button" className="primary-button landing-get-started" onClick={()=>handleAuth("signup")}>{t("Get started")}</button>
    <button ref={menuToggleRef} type="button" className="landing-menu-toggle" aria-label={t(menuOpen?"Close navigation menu":"Open navigation menu")} aria-expanded={menuOpen} aria-controls="landing-primary-links" onClick={()=>setMenuOpen(open=>!open)}>
     {menuOpen?<X size={18} aria-hidden="true"/>:<Menu size={18} aria-hidden="true"/>}
    </button>
   </div>
  </nav>
  <main id="landing-main-content" className="landing-main-content" tabIndex={-1}>
   <section className="landing-hero">
    <div className="landing-copy">
     <span className="eyebrow">{t("SELLING ONLINE, SIMPLIFIED")}</span>
     <h1>{t("Turn your audience into a real storefront.")}</h1>
     <p>{t("Build a mobile-first store, manage products and orders, and give every customer a clear path from cart to secure order tracking.")}</p>
     <div className="landing-actions">
      <button type="button" className="primary-button big" onClick={()=>handleAuth("signup")}>{t("Create my store")} <ChevronLeft size={17} style={{transform:"rotate(180deg)"}} aria-hidden="true"/></button>
      <a className="ghost-button big" href="#features" onClick={event=>handleSectionClick(event,"features")}>{t("Explore features")}</a>
      <a className="ghost-button big" href={MARKETPLACE_HREF} onClick={handleMarketplaceClick}>{t("Explore marketplace")}</a>
     </div>
     {canInstall&&<button type="button" className="landing-install" onClick={onInstall}><Download size={16} aria-hidden="true"/> {t("Install QuickCart")}</button>}
     <div className="landing-proof"><span><Check size={14} aria-hidden="true"/> {t("Mobile-first")}</span><span><Check size={14} aria-hidden="true"/> {t("Secure order tracking")}</span><span><Check size={14} aria-hidden="true"/> {t("Free to start")}</span></div>
    </div>
    <div className="landing-preview">
     <div className="preview-window">
      <div className="preview-bar" aria-hidden="true"><i/><i/><i/></div>
      <div className="preview-shell">
       <aside aria-hidden="true"><div className="preview-brand"><Logo size={29}/><strong translate="no">QuickCart</strong></div>{["Overview","Products","Orders","Analytics"].map(label=><span key={label} className={label==="Overview"?"active":""}>{t(label)}</span>)}</aside>
       <div className="preview-main">
        <span className="eyebrow">{t("ILLUSTRATIVE DASHBOARD PREVIEW")}</span>
        <h3>{t("Good to see you.")}</h3>
        <p>{t("Sample interface preview. Figures shown here are illustrative, not live customer or sales data.")}</p>
        <div className="preview-stats"><div><small>{t("Revenue")}</small><strong>{fmt(128500,intlLocale)}</strong></div><div><small>{t("Orders")}</small><strong>{formatNumber(42,intlLocale)}</strong></div><div><small>{t("Products")}</small><strong>{formatNumber(18,intlLocale)}</strong></div></div>
        <div className="preview-order"><b>{t("Recent orders")}</b><span>{t("View all")}</span><div><strong translate="no">Amaka</strong><span>{fmt(18000,intlLocale)}</span></div><div><strong translate="no">David</strong><span>{fmt(24500,intlLocale)}</span></div></div>
       </div>
      </div>
     </div>
    </div>
   </section>
   <section className="landing-section" id="features" tabIndex={-1}>
    <div className="section-heading"><span className="eyebrow">{t("BUILT FOR SELLERS")}</span><h2>{t("Everything you need to sell simply.")}</h2><p>{t("One workspace from product listing through customer orders.")}</p></div>
    <div className="feature-grid">{FEATURES.map(([title,description,Icon])=><article key={title}><div className="feature-icon"><Icon size={18}/></div><h3>{t(title)}</h3><p>{t(description)}</p></article>)}</div>
   </section>
   <section className="landing-section" id="how" tabIndex={-1}>
    <div className="section-heading"><span className="eyebrow">{t("HOW IT WORKS")}</span><h2>{t("From idea to checkout in three steps.")}</h2></div>
    <div className="steps-grid">{STEPS.map(([number,title,description])=><article key={number}><b>{formatNumber(Number(number),intlLocale).padStart(2,formatNumber(0,intlLocale))}</b><h3>{t(title)}</h3><p>{t(description)}</p></article>)}</div>
   </section>
   <section className="landing-cta">
    <div><span className="eyebrow">{t("READY WHEN YOU ARE")}</span><h2>{t("Give your social audience somewhere better to buy.")}</h2></div>
    <button type="button" className="primary-button big" onClick={()=>handleAuth("signup")}>{t("Start selling")}</button>
   </section>
   <section className="landing-section" id="faq" tabIndex={-1}>
    <div className="section-heading"><span className="eyebrow">{t("QUICKCART FAQ")}</span><h2>{t("Clear answers for sellers and shoppers.")}</h2></div>
    <div className="faq-grid">{FAQS.map(([question,answer])=><details key={question}><summary>{t(question)}<span aria-hidden="true">+</span></summary><p>{t(answer)}</p></details>)}</div>
   </section>
  </main>
  <footer className="landing-footer">
   <a className="landing-footer-home" href={HOME_HREF} aria-label={t("QuickCart homepage")} onClick={handleHomeClick}><span aria-hidden="true"><Logo size={30}/></span><strong translate="no">QuickCart</strong></a>
   <small className="landing-footer-summary">{t("Commerce for everyone, with practical tools that help small businesses sell and grow.")}</small>
   <nav className="landing-footer-nav" aria-label={t("Footer navigation")}>
    <a href={LIVE_DEMO_HREF}>{t("Live demo")}</a>
    <a href="#features" onClick={event=>handleSectionClick(event,"features")}>{t("Features")}</a>
    <a href="#how" onClick={event=>handleSectionClick(event,"how")}>{t("How it works")}</a>
    <a href="#faq" onClick={event=>handleSectionClick(event,"faq")}>{t("FAQ")}</a>
    <a href={MARKETPLACE_HREF} onClick={handleMarketplaceClick}>{t("Marketplace")}</a>
   </nav>
   <div className="landing-footer-meta">
    <small className="dev-credit">{t("Designed & developed by")} <strong translate="no">AD3N1X</strong></small>
    <small>{t("QuickCart by AD3N1X is an independent project, separate from quickcart.ng.")} <a href="https://github.com/Ad3n1x/QuickCart">{t("View source")}</a> · <a href="https://ad3n1x.github.io/QuickCart/faq.html">{t("Product identity FAQ")}</a></small>
   </div>
  </footer>
 </div>;
}

export default Landing;
