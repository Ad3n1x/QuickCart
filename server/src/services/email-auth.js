/**
 * Email authentication: SPF, DKIM and DMARC.
 *
 * QuickCart sends verification codes, password resets, order updates and
 * administrator invitations. None of those are safe if anyone can send mail as
 * the domain: a forged reset email is an account takeover, and a missing DMARC
 * policy is what makes the forgery easy. The provider configures DKIM, but the
 * DNS records are the owner's, so the only way to know they are right is to look.
 *
 * This module turns DNS answers into a verdict with concrete actions. It performs
 * no lookups itself so it can be tested against fixed records, and the DNS client
 * in `scripts/check-email-auth.mjs` stays a thin shell.
 */

// Domains the product is hosted on rather than owns. Publishing SPF, DKIM or DMARC
// for these is impossible: the platform controls the zone. Checking them is how a
// mail-authentication gate becomes permanent noise, so they are recognised
// explicitly and reported as an unowned sender domain instead.
const PLATFORM_DOMAINS = ["vercel.app", "github.io", "netlify.app", "onrender.com", "herokuapp.com"];
// Free mailbox providers authenticate their own users. Mail sent from one is
// protected by that provider's records, but it cannot carry the product's brand.
const FREEMAIL_DOMAINS = ["gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com", "icloud.com", "proton.me", "protonmail.com", "yandex.com", "aol.com"];

/** @returns {"owned"|"platform"|"freemail"} */
export function domainOwnership(domain = "") {
  const value = String(domain).trim().toLowerCase();
  if (!value) return "platform";
  if (value === "localhost" || value.startsWith("localhost:")) return "platform";
  if (PLATFORM_DOMAINS.some(suffix => value === suffix || value.endsWith("." + suffix))) return "platform";
  if (FREEMAIL_DOMAINS.includes(value)) return "freemail";
  return "owned";
}

const PERMISSIVE_ALL = /(^|\s)\+all(\s|$)/i;
const SOFT_ALL = /(^|\s)~all(\s|$)/i;
const HARD_ALL = /(^|\s)-all(\s|$)/i;
const NEUTRAL_ALL = /(^|\s)\?all(\s|$)/i;
const SPF_LOOKUP_MECHANISMS = /(^|\s)(include:|a(?::|$)|mx(?::|$)|ptr(?::|$)|exists:|redirect=)/gi;

/** Flatten TXT answers, which arrive as arrays of chunks. */
export function flattenTxt(answers = []) {
  return (answers || [])
    .map(entry => (Array.isArray(entry) ? entry.join("") : String(entry || "")))
    .map(record => record.trim())
    .filter(Boolean);
}

export function parseSpf(answers = []) {
  const records = flattenTxt(answers).filter(record => /^v=spf1(\s|$)/i.test(record));
  if (records.length > 1) {
    return { present: true, valid: false, record: records[0], extra: records.length - 1, problems: ["more than one SPF record is published; receivers treat that as a permanent error"] };
  }
  if (!records.length) return { present: false, valid: false, record: "", extra: 0, problems: ["no SPF record is published"] };
  const record = records[0];
  const problems = [];
  const lookups = (record.match(SPF_LOOKUP_MECHANISMS) || []).length;
  if (permissive(record)) problems.push("the SPF record ends in +all, which authorises every sender on the internet");
  if (!HARD_ALL.test(record) && !SOFT_ALL.test(record)) problems.push("the SPF record has no -all or ~all qualifier, so unauthorised senders are not marked");
  if (lookups > 10) problems.push("the SPF record causes " + lookups + " DNS lookups, above the limit of 10");
  return { present: true, valid: problems.length === 0, record, lookups, extra: 0, problems };
}

function permissive(record) { return PERMISSIVE_ALL.test(record) || NEUTRAL_ALL.test(record); }

