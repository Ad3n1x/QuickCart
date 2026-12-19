import fs from "node:fs/promises";
import path from "node:path";
import { chromium, devices, webkit } from "@playwright/test";

const previewInput = process.env.PREVIEW_URL || "";
const reportDir = path.resolve("preview-web-report");
const allowedHost = "quick-cart-git-arena-8963dd64-quickcart-ad3n1x.vercel.app";
const preview = new URL(previewInput);

if (
  preview.protocol !== "https:" ||
  preview.hostname !== allowedHost ||
  preview.username ||
  preview.password ||
  preview.search ||
  preview.hash
) {
  throw new Error(`PREVIEW_URL must be the public HTTPS Vercel preview at https://${allowedHost}/`);
}

const personas = [
  {
    id: "tom",
    profile: "iPhone SE / Safari, English (UK), light theme",
    device: "iPhone SE",
    engine: webkit,
    locale: "en-GB",
    colorScheme: "light"
  },
  {
    id: "amelie",
    profile: "Pixel 7 / Chrome, French, dark theme",
    device: "Pixel 7",
    engine: chromium,
    locale: "fr-FR",
    colorScheme: "dark"
  },
  {
    id: "lena",
    profile: "iPhone 15 Pro Max / Safari, German, reduced motion",
    device: "iPhone 15 Pro Max",
    engine: webkit,
    locale: "de-DE",
    colorScheme: "light",
    reducedMotion: "reduce"
  },
  {
    id: "arjun",
    profile: "Galaxy S24 / Chrome, English (India), increased contrast",
    device: "Galaxy S24",
    engine: chromium,
    locale: "en-IN",
    colorScheme: "light",
    forcedColors: "active"
  }
];

const pages = [
  { route: "/", expectedHeading: "Turn your WhatsApp audience into a real storefront." },
  { route: "/marketplace", expectedHeading: "Find your next favourite thing." }
];
const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const cleanOneLine = (value) => String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
const markdownEscape = (value) => cleanOneLine(value)
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll("|", "\\|");
const commandEscape = (value) => String(value ?? "")
  .replaceAll("%", "%25")
  .replaceAll("\r", "%0D")
  .replaceAll("\n", "%0A")
  .replaceAll(":", "%3A")
  .replaceAll(",", "%2C");

function annotation(level, title, message) {
  console.log(`::${level} title=${commandEscape(title)}::${commandEscape(message)}`);
}

await fs.mkdir(reportDir, { recursive: true });
const results = [];

