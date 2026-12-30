import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  chmodSync,
  copyFileSync,
  closeSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  writeFileSync,
  lstatSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { ATTEMPT_CONFIDENCE_SQL, CURRENT_SCHEMA_VERSION, HAS_ATTEMPT_CONFIDENCE_SQL } from "../db/schema.js";
import { createDatabase } from "../db/database.js";
import { parseIntentJournal, summarizeIntentJournal } from "../operations/intent-store.js";
import { isPathInsideGitRepo, resolveProspectivePath, resolveRuntimeDataDir } from "../runtime-config.js";
import type {
  CreateProfileInput,
  LearnerProfile,
  ProfileStoreOptions,
} from "./types.js";

export type {
  CreateProfileInput,
  LearnerProfile,
  ProfileStoreOptions,
} from "./types.js";
const REGISTRY_VERSION = 1;
const PROFILE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_PROFILE_ID_LENGTH = 64;
const REGISTRY_LOCK_TIMEOUT_MS = 5_000;

interface RegistryProfile {
  id: string;
  displayName: string;
  createdAt: string;
  description: string | null;
}

interface ProfileRegistry {
  version: 1;
  activeProfileId: string | null;
  profiles: RegistryProfile[];
}

interface ProfilePaths {
  profilesDir: string;
  registryPath: string;
}

interface WalCheckpointResult {
  busy: number;
  log: number;
  checkpointed: number;
}

interface IntegrityCheckResult {
  integrity_check: string;
}

export interface ProfileCheckpoint {
  profile: LearnerProfile;
  databasePath: string;
  integrity: "ok";
  walFramesCheckpointed: number;
  walFramesRemaining: number;
}

function profilePaths(options: ProfileStoreOptions = {}): ProfilePaths {
  const dataDir = resolveRuntimeDataDir(options);
  const profilesDir = join(dataDir, "profiles");
  return {
    profilesDir,
    registryPath: join(profilesDir, "registry.json"),
  };
}

function assertProfileId(value: string): string {
  if (
    value.length === 0 ||
    value.length > MAX_PROFILE_ID_LENGTH ||
    !PROFILE_ID_PATTERN.test(value)
  ) {
    throw new Error(
      "Profile ID must contain only lowercase letters, numbers, and single hyphen separators.",
    );
  }
  return value;
}

function assertContainedProfilePath(profilesDir: string, profileId: string): string {
  const candidate = resolve(profilesDir, profileId);
  const rel = relative(profilesDir, candidate);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Profile ID escapes the profile directory: ${profileId}`);
  }
  return candidate;
}

function managedProfileDirectory(paths: ProfilePaths, profileId: string): string {
  assertProfileId(profileId);
  return assertContainedProfilePath(paths.profilesDir, profileId);
}

function managedDatabasePath(paths: ProfilePaths, profileId: string): string {
  return join(managedProfileDirectory(paths, profileId), "tutor.db");
}

function databasePathForProfile(paths: ProfilePaths, profile: LearnerProfile): string {
  return managedDatabasePath(paths, profile.id);
}

function emptyRegistry(): ProfileRegistry {
  return { version: REGISTRY_VERSION, activeProfileId: null, profiles: [] };
}

function requireTimestamp(value: unknown, label: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new Error(`${label} must be an ISO timestamp.`);
  }
  return value;
}

function parseRegistryProfile(value: unknown): RegistryProfile {
  if (!value || typeof value !== "object") {
    throw new Error("Invalid profile registry entry.");
  }
  const raw = value as Record<string, unknown>;
  const id = assertProfileId(typeof raw.id === "string" ? raw.id : "");
  if (typeof raw.displayName !== "string" || raw.displayName.trim().length === 0) {
    throw new Error(`Profile ${id} has an invalid display name.`);
  }
  if (raw.description !== null && typeof raw.description !== "string") {
    throw new Error(`Profile ${id} has an invalid description.`);
  }
  return {
    id,
    displayName: raw.displayName,
    createdAt: requireTimestamp(raw.createdAt, `Profile ${id} createdAt`),
    description: raw.description as string | null,
  };
}

function loadRegistry(paths: ProfilePaths): ProfileRegistry {
  if (!existsSync(paths.registryPath)) return emptyRegistry();

  const raw = JSON.parse(readFileSync(paths.registryPath, "utf8")) as unknown;
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid profile registry.");
  }
  const record = raw as Record<string, unknown>;
  if (record.version !== REGISTRY_VERSION || !Array.isArray(record.profiles)) {
    throw new Error(`Unsupported profile registry version: ${String(record.version)}`);
  }

  const profiles = record.profiles.map(parseRegistryProfile);
  if (new Set(profiles.map((profile) => profile.id)).size !== profiles.length) {
    throw new Error("Profile registry contains duplicate profile IDs.");
  }

  const activeProfileId = record.activeProfileId;
  if (activeProfileId !== null && typeof activeProfileId !== "string") {
    throw new Error("Profile registry activeProfileId must be a string or null.");
  }
  if (typeof activeProfileId === "string") {
    assertProfileId(activeProfileId);
  }

  return {
    version: REGISTRY_VERSION,
    activeProfileId: activeProfileId as string | null,
    profiles,
  };
}

function syncFile(path: string): void {
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function saveRegistry(paths: ProfilePaths, registry: ProfileRegistry): void {
  mkdirSync(paths.profilesDir, { recursive: true, mode: 0o700 });
  const tempPath = `${paths.registryPath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(registry, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    syncFile(tempPath);
    renameSync(tempPath, paths.registryPath);
    syncFile(paths.profilesDir);
  } finally {
    rmSync(tempPath, { force: true });
  }
}

function withRegistryLock<T>(paths: ProfilePaths, operation: () => T): T {
  mkdirSync(paths.profilesDir, { recursive: true, mode: 0o700 });
  // SQLite owns the writer lock until commit/rollback or process termination.
  // Never remove this coordination file: doing so splits live writers by inode.
  const lockPath = `${paths.registryPath}.lock.db`;
  const lock = new Database(lockPath, { timeout: REGISTRY_LOCK_TIMEOUT_MS });
  try {
    chmodSync(lockPath, 0o600);
    lock.pragma(`busy_timeout = ${REGISTRY_LOCK_TIMEOUT_MS}`);
    lock.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      lock.exec("COMMIT");
      return result;
    } catch (error) {
      lock.exec("ROLLBACK");
      throw error;
    }
  } finally {
    lock.close();
  }
}

