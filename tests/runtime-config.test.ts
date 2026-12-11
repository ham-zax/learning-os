import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveRuntimeConfig, resolveRuntimeDataDir, resolveRuntimeKnowledgeRoot, resolveMcpRuntimeContextFromEnv } from "../src/runtime-config.js";
import { createProfile, listProfiles, openProfileDatabase, selectProfile } from "../src/profile/index.js";
import { createGoal } from "../src/db/database.js";
import { createTeacherWorkspace } from "../src/workspace.js";
import { inspectProfileHealth } from "../src/diagnostics.js";
import { createLearningOsRuntime } from "../src/runtime.js";
import { createLearningOsHttpServer } from "../src/mcp-http.js";
import { runSync } from "./helpers/spawn.js";

const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tsx = join(repo, "node_modules", ".bin", "tsx");
const knowledgeRoot = join(repo, "knowledge");
const cli = join(repo, "src", "cli.ts");

describe("shared runtime configuration", () => {
  let root: string;
  let envDir: string;
  let explicitDir: string;
  let env: NodeJS.ProcessEnv;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "learning-os-config-"));
    envDir = join(root, "env-store");
    explicitDir = join(root, "explicit-store");
    env = { ...process.env, LEARNING_OS_DATA_DIR: envDir, LEARNING_OS_KNOWLEDGE_ROOT: knowledgeRoot };
    for (const [dataDir, id] of [[envDir, "env"], [explicitDir, "explicit"], [join(root, "data"), "fallback"]] as const) {
      createProfile({ id, displayName: id }, { dataDir });
      selectProfile(id, { dataDir });
      const db = openProfileDatabase(id, { dataDir });
      try { createGoal(db, { id, name: id, purpose: "long_term_mastery" }); }
      finally { db.close(); }
    }
  });
  afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

  function run(path: string, args: string[], childEnv = env, input?: string) {
    const result = runSync(tsx, [path, ...args], { cwd: root, env: childEnv, encoding: "utf8", input });
    expect(result.status, String(result.stderr)).toBe(0);
    return String(result.stdout);
  }

  it("resolves explicit, environment and local/packaged fallbacks; rejects blank explicit values", () => {
    const opts = { cwd: root, env, fallbackDataDir: "packaged-data" };
    expect(resolveRuntimeConfig({ ...opts, dataDir: "explicit-store" })).toMatchObject({ dataDir: explicitDir, dataDirSource: "explicit", knowledgeRoot, knowledgeRootSource: "env" });
    expect(resolveRuntimeDataDir(opts)).toBe(envDir);
    expect(resolveRuntimeDataDir({ ...opts, env: {} })).toBe(join(root, "packaged-data"));
    expect(resolveRuntimeDataDir({ cwd: root, env: { XDG_DATA_HOME: root } })).toBe(join(root, "learning-os"));
    expect(resolveRuntimeDataDir({ ...opts, env: { LEARNING_OS_DATA_DIR: " " } })).toBe(join(root, "packaged-data"));
    expect(resolveRuntimeDataDir({ ...opts, dataDir: " store " })).toBe(join(root, " store "));
    expect(resolveRuntimeKnowledgeRoot({ cwd: root, env, knowledgeRoot: "override" })).toBe(join(root, "override"));
    expect(() => resolveRuntimeDataDir({ ...opts, dataDir: " " })).toThrow(/empty/);
    expect(() => resolveRuntimeKnowledgeRoot({ ...opts, knowledgeRoot: " " })).toThrow(/empty/);
    expect(resolveMcpRuntimeContextFromEnv(env, { allowDbPath: false, dataDir: explicitDir })).toEqual({ allowDbPath: false, dataDir: explicitDir, knowledgeRoot });
  });

  it("uses the same explicit and environment roots for workspace, profiles, doctor and MCP calls", async () => {
    vi.stubEnv("LEARNING_OS_DATA_DIR", envDir);
    vi.stubEnv("LEARNING_OS_KNOWLEDGE_ROOT", knowledgeRoot);
    expect(createTeacherWorkspace().getActiveProfile()?.id).toBe("env");
    expect(createTeacherWorkspace({ dataDir: explicitDir }).inspectStore().activeProfileId).toBe("explicit");
    expect(listProfiles().map(p => p.id)).toEqual(["env"]);
    expect(inspectProfileHealth().profileId).toBe("env");
    const envRuntime = createLearningOsRuntime();
    const explicitRuntime = createLearningOsRuntime({ dataDir: explicitDir });
    try {
      expect((await envRuntime.callTool("study_status", {})).profile).toBe("env");
      expect((await explicitRuntime.callTool("study_status", {})).profile).toBe("explicit");
    } finally {
      envRuntime.close();
      explicitRuntime.close();
    }
  });

  it("routes CLI store info, study, backup and restore to the selected store", () => {
    expect(JSON.parse(run(cli, ["store", "info", "--json"]))).toMatchObject({ runtime: { dataDir: envDir, dataDirSource: "env" }, store: { activeProfileId: "env" } });
    expect(JSON.parse(run(cli, ["--data-dir", explicitDir, "store", "info", "--json"]))).toMatchObject({ runtime: { dataDir: explicitDir, dataDirSource: "explicit" }, store: { activeProfileId: "explicit" } });
    expect(JSON.parse(run(cli, ["--data-dir", explicitDir, "study", "study_status"])).profile).toBe("explicit");
    const noEnv = { ...env };
    delete noEnv.LEARNING_OS_DATA_DIR;
    noEnv.XDG_DATA_HOME = root;
    expect(JSON.parse(run(cli, ["store", "info", "--json"], noEnv)).runtime.dataDir).toBe(join(root, "learning-os"));
    const snapshot = join(root, "snapshot");
    const target = join(root, "restored");
    run(cli, ["--data-dir", explicitDir, "store", "backup", snapshot]);
    run(cli, ["store", "restore", snapshot, target]);
    expect(listProfiles({ dataDir: target }).map(p => p.id)).toEqual(["explicit"]);
    expect(listProfiles({ dataDir: envDir }).map(p => p.id)).toEqual(["env"]);
  }, 30000);

  it("writes manual ingestion to the caller's knowledge directory outside the package", () => {
    const installed = join(root, "installed");
    const packagedKnowledge = join(installed, "knowledge");
    mkdirSync(packagedKnowledge, { recursive: true });
    cpSync(join(repo, "package.json"), join(installed, "package.json"));
    cpSync(join(repo, "src"), join(installed, "src"), { recursive: true });
    symlinkSync(join(repo, "node_modules"), join(installed, "node_modules"), "junction");
    symlinkSync(join(repo, "skills"), join(installed, "skills"), "junction");
    const noKnowledgeEnv = { ...env };
    delete noKnowledgeEnv.LEARNING_OS_KNOWLEDGE_ROOT;
    run(join(installed, "src", "cli.ts"), ["ingest", "sample-topic", "--material", "Sample concept"], noKnowledgeEnv, "y\n");
    const relativeFile = join("sample-topic", "concepts", "sample-concept.md");
    expect(existsSync(join(root, "knowledge", relativeFile))).toBe(true);
    expect(existsSync(join(packagedKnowledge, relativeFile))).toBe(false);
  }, 25000);

  it("honors kernel CLI flag and env, and the actual stdio MCP environment", () => {
    const kernel = join(repo, "src", "kernel-cli.ts");
    expect(JSON.parse(run(kernel, ["--data-dir", explicitDir, "listGoals"]))[0].id).toBe("explicit");
    expect(JSON.parse(run(kernel, ["listGoals"]))[0].id).toBe("env");
    const msg = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "study_status", arguments: {} } }) + "\n";
    const rpc = JSON.parse(run(join(repo, "src", "mcp-server.ts"), [], env, msg));
    expect(JSON.parse(rpc.result.content[0].text).profile).toBe("env");
  }, 20000);

  it("honors the environment context over real loopback HTTP while disallowing raw db paths", async () => {
    const bearerToken = "runtime-config-loopback-0123456789";
    const server = createLearningOsHttpServer({ bearerToken, runtimeOptions: { env } });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/mcp";
    const headers = { Authorization: `Bearer ${bearerToken}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    async function rpc(body: unknown, extra: Record<string, string> = {}) {
      return fetch(url, { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) });
    }
    try {
      const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "config-test", version: "1" } } });
      expect(init.status).toBe(200);
      const res = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "study_status", arguments: {} } });
      expect(res.status).toBe(200);
      const payload = await res.json() as { result: { content: [{ text: string }] } };
      expect(JSON.parse(payload.result.content[0].text).profile).toBe("env");
      const blocked = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "study_status", arguments: { dbPath: join(root, "unexpected.db") } } });
      expect(await blocked.json()).toMatchObject({ result: { isError: true } });
      expect(existsSync(join(root, "unexpected.db"))).toBe(false);
    } finally { await new Promise<void>((r, j) => server.close(e => e ? j(e) : r())); }
  });

  // Send each response only after its prompt: a readline-based command does
  // not buffer a batch of answers written before the next question is asked.
  async function onboard(args: string[], expectedDir: string, name: string, childEnv = env) {
    const child = spawn(tsx, [cli, ...args], { cwd: root, env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
    const steps: [RegExp, string][] = [
      [/What are you preparing for\?/i, "Understand economics"],
      [/Purpose \[/, "long_term_mastery"], [/Deadline ISO/, "none"],
      [/Normal study minutes/, "20"], [/Study days per week/, "3"],
      [/Must-cover areas/, "Scarcity and opportunity cost"], [/Known strengths/, ""], [/Known weak areas/, ""],
      [/or type custom to keep it distinct/, "custom"],
      [/Topic\/group for/, "Economics"], [/Known prerequisite concepts/, ""],
      [/Apply this plan and create/, "y"], [/Learner profile display name/, name],
    ];
    let output = "", stderr = "", index = 0, cursor = 0;
    const finish = new Promise<number | null>((r, j) => {
      child.on("error", j);
      child.on("close", r);
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.stdout.on("data", chunk => {
        output += String(chunk);
        while (index < steps.length) {
          const [pattern, answer] = steps[index]!;
          const rest = output.slice(cursor);
          const match = pattern.exec(rest);
          if (!match) break;
          cursor += match.index + match[0].length;
          index++;
          child.stdin.write(answer + "\n");
        }
        if (index === steps.length) child.stdin.end();
      });
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
    try {
      expect(await finish, output + stderr).toBe(0);
      expect(index, output).toBe(steps.length);
      expect(listProfiles({ dataDir: expectedDir }).map(p => p.displayName)).toContain(name);
    } finally { clearTimeout(timer); if (child.exitCode === null) child.kill("SIGKILL"); }
  }

  it("honors both explicit flag positions, environment and fallback in actual interactive onboarding", async () => {
    await onboard(["onboard", "--data-dir", explicitDir], explicitDir, "Local flag learner");
    await onboard(["--data-dir", explicitDir, "onboard"], explicitDir, "Global flag learner");
    await onboard(["onboard"], envDir, "Env learner");
    const noEnv = { ...env };
    delete noEnv.LEARNING_OS_DATA_DIR;
    noEnv.XDG_DATA_HOME = root;
    await onboard(["onboard"], join(root, "learning-os"), "Fallback learner", noEnv);
    expect(listProfiles({ dataDir: envDir }).map(p => p.displayName)).not.toContain("Global flag learner");
  }, 45000);
});
