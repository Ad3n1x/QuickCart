(()=>{
 const localHost=location.hostname==="localhost"||location.hostname==="127.0.0.1";
 const arenaDevHost=location.hostname.endsWith(".e2b.app")&&!location.hostname.startsWith("4173-");
 const development=arenaDevHost||(localHost&&location.port!=="4173");
 const loaderUrl=document.currentScript?.src||location.href;
 const applicationBase=new URL("./",loaderUrl);
 const script=document.createElement("script");
 script.type="module";
 script.src=new URL(development?"src/static-page-localization.js":"assets/static-page-localization.js",applicationBase).href;
 script.onerror=()=>console.warn("QuickCart page language support could not be loaded.");
 document.head.append(script);
})();
