import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTopic, listTopics } from "../src/db/database.js";
import { hashPayload } from "../src/operations/intent-store.js";
import { backupLearnerStore, createProfile, inspectLearnerStore, openProfileDatabase, restoreLearnerStore, selectProfile } from "../src/profile/index.js";

describe("coordinated learner store recovery", () => {
  let root: string;
  let dataDir: string;
  const binding = {
    bindingId: "b", profile: "economics", goalId: "goal", source: "recommendation",
    createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z", consumedBy: null,
    coreRevision: "frozen", contractVersion: 2, intent: { objectiveId: "synthetic" }, effective: {}, anchor: { state: "a" },
  };
  const operationId = hashPayload(["open", "economics", "b"]);
  const pending = {
    operationId, kind: "open", completed: false, profile: "economics", bindingId: "b",
    createdAt: binding.createdAt, payloadHash: hashPayload({ promptText: "synthetic" }),
    receipt: { profile: "economics", attemptId: 1, sessionId: 1, challengeId: "synthetic", challengeVersion: 1 },
  };
  const journal = JSON.stringify({
    version: 2, bindings: { b: binding }, operations: { [operationId]: pending }, replacements: {},
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "learning-os-store-"));
    dataDir = join(root, "data");
    createProfile({ id: "economics", displayName: "Economics" }, { dataDir });
    createProfile({ id: "second", displayName: "Second" }, { dataDir });
    selectProfile("economics", { dataDir });
    writeFileSync(join(dataDir, "intent-bindings.json"), journal, { mode: 0o600 });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("preserves all profiles, active ID, committed WAL state and opaque journal bytes", async () => {
    const db = openProfileDatabase("economics", { dataDir });
    try {
      db.pragma("wal_autocheckpoint = 0");
      createTopic(db, { id: "economics", name: "Economics" });
      expect(statSync(join(dataDir, "profiles", "economics", "tutor.db-wal")).size).toBeGreaterThan(0);
      const inspected = inspectLearnerStore({ dataDir });
      expect(inspected.operationJournal).toEqual({ present: true, locked: false, pendingOperationCount: 1, activeBindingCount: 1 });
      const snapshot = join(root, "snapshot");
      const backup = await backupLearnerStore(snapshot, { dataDir });
      expect(backup.manifest.profiles.map(p => p.id)).toEqual(["economics", "second"]);
      expect(backup.manifest.operationJournal.present).toBe(true);
      const restored = join(root, "restored");
      mkdirSync(restored);
      expect(restoreLearnerStore(snapshot, restored)).toMatchObject({
        restoredProfiles: ["economics", "second"], activeProfileId: "economics", journalRestored: true,
      });
      expect(readFileSync(join(restored, "profiles", "registry.json"))).toEqual(readFileSync(join(dataDir, "profiles", "registry.json")));
      expect(readFileSync(join(restored, "intent-bindings.json"), "utf8")).toBe(journal);
      expect(existsSync(join(restored, "profiles", "registry.json.lock.db"))).toBe(false);
      const copy = openProfileDatabase("economics", { dataDir: restored });
      try { expect(listTopics(copy)).toEqual(expect.arrayContaining([expect.objectContaining({ id: "economics" })])); }
      finally { copy.close(); }
      expect(() => restoreLearnerStore(snapshot, restored)).toThrow(/not empty/);
      await expect(backupLearnerStore(snapshot, { dataDir })).rejects.toThrow(/already exists/);
    } finally { db.close(); }
  });

  it("rejects corrupt files without publishing a target", async () => {
    const snapshot = join(root, "snapshot");
    await backupLearnerStore(snapshot, { dataDir });
    for (const path of ["profiles/registry.json", "intent-bindings.json", "profiles/economics/tutor.db"]) {
      const file = join(snapshot, path);
      const original = readFileSync(file);
      writeFileSync(file, Buffer.concat([original, Buffer.from(" ")]));
      const target = join(root, "restored");
      expect(() => restoreLearnerStore(snapshot, target)).toThrow(/checksum/i);
      expect(existsSync(target)).toBe(false);
      expect(readdirSync(root).some(name => name.startsWith(".store-restore-"))).toBe(false);
      writeFileSync(file, original);
    }
  });

  it("rejects a live or stale journal lock, malformed journal, and unregistered profiles", async () => {
    const snapshot = join(root, "snapshot");
    const lock = join(dataDir, "intent-bindings.json.lock");
    writeFileSync(lock, JSON.stringify({ pid: process.pid }));
    await expect(backupLearnerStore(snapshot, { dataDir })).rejects.toThrow(/journal is locked/);
    expect(existsSync(lock)).toBe(true);
    rmSync(lock);
    writeFileSync(join(dataDir, "intent-bindings.json"), "{}");
    await expect(backupLearnerStore(snapshot, { dataDir })).rejects.toThrow(/corrupt operation journal/);
    writeFileSync(join(dataDir, "intent-bindings.json"), journal);
    mkdirSync(join(dataDir, "profiles", "orphan"));
    expect(inspectLearnerStore({ dataDir }).unregisteredProfileDirectories).toEqual(["orphan"]);
    await expect(backupLearnerStore(snapshot, { dataDir })).rejects.toThrow(/unregistered profile/i);
    expect(existsSync(snapshot)).toBe(false);
  });

  it("supports a store without a Lab journal and refuses unsafe destination paths", async () => {
    rmSync(join(dataDir, "intent-bindings.json"));
    await expect(backupLearnerStore(join(dataDir, "backup"), { dataDir })).rejects.toThrow(/outside the source/);
    const snapshot = join(root, "snapshot");
    await backupLearnerStore(snapshot, { dataDir });
    const target = join(root, "restored");
    expect(restoreLearnerStore(snapshot, target).journalRestored).toBe(false);
    expect(existsSync(join(target, "intent-bindings.json"))).toBe(false);
    const empty = join(root, "empty");
    mkdirSync(empty);
    const alias = join(root, "alias");
    symlinkSync(empty, alias, "dir");
    expect(() => restoreLearnerStore(snapshot, alias)).toThrow(/Expected directory/);
    expect(readdirSync(empty)).toEqual([]);
  });

  it("rejects aliases into the source or snapshot before creating parent directories", async () => {
    const sourceAlias = join(root, "source-alias");
    symlinkSync(dataDir, sourceAlias, "junction");
    await expect(backupLearnerStore(join(sourceAlias, "new", "snapshot"), { dataDir })).rejects.toThrow(/outside the source/);
    expect(existsSync(join(dataDir, "new"))).toBe(false);
    const snapshot = join(root, "snapshot");
    await backupLearnerStore(snapshot, { dataDir });
    const snapshotAlias = join(root, "snapshot-alias");
    symlinkSync(snapshot, snapshotAlias, "junction");
    expect(() => restoreLearnerStore(snapshot, join(snapshotAlias, "new", "target"))).toThrow(/separate directories/);
    expect(existsSync(join(snapshot, "new"))).toBe(false);
  });

  it("refuses journals with missing replay fields or dangling references", async () => {
    const snapshot = join(root, "snapshot");
    for (const [operations, bindings, replacements] of [
      [{ op: { completed: false } }, { b: binding }, {}],
      [{ [operationId]: pending }, {}, {}],
      [{}, { b: { ...binding, profile: "unregistered" } }, {}],
      [{}, { b: binding }, { '["economics","goal"]': "missing" }],
    ]) {
      writeFileSync(join(dataDir, "intent-bindings.json"), JSON.stringify({ version: 2, bindings, operations, replacements }));
      await expect(backupLearnerStore(snapshot, { dataDir })).rejects.toThrow(/corrupt operation journal/);
      expect(existsSync(snapshot)).toBe(false);
    }
  });

  it("rejects a registered database that is missing or links outside the store", async () => {
    const path = join(dataDir, "profiles", "economics", "tutor.db");
    const detached = join(root, "detached.db");
    const snapshot = join(root, "snapshot");
    renameSync(path, detached);
    expect(inspectLearnerStore({ dataDir }).profiles[0]?.databasePresent).toBe(false);
    await expect(backupLearnerStore(snapshot, { dataDir })).rejects.toThrow(/ENOENT/);
    symlinkSync(detached, path);
    await expect(backupLearnerStore(snapshot, { dataDir })).rejects.toThrow(/Expected regular file/);
    expect(existsSync(snapshot)).toBe(false);
  });

  it("discards a snapshot when a profile commits during backup", async () => {
    const db = openProfileDatabase("economics", { dataDir });
    const snapshot = join(root, "snapshot");
    try {
      const backup = backupLearnerStore(snapshot, { dataDir });
      createTopic(db, { id: "concurrent", name: "Concurrent" });
      await expect(backup).rejects.toThrow(/changed during backup/);
      expect(existsSync(snapshot)).toBe(false);
      expect(readdirSync(root).some(name => name.startsWith(".store-backup-"))).toBe(false);
    } finally { db.close(); }
  });
});