for (const persona of personas) {
  const device = devices[persona.device];
  if (!device) throw new Error(`Unknown Playwright device descriptor: ${persona.device}`);

  const browser = await persona.engine.launch({ headless: true });
  const { defaultBrowserType: _defaultBrowserType, ...deviceOptions } = device;
  const context = await browser.newContext({
    ...deviceOptions,
    locale: persona.locale,
    colorScheme: persona.colorScheme,
    reducedMotion: persona.reducedMotion ?? "no-preference",
    forcedColors: persona.forcedColors ?? "none",
    serviceWorkers: "block"
  });
  const personaResult = {
    id: persona.id,
    profile: persona.profile,
    browser: persona.engine === webkit ? "WebKit" : "Chromium",
    locale: persona.locale,
    colorScheme: persona.colorScheme,
    pages: [],
    issues: [],
    findings: [],
    blockedMutations: []
  };

  await context.route("**/*", async (route) => {
    const request = route.request();
    if (!safeMethods.has(request.method().toUpperCase())) {
      const requestUrl = new URL(request.url());
      personaResult.blockedMutations.push(`${request.method().toUpperCase()} ${requestUrl.origin}${requestUrl.pathname}`);
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });

  const page = await context.newPage();
  let currentRoute = "";
  page.on("pageerror", (error) => {
    personaResult.issues.push(`${currentRoute || "browser"}: uncaught page error: ${cleanOneLine(error.message)}`);
  });
  page.on("response", (response) => {
    const requestUrl = new URL(response.url());
    if (requestUrl.origin !== preview.origin || response.status() < 400) return;
    if (response.request().resourceType() === "document" || requestUrl.pathname.startsWith("/api/")) {
      personaResult.issues.push(`${currentRoute || "browser"}: HTTP ${response.status()} from ${requestUrl.pathname}`);
    }
  });

  try {
    for (const pageCheck of pages) {
      currentRoute = pageCheck.route;
      const response = await page.goto(new URL(pageCheck.route, preview.origin).href, {
        waitUntil: "domcontentloaded",
        timeout: 45_000
      });
      if (!response || response.status() >= 400) {
        personaResult.issues.push(`${pageCheck.route}: document navigation did not return a successful HTTP response`);
      }

      await page.getByRole("heading", { level: 1 }).first().waitFor({ state: "visible", timeout: 15_000 });
      if (pageCheck.route === "/marketplace") {
        await page.waitForFunction(
          () => !document.body.innerText.includes("Loading the marketplace"),
          undefined,
          { timeout: 12_000 }
        ).catch(() => {});
      }
      await page.waitForTimeout(500);

      const pageState = await page.evaluate(() => {
        const root = document.documentElement;
        const heading = document.querySelector("h1");
        const bodyText = document.body?.innerText ?? "";
        const links = Array.from(document.querySelectorAll("a[href]")).map((link) => ({
          label: link.innerText ?? "",
          href: link.getAttribute("href") ?? ""
        }));
        return {
          title: document.title,
          h1: heading?.innerText?.trim() ?? "",
          viewportWidth: root.clientWidth,
          contentWidth: root.scrollWidth,
          hasBodyText: bodyText.trim().length > 0,
          marketplaceStillLoading: bodyText.includes("Loading the marketplace"),
          productCardCount: document.querySelectorAll(".market-product-card").length,
          contactLinkCount: links.filter(({ label, href }) => /contact|support|help|mailto:|wa\.me|whatsapp/i.test(`${label} ${href}`)).length,
          legalLinkCount: links.filter(({ label, href }) => /privacy|terms|legal/i.test(`${label} ${href}`)).length
        };
      });
      const pageResult = { route: pageCheck.route, ...pageState };
      personaResult.pages.push(pageResult);

      if (!pageState.hasBodyText || !pageState.h1) {
        personaResult.issues.push(`${pageCheck.route}: page did not render readable main content`);
      }
      if (!pageState.h1.toLowerCase().includes(pageCheck.expectedHeading.toLowerCase())) {
        personaResult.issues.push(`${pageCheck.route}: unexpected main heading "${cleanOneLine(pageState.h1)}"`);
      }
      if (pageState.contentWidth > pageState.viewportWidth + 1) {
        personaResult.issues.push(`${pageCheck.route}: horizontal overflow (${pageState.contentWidth}px content in ${pageState.viewportWidth}px viewport)`);
      }
      if (pageCheck.route === "/marketplace" && pageState.marketplaceStillLoading) {
        personaResult.issues.push("/marketplace: loading indicator remained after waiting for the catalogue");
      }
      if (persona.id === "tom" && pageCheck.route === "/" && pageState.contactLinkCount === 0) {
        personaResult.findings.push({
          severity: "minor",
          message: "No direct contact, support, email, or WhatsApp link was visible from the public homepage."
        });
      }
      if (persona.id === "amelie" && pageCheck.route === "/marketplace" && pageState.productCardCount === 0) {
        personaResult.findings.push({
          severity: "observation",
          message: "The preview catalogue had no product cards to compare; this may reflect an unseeded preview, not a rendering defect."
        });
      }
      if (persona.id === "lena" && pageCheck.route === "/" && pageState.legalLinkCount === 0) {
        personaResult.findings.push({
          severity: "minor",
          message: "No visible terms, privacy, or legal link was found on the public homepage."
        });
      }

      const screenshotPath = path.join(reportDir, `${persona.id}-${pageCheck.route === "/" ? "home" : "marketplace"}.png`);
      await page.screenshot({ path: screenshotPath, fullPage: true, animations: "disabled" });
    }

    if (persona.id === "tom") {
      currentRoute = "/ navigation menu";
      await page.goto(new URL("/", preview.origin).href, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.getByRole("heading", { level: 1 }).first().waitFor({ state: "visible", timeout: 15_000 });
      const menu = page.getByRole("button", { name: "Open navigation menu", exact: true });
      await menu.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
      if (await menu.isVisible().catch(() => false)) {
        await menu.click();
        const closeMenu = page.getByRole("button", { name: "Close navigation menu", exact: true });
        if (!(await closeMenu.isVisible().catch(() => false)) || (await closeMenu.getAttribute("aria-expanded")) !== "true") {
          personaResult.issues.push("/: mobile navigation did not expose its expanded state");
        }
        for (const label of ["Features", "Marketplace"]) {
          if (!(await page.getByRole("button", { name: label, exact: true }).isVisible().catch(() => false))) {
            personaResult.issues.push(`/: mobile navigation did not expose the ${label} control`);
          }
        }
        await page.keyboard.press("Escape");
        const openMenu = page.getByRole("button", { name: "Open navigation menu", exact: true });
        if ((await openMenu.getAttribute("aria-expanded")) !== "false") {
          personaResult.issues.push("/: mobile navigation did not close on Escape");
        }
      } else {
        personaResult.issues.push("/: small-screen navigation trigger was not visible");
      }
    }

    if (persona.id === "arjun") {
      currentRoute = "/auth/signup CTA";
      await page.goto(new URL("/", preview.origin).href, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.getByRole("heading", { level: 1 }).first().waitFor({ state: "visible", timeout: 15_000 });
      const getStarted = page.getByRole("button", { name: "Get started", exact: true });
      await getStarted.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
      if (!(await getStarted.isVisible().catch(() => false))) {
        personaResult.issues.push("/: primary Get started action was not visible to the mobile persona");
      } else {
        await getStarted.click();
        await page.waitForURL((url) => url.pathname.endsWith("/auth/signup"), { timeout: 15_000 });
        await page.getByRole("heading", { name: "Create your seller account", exact: true }).waitFor({ state: "visible", timeout: 15_000 });
        const signupState = await page.evaluate(() => {
          const root = document.documentElement;
          return {
            h1: document.querySelector("h1")?.innerText?.trim() ?? "",
            viewportWidth: root.clientWidth,
            contentWidth: root.scrollWidth
          };
        });
        for (const label of ["Full name", "Email address"]) {
          if (!(await page.getByLabel(label).isVisible().catch(() => false))) {
            personaResult.issues.push(`/auth/signup: ${label} field was not visible`);
          }
        }
        if (!(await page.getByRole("textbox", { name: "WhatsApp number local number" }).isVisible().catch(() => false))) {
          personaResult.issues.push("/auth/signup: WhatsApp number input was not visible or accessible");
        }
        if (!(await page.getByRole("combobox", { name: "WhatsApp number country calling code" }).isVisible().catch(() => false))) {
          personaResult.issues.push("/auth/signup: WhatsApp country-code selector was not visible or accessible");
        }
        if (signupState.contentWidth > signupState.viewportWidth + 1) {
          personaResult.issues.push(`/auth/signup: horizontal overflow (${signupState.contentWidth}px content in ${signupState.viewportWidth}px viewport)`);
        }
        personaResult.pages.push({ route: "/auth/signup", ...signupState });
        await page.screenshot({ path: path.join(reportDir, "arjun-signup.png"), fullPage: true, animations: "disabled" });
      }
    }
  } catch (error) {
    personaResult.issues.push(`${currentRoute || "browser"}: ${cleanOneLine(error?.message || error)}`);
  } finally {
    await context.close();
    await browser.close();
  }

  if (personaResult.blockedMutations.length) {
    personaResult.issues.push(`blocked unexpected non-read-only request(s): ${personaResult.blockedMutations.join("; ")}`);
  }
  results.push(personaResult);
}

const issueCount = results.reduce((total, result) => total + result.issues.length, 0);
const findingCount = results.reduce((total, result) => total + result.findings.length, 0);
const summaryLines = [
  "# QuickCart PR preview — read-only web persona smoke test",
  "",
  `- Target: ${preview.origin}`,
  `- Source commit: ${process.env.QA_SOURCE_SHA || "unknown"}`,
  `- Run: ${process.env.QA_RUN_ID || "local"}`,
  "- Scope: four mobile-browser personas; homepage and marketplace; Tom checked the mobile menu; Arjun opened the seller sign-up page without filling or submitting it; all non-GET requests were blocked; no order or payment actions.",
  "",
  "| Persona | Browser / device | Locale | Pages checked | Test issues | Findings |",
  "|---|---|---|---:|---:|---:|"
];

for (const result of results) {
  const deviceDescription = personas.find((persona) => persona.id === result.id)?.profile ?? "unknown device";
  summaryLines.push(`| ${result.id} | ${markdownEscape(deviceDescription)} | ${result.locale} | ${result.pages.length} | ${result.issues.length} | ${result.findings.length} |`);
}

summaryLines.push(
  "",
  `**Result: ${issueCount ? `${issueCount} smoke-test issue(s)` : "no smoke-test failures"}; ${findingCount} UX finding(s)/observation(s).**`,
  ""
);
for (const result of results) {
  summaryLines.push(`## ${result.id}`, "");
  for (const pageResult of result.pages) {
    const listingInfo = pageResult.productCardCount === undefined ? "" : `; ${pageResult.productCardCount} product card(s)`;
    summaryLines.push(
      `- ${pageResult.route}: “${markdownEscape(pageResult.h1)}”; viewport ${pageResult.viewportWidth}px, content ${pageResult.contentWidth}px${listingInfo}${pageResult.marketplaceStillLoading ? "; marketplace still loading" : ""}.`
    );
  }
  for (const issue of result.issues) summaryLines.push(`- **Test issue:** ${markdownEscape(issue)}`);
  for (const finding of result.findings) summaryLines.push(`- **${finding.severity}:** ${markdownEscape(finding.message)}`);
  if (!result.issues.length && !result.findings.length) summaryLines.push("- No issues or findings.");
  summaryLines.push("");
}

const report = {
  target: preview.origin,
  sourceCommit: process.env.QA_SOURCE_SHA || null,
  runId: process.env.QA_RUN_ID || null,
  mode: "read-only",
  personaCount: personas.length,
  issueCount,
  findingCount,
  results
};
await fs.writeFile(path.join(reportDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
await fs.writeFile(path.join(reportDir, "report.md"), `${summaryLines.join("\n")}\n`);
if (process.env.GITHUB_STEP_SUMMARY) {
  await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, `${summaryLines.join("\n")}\n`);
}

for (const result of results) {
  const message = `${result.id}: ${result.pages.length} pages, ${result.issues.length} test issue(s), ${result.findings.length} finding(s); ${result.browser}, ${result.locale}`;
  annotation(result.issues.length ? "error" : "notice", `Web persona ${result.id}`, message);
  for (const issue of result.issues) annotation("error", `Web persona ${result.id} test issue`, issue);
  for (const finding of result.findings) {
    annotation(finding.severity === "minor" ? "warning" : "notice", `Web persona ${result.id} ${finding.severity}`, finding.message);
  }
}

if (issueCount) process.exitCode = 1;
