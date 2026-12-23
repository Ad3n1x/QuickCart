const API=import.meta.env.VITE_API_URL||"https://quickcart-api-f7x7.onrender.com";

async function api(path,options={}){
  const method=String(options.method||"GET").toUpperCase();
  const isAdminRequest=path.startsWith("/api/admin/");
  const isAdminLogin=path==="/api/admin/auth/login";
  const isAuthRequest=/^\/api\/(?:customer\/)?auth\//.test(path)||path==="/api/me"||isAdminLogin;
  const timeoutMs=isAuthRequest?60000:(path==="/api/whatsapp/public-config"?12000:path.startsWith("/api/storefront/")?20000:45000);
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    const isPublicStorefront=path.startsWith("/api/storefront/")||path==="/api/marketplace";
    const token=isAdminRequest?(isAdminLogin?null:sessionStorage.getItem("quickcart_admin_token")):(isPublicStorefront?null:localStorage.getItem("quickcart_token"));
    const storeId=isAdminRequest||isPublicStorefront?null:localStorage.getItem("quickcart_store_id");
    const r=await fetch(API+path,{...options,signal:controller.signal,headers:{Accept:"application/json","Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(storeId?{"X-Store-Id":storeId}:{}),...(options.headers||{})}});
    const raw=await r.text();let data={};try{data=raw?JSON.parse(raw):{}}catch{}
    if(!r.ok){const e=new Error(data.error||"Request failed.");e.status=r.status;e.code=data.code;e.retryAfterSeconds=data.retryAfterSeconds;e.details=data.details;e.quote=data.quote;throw e}
    return data
  }catch(e){
    if(!e?.status&&method==="GET"&&path.startsWith("/api/storefront/")){try{const c=JSON.parse(localStorage.getItem("qc_public_"+path)||"null");if(c?.data)return c.data}catch{}}
    if(e?.name==="AbortError"){
      const timeoutError=new Error(isAuthRequest?"The server is taking longer than usual to wake up. Please try signing in again in a moment.":"The request took too long to complete. Please try again.");
      timeoutError.code="REQUEST_TIMEOUT";
      throw timeoutError;
    }
    throw e
  }finally{clearTimeout(timer)}
}

export { api };
