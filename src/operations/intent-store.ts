/**
 * Durable, transport-independent intent bindings and open/reject journal.
 * Version 2 is the existing Lab on-disk format. The SQLite commit decision
 * belongs to the operation executor, not to the journal or snapshot reader.
 */
import Database from "better-sqlite3";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const BINDING_CONTRACT_VERSION = 2;
const STORE_VERSION = 2;
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1000;

type Payload = Record<string, unknown>;
type OperationKind = "open" | "reject";

export interface BindingFields {
  source: string;
  profile: string;
  goalId: string;
  intent: Payload;
  effective: Payload;
  anchor: Payload & { state: string };
}

export interface IntentBinding extends BindingFields {
  bindingId: string;
  createdAt: string;
  expiresAt: string;
  coreRevision: string;
  contractVersion: number;
  teachingContractSha256?: string;
  consumedBy: string | null;
}

export interface Receipt extends Payload {
  profile: string;
  attemptId: number;
  sessionId: number;
}

export type OperationInput = {
  operationId: string;
  profile: string;
  payloadHash: string;
} & ({
  kind: "open";
  bindingId: string;
  receipt: Receipt & { challengeId: string; challengeVersion: number };
} | {
  kind: "reject";
  replacement: IntentBinding;
  receipt: Receipt & { intentBinding: string; disposition: Payload };
});

export type JournalOperation = OperationInput & {
  createdAt: string;
  completed: boolean;
  completedAt?: string;
};

export interface IntentJournalState {
  version: 2;
  bindings: Record<string, IntentBinding>;
  operations: Record<string, JournalOperation>;
  replacements: Record<string, string>;
}

export function hashPayload(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}

function emptyState(): IntentJournalState {
  return { version: STORE_VERSION, bindings: {}, operations: {}, replacements: {} };
}

function key(profile: string, goalId: string): string {
  return JSON.stringify([profile, goalId]);
}

function isRecord(value: unknown): value is Payload {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function timestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** One version-2 structural validator shared by runtime startup and store backup/restore.
 * Opaque intent/receipt payloads and the SQLite commit decision remain the executor's responsibility.
 */
export function validateIntentJournal(raw: unknown, registeredProfiles?: ReadonlySet<string>): IntentJournalState {
  const invalid = new Error("Unsupported or corrupt operation journal.");
  if (!isRecord(raw) || raw.version !== STORE_VERSION || !isRecord(raw.bindings) ||
      !isRecord(raw.operations) || !isRecord(raw.replacements)) throw invalid;
  const { bindings, operations, replacements } = raw;
  const knownProfile = (id: unknown): id is string => nonempty(id) && (!registeredProfiles || registeredProfiles.has(id));
  function isBinding(binding: unknown): binding is IntentBinding {
    return isRecord(binding) && nonempty(binding.bindingId) && knownProfile(binding.profile) &&
      nonempty(binding.goalId) && nonempty(binding.source) && nonempty(binding.coreRevision) &&
      binding.contractVersion === BINDING_CONTRACT_VERSION &&
      (binding.teachingContractSha256 === undefined || nonempty(binding.teachingContractSha256)) &&
      timestamp(binding.createdAt) &&
      timestamp(binding.expiresAt) && (binding.consumedBy === null || nonempty(binding.consumedBy)) &&
      isRecord(binding.intent) && isRecord(binding.effective) &&
      isRecord(binding.anchor) && nonempty(binding.anchor.state);
  }
  for (const [id, binding] of Object.entries(bindings)) {
    if (!isBinding(binding) || binding.bindingId !== id) throw invalid;
  }
  for (const [id, op] of Object.entries(operations)) {
    if (!isRecord(op) || op.operationId !== id || typeof op.completed !== "boolean" ||
        !timestamp(op.createdAt) || (op.completed && !timestamp(op.completedAt)) ||
        !knownProfile(op.profile) || !nonempty(op.payloadHash) || !isRecord(op.receipt) ||
        op.receipt.profile !== op.profile || !positiveId(op.receipt.attemptId) ||
        !positiveId(op.receipt.sessionId)) throw invalid;
    if (op.kind === "open") {
      const binding = typeof op.bindingId === "string" && Object.hasOwn(bindings, op.bindingId)
        ? bindings[op.bindingId] : undefined;
      if (!isBinding(binding) || binding.profile !== op.profile ||
          id !== hashPayload(["open", op.profile, binding.bindingId]) ||
          !nonempty(op.receipt.challengeId) || !positiveId(op.receipt.challengeVersion) ||
          (op.completed && binding.consumedBy !== id)) throw invalid;
    } else if (op.kind === "reject") {
      if (!isBinding(op.replacement) || op.replacement.profile !== op.profile ||
          id !== hashPayload(["reject", op.profile, op.receipt.attemptId]) ||
          op.replacement.bindingId !== op.receipt.intentBinding || !isRecord(op.receipt.disposition) ||
          (op.completed && !Object.hasOwn(bindings, op.replacement.bindingId))) throw invalid;
    } else {
      throw invalid;
    }
  }
  for (const [replacementKey, id] of Object.entries(replacements)) {
    const binding = typeof id === "string" && Object.hasOwn(bindings, id) ? bindings[id] : undefined;
    if (!isBinding(binding) || binding.consumedBy || replacementKey !== key(binding.profile, binding.goalId)) throw invalid;
  }
  return raw as unknown as IntentJournalState;
}

export function parseIntentJournal(bytes: string | Buffer, registeredProfiles?: ReadonlySet<string>): IntentJournalState {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString());
  } catch {
    throw new Error("Unsupported or corrupt operation journal.");
  }
  return validateIntentJournal(raw, registeredProfiles);
}