function toLearnerProfile(profile: RegistryProfile): LearnerProfile {
  return { ...profile };
}

export function deriveProfileId(displayName: string): string {
  const id = displayName
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_PROFILE_ID_LENGTH)
    .replace(/-+$/g, "");
  return assertProfileId(id);
}

export function listProfiles(options: ProfileStoreOptions = {}): LearnerProfile[] {
  const paths = profilePaths(options);
  const registry = loadRegistry(paths);
  return registry.profiles
    .map(toLearnerProfile)
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function getProfile(
  profileId: string,
  options: ProfileStoreOptions = {},
): LearnerProfile | null {
  const paths = profilePaths(options);
  const id = assertProfileId(profileId);
  const profile = loadRegistry(paths).profiles.find((candidate) => candidate.id === id);
  return profile ? toLearnerProfile(profile) : null;
}

export interface ProfileInitialization {
  /** Identity of the confirmed operation that owns an unpublished profile. */
  key: string;
  initialize: (db: Database.Database, profile: LearnerProfile) => void;
}

export function createProfile(
  input: CreateProfileInput,
  options: ProfileStoreOptions = {},
  initialization?: ProfileInitialization,
): LearnerProfile {
  const displayName = input.displayName.trim();
  if (displayName.length === 0) throw new Error("Profile display name must not be empty.");
  const description = input.description?.trim() || null;
  const id = input.id === undefined ? deriveProfileId(displayName) : assertProfileId(input.id);
  if (initialization && !/^[a-f0-9]{64}$/u.test(initialization.key)) {
    throw new Error("Invalid profile initialization identity.");
  }
  const paths = profilePaths(options);
  return withRegistryLock(paths, () => {
    const registry = loadRegistry(paths);
    if (registry.profiles.some(profile => profile.id === id)) throw new Error(`Profile already exists: ${id}`);
    const profileDir = managedProfileDirectory(paths, id);
    const markerPath = join(profileDir, ".provisioning.json");
    const createdDirectory = !existsSync(profileDir);
    let profile: RegistryProfile = { id, displayName, createdAt: new Date().toISOString(), description };
    if (!createdDirectory) {
      // A retry can recover only its own private, unpublished allocation.
      // Ordinary profile creation never adopts existing directories.
      if (!initialization || !lstatSync(profileDir).isDirectory() || !existsSync(markerPath) ||
          !lstatSync(markerPath).isFile()) {
        throw new Error(`Profile directory already exists without a registry entry; refusing to adopt or overwrite it: ${id}`);
      }
      const marker = JSON.parse(readFileSync(markerPath, "utf8")) as { version?: unknown; key?: unknown; profile?: unknown };
      const saved = parseRegistryProfile(marker.profile);
      if (marker.version !== 1 || marker.key !== initialization.key || saved.id !== id ||
          saved.displayName !== displayName || saved.description !== description) {
        throw new Error(`Unpublished profile belongs to a different provisioning operation: ${id}`);
      }
      profile = saved;
      const databasePath = managedDatabasePath(paths, id);
      if (existsSync(databasePath) && !lstatSync(databasePath).isFile()) throw new Error("Unsafe provisioning database path.");
    } else {
      mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    }
    try {
      if (initialization && createdDirectory) {
        writeFileSync(markerPath, JSON.stringify({ version: 1, key: initialization.key, profile }), { mode: 0o600, flag: "wx" });
        syncFile(markerPath);
        syncFile(profileDir);
      }
      const db = createDatabase(managedDatabasePath(paths, id));
      try { initialization?.initialize(db, toLearnerProfile(profile)); } finally { db.close(); }
      registry.profiles.push(profile);
      registry.profiles.sort((left, right) => left.id.localeCompare(right.id));
      saveRegistry(paths, registry);
      return toLearnerProfile(profile);
    } catch (error) {
      // Publication may succeed before directory sync reports an error.
      // Never remove published state or a recovered allocation on failure.
      if (createdDirectory && !loadRegistry(paths).profiles.some(candidate => candidate.id === id)) {
        rmSync(profileDir, { recursive: true, force: true });
      }
      throw error;
    }
  });
}

export function hasPendingProfileInitialization(profile: LearnerProfile, options: ProfileStoreOptions = {}): boolean {
  const markerPath = join(managedProfileDirectory(profilePaths(options), profile.id), ".provisioning.json");
  if (!existsSync(markerPath)) return false;
  if (!lstatSync(markerPath).isFile()) throw new Error("Unsafe profile initialization marker.");
  const marker = JSON.parse(readFileSync(markerPath, "utf8")) as { version?: unknown; profile?: unknown };
  const saved = parseRegistryProfile(marker.profile);
  if (marker.version !== 1 || saved.id !== profile.id || saved.createdAt !== profile.createdAt) {
    throw new Error("Profile initialization identity mismatch.");
  }
  return true;
}

export function completeProfileInitialization(profile: LearnerProfile, options: ProfileStoreOptions = {}): void {
  const paths = profilePaths(options);
  withRegistryLock(paths, () => {
    if (!hasPendingProfileInitialization(profile, options)) return;
    const directory = managedProfileDirectory(paths, profile.id);
    rmSync(join(directory, ".provisioning.json"));
    syncFile(directory);
  });
}

function pendingSelectionMarkerPath(paths: ProfilePaths, profileId: string): string {
  return join(managedProfileDirectory(paths, profileId), ".pending-selection.json");
}

function removePendingSelectionMarker(paths: ProfilePaths, profileId: string): void {
  const directory = managedProfileDirectory(paths, profileId);
  const markerPath = pendingSelectionMarkerPath(paths, profileId);
  if (!existsSync(markerPath)) return;
  if (!lstatSync(markerPath).isFile()) throw new Error("Unsafe pending selection marker.");
  rmSync(markerPath);
  syncFile(directory);
}

export function markPendingProfileSelection(
  profile: LearnerProfile,
  goalId: string,
  options: ProfileStoreOptions = {},
): void {
  const paths = profilePaths(options);
  withRegistryLock(paths, () => {
    const registered = getProfile(profile.id, options);
    if (!registered || registered.createdAt !== profile.createdAt) {
      throw new Error(`Profile not found: ${profile.id}`);
    }
    const directory = managedProfileDirectory(paths, profile.id);
    const markerPath = pendingSelectionMarkerPath(paths, profile.id);
    if (existsSync(markerPath) && !lstatSync(markerPath).isFile()) {
      throw new Error("Unsafe pending selection marker.");
    }
    const tempPath = `${markerPath}.tmp-${process.pid}-${randomUUID()}`;
    try {
      writeFileSync(
        tempPath,
        JSON.stringify({ version: 1, profileId: profile.id, createdAt: profile.createdAt, goalId }),
        { encoding: "utf8", mode: 0o600, flag: "wx" },
      );
      syncFile(tempPath);
      renameSync(tempPath, markerPath);
      syncFile(directory);
    } finally {
      rmSync(tempPath, { force: true });
    }
  });
}

export function hasPendingProfileSelection(
  profile: LearnerProfile,
  goalId: string,
  options: ProfileStoreOptions = {},
): boolean {
  const markerPath = pendingSelectionMarkerPath(profilePaths(options), profile.id);
  if (!existsSync(markerPath)) return false;
  if (!lstatSync(markerPath).isFile()) throw new Error("Unsafe pending selection marker.");
  const marker = JSON.parse(readFileSync(markerPath, "utf8")) as {
    version?: unknown;
    profileId?: unknown;
    createdAt?: unknown;
    goalId?: unknown;
  };
  if (marker.version !== 1 || marker.profileId !== profile.id || marker.createdAt !== profile.createdAt) {
    throw new Error("Profile selection marker identity mismatch.");
  }
  return marker.goalId === goalId;
}

export function completeProfileSelection(
  profile: LearnerProfile,
  goalId: string,
  options: ProfileStoreOptions = {},
): void {
  const paths = profilePaths(options);
  withRegistryLock(paths, () => {
    if (!hasPendingProfileSelection(profile, goalId, options)) return;
    removePendingSelectionMarker(paths, profile.id);
  });
}

/**
 * Recovery hook for a profile created by the current provisioning attempt.
 * The exact creation timestamp and unselected state must still match, so this
 * cannot silently reset an older learner profile with the same ID.
 */
export function discardCreatedProfile(
  profile: LearnerProfile,
  options: ProfileStoreOptions = {},
): void {
  const paths = profilePaths(options);
  withRegistryLock(paths, () => {
    const registry = loadRegistry(paths);
    if (registry.activeProfileId === profile.id) {
      throw new Error(`Cannot discard selected profile: ${profile.id}`);
    }
    const registered = registry.profiles.find((candidate) => candidate.id === profile.id);
    if (!registered || registered.createdAt !== profile.createdAt) {
      throw new Error(`Provisioning profile identity no longer matches: ${profile.id}`);
    }
    const profileDir = managedProfileDirectory(paths, profile.id);
    if (!existsSync(profileDir)) {
      throw new Error(`Provisioning profile directory is missing: ${profile.id}`);
    }

    const quarantine = `${profileDir}.discard-${process.pid}`;
    renameSync(profileDir, quarantine);
    try {
      saveRegistry(paths, {
        ...registry,
        profiles: registry.profiles.filter((candidate) => candidate.id !== profile.id),
      });
    } catch (error) {
      if (loadRegistry(paths).profiles.some((candidate) => candidate.id === profile.id)) {
        renameSync(quarantine, profileDir);
      } else {
        rmSync(quarantine, { recursive: true, force: true });
      }
      throw error;
    }
    rmSync(quarantine, { recursive: true, force: true });
  });
}

export function selectProfile(
  profileId: string,
  options: ProfileStoreOptions = {},
): LearnerProfile {
  const paths = profilePaths(options);
  return withRegistryLock(paths, () => {
    const profile = getProfile(profileId, options);
    if (!profile) throw new Error(`Profile not found: ${profileId}`);
    const registry = loadRegistry(paths);
    registry.activeProfileId = profile.id;
    saveRegistry(paths, registry);
    // A successful selection supersedes all interrupted requests, even if the
    // learner explicitly reselected the active profile before retrying one.
    for (const registered of registry.profiles) {
      removePendingSelectionMarker(paths, registered.id);
    }
    return profile;
  });
}

export function getActiveProfile(
  options: ProfileStoreOptions = {},
): LearnerProfile | null {
  const paths = profilePaths(options);
  const registry = loadRegistry(paths);

  if (registry.activeProfileId !== null) {
    const active = getProfile(registry.activeProfileId, options);
    if (!active) {
      throw new Error(`Selected profile is no longer available: ${registry.activeProfileId}`);
    }
    return active;
  }

  return null;
}

export function resolveProfile(
  profileId?: string,
  options: ProfileStoreOptions = {},
): LearnerProfile {
  if (profileId !== undefined) {
    const profile = getProfile(profileId, options);
    if (!profile) throw new Error(`Profile not found: ${profileId}`);
    return profile;
  }

  const active = getActiveProfile(options);
  if (active) return active;
  throw new Error(
    "No learner profile is selected. Create one with `tutor profile create <name>` or select one with `tutor profile use <id>`.",
  );
}

export function openProfileDatabase(
  profileId?: string,
  options: ProfileStoreOptions = {},
): Database.Database {
  const paths = profilePaths(options);
  const profile = resolveProfile(profileId, options);
  const dbPath = databasePathForProfile(paths, profile);
  if (!existsSync(dbPath)) {
    throw new Error(`Profile database is missing: ${profile.id}`);
  }
  return createDatabase(dbPath);
}

export function checkpointProfileDatabase(
  profileId?: string,
  options: ProfileStoreOptions = {},
): ProfileCheckpoint {
  const paths = profilePaths(options);
  const profile = resolveProfile(profileId, options);
  const databasePath = databasePathForProfile(paths, profile);
  if (!existsSync(databasePath)) {
    throw new Error(`Profile database is missing: ${profile.id}`);
  }

  const db = createDatabase(databasePath);
  try {
    const [checkpoint] = db.pragma("wal_checkpoint(TRUNCATE)") as WalCheckpointResult[];
    if (!checkpoint || checkpoint.busy !== 0) {
      throw new Error(`Profile database checkpoint is busy: ${profile.id}`);
    }
    const walFramesRemaining = Math.max(0, checkpoint.log - checkpoint.checkpointed);
    if (walFramesRemaining !== 0) {
      throw new Error(
        `Profile database still has ${walFramesRemaining} WAL frame(s): ${profile.id}`,
      );
    }

    const integrityRows = db.pragma("integrity_check") as IntegrityCheckResult[];
    if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
      throw new Error(`Profile database integrity check failed: ${profile.id}`);
    }

    return {
      profile,
      databasePath,
      integrity: "ok",
      walFramesCheckpointed: checkpoint.checkpointed,
      walFramesRemaining,
    };
  } finally {
    db.close();
  }
}

