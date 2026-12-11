import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inspectSetup, resolveStdioLaunch } from "../src/operator/setup.js";

const repo = fileURLToPath(new URL("../", import.meta.url));
const compiled = join(repo, "dist", "cli.js");
const sourceArgs = ["--import", "tsx", join(repo, "src", "cli.ts")];

describe("operator setup", () => {
  let root: string;
  let dataDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "learning-os-setup-test-"));
    dataDir = join(root, "store");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function run(args: string[], env: NodeJS.ProcessEnv = {}, useCompiled = false) {
    return spawnSync(process.execPath, [...(useCompiled ? [compiled] : sourceArgs), "--data-dir", dataDir, ...args], {
      cwd: repo,
      env: { ...process.env, LEARNING_OS_KNOWLEDGE_ROOT: undefined, LEARNING_OS_REPOS_CONFIG: undefined, ...env },
      encoding: "utf8",
    });
  }

  it("uses the package version and the same three installed entry points in both manifests", () => {
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    const lock = JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8"));
    expect(pkg.bin).toEqual({
      "learning-os": "./dist/cli.js",
      "learning-os-mcp": "./dist/mcp-server.js",
      "learning-os-mcp-http": "./dist/mcp-http.js",
    });
    expect(lock.packages[""].bin).toEqual(
      Object.fromEntries(Object.entries<string>(pkg.bin).map(([name, path]) => [name, path.slice(2)])),
    );
    expect(run(["--version"])).toMatchObject({ status: 0, stdout: `${pkg.version}\n` });
    expect(run(["--help"]).stdout).toContain("Usage: learning-os");
    if (existsSync(compiled)) expect(run(["--version"], {}, true)).toMatchObject({ status: 0, stdout: `${pkg.version}\n` });
  });

  it("shows setup examples without creating the learner store or exposing credentials", () => {
    const secret = "secret-bearer-fixture-68169401";
    const pathSecret = "secret-path-fixture-49201937";
    const result = run(["setup"], {
      LEARNING_OS_MCP_BEARER_TOKEN: secret,
      LEARNING_OS_MCP_PATH_SECRET: pathSecret,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("mcpServers");
    expect(result.stdout).toContain("Package: learning-os");
    expect(result.stdout).toContain("Repository configuration:");
    expect(result.stdout).toContain('Bearer ${LEARNING_OS_MCP_BEARER_TOKEN}');
    expect(result.stdout + result.stderr).not.toContain(secret);
    expect(result.stdout + result.stderr).not.toContain(pathSecret);
    expect(readdirSync(root)).toEqual([]);
  });

  it("plans explicit destinations and requires confirmation for writes", () => {
    const clientConfig = join(root, "claude_desktop_config.json");
    const skillDestination = join(root, "learning-os-teacher");
    const args = ["setup", "--client-config", clientConfig, "--skill-destination", skillDestination];
    expect(run(args)).toMatchObject({ status: 0, stdout: expect.stringContaining("Client config: pending") });
    expect(run([...args, "--dry-run", "--confirm"])).toMatchObject({ status: 0, stdout: expect.stringContaining("Setup mode: dry-run") });
    expect(run(["setup", "--confirm"])).toMatchObject({ status: 1, stderr: expect.stringContaining("--client-config or --skill-destination") });
    expect(readdirSync(root)).toEqual([]);
  });

  it("merges unrelated client data and installs the whole teacher skill idempotently", () => {
    const clientConfig = join(root, "claude_desktop_config.json");
    const skillDestination = join(root, "learning-os-teacher");
    const secret = "existing-client-secret-44781212";
    const unrelated = { setting: true, mcpServers: { other: { command: "other", env: { ACCESS_TOKEN: secret } } } };
    writeFileSync(clientConfig, JSON.stringify(unrelated), { mode: 0o600 });
    const args = ["setup", "--client-config", clientConfig, "--skill-destination", skillDestination, "--confirm"];
    const first = run(args);
    expect(first).toMatchObject({ status: 0, stdout: expect.stringContaining("Teacher skill: written") });
    expect(first.stdout + first.stderr).not.toContain(secret);
    const merged = JSON.parse(readFileSync(clientConfig, "utf8"));
    expect(merged).toMatchObject(unrelated);
    expect(merged.mcpServers["learning-os"]).toEqual({
      ...resolveStdioLaunch(),
      env: { LEARNING_OS_DATA_DIR: dataDir, LEARNING_OS_KNOWLEDGE_ROOT: join(repo, "knowledge") },
    });
    const source = join(repo, "skills", "learning-os-teacher");
    expect(readdirSync(skillDestination).sort()).toEqual(readdirSync(source).sort());
    expect(readFileSync(join(skillDestination, "references", "shared-teaching-contract.md")))
      .toEqual(readFileSync(join(source, "references", "shared-teaching-contract.md")));
    const configVersion = statSync(clientConfig, { bigint: true }).mtimeNs;
    const second = run(args);
    expect(second).toMatchObject({ status: 0, stdout: expect.stringContaining("Client config: unchanged") });
    expect(second.stdout).toContain("Teacher skill: unchanged");
    expect(statSync(clientConfig, { bigint: true }).mtimeNs).toBe(configVersion);
    expect(readdirSync(root).sort()).toEqual(["claude_desktop_config.json", "learning-os-teacher"]);
  });

  it("creates a private client config and refuses to use the repository config as its destination", () => {
    const clientConfig = join(root, "new-client.json");
    const plan = inspectSetup({ dataDir, clientConfig, confirm: true });
    expect(plan.clientConfig).toEqual({ path: clientConfig, state: "written" });
    expect(statSync(clientConfig).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(clientConfig, "utf8"))).toEqual(plan.stdio);
    const reposConfigPath = join(root, "repos.json");
    expect(() => inspectSetup({ dataDir, reposConfigPath, clientConfig: reposConfigPath, confirm: true })).toThrow("conflicts");
    expect(readdirSync(root)).toEqual(["new-client.json"]);
  });

  it("refuses client collisions and invalid JSON without exposing their contents", () => {
    const clientConfig = join(root, "config.json");
    const skillDestination = join(root, "skill");
    const secret = "existing-client-secret-44892331";
    const config = JSON.stringify({ mcpServers: { "Learning-OS": { command: secret } } });
    writeFileSync(clientConfig, config);
    const args = ["setup", "--client-config", clientConfig, "--skill-destination", skillDestination, "--confirm"];
    const collision = run(args);
    expect(collision).toMatchObject({ status: 1, stderr: expect.stringContaining("different Learning OS entry") });
    expect(collision.stderr).not.toContain(secret);
    expect(readFileSync(clientConfig, "utf8")).toBe(config);
    writeFileSync(clientConfig, `{"token":"${secret}" invalid}`);
    const invalid = run(args);
    expect(invalid).toMatchObject({ status: 1, stderr: expect.stringContaining("invalid JSON") });
    expect(invalid.stderr).not.toContain(secret);
    expect(readdirSync(root)).toEqual(["config.json"]);
  });

  it("refuses destinations inside the store, symlinks, and an existing custom skill", () => {
    const guarded = { dataDir, confirm: true };
    expect(() => inspectSetup({ ...guarded, skillDestination: join(dataDir, "skill") })).toThrow("outside the learner store");
    const clientConfig = join(root, "target.json");
    const symlink = join(root, "link.json");
    writeFileSync(clientConfig, "{}");
    symlinkSync(clientConfig, symlink);
    expect(() => inspectSetup({ ...guarded, clientConfig: symlink })).toThrow("regular JSON file");
    const skillDestination = join(root, "skill");
    mkdirSync(skillDestination);
    writeFileSync(join(skillDestination, "SKILL.md"), "custom");
    expect(() => inspectSetup({ ...guarded, skillDestination })).toThrow("already contains different files");
    expect(readFileSync(join(skillDestination, "SKILL.md"), "utf8")).toBe("custom");
  });
});
