import test from "node:test";
import assert from "node:assert/strict";
import { assessEmailAuth, domainOwnership, flattenTxt, parseDkim, parseDmarc, parseSpf } from "../../server/src/services/email-auth.js";

/**
 * Password resets and administrator invitations are only as safe as the domain's
 * mail authentication: anyone who can send as the domain can phish an account
 * takeover. These tests pin how a DNS answer becomes a verdict, including the
 * permissive cases that look configured but protect nothing.
 */

const TXT = (...records) => records.map(record => [record]);

test("TXT answers are flattened from their chunk arrays", () => {
  assert.deepEqual(flattenTxt([["v=spf1 ", "include:spf.brevo.com -all"]]), ["v=spf1 include:spf.brevo.com -all"]);
  assert.deepEqual(flattenTxt([]), []);
});

test("a strict SPF record is accepted", () => {
  const spf = parseSpf(TXT("v=spf1 include:spf.brevo.com -all"));
  assert.equal(spf.present, true);
  assert.equal(spf.valid, true);
  assert.equal(spf.lookups, 1);
  assert.deepEqual(spf.problems, []);
});

test("a soft-fail SPF record is accepted but a +all record is not", () => {
  assert.equal(parseSpf(TXT("v=spf1 include:spf.brevo.com ~all")).valid, true);
  const open = parseSpf(TXT("v=spf1 +all"));
  assert.equal(open.valid, false);
  assert.match(open.problems.join(" "), /authorises every sender/);
  assert.match(open.problems.join(" "), /no -all or ~all/);
});

test("an SPF record with no qualifier and no record at all both fail", () => {
  assert.equal(parseSpf(TXT("v=spf1 include:spf.brevo.com")).valid, false);
  const missing = parseSpf([]);
  assert.equal(missing.present, false);
  assert.match(missing.problems.join(" "), /no SPF record/);
});

test("two SPF records are a permanent error, not a success", () => {
  const spf = parseSpf(TXT("v=spf1 include:spf.brevo.com -all", "v=spf1 include:other.example -all"));
  assert.equal(spf.valid, false);
  assert.equal(spf.extra, 1);
  assert.match(spf.problems.join(" "), /more than one SPF record/);
});

test("SPF lookups above ten are reported", () => {
  const mechanisms = Array.from({ length: 11 }, (_, index) => "include:" + index + ".example.com").join(" ");
  const spf = parseSpf(TXT("v=spf1 " + mechanisms + " -all"));
  assert.equal(spf.valid, false);
  assert.match(spf.problems.join(" "), /above the limit of 10/);
});

test("p=none is reported as unenforced even though the record exists", () => {
  const dmarc = parseDmarc(TXT("v=DMARC1; p=none; rua=mailto:dmarc@example.com"));
  assert.equal(dmarc.present, true);
  assert.equal(dmarc.valid, false);
  assert.equal(dmarc.policy, "none");
  assert.equal(dmarc.hasRua, true);
  assert.match(dmarc.problems.join(" "), /does not block/);
});

test("an enforcing DMARC policy with reporting is accepted, subdomain policy included", () => {
  const dmarc = parseDmarc(TXT("v=DMARC1; p=reject; sp=reject; rua=mailto:dmarc@example.com"));
  assert.equal(dmarc.valid, true);
  assert.equal(dmarc.policy, "reject");
  assert.equal(dmarc.subdomainPolicy, "reject");
});

test("a missing DMARC record is reported with the action to take", () => {
  const dmarc = parseDmarc([]);
  assert.equal(dmarc.present, false);
  const report = assessEmailAuth({ domain: "example.com", spf: parseSpf(TXT("v=spf1 -all")), dmarc, dkim: parseDkim([]) });
  assert.equal(report.ok, false);
  assert.ok(report.actions.some(action => action.includes("_dmarc")));
});

