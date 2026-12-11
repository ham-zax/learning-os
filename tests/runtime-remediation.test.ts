import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { resolveMcpRuntimeContextFromEnv, resolveRuntimeDataDir } from "../src/runtime-config.js";
import { resolveRuntimeIdentity } from "../src/runtime-identity.js";
import { createLearningOsRuntime } from "../src/runtime.js";
import { handleJsonRpcMessage } from "../src/mcp-server.js";
import { createProfile, selectProfile } from "../src/profile/index.js";
import { createKernelFixture } from "./helpers/kernel-fixture.js";

const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function temp() { const root = mkdtempSync(join(tmpdir(), "los-remediation-")); roots.push(root); return root; }
function fixture(root: string, value: string) {
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "dist", "main.js"), value);
}
function identity(root: string, extra: Partial<Parameters<typeof resolveRuntimeIdentity>[0]> = {}) {
  return resolveRuntimeIdentity({ root, moduleDirectory: "dist", version: "1", contract: "contract", env: {}, ...extra });
}

describe("runtime remediation", () => {
  it("uses one external default across callers without creating a store", () => {
    const root = temp();
    const env = { XDG_DATA_HOME: join(root, "user") };
    const expected = join(root, "user", "learning-os");
    expect(resolveRuntimeDataDir({ cwd: join(root, "one"), env })).toBe(expected);
    expect(resolveMcpRuntimeContextFromEnv(env, { cwd: join(root, "installed") }).dataDir).toBe(expected);
    expect(existsSync(expected)).toBe(false);
  });

  it("uses explicit, environment and manifest identity before module hashes", () => {
    const root = temp(); const other = temp(); const copy = temp();
    fixture(root, "one"); fixture(other, "two"); cpSync(join(root, "dist"), join(copy, "dist"), { recursive: true });
    const first = identity(root);
    expect(identity(copy)).toBe(first);
    expect(identity(other)).not.toBe(first);
    writeFileSync(join(root, "MANIFEST.json"), JSON.stringify({ coreRevision: "manifest" }));
    expect(identity(root)).toBe("manifest");
    expect(identity(root, { env: { LEARNING_OS_CORE_REVISION: "environment" } })).toBe("environment");
    expect(identity(root, { explicit: "explicit", env: { LEARNING_OS_CORE_REVISION: "environment" } })).toBe("explicit");
    expect(() => identity(root, { explicit: " " })).toThrow(/identity/i);
    expect(() => identity(root, { env: { LEARNING_OS_CORE_REVISION: "" } })).toThrow(/identity/i);
    writeFileSync(join(root, "MANIFEST.json"), "{broken");
    expect(() => identity(root)).toThrow(/manifest/i);
  });

  it("rejects an intent binding after the executable identity changes", async () => {
    const root = temp(); const one = join(root, "one"); const two = join(root, "two");
    fixture(one, "one"); fixture(two, "two");
    const dataDir = join(root, "data"); const knowledgeRoot = join(repo, "knowledge");
    createProfile({ id: "learner", displayName: "learner" }, { dataDir }); selectProfile("learner", { dataDir });
    const f = createKernelFixture(join(dataDir, "profiles", "learner", "tutor.db")); f.db.close();
    const first = createLearningOsRuntime({ dataDir, knowledgeRoot, coreRevision: identity(one) });
    const recommendation = await first.callTool("study_resume", { profile: "learner", oneEpisode: true });
    first.close();
    const second = createLearningOsRuntime({ dataDir, knowledgeRoot, coreRevision: identity(two) });
    try {
      await expect(second.callTool("study_open", { profile: "learner", intentBinding: (recommendation.state as { intentBinding: string }).intentBinding, promptText: "Explain the mechanism.", criteria: [{ id: "mechanism", description: "Explains the mechanism." }] })).rejects.toThrow();
    } finally { second.close(); }
  });

  it("loads repository configuration only when needed and observes corruption and repair", async () => {
    const root = temp(); const config = join(root, "repos.json");
    writeFileSync(config, "{bad");
    const runtime = createLearningOsRuntime({ dataDir: join(root, "data"), reposConfigPath: config });
    try {
      const request = (id: number, method: string) => handleJsonRpcMessage({ jsonrpc: "2.0", id, method }, runtime);
      expect((await request(1, "tools/list"))?.error?.data).toMatchObject({ code: "INVALID_CONFIG" });
      expect((await request(2, "ping"))?.result).toEqual({});
      await expect(runtime.callTool("teach_topic", { question: "Explain a concept" })).rejects.toMatchObject({ code: "INVALID_CONFIG" });
      writeFileSync(config, JSON.stringify({ repos: {} }));
      expect((await request(3, "tools/list"))?.result).toBeDefined();
      writeFileSync(config, "{bad again");
      expect((await request(4, "tools/list"))?.error?.data).toMatchObject({ code: "INVALID_CONFIG" });
      writeFileSync(config, JSON.stringify({ repos: {} }));
      expect((await request(5, "tools/list"))?.result).toBeDefined();
    } finally { runtime.close(); }
  });

  it("keeps a successful outcome when an event sink rejects", async () => {
    const root = temp(); const dataDir = join(root, "data");
    createProfile({ id: "learner", displayName: "learner" }, { dataDir }); selectProfile("learner", { dataDir });
    const runtime = createLearningOsRuntime({ dataDir, onEvent: async () => { throw new Error("sink-secret"); } });
    try { expect((await runtime.callTool("study_status", {})).profile).toBe("learner"); await new Promise(resolve => setImmediate(resolve)); }
    finally { runtime.close(); }
  });

  it("keeps stdio alive across invalid, repaired and corrupted configuration", async () => {
    const root = temp(); const config = join(root, "repos.json");
    writeFileSync(config, "{ secret-path-and-token");
    const child = spawn(join(repo, "node_modules", ".bin", "tsx"), [join(repo, "src", "mcp-server.ts")], {
      cwd: root, env: { ...process.env, LEARNING_OS_DATA_DIR: join(root, "data"), LEARNING_OS_REPOS_CONFIG: config }, stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.on("error", () => {});
    const exited = new Promise<void>(resolveExit => { child.once("exit", () => resolveExit()); child.once("error", () => resolveExit()); });
    let buffer = ""; let stderr = ""; const lines: string[] = []; let wake: (() => void) | undefined;
    child.stdout.on("data", chunk => { buffer += String(chunk); const parts = buffer.split("\n"); buffer = parts.pop()!; lines.push(...parts); wake?.(); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    async function rpc(id: number, method: string) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method }) + "\n");
      while (!lines.length) await new Promise<void>((res, rej) => { const timer = setTimeout(() => rej(new Error(`child timeout: ${stderr}`)), 8000); wake = () => { clearTimeout(timer); res(); }; });
      return JSON.parse(lines.shift()!);
    }
    try {
      expect((await rpc(1, "initialize")).result).toBeDefined();
      const bad = await rpc(2, "tools/list");
      expect(bad.error.data.code).toBe("INVALID_CONFIG");
      expect(JSON.stringify(bad)).not.toContain("secret-path-and-token");
      expect((await rpc(3, "ping")).result).toEqual({});
      writeFileSync(config, JSON.stringify({ repos: {} }));
      expect((await rpc(4, "tools/list")).result.tools.length).toBeGreaterThan(0);
      writeFileSync(config, "{corrupt");
      expect((await rpc(5, "tools/list")).error.data.code).toBe("INVALID_CONFIG");
      writeFileSync(config, JSON.stringify({ repos: {} }));
      expect((await rpc(6, "tools/list")).result.tools.length).toBeGreaterThan(0);
    } finally { child.stdin.end(); await exited; }
    expect(stderr).not.toContain("secret-path-and-token");
  }, 20000);

  it("survives a rejected asynchronous event sink and preserves the successful result", async () => {
    const root = temp(); const dataDir = join(root, "data");
    createProfile({ id: "learner", displayName: "learner" }, { dataDir }); selectProfile("learner", { dataDir });
    const script = join(root, "sink-probe.mjs");
    writeFileSync(script, `
import { createLearningOsRuntime } from ${JSON.stringify(pathToFileURL(join(repo, "src", "runtime.ts")).href)};
const runtime = createLearningOsRuntime({ dataDir: ${JSON.stringify(dataDir)}, onEvent: async () => { throw new Error("sink-secret"); } });
const result = await runtime.callTool("study_status", {});
await new Promise(resolve => setImmediate(resolve));
console.log(JSON.stringify(result));
runtime.close();
`);
    const child = spawn(join(repo, "node_modules", ".bin", "tsx"), [script], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    const code = await new Promise<number | null>((resolveExit, reject) => { child.once("error", reject); child.once("close", resolveExit); });
    expect(code).toBe(0);
    expect(stdout, stderr).not.toBe("");
    expect(JSON.parse(stdout).profile).toBe("learner");
    expect(stderr).not.toContain("sink-secret");
  });
});