export interface ProfileBackupManifest {
  version: 1;
  createdAt: string;
  schemaVersion: number;
  profile: LearnerProfile;
  database: { file: "tutor.db"; sha256: string };
}

export interface ProfileBackup {
  snapshotDir: string;
  manifest: ProfileBackupManifest;
}

function databaseChecksum(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function validateSnapshotDatabase(path: string): void {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const version = db.pragma("user_version", { simple: true });
    if (version !== CURRENT_SCHEMA_VERSION) {
      throw new Error(`Unsupported snapshot schema v${String(version)}; expected v${CURRENT_SCHEMA_VERSION}.`);
    }
    const integrity = db.pragma("integrity_check") as IntegrityCheckResult[];
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") {
      throw new Error("Snapshot database integrity check failed.");
    }
    if ((db.pragma("foreign_key_check") as unknown[]).length !== 0) {
      throw new Error("Snapshot database foreign key check failed.");
    }
    // user_version alone does not establish that the complete current schema exists.
    const schemaQuery = "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name";
    const expected = createDatabase(":memory:");
    try {
      // Check the optional table against our exact DDL, just like every core table.
      if (db.prepare(HAS_ATTEMPT_CONFIDENCE_SQL).get()) expected.exec(ATTEMPT_CONFIDENCE_SQL);
      if (JSON.stringify(db.prepare(schemaQuery).all()) !== JSON.stringify(expected.prepare(schemaQuery).all())) {
        throw new Error("Snapshot database does not match the current learner schema.");
      }
    } finally {
      expected.close();
    }
  } finally {
    db.close();
  }
}

