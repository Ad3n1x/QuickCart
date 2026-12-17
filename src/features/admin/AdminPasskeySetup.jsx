import React,{useState} from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { api } from "../../lib/api.js";
import { body } from "../../lib/json.js";
import { Logo } from "../../components/common/SharedUI.jsx";
import { go } from "../../lib/navigation.js";
import { Fingerprint,ShieldCheck } from "lucide-react";
import "../../styles/admin.css";

export default function AdminPasskeySetup(){
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[done,setDone]=useState(false),[recoveryCodes,setRecoveryCodes]=useState([]),[copyMessage,setCopyMessage]=useState("");
 const setup=async()=>{
  if(busy)return;setBusy(true);setError("");
  try{
   const options=await api("/api/admin/auth/passkeys/registration/options",{method:"POST",body:body({})});
   const credential=await startRegistration({optionsJSON:options.options});
   const result=await api("/api/admin/auth/passkeys/registration/verify",{method:"POST",body:body({challengeId:options.challengeId,response:credential})});
   setRecoveryCodes(result.recoveryCodes||[]);
   sessionStorage.removeItem("quickcart_admin_token");
   setDone(true);
  }catch(e){setError(e.message||"Passkey registration failed. Use a supported browser and authenticator, then retry.");}
  finally{setBusy(false)}
 };
 const copyRecoveryCodes=async()=>{try{await navigator.clipboard.writeText(recoveryCodes.join("\n"));setCopyMessage("Recovery codes copied. Store them somewhere private and offline.")}catch{setCopyMessage("Copy was blocked. Select and copy the codes manually.")}};
 return <main className="admin-auth-page"><section className="admin-auth-card"><div className="admin-auth-brand"><Logo size={46}/><span>QUICKCART <b>CONTROL CENTRE</b></span></div><div className="admin-auth-icon"><Fingerprint size={25}/></div><span className="admin-eyebrow">REQUIRED SECURITY SETUP</span><h1>{done?"Passkey registered":"Protect your administrator account"}</h1>{done?<><p className="admin-auth-copy">Your passkey is registered. Save these recovery codes offline. Each code works once and can restore access if you lose your passkey. They will not be shown again.</p>{recoveryCodes.length>0&&<><div className="admin-recovery-codes">{recoveryCodes.map(code=><code key={code}>{code}</code>)}</div><button type="button" className="admin-dev-secondary" onClick={copyRecoveryCodes}>Copy recovery codes</button>{copyMessage&&<p className="admin-auth-copy" role="status">{copyMessage}</p>}</>}<button className="admin-dev-primary" onClick={()=>go("/admin/login",true)}>Continue to sign in</button></>:<><p className="admin-auth-copy">Before you can use the administrator console, register a passkey with device verification such as biometrics or your device PIN. This temporary session can only register a passkey.</p>{error&&<p className="admin-auth-error" role="alert">{error}</p>}<button className="admin-dev-primary" onClick={setup} disabled={busy}>{busy?"Waiting for authenticator…":"Register passkey"} <ShieldCheck size={17}/></button></>}<button className="admin-auth-back" onClick={()=>{sessionStorage.removeItem("quickcart_admin_token");go("/admin/login",true)}}>Cancel and return to sign in</button></section></main>;
}