test("a published DKIM key is accepted and a revoked one is not", () => {
  const good = parseDkim(TXT("v=DKIM1; k=rsa; p=" + "A".repeat(300)), { selector: "brevo" });
  assert.equal(good.valid, true);
  assert.equal(good.keyLength, 300);
  const revoked = parseDkim(TXT("v=DKIM1; k=rsa; p="), { selector: "brevo" });
  assert.equal(revoked.valid, false);
  assert.match(revoked.problems.join(" "), /revoked/);
});

test("an absent DKIM selector names the selector in the action", () => {
  const dkim = parseDkim([], { selector: "mail" });
  assert.equal(dkim.present, false);
  const report = assessEmailAuth({ domain: "example.com", spf: parseSpf(TXT("v=spf1 -all")), dmarc: parseDmarc(TXT("v=DMARC1; p=reject; rua=mailto:a@example.com")), dkim });
  assert.equal(report.ok, false);
  assert.ok(report.actions.some(action => action.includes("DKIM")));
});

test("a fully configured domain passes with no actions", () => {
  const report = assessEmailAuth({
    domain: "example.com",
    spf: parseSpf(TXT("v=spf1 include:spf.brevo.com -all")),
    dmarc: parseDmarc(TXT("v=DMARC1; p=reject; rua=mailto:dmarc@example.com")),
    dkim: parseDkim(TXT("v=DKIM1; k=rsa; p=" + "A".repeat(300)))
  });
  assert.equal(report.ok, true);
  assert.equal(report.grade, "pass");
  assert.deepEqual(report.actions, []);
  assert.deepEqual(report.problems, []);
});

test("the verdict never echoes a key, only its length", () => {
  const key = "B".repeat(320);
  const report = assessEmailAuth({
    domain: "example.com",
    spf: parseSpf(TXT("v=spf1 -all")),
    dmarc: parseDmarc(TXT("v=DMARC1; p=reject; rua=mailto:a@example.com")),
    dkim: parseDkim(TXT("v=DKIM1; k=rsa; p=" + key))
  });
  assert.equal(JSON.stringify(report).includes(key), false);
});

test("a platform-hosted domain is recognised as one we cannot authenticate", () => {
  assert.equal(domainOwnership("quick-cart-ad3n1x.vercel.app"), "platform");
  assert.equal(domainOwnership("ad3n1x.github.io"), "platform");
  assert.equal(domainOwnership("api.onrender.com"), "platform");
  assert.equal(domainOwnership("quickcart.ng"), "owned");
  assert.equal(domainOwnership("gmail.com"), "freemail");
});

test("an unowned domain is reported as a sender decision, not a DNS fix in that zone", () => {
  const report = assessEmailAuth({
    domain: "quick-cart-ad3n1x.vercel.app",
    spf: parseSpf([]),
    dmarc: parseDmarc([]),
    dkim: parseDkim([])
  });
  assert.equal(report.ok, false);
  assert.equal(report.ownership, "platform");
  assert.match(report.actions.join(" "), /domain you control/);
  assert.doesNotMatch(report.actions.join(" "), /Publish one TXT record/, "advice for a zone we do not control is worse than none");
});

test("an owned domain keeps the record-level advice", () => {
  const report = assessEmailAuth({ domain: "quickcart.ng", spf: parseSpf([]), dmarc: parseDmarc([]), dkim: parseDkim([]) });
  assert.equal(report.ownership, "owned");
  assert.match(report.actions.join(" "), /v=spf1 include:spf\.brevo\.com -all/);
  assert.match(report.actions.join(" "), /_dmarc/);
});

test("a freemail sender is named as authenticated by its provider, not by us", () => {
  const report = assessEmailAuth({ domain: "gmail.com", spf: parseSpf([]), dmarc: parseDmarc([]), dkim: parseDkim([]) });
  assert.equal(report.ownership, "freemail");
  assert.match(report.actions.join(" "), /authenticated by that provider/);
});
