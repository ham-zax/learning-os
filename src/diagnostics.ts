import Database from "better-sqlite3";
import { copyFileSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { CURRENT_SCHEMA_VERSION } from "./db/schema.js";
import { resolveProfile } from "./profile/index.js";
import { resolveProspectivePath, resolveRuntimeDataDir, resolveRuntimeProfileId } from "./runtime-config.js";
import type { ProfileStoreOptions } from "./profile/types.js";

/** Read-only operator diagnostics. Deliberately excludes responses and evidence contents. */
export function inspectProfileHealth(profileId?: string, options: ProfileStoreOptions = {}) {
  const profile = resolveProfile(resolveRuntimeProfileId(profileId), options);
  const dataDir = resolveRuntimeDataDir(options);
  const directory = resolve(dataDir, "profiles", profile.id);
  if (!lstatSync(directory).isDirectory()) throw new Error("Unsafe profile directory.");
  const source = join(directory, "tutor.db");
  const files = [source, source + "-wal", source + "-journal"];
  const versions = files.map(fileVersion);
  if (!versions[0]) throw new Error("Database is missing.");
  const rel = relative(resolveProspectivePath(dataDir), resolveProspectivePath(tmpdir()));
  if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) {
    throw new Error("Temporary storage is inside the learner store.");
  }
  const temporary = mkdtempSync(join(tmpdir(), "learning-os-profile-health-"));
  try {
    const target = join(temporary, "tutor.db");
    const targets = [target, target + "-wal", target + "-journal"];
    for (const [index, path] of files.entries()) {
      if (versions[index] !== null) copyFileSync(path, targets[index]!);
    }
    if (files.some((path, index) => fileVersion(path) !== versions[index])) {
      throw Object.assign(new Error("The database changed during inspection. Retry when idle."), {
        code: "PROFILE_CHANGED_DURING_INSPECTION",
      });
    }
    // SQLite can create WAL sidecars on read-only opens. Inspect only private copies.
    return inspectHealthAtPath(profile.id, target);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function fileVersion(path: string): string | null {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error("Unsafe database file.");
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function inspectHealthAtPath(profileId: string, databasePath: string) {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const schemaVersion = db.pragma("user_version", { simple: true });
    const integrity = db.pragma("integrity_check") as Array<{ integrity_check: string }>;
    const foreignKeyViolations = db.pragma("foreign_key_check") as unknown[];
    const schemaSupported = schemaVersion === CURRENT_SCHEMA_VERSION;
    const healthy = schemaSupported && integrity.length === 1 && integrity[0]?.integrity_check === "ok"
      && foreignKeyViolations.length === 0;
    return {
      healthy, profileId, schemaVersion, expectedSchemaVersion: CURRENT_SCHEMA_VERSION,
      integrity: integrity.map((row) => row.integrity_check), foreignKeyViolationCount: foreignKeyViolations.length,
      journalMode: db.pragma("journal_mode", { simple: true }), nodeVersion: process.version,
      pendingSessionCount: schemaSupported
        ? (db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE phase <> 'complete'").get() as { count: number }).count : null,
    };
  } finally {
    db.close();
  }
}
