import React,{useState} from "react";
import { api } from "../../lib/api.js";
import { Logo } from "../../components/common/SharedUI.jsx";
import { go } from "../../lib/navigation.js";
import { ShieldCheck } from "lucide-react";

export default function AdminAcceptInvitation(){
 const params=new URLSearchParams(window.location.search);
 const token=params.get("token")||"";
 const [password,setPassword]=useState("");
 const [confirm,setConfirm]=useState("");
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [done,setDone]=useState(false);
 const submit=async event=>{
  event.preventDefault();setError("");
  if(!/^[a-f0-9]{64}$/i.test(token)){setError("This invitation link is invalid or has expired.");return}
  if(password.length<14||password.length>128){setError("Use a password between 14 and 128 characters.");return}
  if(password!==confirm){setError("The passwords do not match.");return}
  setBusy(true);
  try{await api("/api/admin/auth/accept-invitation",{method:"POST",body:JSON.stringify({token,password})});setDone(true)}
  catch(e){setError(e.message||"Unable to activate this account. Request a new invitation.");}
  finally{setBusy(false)}
 };
 return <main className="admin-gate"><section className="admin-gate-card"><Logo size={42}/><ShieldCheck size={28}/><h1>Join QuickCart administration</h1>{done?<><p>Your administrator account is active. Sign in to continue.</p><button onClick={()=>go("/admin/login",true)}>Go to administrator sign in</button></>:<form onSubmit={submit}><p>Set a strong password to activate your invited staff account. Your access is limited by the role assigned to you.</p><label htmlFor="admin-invite-password">Password</label><input id="admin-invite-password" type="password" autoComplete="new-password" minLength={14} maxLength={128} value={password} onChange={e=>setPassword(e.target.value)} required/><label htmlFor="admin-invite-confirm">Confirm password</label><input id="admin-invite-confirm" type="password" autoComplete="new-password" minLength={14} maxLength={128} value={confirm} onChange={e=>setConfirm(e.target.value)} required/>{error&&<p className="admin-auth-error" role="alert">{error}</p>}<button type="submit" disabled={busy||!token}>{busy?"Activating…":"Activate account"}</button></form>}<button className="admin-text-button" onClick={()=>go("/admin/login")}>Return to sign in</button></section></main>;
}
