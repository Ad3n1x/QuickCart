#!/usr/bin/env node
/**
 * Check the live SPF, DKIM and DMARC records for the storefront domain.
 *
 *   node scripts/check-email-auth.mjs --domain quick-cart-ad3n1x.vercel.app --selector brevo
 *
 * Exits non-zero when a record is missing or permissive, so a weekly workflow can
 * fail loudly and open a tracking issue. Nothing here is guessed: it reports what
 * DNS actually answers and prints the exact record to add.
 */
import { Resolver } from "node:dns/promises";
import process from "node:process";
import { assessEmailAuth, parseDkim, parseDmarc, parseSpf } from "../server/src/services/email-auth.js";

function argument(name, fallback = "") {
  const index = process.argv.indexOf("--" + name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const domain = argument("domain", process.env.EMAIL_DOMAIN || "quick-cart-ad3n1x.vercel.app");
const selector = argument("selector", process.env.DKIM_SELECTOR || "brevo");
const resolver = new Resolver({ timeout: 8000, tries: 2 });

async function txt(name) {
  try {
    return await resolver.resolveTxt(name);
  } catch (error) {
    if (["ENOTFOUND", "ENODATA", "SERVFAIL", "ETIMEOUT"].includes(error?.code)) return [];
    throw error;
  }
}

const [apexTxt, dmarcTxt, dkimTxt] = await Promise.all([
  txt(domain),
  txt("_dmarc." + domain),
  txt(selector + "._domainkey." + domain)
]);

const report = assessEmailAuth({
  domain,
  spf: parseSpf(apexTxt),
  dmarc: parseDmarc(dmarcTxt),
  dkim: parseDkim(dkimTxt, { selector })
});

console.log(JSON.stringify({ checkedAt: new Date().toISOString(), ...report }, null, 2));

// An unowned sender domain is a product decision, not a DNS mistake: nothing in
// this zone can be published. Report it as a warning and let the workflow's issue
// carry the decision, instead of a weekly red build nobody can fix in DNS.
if (report.ownership !== "owned") {
  console.error("::warning::Mail leaves as " + domain + " (" + report.ownership + " domain). SPF, DKIM and DMARC cannot be published here; see the run summary for the two ways forward.");
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import("node:fs");
  const lines = [
    "### Email authentication: " + report.grade,
    "",
    "| Record | Status | Detail |",
    "| --- | --- | --- |",
    "| Domain | " + report.ownership + " | " + domain + " |",
    "| SPF | " + (report.spf.valid ? "ok" : "action needed") + " | " + (report.spf.record || "none published") + " |",
    "| DKIM | " + (report.dkim.valid ? "ok" : "action needed") + " | selector " + selector + " |",
    "| DMARC | " + (report.dmarc.valid ? "ok" : "action needed") + " | p=" + report.dmarc.policy + (report.dmarc.hasRua ? ", reporting on" : ", no reporting") + " |",
    ""
  ];
  if (report.actions.length) {
    lines.push("**What to publish**");
    for (const action of report.actions) lines.push("- " + action);
    lines.push("");
  }
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
}

if (!report.ok) {
  for (const problem of report.problems) console.error("::error::" + problem);
  for (const action of report.actions) console.error("::notice::" + action);
  // Exit 2 distinguishes "the zone is wrong and can be fixed" from "the sender
  // domain is not ours to authenticate", so the workflow can report each honestly.
  process.exit(report.ownership === "owned" ? 1 : 2);
}
console.log("SPF, DKIM and DMARC are all published and enforced for " + domain + ".");
