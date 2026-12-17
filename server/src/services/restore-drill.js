/**
 * Restore-drill evaluation.
 *
 * A verified backup is not a restored backup: `mongorestore --dryRun` proves the
 * archive parses, and a parse is not a recovery. The only honest evidence that a
 * backup works is restoring it into a live database and counting what arrived.
 *
 * This module holds the judgement, separate from the shell and the driver, so the
 * rules are testable without a cluster: which databases count as restored, which
 * collections must be present and non-empty, how long it took, and what an
 * operator should read. `scripts/restore-drill.mjs` supplies the observations.
 */

const SYSTEM_DATABASES = new Set(["admin", "config", "local"]);

/**
 * @param {object} input
 * @param {string[]} input.databases      database names currently on the scratch cluster
 * @param {string[]} input.preExisting    database names present before the restore
 * @param {Record<string, Record<string, number>>} input.counts  db -> collection -> document count
 * @param {string[]} input.requiredCollections collections that must exist and be non-empty
 * @param {number} input.durationSeconds
 */
export function evaluateRestore({ databases = [], preExisting = [], counts = {}, requiredCollections = [], durationSeconds = 0 }) {
  const before = new Set(preExisting);
  const restored = databases
    .filter(name => !SYSTEM_DATABASES.has(name) && !before.has(name))
    .sort();

  const problems = [];
  if (!restored.length) {
    problems.push("the restore created no new database, so nothing was recovered from the archive");
  }

  const collections = [];
  const present = new Set();
  for (const name of restored) {
    const table = counts[name] || {};
    for (const [collection, count] of Object.entries(table).sort(([left], [right]) => left.localeCompare(right))) {
      collections.push({ database: name, collection, count: Number(count) || 0 });
      if (Number(count) > 0) present.add(collection);
    }
  }

  const missing = requiredCollections.filter(collection => !present.has(collection));
  if (missing.length) {
    problems.push("these collections were empty or absent after the restore: " + missing.join(", "));
  }

  const totalDocuments = collections.reduce((sum, entry) => sum + entry.count, 0);
  if (restored.length && totalDocuments === 0) {
    problems.push("the restore produced no documents at all");
  }

  const rounded = Math.max(0, Math.round(Number(durationSeconds) || 0));
  return {
    ok: problems.length === 0,
    restored,
    collections,
    totalDocuments,
    durationSeconds: rounded,
    problems,
    // How long a real outage would cost at least: the drill is a floor, not an estimate.
    recoveryFloor: formatDuration(rounded)
  };
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  if (!minutes) return remainder + "s";
  return minutes + "m " + String(remainder).padStart(2, "0") + "s";
}

/** A human-readable report for a workflow step summary. */
export function renderRestoreReport(result, { archive = "", finishedAt = "" } = {}) {
  const lines = [];
  lines.push("### Restore drill " + (result.ok ? "passed" : "FAILED"));
  lines.push("");
  if (archive) lines.push("- Archive: `" + archive + "`");
  if (finishedAt) lines.push("- Finished: " + finishedAt);
  lines.push("- Restore duration: " + result.recoveryFloor + " (a floor, not an estimate)");
  lines.push("- Documents recovered: " + result.totalDocuments + " across " + result.restored.length + " database(s)");
  lines.push("");
  if (result.collections.length) {
    lines.push("| Database | Collection | Documents |");
    lines.push("| --- | --- | --- |");
    for (const entry of result.collections.slice(0, 40)) {
      lines.push("| " + entry.database + " | " + entry.collection + " | " + entry.count + " |");
    }
    lines.push("");
  }
  if (result.problems.length) {
    lines.push("**Problems**");
    for (const problem of result.problems) lines.push("- " + problem);
    lines.push("");
  } else {
    lines.push("Every required collection came back with documents. Record this run in `docs/BACKUP_AND_RESTORE.md`.");
  }
  return lines.join("\n") + "\n";
}
