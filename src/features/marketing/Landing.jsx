import React,{useEffect,useRef,useState} from "react";
import { Check,ChevronLeft,Download,Menu,Package,Settings,ShoppingBag,Store,Tag,TrendingUp,X } from "lucide-react";
import { Logo } from "../../components/common/SharedUI.jsx";
import { BASE } from "../../lib/navigation.js";
import {fmt} from "../../lib/format.js";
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
 ["What is QuickCart?","QuickCart is a web-based commerce platform for shoppers, independent sellers and businesses of every size, with practical tools that help small businesses sell and grow. Sellers can publish a shareable online storefront, manage products and orders, and handle customer handoff. Shoppers can discover products across participating stores in the marketplace."],
 ["Can I create an online store without building a website?","Yes. A seller can create a QuickCart account, set up a storefront, add products and share the store link with customers. QuickCart provides the storefront experience; you do not need to build a separate website first."],
 ["How does checkout and payment work?","Customers can create an order, then send a buyer-initiated WhatsApp handoff to QuickCart’s shared inbox. The order reference and buyer phone help QuickCart route it to the right store; the seller’s own number is not the checkout destination. Payment is arranged directly with the seller; QuickCart does not claim to hold or process the buyer’s money in this checkout flow."],
 ["Can shoppers buy from more than one seller?","Yes. The marketplace lets shoppers browse products from different participating stores. A checkout involving multiple sellers creates a separate order for each seller."],
 ["Does QuickCart support mobile phones?","Yes. QuickCart’s storefront and seller workspace are designed to work on mobile screens as well as desktop browsers."],
 ["Does QuickCart arrange delivery?","Delivery and pickup options are configured by each seller. Buyers should confirm delivery availability, fees and timing with the seller before completing an order."],
 ["Can I start using QuickCart for free?","QuickCart currently presents a free-to-start experience. Available features and any future plan terms should be checked in the product before making a purchasing decision."]
];

