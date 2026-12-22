import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Link2, LoaderCircle, RefreshCw, Unplug } from "lucide-react";
import { api } from "../../lib/api.js";
import "../../styles/whatsapp-connections.css";

function facebookOrigin(origin) {
  try {
    const hostname = new URL(origin).hostname.toLowerCase();
    return hostname === "facebook.com" || hostname.endsWith(".facebook.com");
  } catch {
    return false;
  }
}

function signupSession(message) {
  let payload = message?.data;
  if (typeof payload === "string") {
    try { payload = JSON.parse(payload); } catch { return null; }
  }
  if (!payload || typeof payload !== "object" || payload.type !== "WA_EMBEDDED_SIGNUP") return null;
  return payload;
}

function getSessionAssets(payload) {
  const data = payload?.data || {};
  const messageAccountIds = Array.isArray(data.messaging_account_ids)
    ? data.messaging_account_ids.filter(value => typeof value === "string" && value.trim()).map(value => value.trim())
    : [];
  const wabaId = messageAccountIds.length === 1 ? messageAccountIds[0] : "";
  return {
    signupEvent: String(payload?.event || ""),
    phoneNumberId: String(data.phone_number_id || ""),
    wabaId,
    businessId: String(data.business_id || ""),
    isOnBizApp: data.is_on_biz_app === true
  };
}

function ensureFacebookSdk(config) {
  if (!config?.appId || !config?.graphApiVersion) return Promise.reject(new Error("Meta Embedded Signup is not configured."));
  if (window.FB && window.__quickCartFacebookAppId === config.appId) return Promise.resolve(window.FB);
  if (window.__quickCartFacebookSdkPromise) return window.__quickCartFacebookSdkPromise;
  window.__quickCartFacebookSdkPromise = new Promise((resolve, reject) => {
    const init = () => {
      try {
        if (!window.FB) throw new Error("Meta's login service did not load. Please try again.");
        window.FB.init({ appId: config.appId, autoLogAppEvents: true, xfbml: false, version: config.graphApiVersion });
        window.__quickCartFacebookAppId = config.appId;
        resolve(window.FB);
      } catch (error) {
        window.__quickCartFacebookSdkPromise = null;
        reject(error);
      }
    };
    window.fbAsyncInit = init;
    let script = document.getElementById("quickcart-facebook-jssdk");
    if (script) {
      if (window.FB) init();
      return;
    }
    script = document.createElement("script");
    script.id = "quickcart-facebook-jssdk";
    script.async = true;
    script.defer = true;
    script.crossOrigin = "anonymous";
    script.src = "https://connect.facebook.net/en_US/sdk.js";
    script.onerror = () => {
      window.__quickCartFacebookSdkPromise = null;
      reject(new Error("Meta's login service could not be loaded. Check the network and try again."));
    };
    document.head.appendChild(script);
  });
  return window.__quickCartFacebookSdkPromise;
}