export function parseDmarc(answers = []) {
  const records = flattenTxt(answers).filter(record => /^v=DMARC1(\s*;|\s*$)/i.test(record));
  if (!records.length) {
    return { present: false, policy: "none", record: "", problems: ["no DMARC record is published at _dmarc, so receivers have no instruction for forged mail"] };
  }
  const record = records[0];
  const policy = (record.match(/\bp\s*=\s*(none|quarantine|reject)\b/i) || [, "none"])[1].toLowerCase();
  const subdomainPolicy = (record.match(/\bsp\s*=\s*(none|quarantine|reject)\b/i) || [])[1] || null;
  const hasRua = /\brua\s*=/.test(record);
  const pct = Number((record.match(/\bpct\s*=\s*(\d{1,3})/) || [])[1] || 100);
  const problems = [];
  if (policy === "none") problems.push("DMARC policy is p=none, which reports forgeries but does not block them");
  if (!hasRua) problems.push("DMARC has no rua= reporting address, so nobody is told about forgeries");
  if (pct < 100) problems.push("DMARC applies to only " + pct + "% of mail");
  return { present: true, valid: problems.length === 0, policy, subdomainPolicy, pct, hasRua, record, problems };
}

export function parseDkim(answers = [], { selector = "brevo" } = {}) {
  const records = flattenTxt(answers).filter(record => /v=DKIM1/i.test(record) || /(^|;)\s*p=/.test(record));
  if (!records.length) {
    return { present: false, selector, problems: ["no DKIM key is published for selector " + selector] };
  }
  const record = records[0];
  const key = (record.match(/(^|;)\s*p\s*=\s*([A-Za-z0-9+/=]+)/) || [])[2] || "";
  const revoked = /(^|;)\s*p\s*=\s*(;|$)/.test(record);
  const problems = [];
  if (revoked || !key) problems.push("the DKIM record has an empty key, which means the selector is revoked");
  if (key && key.length < 100) problems.push("the DKIM public key looks truncated (" + key.length + " characters)");
  return { present: true, valid: problems.length === 0, selector, keyLength: key.length, problems };
}

/**
 * @param {{domain: string, spf: object, dmarc: object, dkim: object}} input
 */
export function assessEmailAuth({ domain = "", spf = {}, dmarc = {}, dkim = {} } = {}) {
  const ownership = domainOwnership(domain);
  const problems = [
    ...(spf.problems || []),
    ...(dmarc.problems || []),
    ...(dkim.problems || [])
  ];
  // An unowned domain cannot be authenticated by us, so the missing records are not
  // a mistake to fix in this zone — they are a decision to make about the sender.
  const ok = problems.length === 0;
  const actions = [];
  if (ownership === "platform") {
    actions.push("Move the sending address to a domain you control and set EMAIL_DOMAIN to it: " + (domain || "the current domain") + " is hosted by a platform, so SPF, DKIM and DMARC cannot be published for it");
  } else if (ownership === "freemail") {
    actions.push("Mail currently leaves as " + domain + ", which is authenticated by that provider rather than by QuickCart. Use a domain you own if branded mail matters");
  }
  // Advice to publish records is only meaningful in a zone we control.
  if (ownership === "owned") {
    if (!spf.present) actions.push("Publish one TXT record at the apex: v=spf1 include:spf.brevo.com -all");
    else if (!spf.valid) actions.push("Correct the apex SPF record so it ends in -all and stays within 10 lookups");
    if (!dmarc.present) actions.push("Publish a TXT record at _dmarc: v=DMARC1; p=none; rua=mailto:dmarc@" + domain + " — then move p to quarantine, then reject");
    else if (dmarc.policy === "none") actions.push("Move DMARC from p=none to p=quarantine once the reports look clean, then to p=reject");
    if (!dkim.present) actions.push("Copy the DKIM selector and key from the mail provider's dashboard into DNS");
  }
  return {
    ok,
    domain,
    ownership,
    grade: ok ? "pass" : problems.length > 2 ? "fail" : "partial",
    spf: { present: Boolean(spf.present), valid: Boolean(spf.valid), record: spf.record || "", problems: spf.problems || [] },
    dkim: { present: Boolean(dkim.present), valid: Boolean(dkim.valid), selector: dkim.selector || "", problems: dkim.problems || [] },
    dmarc: { present: Boolean(dmarc.present), policy: dmarc.policy || "none", hasRua: Boolean(dmarc.hasRua), problems: dmarc.problems || [] },
    problems,
    actions
  };
}