function Landing({onAuth,onMarketplace,canInstall,onInstall}){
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
 return <div className="landing-redesign">
  <a className="landing-skip-link" href="#landing-main-content">Skip to main content</a>
  <nav ref={navRef} className="landing-primary-nav" aria-label="Primary navigation">
   <a className="landing-primary-brand" href={HOME_HREF} aria-label="QuickCart homepage" onClick={handleHomeClick}>
    <span className="landing-primary-logo" aria-hidden="true"><Logo size={36}/></span>
    <span className="landing-primary-brand-name">QuickCart</span>
    <span className="landing-primary-credit"><span>by</span> AD3N1X</span>
   </a>
   <div id="landing-primary-links" className={"landing-primary-links"+(menuOpen?" is-open":"")}>
    <a className="landing-primary-link" href={LIVE_DEMO_HREF} onClick={closeMenu}>Live demo</a>
    <a className="landing-primary-link" href="#features" onClick={event=>handleSectionClick(event,"features")}>Features</a>
    <a className="landing-primary-link" href="#how" onClick={event=>handleSectionClick(event,"how")}>How it works</a>
    <a className="landing-primary-link" href="#faq" onClick={event=>handleSectionClick(event,"faq")}>FAQ</a>
    <a className="landing-primary-link" href={MARKETPLACE_HREF} onClick={handleMarketplaceClick}>Marketplace</a>
   </div>
   <div className="landing-primary-actions">
    <button type="button" className="ghost-button landing-sign-in" onClick={()=>handleAuth("login")}>Sign in</button>
    <button type="button" className="primary-button landing-get-started" onClick={()=>handleAuth("signup")}>Get started</button>
    <button ref={menuToggleRef} type="button" className="landing-menu-toggle" aria-label={menuOpen?"Close navigation menu":"Open navigation menu"} aria-expanded={menuOpen} aria-controls="landing-primary-links" onClick={()=>setMenuOpen(open=>!open)}>
     {menuOpen?<X size={18} aria-hidden="true"/>:<Menu size={18} aria-hidden="true"/>}
    </button>
   </div>
  </nav>
  <main id="landing-main-content" className="landing-main-content" tabIndex={-1}>
   <section className="landing-hero">
    <div className="landing-copy">
     <span className="eyebrow">SOCIAL COMMERCE, SIMPLIFIED</span>
     <h1>Turn your WhatsApp audience into a real storefront.</h1>
     <p>Build a mobile-first store, manage products and orders, and send checkout straight to WhatsApp.</p>
     <div className="landing-actions">
      <button type="button" className="primary-button big" onClick={()=>handleAuth("signup")}>Create my store <ChevronLeft size={17} style={{transform:"rotate(180deg)"}} aria-hidden="true"/></button>
      <a className="ghost-button big" href="#features" onClick={event=>handleSectionClick(event,"features")}>Explore features</a>
      <a className="ghost-button big" href={MARKETPLACE_HREF} onClick={handleMarketplaceClick}>Explore marketplace</a>
     </div>
     {canInstall&&<button type="button" className="landing-install" onClick={onInstall}><Download size={16} aria-hidden="true"/> Install QuickCart</button>}
     <div className="landing-proof"><span><Check size={14} aria-hidden="true"/> Mobile-first</span><span><Check size={14} aria-hidden="true"/> WhatsApp checkout</span><span><Check size={14} aria-hidden="true"/> Free to start</span></div>
    </div>
    <div className="landing-preview">
     <div className="preview-window">
      <div className="preview-bar" aria-hidden="true"><i/><i/><i/></div>
      <div className="preview-shell">
       <aside aria-hidden="true"><div className="preview-brand"><Logo size={29}/><strong>QuickCart</strong></div>{["Overview","Products","Orders","Analytics"].map(label=><span key={label} className={label==="Overview"?"active":""}>{label}</span>)}</aside>
       <div className="preview-main">
        <span className="eyebrow">ILLUSTRATIVE DASHBOARD PREVIEW</span>
        <h3>Good to see you.</h3>
        <p>Sample interface preview. Figures shown here are illustrative, not live customer or sales data.</p>
        <div className="preview-stats"><div><small>Revenue</small><strong>{fmt(128500)}</strong></div><div><small>Orders</small><strong>42</strong></div><div><small>Products</small><strong>18</strong></div></div>
        <div className="preview-order"><b>Recent orders</b><span>View all</span><div><strong>Amaka</strong><span>{fmt(18000)}</span></div><div><strong>David</strong><span>{fmt(24500)}</span></div></div>
       </div>
      </div>
     </div>
    </div>
   </section>
   <section className="landing-section" id="features" tabIndex={-1}>
    <div className="section-heading"><span className="eyebrow">BUILT FOR SELLERS</span><h2>Everything you need to sell simply.</h2><p>One workspace from product listing to customer handoff.</p></div>
    <div className="feature-grid">{FEATURES.map(([title,description,Icon])=><article key={title}><div className="feature-icon"><Icon size={18}/></div><h3>{title}</h3><p>{description}</p></article>)}</div>
   </section>
   <section className="landing-section" id="how" tabIndex={-1}>
    <div className="section-heading"><span className="eyebrow">HOW IT WORKS</span><h2>From idea to checkout in three steps.</h2></div>
    <div className="steps-grid">{STEPS.map(([number,title,description])=><article key={number}><b>{number}</b><h3>{title}</h3><p>{description}</p></article>)}</div>
   </section>
   <section className="landing-cta">
    <div><span className="eyebrow">READY WHEN YOU ARE</span><h2>Give your social audience somewhere better to buy.</h2></div>
    <button type="button" className="primary-button big" onClick={()=>handleAuth("signup")}>Start selling</button>
   </section>
   <section className="landing-section" id="faq" tabIndex={-1}>
    <div className="section-heading"><span className="eyebrow">QUICKCART FAQ</span><h2>Clear answers for sellers and shoppers.</h2></div>
    <div className="faq-grid">{FAQS.map(([question,answer])=><details key={question}><summary>{question}<span aria-hidden="true">+</span></summary><p>{answer}</p></details>)}</div>
   </section>
  </main>
  <footer className="landing-footer">
   <a className="landing-footer-home" href={HOME_HREF} aria-label="QuickCart homepage" onClick={handleHomeClick}><span aria-hidden="true"><Logo size={30}/></span><strong>QuickCart</strong></a>
   <small className="landing-footer-summary">Commerce for everyone, with practical tools that help small businesses sell and grow.</small>
   <nav className="landing-footer-nav" aria-label="Footer navigation">
    <a href={LIVE_DEMO_HREF}>Live demo</a>
    <a href="#features" onClick={event=>handleSectionClick(event,"features")}>Features</a>
    <a href="#how" onClick={event=>handleSectionClick(event,"how")}>How it works</a>
    <a href="#faq" onClick={event=>handleSectionClick(event,"faq")}>FAQ</a>
    <a href={MARKETPLACE_HREF} onClick={handleMarketplaceClick}>Marketplace</a>
   </nav>
   <div className="landing-footer-meta">
    <small className="dev-credit">Designed &amp; developed by <strong>AD3N1X</strong></small>
    <small>QuickCart by AD3N1X is an independent project, separate from quickcart.ng. <a href="https://github.com/Ad3n1x/QuickCart">View source</a> · <a href="https://ad3n1x.github.io/QuickCart/faq.html">Product identity FAQ</a></small>
   </div>
  </footer>
 </div>;
}

export default Landing;