export default function WhatsAppConnectionSettings() {
  const [connection, setConnection] = useState(null);
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const activeFlow = useRef(null);
  const completeRef = useRef(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [nextConnection, nextConfig] = await Promise.all([
        api("/api/whatsapp/connection"),
        api("/api/whatsapp/embedded-signup/config")
      ]);
      setConnection(nextConnection);
      setConfig(nextConfig);
      setError("");
    } catch (loadError) {
      setError(loadError.message || "WhatsApp connection settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const finishConnection = useCallback(async () => {
    const flow = activeFlow.current;
    if (!flow || flow.submitting || !flow.code || !flow.session) return;
    const assets = getSessionAssets(flow.session);
    if (assets.signupEvent !== "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" || assets.isOnBizApp !== true) {
      flow.submitting = true;
      setBusy(false);
      setError("Meta did not confirm a WhatsApp Business app + API coexistence session. No number was connected.");
      return;
    }
    if (!assets.phoneNumberId || !assets.wabaId) {
      flow.submitting = true;
      setBusy(false);
      setError("Meta did not return exactly one WhatsApp Messaging account and phone number. Restart setup and select one seller number.");
      return;
    }
    flow.submitting = true;
    setBusy(true);
    setError("");
    setNotice("Verifying the Business app number and linking it to this seller inbox…");
    try {
      const result = await api("/api/whatsapp/connection", {
        method: "POST",
        body: JSON.stringify({
          code: flow.code,
          signupEvent: assets.signupEvent,
          isOnBizApp: assets.isOnBizApp,
          phoneNumberId: assets.phoneNumberId,
          wabaId: assets.wabaId,
          businessId: assets.businessId
        })
      });
      setConnection(result);
      setNotice("WhatsApp Business is connected. Meta is starting the one-time contact and eligible chat-history sync; keep the Business app open.");
      setConsent(false);
      await refresh();
    } catch (connectError) {
      setNotice("");
      setError(connectError.message || "WhatsApp could not be connected.");
    } finally {
      activeFlow.current = null;
      setBusy(false);
    }
  }, [refresh]);

  useEffect(() => { completeRef.current = finishConnection; }, [finishConnection]);

  useEffect(() => {
    const onMessage = event => {
      if (!facebookOrigin(event.origin)) return;
      const payload = signupSession(event);
      if (!payload) return;
      const flow = activeFlow.current;
      if (!flow) return;
      if (payload.event === "CANCEL") {
        activeFlow.current = null;
        setBusy(false);
        setNotice("");
        setError("WhatsApp setup was cancelled. Your existing connection was not changed.");
        return;
      }
      if (payload.event === "ERROR") {
        activeFlow.current = null;
        setBusy(false);
        setNotice("");
        setError("Meta could not complete WhatsApp setup. Review the selected number and Business Platform eligibility, then try again.");
        return;
      }
      if (payload.event === "FINISH" || payload.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") {
        flow.session = payload;
        if (!flow.code) setNotice("Signup is complete. Select Finish in Meta's window so the secure authorization code can be exchanged.");
        completeRef.current?.();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const connect = async () => {
    if (!config?.configured || !consent || busy) return;
    setBusy(true);
    setError("");
    setNotice("Opening Meta's secure WhatsApp Business setup…");
    activeFlow.current = { code: "", session: null, submitting: false };
    try {
      const facebook = await ensureFacebookSdk(config);
      facebook.login(response => {
        const flow = activeFlow.current;
        if (!flow) return;
        const code = response?.authResponse?.code;
        if (typeof code !== "string" || !code.trim()) {
          activeFlow.current = null;
          setBusy(false);
          setNotice("");
          setError("Meta did not return a setup code. If you finished the flow, try again and select Finish in Meta's window.");
          return;
        }
        flow.code = code.trim();
        completeRef.current?.();
      }, {
        config_id: config.configId,
        response_type: "code",
        override_default_response_type: true,
        extras: config.launchExtras || { version: "v5" }
      });
    } catch (launchError) {
      activeFlow.current = null;
      setBusy(false);
      setNotice("");
      setError(launchError.message || "Meta's setup could not be launched.");
    }
  };

  const disconnect = async () => {
    if (busy || !connection?.displayPhoneNumber) return;
    const confirmed = window.confirm("Remove QuickCart's local access to this WhatsApp number? This will not disconnect the number from Meta or the WhatsApp Business app. To offboard it from the Business Platform, use WhatsApp Business app settings.");
    if (!confirmed) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("/api/whatsapp/connection", { method: "DELETE" });
      setNotice("QuickCart access was removed. To disconnect the API from Meta, open WhatsApp Business app → Settings → Account → Business Platform → Disconnect Account.");
      await refresh();
    } catch (disconnectError) {
      setError(disconnectError.message || "WhatsApp could not be removed from QuickCart.");
    } finally {
      setBusy(false);
    }
  };

  const sync = connection?.sync;
  return <section className="panel whatsapp-connection-panel" aria-labelledby="whatsapp-connection-title">
    <div className="whatsapp-connection-header">
      <div><span className="eyebrow">SELLER INBOX NUMBER</span><h2 id="whatsapp-connection-title">WhatsApp Business app + API</h2><p className="muted">Connect one number per store using Meta's coexistence flow. Keep chatting in the WhatsApp Business app while QuickCart routes incoming messages and replies to this seller inbox.</p></div>
      <span className={connection?.connected ? "whatsapp-connection-badge connected" : "whatsapp-connection-badge"}>
        {connection?.connected ? <><CheckCircle2 size={15}/> Connected</> : <><AlertTriangle size={15}/> {connection?.status === "not_connected" || !connection?.status ? "Not connected" : "Action needed"}</>}
      </span>
    </div>

    {loading ? <div className="whatsapp-connection-loading"><LoaderCircle size={17} className="spin"/> Loading connection status…</div> : <>
      {connection?.displayPhoneNumber && <div className="whatsapp-connected-number"><span>Seller inbox number</span><strong>{connection.displayPhoneNumber}</strong>{connection.verifiedName&&<small>{connection.verifiedName}</small>}</div>}
      {connection?.connected && <div className="whatsapp-connection-details">
        <span>Connection: Business app + Cloud API coexistence</span>
        {connection.connectedAt&&<span>Connected {new Date(connection.connectedAt).toLocaleString()}</span>}
        {connection.tokenExpiresAt&&<span>Meta token expiry: {new Date(connection.tokenExpiresAt).toLocaleString()}</span>}
      </div>}
      {connection?.status === "reauthorization_required" && <div className="form-error" role="alert">This Meta authorization has expired. Reconnect the same Business app number to restore sending.</div>}
      {connection?.status === "partner_removed" && <div className="form-error" role="alert">Meta reports that QuickCart no longer has access to this number. Reconnect it to restore the inbox.</div>}
      {connection?.status === "account_offboarded" && <div className="form-note" role="status">Meta reports this number is no longer active on the Business Platform. Reconnect it after the seller completes coexistence setup again.</div>}

      {connection?.connected && <div className="whatsapp-sync-status" aria-live="polite">
        <b>One-time Business app data sync</b>
        <span>Contacts: {sync?.contacts || "not_requested"}</span>
        <span>Chat history: {connection.historySharingStatus === "declined" ? "not shared by the seller" : sync?.history || "not_requested"}{Number.isFinite(Number(connection.historyProgress)) ? ` · ${connection.historyProgress}%` : ""}</span>
        <small>Meta may send eligible contacts and up to 180 days of 1:1 chat history if the seller agrees in the Business app. History does not open a Cloud API reply window.</small>
      </div>}

      {!config?.configured && <div className="form-note" role="status">Meta Embedded Signup is not configured on the API service. The seller's store contact number and existing shared QuickCart flows remain unchanged.</div>}
      {config?.configured && !connection?.connected && <div className="whatsapp-coexistence-consent">
        <p>Meta will ask the seller to verify the existing WhatsApp Business app number and approve QuickCart's access. Contact and chat-history sharing is controlled in Meta's flow. The WhatsApp Business app remains available, but some linked devices may need to be paired again after onboarding.</p>
        <label><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)}/><span>I understand that this connects my existing WhatsApp Business app number to QuickCart's Cloud API inbox. I will review and approve the access and any data sync requested by Meta.</span></label>
        <button className="primary-button" type="button" disabled={!consent||busy} onClick={connect}>{busy?<><LoaderCircle size={16} className="spin"/> Connecting…</>:<><Link2 size={16}/> Connect with Meta</>}</button>
        <small>Use a WhatsApp Business app number (app version 2.24.17 or newer) and select exactly one number. Meta's v5 Embedded Signup verifies the coexistence status before QuickCart stores the connection.</small>
      </div>}
      {connection?.connected && <button type="button" className="ghost-button whatsapp-remove-connection" disabled={busy} onClick={disconnect}><Unplug size={15}/> Remove QuickCart access</button>}
    </>}
    {error&&<div className="form-error whatsapp-connection-alert" role="alert">{error}</div>}
    {notice&&<div className="form-success whatsapp-connection-alert" role="status">{notice}</div>}
    <button type="button" className="whatsapp-connection-refresh" disabled={loading||busy} onClick={refresh}><RefreshCw size={14}/> Refresh status</button>
  </section>;
}
