#!/usr/bin/env node
/**
 * Restore-drill helper.
 *
 * Two modes, both driven by the RESTORE_DRILL_URI environment variable, which
 * must point at a scratch cluster — never production:
 *
 *   node scripts/restore-drill.mjs list            -> newline-separated database names
 *   node scripts/restore-drill.mjs verify <before> -> counts, verdict, Markdown report
 *
 * `verify` reads a file of database names captured before the restore, counts
 * every collection of every newly created database, and drops those databases
 * afterwards unless KEEP_RESTORED=1 is set. It exits non-zero when the drill did
 * not recover what it should, so a workflow step fails instead of printing a
 * green summary over an empty restore.
 */
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { MongoClient } from "mongodb";
import { evaluateRestore, renderRestoreReport } from "../server/src/services/restore-drill.js";

const SYSTEM_DATABASES = new Set(["admin", "config", "local"]);
const uri = process.env.RESTORE_DRILL_URI || "";
const REQUIRED = (process.env.REQUIRED_COLLECTIONS || "orders,payment_events,stores,customer_users")
  .split(",").map(value => value.trim()).filter(Boolean);

if (!uri) {
  console.error("::error::RESTORE_DRILL_URI is not configured, so the drill has nowhere to restore to.");
  process.exit(1);
}

const mode = process.argv[2] || "";
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 20000 });

async function listDatabases() {
  const { databases } = await client.db("admin").admin().listDatabases({ nameOnly: true });
  return databases
    .map(entry => entry.name)
    .filter(name => !SYSTEM_DATABASES.has(name))
    .sort();
}

async function main() {
  await client.connect();

  if (mode === "list") {
    const names = await listDatabases();
    process.stdout.write(names.join("\n") + (names.length ? "\n" : ""));
    return;
  }

  if (mode !== "verify") {
    console.error("Usage: node scripts/restore-drill.mjs list|verify <before-file>");
    process.exit(2);
  }

  const beforeFile = process.argv[3];
  const preExisting = beforeFile
    ? readFileSync(beforeFile, "utf8").split("\n").map(line => line.trim()).filter(Boolean)
    : [];

  const startedAt = Date.now();
  const databases = await listDatabases();
  const counts = {};
  for (const name of databases) {
    if (preExisting.includes(name)) continue;
    counts[name] = {};
    const collections = await client.db(name).listCollections({}, { nameOnly: true }).toArray();
    for (const { name: collection } of collections) {
      counts[name][collection] = await client.db(name).collection(collection).countDocuments();
    }
  }
  const durationSeconds = (Date.now() - startedAt) / 1000;

  const result = evaluateRestore({
    databases,
    preExisting,
    counts,
    requiredCollections: REQUIRED,
    durationSeconds
  });

  const report = renderRestoreReport(result, {
    archive: process.env.ARCHIVE_NAME || "",
    finishedAt: new Date().toISOString()
  });
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) {
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, report, { flag: "a" });
  }
  if (process.env.DRILL_RESULT_FILE) {
    writeFileSync(process.env.DRILL_RESULT_FILE, JSON.stringify(result, null, 2));
  }

  if (process.env.KEEP_RESTORED !== "1") {
    for (const name of result.restored) {
      await client.db(name).dropDatabase();
      console.log("Dropped scratch database " + name);
    }
  }

  if (!result.ok) {
    for (const problem of result.problems) console.error("::error::" + problem);
    process.exit(1);
  }
  console.log("Restore drill passed: " + result.totalDocuments + " documents recovered in " + result.recoveryFloor + ".");
}

main()
  .catch(error => {
    console.error("::error::The restore drill failed: " + (error?.message || error));
    process.exit(1);
  })
  .finally(() => client.close().catch(() => {}));