function readBackupManifest(snapshotDir: string): ProfileBackupManifest {
  const raw = JSON.parse(readFileSync(join(snapshotDir, "manifest.json"), "utf8")) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || raw.version !== 1 || raw.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    throw new Error("Unsupported profile backup manifest or schema version.");
  }
  const profile = parseRegistryProfile(raw.profile);
  const database = raw.database as Record<string, unknown> | undefined;
  if (!database || database.file !== "tutor.db" || typeof database.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(database.sha256)) {
    throw new Error("Invalid profile backup database checksum.");
  }
  return {
    version: 1,
    createdAt: requireTimestamp(raw.createdAt, "Backup createdAt"),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    profile,
    database: { file: "tutor.db", sha256: database.sha256 },
  };
}

/** Create a standalone, consistent SQLite snapshot, including committed WAL state. */
export async function backupProfile(
  snapshotDir: string,
  profileId?: string,
  options: ProfileStoreOptions = {},
): Promise<ProfileBackup> {
  const paths = profilePaths(options);
  const profile = resolveProfile(profileId, options);
  const destination = resolve(snapshotDir);
  if (existsSync(destination)) throw new Error(`Backup destination already exists: ${destination}`);
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(dirname(destination), ".profile-backup-"));
  chmodSync(temporary, 0o700);
  try {
    const source = new Database(databasePathForProfile(paths, profile), { readonly: true, fileMustExist: true });
    try {
      await source.backup(join(temporary, "tutor.db"));
    } finally {
      source.close();
    }
    const databasePath = join(temporary, "tutor.db");
    chmodSync(databasePath, 0o600);
    validateSnapshotDatabase(databasePath);
    const manifest: ProfileBackupManifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      schemaVersion: CURRENT_SCHEMA_VERSION,
      profile,
      database: { file: "tutor.db", sha256: databaseChecksum(databasePath) },
    };
    writeFileSync(join(temporary, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    syncFile(databasePath);
    syncFile(join(temporary, "manifest.json"));
    syncFile(temporary);
    if (existsSync(destination)) throw new Error(`Backup destination already exists: ${destination}`);
    renameSync(temporary, destination);
    syncFile(dirname(destination));
    return { snapshotDir: destination, manifest };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

/** Restore into a newly registered, unselected profile; existing profiles are never replaced. */
export function restoreProfile(
  snapshotDir: string,
  input: CreateProfileInput,
  options: ProfileStoreOptions = {},
): LearnerProfile {
  const manifest = readBackupManifest(resolve(snapshotDir));
  const displayName = input.displayName.trim();
  if (!displayName) throw new Error("Profile display name must not be empty.");
  const id = input.id === undefined ? deriveProfileId(displayName) : assertProfileId(input.id);
  const paths = profilePaths(options);
  return withRegistryLock(paths, () => {
    const registry = loadRegistry(paths);
    const destination = managedProfileDirectory(paths, id);
    if (registry.profiles.some((profile) => profile.id === id) || existsSync(destination)) {
      throw new Error(`Profile already exists or has an unregistered directory: ${id}`);
    }
    const temporary = mkdtempSync(join(paths.profilesDir, ".profile-restore-"));
    chmodSync(temporary, 0o700);
    let published = false;
    try {
      const databasePath = join(temporary, "tutor.db");
      copyFileSync(join(resolve(snapshotDir), "tutor.db"), databasePath);
      chmodSync(databasePath, 0o600);
      if (databaseChecksum(databasePath) !== manifest.database.sha256) {
        throw new Error("Profile backup database checksum mismatch.");
      }
      validateSnapshotDatabase(databasePath);
      syncFile(databasePath);
      syncFile(temporary);
      const profile: LearnerProfile = {
        id,
        displayName,
        description: input.description === undefined ? manifest.profile.description : input.description.trim() || null,
        createdAt: new Date().toISOString(),
      };
      renameSync(temporary, destination);
      published = true;
      registry.profiles.push(profile);
      registry.profiles.sort((left, right) => left.id.localeCompare(right.id));
      saveRegistry(paths, registry);
      return profile;
    } catch (error) {
      if (published && !loadRegistry(paths).profiles.some((profile) => profile.id === id)) {
        rmSync(destination, { recursive: true, force: true });
      }
      throw error;
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}

export interface LearnerStoreManifest {
  version: 1;
  schemaVersion: number;
  createdAt: string;
  registry: { sha256: string };
  profiles: Array<{ id: string; sha256: string }>;
  operationJournal: { present: boolean; sha256: string | null };
  learnerSha256?: string;
}

function pathEntryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function requireRegularFile(path: string): void {
  if (!lstatSync(path).isFile()) throw new Error(`Expected regular file: ${path}`);
}

function requireDirectory(path: string): void {
  if (!lstatSync(path).isDirectory()) throw new Error(`Expected directory: ${path}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJournal(dataDir: string, registry: ProfileRegistry) {
  const path = join(dataDir, "intent-bindings.json");
  const locked = pathEntryExists(`${path}.lock`);
  if (!pathEntryExists(path)) {
    return { bytes: null, present: false, locked, pendingOperationCount: 0, activeBindingCount: 0 };
  }
  requireRegularFile(path);
  const bytes = readFileSync(path);
  const state = parseIntentJournal(bytes, new Set(registry.profiles.map(profile => profile.id)));
  return { bytes, present: true, locked, ...summarizeIntentJournal(state) };
}

function checkedRegistry(paths: ProfilePaths): ProfileRegistry {
  requireDirectory(paths.profilesDir);
  requireRegularFile(paths.registryPath);
  const registry = loadRegistry(paths);
  if (registry.activeProfileId !== null && !registry.profiles.some(p => p.id === registry.activeProfileId)) {
    throw new Error("Registry active profile is not registered.");
  }
  return registry;
}

/** Read-only store inventory. Journal payloads and learner responses are not returned. */
export function inspectLearnerStore(options: ProfileStoreOptions = {}) {
  const dataDir = resolveRuntimeDataDir(options);
  const paths = profilePaths({ dataDir });
  const registryPresent = pathEntryExists(paths.registryPath);
  const registry = registryPresent ? checkedRegistry(paths) : emptyRegistry();
  const { bytes: _bytes, ...operationJournal } = readJournal(dataDir, registry);
  return {
    dataDir,
    insideGitRepo: isPathInsideGitRepo(dataDir),
    registryPresent,
    activeProfileId: registry.activeProfileId,
    profiles: registry.profiles.map(profile => {
      const directory = managedProfileDirectory(paths, profile.id);
      if (pathEntryExists(directory)) requireDirectory(directory);
      const databasePath = managedDatabasePath(paths, profile.id);
      const databasePresent = pathEntryExists(databasePath);
      if (databasePresent) requireRegularFile(databasePath);
      return { id: profile.id, displayName: profile.displayName, databasePresent };
    }),
    unregisteredProfileDirectories: unregisteredDirectories(paths, registry),
    operationJournal,
  };
}

function writePrivateFile(path: string, bytes: Buffer | string): void {
  writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
  syncFile(path);
}

function hashBytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function unregisteredDirectories(paths: ProfilePaths, registry: ProfileRegistry): string[] {
  if (!pathEntryExists(paths.profilesDir)) return [];
  requireDirectory(paths.profilesDir);
  const registered = new Set(registry.profiles.map(p => p.id));
  return readdirSync(paths.profilesDir, { withFileTypes: true })
    .filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && !registered.has(entry.name))
    .map(entry => entry.name).sort();
}

function rejectUnregisteredDirectories(paths: ProfilePaths, registry: ProfileRegistry): void {
  const [unregistered] = unregisteredDirectories(paths, registry);
  if (unregistered !== undefined) {
    throw new Error(`Unregistered profile directory or symlink: ${unregistered}; preserve and inspect it before backup.`);
  }
}

// Only regular, named sidecars may enter a snapshot. Never follow links or
// accept file paths from the manifest. Hash the names and bytes together.
function learnerFiles(root: string, destination?: string): string | undefined {
  const source = join(root, "learner");
  if (!pathEntryExists(source)) return undefined;
  requireDirectory(source);
  const target = destination && join(destination, "learner");
  if (target) mkdirSync(target, { mode: 0o700 });
  // A crash while publishing a file can leave its unfinished copy behind. It was never acknowledged, so leave it out.
  const names = readdirSync(source).filter(name => !/^(?:key|(?:pending-)?[0-9a-f]{64})\.[0-9a-f]{24}$/u.test(name)).sort();
  if (!names.includes("key")) throw new Error("Missing learner store key.");
  const checksums = names.map(name => {
    if (!/^(?:key|(?:pending-)?[0-9a-f]{64}|(?:trail|cards)(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\.jsonl)$/u.test(name)) throw new Error("Unexpected file in learner directory.");
    const path = join(source, name);
    requireRegularFile(path);
    const bytes = readFileSync(path);
    if (target) writePrivateFile(join(target, name), bytes);
    return [name, hashBytes(bytes)];
  });
  if (target) syncFile(target);
  return hashBytes(Buffer.from(JSON.stringify(checksums)));
}

/**
 * Capture a whole managed learner store. The operator MUST stop all store
 * writers first: registry locking alone does not coordinate SQLite and Lab's
 * separate intent journal. Refuse journal ownership and detect committed
 * changes during capture as additional guards, not as a quiescence proof.
 */
export async function backupLearnerStore(snapshotDir: string, options: ProfileStoreOptions = {}) {
  const dataDir = realpathSync(resolveRuntimeDataDir(options));
  const paths = profilePaths({ dataDir });
  const draftOnly = !pathEntryExists(paths.registryPath) && pathEntryExists(join(dataDir, "learner", "key"));
  if (!draftOnly) checkedRegistry(paths);
  const requestedDestination = resolve(snapshotDir);
  if (pathEntryExists(requestedDestination)) throw new Error("Store backup destination already exists.");
  const destination = resolveProspectivePath(requestedDestination);
  if (isWithin(dataDir, destination)) throw new Error("Store backup destination must be outside the source store.");
  if (pathEntryExists(join(dataDir, "intent-bindings.json.lock"))) {
    throw new Error("Operation journal is locked; stop the backend and resolve any stale lock before backup.");
  }
  const lockPath = `${paths.registryPath}.lock.db`;
  if (pathEntryExists(lockPath)) requireRegularFile(lockPath);
  // Drafts and remembered questions can exist before any profile does.
  if (draftOnly) mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const lock = new Database(lockPath, { timeout: REGISTRY_LOCK_TIMEOUT_MS });
  const sources: Array<{ id: string; db: Database.Database; dataVersion: unknown }> = [];
  let temporary: string | undefined;
  try {
    chmodSync(lockPath, 0o600);
    lock.pragma(`busy_timeout = ${REGISTRY_LOCK_TIMEOUT_MS}`);
    lock.exec("BEGIN IMMEDIATE");
    const registry = draftOnly ? emptyRegistry() : checkedRegistry(paths);
    rejectUnregisteredDirectories(paths, registry);
    const registryBytes = draftOnly ? Buffer.from(JSON.stringify(registry)) : readFileSync(paths.registryPath);
    const journal = readJournal(dataDir, registry);
    if (journal.locked) throw new Error("Operation journal is locked; stop the backend before backup.");
    // Open all read connections before copying any DB, so data_version detects
    // commits to an earlier profile while a later one is being backed up.
    for (const profile of registry.profiles) {
      requireDirectory(managedProfileDirectory(paths, profile.id));
      if (
        existsSync(join(managedProfileDirectory(paths, profile.id), ".provisioning.json")) ||
        existsSync(join(managedProfileDirectory(paths, profile.id), ".pending-selection.json"))
      ) {
        throw new Error("Profile provisioning is incomplete; retry its confirmed onboarding before backup.");
      }
      const path = managedDatabasePath(paths, profile.id);
      requireRegularFile(path);
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        const sidecar = path + suffix;
        if (pathEntryExists(sidecar)) requireRegularFile(sidecar);
      }
      const db = new Database(path, { readonly: true, fileMustExist: true });
      sources.push({ id: profile.id, db, dataVersion: db.pragma("data_version", { simple: true }) });
    }
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    temporary = mkdtempSync(join(dirname(destination), ".store-backup-"));
    chmodSync(temporary, 0o700);
    const targetPaths = profilePaths({ dataDir: temporary });
    mkdirSync(targetPaths.profilesDir, { mode: 0o700 });
    writePrivateFile(targetPaths.registryPath, registryBytes);
    const learnerSha256 = learnerFiles(dataDir, temporary);
    const profiles: LearnerStoreManifest["profiles"] = [];
    for (const source of sources) {
      const dir = managedProfileDirectory(targetPaths, source.id);
      mkdirSync(dir, { mode: 0o700 });
      const path = managedDatabasePath(targetPaths, source.id);
      await source.db.backup(path);
      chmodSync(path, 0o600);
      validateSnapshotDatabase(path);
      syncFile(path);
      syncFile(dir);
      profiles.push({ id: source.id, sha256: databaseChecksum(path) });
    }
    if (journal.bytes !== null) writePrivateFile(join(temporary, "intent-bindings.json"), journal.bytes);
    const after = readJournal(dataDir, registry);
    if (after.locked ||
        learnerFiles(dataDir) !== learnerSha256 ||
        (draftOnly ? pathEntryExists(paths.registryPath) : !readFileSync(paths.registryPath).equals(registryBytes)) ||
        (journal.bytes === null ? after.bytes !== null : after.bytes === null || !journal.bytes.equals(after.bytes)) ||
        sources.some(source => source.db.pragma("data_version", { simple: true }) !== source.dataVersion)) {
      throw new Error("Learner store changed during backup; quiesce all writers and retry.");
    }
    const manifest: LearnerStoreManifest = {
      version: 1, schemaVersion: CURRENT_SCHEMA_VERSION, createdAt: new Date().toISOString(),
      registry: { sha256: hashBytes(registryBytes) },
      ...(learnerSha256 ? { learnerSha256 } : {}),
      profiles,
      operationJournal: { present: journal.present, sha256: journal.bytes === null ? null : hashBytes(journal.bytes) },
    };
    writePrivateFile(join(temporary, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    syncFile(targetPaths.profilesDir);
    syncFile(temporary);
    if (pathEntryExists(destination)) throw new Error("Store backup destination already exists.");
    renameSync(temporary, destination);
    temporary = undefined;
    syncFile(dirname(destination));
    lock.exec("COMMIT");
    return { snapshotDir: destination, manifest };
  } finally {
    for (const source of sources) source.db.close();
    lock.close(); // Releases the registry lock even on error.
    if (temporary !== undefined) rmSync(temporary, { recursive: true, force: true });
  }
}

function checkedChecksum(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid store snapshot checksum.");
  return value;
}

function readStoreManifest(snapshotDir: string): LearnerStoreManifest {
  const path = join(snapshotDir, "manifest.json");
  requireRegularFile(path);
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(raw) || raw.version !== 1 || raw.schemaVersion !== CURRENT_SCHEMA_VERSION ||
      !isRecord(raw.registry) || !Array.isArray(raw.profiles) || !isRecord(raw.operationJournal) ||
      typeof raw.operationJournal.present !== "boolean") {
    throw new Error("Unsupported store snapshot manifest or schema version.");
  }
  const profiles = raw.profiles.map(profile => {
    if (!isRecord(profile) || typeof profile.id !== "string") throw new Error("Invalid store snapshot profile.");
    return { id: assertProfileId(profile.id), sha256: checkedChecksum(profile.sha256) };
  });
  if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error("Duplicate store snapshot profile IDs.");
  const present = raw.operationJournal.present;
  if (!present && raw.operationJournal.sha256 !== null) throw new Error("Unexpected store snapshot journal checksum.");
  return {
    version: 1, schemaVersion: CURRENT_SCHEMA_VERSION, createdAt: requireTimestamp(raw.createdAt, "Store backup createdAt"),
    registry: { sha256: checkedChecksum(raw.registry.sha256) },
    ...(raw.learnerSha256 === undefined ? {} : { learnerSha256: checkedChecksum(raw.learnerSha256) }),
    profiles,
    operationJournal: { present, sha256: present ? checkedChecksum(raw.operationJournal.sha256) : null },
  };
}

function requireEmptyTarget(path: string): void {
  if (pathEntryExists(path)) {
    requireDirectory(path);
    if (readdirSync(path).length !== 0) throw new Error("Store restore target is not empty; refusing to overwrite or merge.");
  }
}

/** Restore only into a fresh/empty quiescent directory, preserving profile IDs and journal bytes. */
export function restoreLearnerStore(snapshotDir: string, targetDataDir: string) {
  const snapshot = realpathSync(snapshotDir);
  const requestedTarget = resolveRuntimeDataDir({ dataDir: targetDataDir });
  requireEmptyTarget(requestedTarget);
  const target = resolveProspectivePath(requestedTarget);
  if (isWithin(snapshot, target) || isWithin(target, snapshot)) throw new Error("Snapshot and restore target must be separate directories.");
  const manifest = readStoreManifest(snapshot);
  const sourcePaths = profilePaths({ dataDir: snapshot });
  const registry = checkedRegistry(sourcePaths);
  rejectUnregisteredDirectories(sourcePaths, registry);
  const registryBytes = readFileSync(sourcePaths.registryPath);
  if (hashBytes(registryBytes) !== manifest.registry.sha256) throw new Error("Store snapshot registry checksum mismatch.");
  const ids = registry.profiles.map(profile => profile.id).sort();
  if (JSON.stringify(ids) !== JSON.stringify(manifest.profiles.map(profile => profile.id).sort())) {
    throw new Error("Store snapshot registry and manifest profile IDs differ.");
  }
  const journal = readJournal(snapshot, registry);
  if (journal.locked || journal.present !== manifest.operationJournal.present ||
      (journal.bytes !== null && hashBytes(journal.bytes) !== manifest.operationJournal.sha256)) {
    throw new Error("Store snapshot operation journal checksum or presence mismatch.");
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(dirname(target), ".store-restore-"));
  try {
    chmodSync(temporary, 0o700);
    const targetPaths = profilePaths({ dataDir: temporary });
    mkdirSync(targetPaths.profilesDir, { mode: 0o700 });
    writePrivateFile(targetPaths.registryPath, registryBytes);
    if (learnerFiles(snapshot, temporary) !== manifest.learnerSha256) {
      throw new Error("Store snapshot learner checksum or presence mismatch.");
    }
    for (const profile of manifest.profiles) {
      requireDirectory(managedProfileDirectory(sourcePaths, profile.id));
      const source = managedDatabasePath(sourcePaths, profile.id);
      requireRegularFile(source);
      const dir = managedProfileDirectory(targetPaths, profile.id);
      mkdirSync(dir, { mode: 0o700 });
      const databasePath = managedDatabasePath(targetPaths, profile.id);
      copyFileSync(source, databasePath);
      chmodSync(databasePath, 0o600);
      if (databaseChecksum(databasePath) !== profile.sha256) throw new Error(`Store snapshot database checksum mismatch: ${profile.id}`);
      validateSnapshotDatabase(databasePath);
      syncFile(databasePath);
      syncFile(dir);
    }
    if (journal.bytes !== null) writePrivateFile(join(temporary, "intent-bindings.json"), journal.bytes);
    syncFile(targetPaths.profilesDir);
    syncFile(temporary);
    requireEmptyTarget(target);
    renameSync(temporary, target);
    syncFile(dirname(target));
    return { targetDataDir: target, restoredProfiles: ids, activeProfileId: registry.activeProfileId, journalRestored: journal.present };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