export function summarizeIntentJournal(state: IntentJournalState, now = Date.now()) {
  return {
    pendingOperationCount: Object.values(state.operations).filter(op => !op.completed).length,
    activeBindingCount: Object.values(state.bindings).filter(binding => !binding.consumedBy && Date.parse(binding.expiresAt) > now).length,
  };
}

function isPidAlive(pid: unknown): boolean {
  if (!positiveId(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function lockedError(message: string) {
  return Object.assign(new Error(message), { code: "INTENT_STORE_LOCKED" });
}

export interface IntentStoreOptions {
  path: string;
  coreRevision: string;
  teachingContractSha256?: string;
  ttlMs?: number;
  retentionMs?: number;
  now?: () => string;
}

/**
 * Keep the legacy PID lock for backup/older-runtime compatibility. A SQLite
 * guard serializes ownership acquisition and stale-lock removal between new
 * runtimes, and is released by the OS on crash. Never run old and new writers
 * concurrently against the same store; migration requires quiescence.
 */
export function createIntentStore({
  path, coreRevision, teachingContractSha256, ttlMs = DEFAULT_TTL_MS,
  retentionMs = Math.max(ttlMs * 2, DEFAULT_RETENTION_MS),
  now = () => new Date().toISOString(),
}: IntentStoreOptions) {
  if (!path || !coreRevision || !Number.isFinite(ttlMs) || ttlMs <= 0 ||
      !Number.isFinite(retentionMs) || retentionMs <= 0) {
    throw new Error("Invalid intent store configuration.");
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lockPath = `${path}.lock`;
  const guardPath = `${path}.guard.db`;
  const guard = new Database(guardPath, { timeout: 0 });
  const lockToken = randomBytes(16).toString("hex");
  let lockHeld = false;
  let closed = false;

  function releaseLock() {
    if (closed) return;
    closed = true;
    process.off("exit", releaseLock);
    try {
      if (lockHeld) {
        const current: unknown = JSON.parse(readFileSync(lockPath, "utf8"));
        if (isRecord(current) && current.token === lockToken) rmSync(lockPath, { force: true });
      }
    } catch {
      // Never remove an unrecognized lock.
    } finally {
      lockHeld = false;
      guard.close();
    }
  }

  function acquireLock() {
    chmodSync(guardPath, 0o600);
    try {
      guard.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if ((error as { code?: string }).code === "SQLITE_BUSY") throw lockedError("Intent binding store is already owned by a live process.");
      throw error;
    }
    if (existsSync(lockPath)) {
      let existing: unknown;
      try {
        existing = JSON.parse(readFileSync(lockPath, "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw lockedError("Intent binding store has an unreadable ownership lock; resolve it offline.");
        }
      }
      if (existing !== undefined) {
        if (!isRecord(existing) || !positiveId(existing.pid) || !nonempty(existing.token)) {
          throw lockedError("Intent binding store has an invalid ownership lock; resolve it offline.");
        }
        if (isPidAlive(existing.pid)) throw lockedError(`Intent binding store is already owned by live process ${existing.pid}.`);
        rmSync(lockPath, { force: true });
      }
    }
    // Publish the complete legacy marker atomically, without overwriting an
    // unexpected owner. A crash before publication leaves no empty lock.
    const temporary = `${path}.tmp-lock-${lockToken}`;
    try {
      const fd = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, token: lockToken, acquiredAt: now() }));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      linkSync(temporary, lockPath);
      lockHeld = true;
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  let state: IntentJournalState;
  try {
    acquireLock();
    process.once("exit", releaseLock);
    state = existsSync(path) ? parseIntentJournal(readFileSync(path)) : emptyState();
    if (existsSync(path) && pruneInPlace(structuredClone(state))) update(() => {});
  } catch (error) {
    releaseLock();
    throw error;
  }

  function ensureOpen() {
    if (closed || !lockHeld) throw new Error("Intent binding store is closed.");
  }

  function pruneInPlace(next: IntentJournalState) {
    let changed = false;
    const currentMs = Date.parse(now());
    const cutoffMs = currentMs - retentionMs;
    const activeReplacementIds = new Set(Object.values(next.replacements));
    for (const [opId, op] of Object.entries(next.operations)) {
      if (!op.completed) continue;
      if (op.kind === "reject" && activeReplacementIds.has(op.replacement.bindingId)) continue;
      if (Date.parse(op.completedAt ?? op.createdAt) <= cutoffMs) {
        delete next.operations[opId];
        changed = true;
      }
    }
    const referencedBindings = new Set(activeReplacementIds);
    for (const op of Object.values(next.operations)) {
      referencedBindings.add(op.kind === "open" ? op.bindingId : op.replacement.bindingId);
    }
    for (const [bindingId, binding] of Object.entries(next.bindings)) {
      if (!referencedBindings.has(bindingId) && Date.parse(binding.expiresAt) <= currentMs) {
        delete next.bindings[bindingId];
        changed = true;
      }
    }
    return changed;
  }

  function update(change: (next: IntentJournalState) => void) {
    ensureOpen();
    const next = structuredClone(state);
    change(next);
    pruneInPlace(next);
    validateIntentJournal(next);
    const tmp = `${path}.tmp-${process.pid}-${randomBytes(8).toString("hex")}`;
    try {
      const file = openSync(tmp, "wx", 0o600);
      try {
        writeFileSync(file, JSON.stringify(next));
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      renameSync(tmp, path);
      state = next;
      const directory = openSync(dirname(path), "r");
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  function makeBinding({ source, profile, goalId, intent, effective, anchor }: BindingFields): IntentBinding {
    ensureOpen();
    const createdAt = now();
    return {
      bindingId: `ib_${randomBytes(24).toString("hex")}`,
      source, profile, goalId, intent, effective, anchor, createdAt,
      expiresAt: new Date(Date.parse(createdAt) + ttlMs).toISOString(),
      coreRevision, contractVersion: BINDING_CONTRACT_VERSION,
      ...(teachingContractSha256 ? { teachingContractSha256 } : {}),
      consumedBy: null,
    };
  }

  function issue(fields: BindingFields) {
    const binding = makeBinding(fields);
    update(next => { next.bindings[binding.bindingId] = binding; });
    return structuredClone(binding);
  }

  function peek(bindingId: string) {
    ensureOpen();
    return Object.hasOwn(state.bindings, bindingId) ? structuredClone(state.bindings[bindingId]!) : null;
  }

  function operationFor(kind: OperationKind, profile: string, subject: unknown) {
    ensureOpen();
    const operationId = hashPayload([kind, profile, subject]);
    const existing = state.operations[operationId];
    return { operationId, existing: existing ? structuredClone(existing) : null };
  }

  /** Revoked/superseded/stale tokens are never openable. A consumed token can
   * only replay its own retained completed operation, not open another attempt.
   */
  function openOperationFor(binding: IntentBinding) {
    const result = operationFor("open", binding.profile, binding.bindingId);
    return {
      ...result,
      blocked: binding.consumedBy !== null &&
        (binding.consumedBy !== result.operationId || !result.existing?.completed),
    };
  }

  function prepare(operation: OperationInput) {
    update(next => {
      if (Object.hasOwn(next.operations, operation.operationId)) throw new Error("Intent operation already exists.");
      next.operations[operation.operationId] = { ...operation, createdAt: now(), completed: false };
    });
  }

  function abort(operationId: string) {
    ensureOpen();
    if (!Object.hasOwn(state.operations, operationId)) return;
    update(next => {
      if (!next.operations[operationId]?.completed) delete next.operations[operationId];
    });
  }

  function complete(operation: { operationId: string }) {
    update(next => {
      const entry = next.operations[operation.operationId];
      if (!entry) throw new Error("Unknown intent operation.");
      // Never resurrect a completed rejection's cancelled or superseded token.
      if (entry.completed) return;
      entry.completed = true;
      entry.completedAt = now();
      if (entry.kind === "open") {
        const binding = next.bindings[entry.bindingId]!;
        binding.consumedBy = entry.operationId;
        const replacementKey = key(binding.profile, binding.goalId);
        if (next.replacements[replacementKey] === binding.bindingId) delete next.replacements[replacementKey];
      } else {
        const binding = entry.replacement;
        next.bindings[binding.bindingId] = binding;
        next.replacements[key(binding.profile, binding.goalId)] = binding.bindingId;
      }
    });
  }

  type ReplacementVerdict = { status: string; reason?: string; anchor?: BindingFields["anchor"]; effective?: Payload };
  function pendingReplacement(profile: string, goalId: string, evaluate: (binding: IntentBinding) => ReplacementVerdict | null | undefined) {
    ensureOpen();
    const replacementKey = key(profile, goalId);
    const bindingId = state.replacements[replacementKey];
    const binding = bindingId ? peek(bindingId) : null;
    if (!bindingId || !binding || binding.consumedBy) return null;
    const verdict = evaluate(binding);
    if (!verdict || verdict.status === "stale") {
      update(next => {
        const old = next.bindings[bindingId];
        if (old && !old.consumedBy) old.consumedBy = "stale";
        if (next.replacements[replacementKey] === bindingId) delete next.replacements[replacementKey];
      });
      return { status: "stale" as const, reason: verdict?.reason ?? "state_drift", binding: null };
    }
    const anchor = verdict.anchor ?? binding.anchor;
    const effective = verdict.effective ?? binding.effective;
    if (binding.expiresAt > now() && binding.anchor.state === anchor.state &&
        hashPayload(binding.effective) === hashPayload(effective)) return { status: "active" as const, binding };
    const refreshed = makeBinding({ ...binding, anchor, effective });
    update(next => {
      next.bindings[refreshed.bindingId] = refreshed;
      next.bindings[bindingId]!.consumedBy = "superseded";
      next.replacements[replacementKey] = refreshed.bindingId;
    });
    return { status: "renewed" as const, binding: structuredClone(refreshed) };
  }

  function clearReplacement(profile: string, goalId: string, reason = "cancelled") {
    ensureOpen();
    const replacementKey = key(profile, goalId);
    const bindingId = state.replacements[replacementKey];
    if (!bindingId) return { cleared: false, bindingId: null };
    update(next => {
      const old = next.bindings[bindingId];
      if (old && !old.consumedBy) old.consumedBy = reason;
      if (next.replacements[replacementKey] === bindingId) delete next.replacements[replacementKey];
    });
    return { cleared: true, bindingId };
  }

  function prune() {
    ensureOpen();
    if (!pruneInPlace(structuredClone(state))) return false;
    update(() => {});
    return true;
  }

  return {
    contractVersion: BINDING_CONTRACT_VERSION, lockPath,
    issue, makeBinding, peek, operationFor, openOperationFor, prepare, abort, complete,
    pendingReplacement, clearReplacement, prune, close: releaseLock,
    hasReplacement: (profile: string, goalId: string) => { ensureOpen(); return Object.hasOwn(state.replacements, key(profile, goalId)); },
    pendingOperations: () => { ensureOpen(); return structuredClone(Object.values(state.operations).filter(op => !op.completed)); },
    isExpired: (binding: IntentBinding) => binding.expiresAt <= now(),
  };
}
