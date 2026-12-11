import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIntentStore, hashPayload, parseIntentJournal, summarizeIntentJournal, type IntentBinding } from "../src/operations/intent-store.js";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const fields = { source: "recommendation", profile: "learner", goalId: "goal", intent: { objectiveId: "economics:explain" }, effective: {}, anchor: { state: "anchor" } };
const receipt = { profile: fields.profile, sessionId: 1, attemptId: 1, challengeId: "economics", challengeVersion: 1 };

describe("shared version-2 intent journal", () => {
  let root: string;
  let path: string;
  let clock: number;
  let store: ReturnType<typeof createIntentStore> | undefined;
  const children: ChildProcess[] = [];
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "learning-os-intent-store-"));
    path = join(root, "intent-bindings.json");
    clock = Date.parse("2026-12-11T00:00:00Z");
  });
  afterEach(async () => {
    store?.close();
    store = undefined;
    for (const child of children.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, "exit");
        child.kill("SIGKILL");
        await exit;
      }
    }
    rmSync(root, { recursive: true, force: true });
  });
  function open() {
    store = createIntentStore({ path, coreRevision: "frozen", ttlMs: 1000, retentionMs: 2000, now: () => new Date(clock).toISOString() });
    return store;
  }
  function reopen() { store?.close(); return open(); }
  function prepareOpen(binding: IntentBinding) {
    const { operationId } = store!.operationFor("open", binding.profile, binding.bindingId);
    store!.prepare({ operationId, kind: "open", profile: binding.profile, bindingId: binding.bindingId, payloadHash: hashPayload("payload"), receipt });
    return operationId;
  }
  function reject() {
    const replacement = store!.makeBinding({ ...fields, source: "replacement" });
    const { operationId } = store!.operationFor("reject", fields.profile, receipt.attemptId);
    store!.prepare({ operationId, kind: "reject", profile: fields.profile, payloadHash: hashPayload("reject"), replacement, receipt: { ...receipt, disposition: { attempt_id: 1 }, intentBinding: replacement.bindingId } });
    store!.complete({ operationId });
    return { replacement, operationId };
  }

  it("preserves exact pending and completed open receipts across reopen, and permits only the original replay", () => {
    const binding = open().issue(fields);
    const operationId = prepareOpen(binding);
    const before = readFileSync(path);
    expect(reopen().pendingOperations()).toMatchObject([{ operationId, completed: false, receipt }]);
    expect(readFileSync(path)).toEqual(before);
    expect(store!.openOperationFor(store!.peek(binding.bindingId)!)).toMatchObject({ blocked: false, existing: { completed: false } });
    store!.complete({ operationId });
    const committed = readFileSync(path);
    reopen();
    expect(store!.openOperationFor(store!.peek(binding.bindingId)!)).toMatchObject({ blocked: false, existing: { completed: true, receipt } });
    expect(store!.pendingOperations()).toEqual([]);
    store!.complete({ operationId });
    expect(readFileSync(path)).toEqual(committed);
    expect(summarizeIntentJournal(parseIntentJournal(committed, new Set(["learner"])), clock)).toEqual({ pendingOperationCount: 0, activeBindingCount: 0 });
  });

  it("aborts an uncommitted operation without consuming its binding", () => {
    const binding = open().issue(fields);
    const operationId = prepareOpen(binding);
    reopen().abort(operationId);
    expect(store!.openOperationFor(store!.peek(binding.bindingId)!)).toMatchObject({ existing: null, blocked: false });
    expect(store!.peek(binding.bindingId)?.consumedBy).toBeNull();
    expect(prepareOpen(binding)).toBe(operationId);
    store!.complete({ operationId });
    expect(store!.peek(binding.bindingId)?.consumedBy).toBe(operationId);
  });

  it("rejects cancelled, stale and superseded replacement bindings without resurrecting them on completion replay", () => {
    open();
    const { replacement, operationId } = reject();
    const renewed = store!.pendingReplacement(fields.profile, fields.goalId, () => ({ status: "valid", anchor: { state: "changed" } }));
    expect(renewed?.status).toBe("renewed");
    expect(store!.openOperationFor(store!.peek(replacement.bindingId)!)).toMatchObject({ blocked: true });
    const newId = renewed!.binding!.bindingId;
    store!.clearReplacement(fields.profile, fields.goalId);
    expect(reopen().openOperationFor(store!.peek(newId)!)).toMatchObject({ blocked: true });
    store!.complete({ operationId });
    expect(store!.hasReplacement(fields.profile, fields.goalId)).toBe(false);
    expect(store!.openOperationFor(store!.peek(replacement.bindingId)!)).toMatchObject({ blocked: true });
    // A separate goal/profile rejection exercises stale clearing too.
    const staleFields = { ...fields, profile: "other" };
    const stale = store!.makeBinding({ ...staleFields, source: "replacement" });
    const second = store!.operationFor("reject", staleFields.profile, 2);
    store!.prepare({ operationId: second.operationId, kind: "reject", profile: staleFields.profile, payloadHash: hashPayload("second"),
      replacement: stale, receipt: { profile: staleFields.profile, attemptId: 2, sessionId: 2, intentBinding: stale.bindingId, disposition: {} } });
    store!.complete(second);
    expect(store!.pendingReplacement(stale.profile, stale.goalId, () => ({ status: "stale" }))).toMatchObject({ status: "stale", binding: null });
    expect(store!.openOperationFor(store!.peek(stale.bindingId)!)).toMatchObject({ blocked: true });
  });

  it("shares strict validation with backup and rejects corrupt startup without retaining ownership", () => {
    const binding = open().issue(fields);
    prepareOpen(binding);
    const valid = readFileSync(path);
    store!.close();
    const state = JSON.parse(valid.toString());
    state.operations[Object.keys(state.operations)[0]].receipt.sessionId = 0;
    writeFileSync(path, JSON.stringify(state));
    expect(() => parseIntentJournal(readFileSync(path))).toThrow(/corrupt operation journal/);
    expect(() => open()).toThrow(/corrupt operation journal/);
    expect(existsSync(path + ".lock")).toBe(false);
    writeFileSync(path, valid);
    expect(open().pendingOperations()).toHaveLength(1);
    expect(() => parseIntentJournal(valid, new Set(["other"]))).toThrow(/corrupt operation journal/);
  });

  it("prunes unused bindings and completed receipts while retaining pending operations and replacement obligations", () => {
    const unused = open().issue(fields);
    const completed = store!.issue(fields);
    const completedId = prepareOpen(completed);
    store!.complete({ operationId: completedId });
    const pending = store!.issue(fields);
    const pendingId = prepareOpen(pending);
    const { replacement } = reject();
    clock += 3500;
    expect(store!.prune()).toBe(true);
    expect(store!.peek(unused.bindingId)).toBeNull();
    expect(store!.peek(completed.bindingId)).toBeNull();
    expect(store!.operationFor("open", fields.profile, pending.bindingId).existing?.operationId).toBe(pendingId);
    expect(store!.peek(replacement.bindingId)).not.toBeNull();
  });

  it("serializes concurrent owners, recovers an ordinary dead PID lock and refuses an unreadable one", async () => {
    const code = `
      import { createIntentStore } from './src/operations/intent-store.ts';
      const store = createIntentStore({path: process.argv[1], coreRevision: 'frozen'});
      process.stdout.write('owned\\n');
      setInterval(() => {}, 1000);
    `;
    const start = () => {
      const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code, path], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
      children.push(child);
      return child;
    };
    const owner = start();
    await Promise.race([
      once(owner.stdout!, "data"),
      once(owner, "exit").then(() => { throw new Error("Owner exited before acquiring lock."); }),
    ]);
    expect(() => open()).toThrow(/already owned/);
    const exit = once(owner, "exit");
    owner.kill("SIGKILL");
    await exit;
    expect(existsSync(path + ".lock")).toBe(true);
    open().close();
    expect(existsSync(path + ".lock")).toBe(false);
    writeFileSync(path + ".lock", "{");
    expect(() => open()).toThrow(/unreadable ownership lock/);
    expect(readFileSync(path + ".lock", "utf8")).toBe("{");
    rmSync(path + ".lock");
    open();
  }, 15000);
});
