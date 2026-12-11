import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { inspectProfileHealth } from "../src/diagnostics.js";
import { inspectDoctor } from "../src/operator/doctor.js";
import { createProfile, getActiveProfile, selectProfile } from "../src/profile/index.js";
import { collectProgress } from "../src/progress.js";
import { createLearningOsRuntime } from "../src/runtime.js";

const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  roots.splice(0).forEach(path => rmSync(path, { recursive: true, force: true }));
});
function store() {
  const path = mkdtempSync(join(tmpdir(), "los-final-closure-"));
  roots.push(path);
  return path;
}
function snapshot(root: string, sub = ""): unknown[] {
  return readdirSync(join(root, sub), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const path = join(sub, entry.name);
    if (entry.isDirectory()) return snapshot(root, path);
    const bytes = readFileSync(join(root, path));
    return [{ path, mtime: String(statSync(join(root, path), { bigint: true }).mtimeNs),
      sha256: createHash("sha256").update(bytes).digest("hex") }];
  });
}
function cli(dataDir: string, args: string[], input?: string) {
  return spawnSync(process.execPath, [join(repo, "dist/cli.js"), "--data-dir", dataDir, ...args], {
    cwd: repo, input, encoding: "utf8", timeout: 15_000,
    env: { ...process.env, LEARNING_OS_DATA_DIR: dataDir, LEARNING_OS_REPOS_CONFIG: undefined },
  });
}

it("routes status, reports and diagnostics by explicit profile, configured default, then active selection", async () => {
  const dataDir = store();
  createProfile({ id: "active", displayName: "Active learner" }, { dataDir });
  createProfile({ id: "configured", displayName: "Configured learner" }, { dataDir });
  selectProfile("active", { dataDir });
  vi.stubEnv("LEARNING_OS_DEFAULT_PROFILE", "configured");
  const registry = readFileSync(join(dataDir, "profiles/registry.json"));
  const runtime = createLearningOsRuntime({ dataDir });
  try {
    expect((await runtime.callTool("study_status", {})).profile).toBe("configured");
    expect(collectProgress({ dataDir }).profile?.id).toBe("configured");
    expect(inspectProfileHealth(undefined, { dataDir }).profileId).toBe("configured");
    expect((await inspectDoctor({ dataDir })).checks).toContainEqual(expect.objectContaining({
      id: "effective_profile", details: { profileId: "configured", source: "configured_default" },
    }));
    expect(collectProgress({ dataDir, profile: "active" }).profile?.id).toBe("active");
    expect(inspectProfileHealth("active", { dataDir }).profileId).toBe("active");
    expect((await inspectDoctor({ dataDir, profile: "active" })).checks).toContainEqual(expect.objectContaining({
      id: "effective_profile", details: { profileId: "active", source: "explicit" },
    }));
    const out = dataDir + ".html";
    const report = cli(dataDir, ["report", "--out", out]);
    try {
      expect(report.status, report.stderr).toBe(0);
      expect(readFileSync(out, "utf8")).toContain("Configured learner");
    } finally { rmSync(out, { force: true }); }
    vi.stubEnv("LEARNING_OS_DEFAULT_PROFILE", "");
    expect(collectProgress({ dataDir }).profile?.id).toBe("active");
    expect(inspectProfileHealth(undefined, { dataDir }).profileId).toBe("active");
    expect(getActiveProfile({ dataDir })?.id).toBe("active");
    expect(readFileSync(join(dataDir, "profiles/registry.json"))).toEqual(registry);
  } finally { runtime.close(); }
}, 20_000);

it("supports unchanged-file operator inspection and explanation while a tracked runtime owns the store", async () => {
  const dataDir = store();
  createProfile({ id: "learner", displayName: "Learner" }, { dataDir });
  selectProfile("learner", { dataDir });
  const owner = createLearningOsRuntime({ dataDir });
  try {
    const before = snapshot(dataDir);
    for (const args of [["doctor", "--json"], ["profile", "doctor", "learner"], ["status", "--json"], ["store", "info", "--json"]]) {
      const result = cli(dataDir, args);
      expect(result.status, result.stderr).toBe(0);
      expect(snapshot(dataDir)).toEqual(before);
    }
    const explanation = cli(dataDir, ["study", "teach_topic", JSON.stringify({ question: "Explain inflation. No quiz." })]);
    expect(explanation.status, explanation.stderr).toBe(0);
    expect(JSON.parse(explanation.stdout).persistence).toBe("none");
    const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "teach_topic", arguments: { question: "Explain opportunity cost. No quiz." },
    } });
    const stdio = spawnSync(process.execPath, [join(repo, "dist/mcp-server.js")], {
      cwd: repo, env: { ...process.env, LEARNING_OS_DATA_DIR: dataDir, LEARNING_OS_REPOS_CONFIG: undefined },
      input: request + "\n", encoding: "utf8", timeout: 15_000,
    });
    expect(stdio.status, stdio.stderr).toBe(0);
    expect(JSON.parse(stdio.stdout).result.isError).not.toBe(true);
    expect(snapshot(dataDir)).toEqual(before);
    const blocked = createLearningOsRuntime({ dataDir, deferTrackedStartup: true });
    try {
      await expect(blocked.callTool("study_status", { profile: "learner" })).rejects.toMatchObject({
        code: "INTENT_STORE_LOCKED", retryable: true,
      });
    } finally { blocked.close(); }
    expect((await owner.callTool("study_status", {})).profile).toBe("learner");
  } finally { owner.close(); }
}, 20_000);

it("acquires the exclusive guard on the first tracked call after an explanation-only startup", async () => {
  const dataDir = store();
  createProfile({ id: "learner", displayName: "Learner" }, { dataDir });
  selectProfile("learner", { dataDir });
  const before = snapshot(dataDir);
  const runtime = createLearningOsRuntime({ dataDir, deferTrackedStartup: true });
  try {
    await runtime.callTool("teach_topic", { question: "Explain a triangle." });
    expect(snapshot(dataDir)).toEqual(before);
    await runtime.callTool("study_status", {});
    expect(() => createLearningOsRuntime({ dataDir })).toThrow();
  } finally { runtime.close(); }
});
