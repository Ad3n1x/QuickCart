#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SECURITY_HEADER_NAMES = Object.freeze([
  "Content-Security-Policy",
  "Access-Control-Allow-Origin",
  "Access-Control-Allow-Credentials",
  "Strict-Transport-Security",
  "Cross-Origin-Opener-Policy",
  "Cross-Origin-Embedder-Policy"
]);

export function selectSecurityHeaders(headers) {
  return Object.fromEntries(SECURITY_HEADER_NAMES.map(name => [name, headers.get(name)]));
}

function parseHttpsOrigin(value) {
  const target = new URL(String(value || ""));
  if (target.protocol !== "https:" || target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
    throw new Error("TARGET must be a bare HTTPS origin with no credentials, path, query, or fragment.");
  }
  return target;
}

export async function probeProductionHeaders(targetValue, { fetchImpl = fetch } = {}) {
  const target = parseHttpsOrigin(targetValue);
  const snapshots = [];
  for (const path of ["/", "/sw.js"]) {
    const response = await fetchImpl(new URL(path, target), {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
      headers: { Accept: "text/html,application/javascript;q=0.9,*/*;q=0.8" }
    });
    const snapshot = { path, status: response.status, headers: selectSecurityHeaders(response.headers) };
    snapshots.push(snapshot);
    if (response.body) await response.body.cancel().catch(() => {});
  }
  return snapshots;
}

function markdownReport(snapshots) {
  const value = header => String(header ?? "(absent)").replace(/[\r\n]+/g, " ").replaceAll("|", "\\|");
  const lines = [
    "### Selected public response headers",
    "",
    "Read-only GET probes; response bodies and cookies are not recorded.",
    "",
    "| Path | Status | CSP | CORS origin | CORS credentials | HSTS | COOP | COEP |",
    "| --- | ---: | --- | --- | --- | --- | --- | --- |"
  ];
  for (const snapshot of snapshots) {
    const h = snapshot.headers;
    lines.push(`| \`${snapshot.path}\` | ${snapshot.status} | ${value(h["Content-Security-Policy"])} | ${value(h["Access-Control-Allow-Origin"])} | ${value(h["Access-Control-Allow-Credentials"])} | ${value(h["Strict-Transport-Security"])} | ${value(h["Cross-Origin-Opener-Policy"])} | ${value(h["Cross-Origin-Embedder-Policy"])} |`);
  }
  return lines.join("\n") + "\n";
}

function escapeWorkflowMessage(value) {
  return String(value).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

async function main() {
  const snapshots = await probeProductionHeaders(process.env.TARGET);
  const report = markdownReport(snapshots);
  process.stdout.write(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  for (const snapshot of snapshots) {
    const message = escapeWorkflowMessage(JSON.stringify(snapshot));
    console.log(`::notice title=QuickCart public headers ${snapshot.path}::${message}`);
    if (snapshot.status >= 500) {
      console.error(`::error title=Production header probe failed::HTTP ${snapshot.status} for ${snapshot.path}; see the selected public headers above.`);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const message = escapeWorkflowMessage(error?.message || error);
    console.error(`::error title=Production header probe failed::${message}`);
    process.exitCode = 1;
  });
}
