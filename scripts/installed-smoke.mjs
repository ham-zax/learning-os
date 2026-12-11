import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const expectedTools = [
  "teach_topic", "teach_codebase", "study_onboard", "study_profile", "study_capture",
  "study_resume", "study_open", "study_respond", "study_assess", "study_assist",
  "study_repair", "study_lifecycle", "study_status", "study_settings", "study_notes",
].sort();
const timeout = 15_000;
const protocol = "2025-11-25";
const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: protocol, capabilities: {}, clientInfo: { name: "installed-smoke", version: "1" } },
};
const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
const list = { jsonrpc: "2.0", id: 2, method: "tools/list" };

function assertLocalRefs(node, root, tool) {
  if (node === null || typeof node !== "object") return;
  if (Object.hasOwn(node, "$ref")) {
    const ref = node.$ref;
    assert.ok(typeof ref === "string" && (ref === "#" || ref.startsWith("#/")), `${tool}: non-local $ref`);
    const pointer = decodeURIComponent(ref.slice(1));
    let target = root;
    for (const token of pointer.split("/").slice(1)) {
      const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
      assert.ok(target && Object.hasOwn(target, key), `${tool}: unresolved $ref ${ref}`);
      target = target[key];
    }
  }
  for (const value of Object.values(node)) assertLocalRefs(value, root, tool);
}

function assertCatalog(tools) {
  assert.deepEqual(tools.map((tool) => tool.name).sort(), expectedTools);
  for (const tool of tools) {
    assert.equal(tool.inputSchema?.type, "object", `${tool.name}: missing object schema`);
    assertLocalRefs(tool.inputSchema, tool.inputSchema, tool.name);
  }
}

function rpcResult(response, request) {
  assert.equal(response.jsonrpc, "2.0");
  assert.equal(response.id, request.id);
  assert.equal(response.error, undefined, JSON.stringify(response.error));
  assert.ok(response.result);
  return response.result;
}

function assertInitialize(response, version, instructions) {
  const result = rpcResult(response, initialize);
  assert.equal(result.protocolVersion, protocol);
  assert.deepEqual(result.serverInfo, { name: "learning-os", version });
  assert.deepEqual(result.capabilities.tools, {});
  assert.equal(result.instructions, instructions);
}

async function withServer(command, options, check) {
  const child = spawn(command, [], { ...options, timeout, killSignal: "SIGKILL" });
  const closed = once(child, "close");
  try {
    await once(child, "spawn");
    await check(child);
  } finally {
    child.kill("SIGKILL");
    await closed;
  }
}

async function checkStdio(command, options, version, instructions, tools) {
  await withServer(command, options, async (child) => {
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const lines = createInterface({ input: child.stdout });
    const responses = lines[Symbol.asyncIterator]();
    const send = (request) => child.stdin.write(`${JSON.stringify(request)}\n`);
    const read = async () => {
      const line = await responses.next();
      assert.ok(!line.done, `stdio closed before responding. ${stderr}`);
      return JSON.parse(line.value);
    };
    try {
      send(initialize);
      assertInitialize(await read(), version, instructions);
      send(initialized);
      send(list);
      assert.deepEqual(rpcResult(await read(), list).tools, tools);
    } finally {
      lines.close();
    }
  });
}

async function availablePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function checkHttp(command, options, version, instructions, tools) {
  const port = await availablePort();
  const token = randomBytes(24).toString("hex");
  const env = {
    ...options.env,
    LEARNING_OS_MCP_HOST: "127.0.0.1",
    LEARNING_OS_MCP_PORT: String(port),
    LEARNING_OS_MCP_BEARER_TOKEN: token,
  };
  await withServer(command, { ...options, env }, async (child) => {
    const logs = createInterface({ input: child.stderr });
    const startup = [];
    try {
      for await (const line of logs) {
        startup.push(line);
        if (line.includes(`listening on http://127.0.0.1:${port} `)) break;
      }
      assert.ok(startup.at(-1)?.includes(`listening on http://127.0.0.1:${port} `),
        `HTTP startup failed. ${startup.join("\n")}`);
    } finally {
      logs.close();
    }

    const post = (body, authorization) => fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": protocol,
        ...(authorization && { Authorization: `Bearer ${authorization}` }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const denied = await post(initialize);
    assert.equal(denied.status, 401);
    await denied.text();
    const intro = await post(initialize, token);
    assert.equal(intro.status, 200);
    assertInitialize(await intro.json(), version, instructions);
    assert.equal((await post(initialized, token)).status, 202);
    const catalog = await post(list, token);
    assert.equal(catalog.status, 200);
    assert.deepEqual(rpcResult(await catalog.json(), list).tools, tools);
  });
}

const [packagePath, ...extra] = process.argv.slice(2);
assert.ok(packagePath && extra.length === 0, "Usage: node scripts/installed-smoke.mjs <installed learning-os package path>");
const root = realpathSync(packagePath);
const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
assert.equal(name, "learning-os");
function executable(bin, entry) {
  const path = join(root, "..", ".bin", bin);
  assert.equal(realpathSync(path), join(root, "dist", entry), `${bin}: unexpected install target`);
  return path;
}

const cli = executable("learning-os", "cli.js");
const stdio = executable("learning-os-mcp", "mcp-server.js");
const http = executable("learning-os-mcp-http", "mcp-http.js");
const skill = readFileSync(join(root, "skills/learning-os-teacher/SKILL.md"), "utf8");
const instructions = skill.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/u, "").trim();
assert.match(instructions, /study_onboard/u);
const contract = readFileSync(join(root, "skills/learning-os-teacher/references/shared-teaching-contract.md"), "utf8");
assert.ok(contract.trim(), "Maintained teaching contract is empty");

const scratch = mkdtempSync(join(tmpdir(), "learning-os-installed-smoke-"));
try {
  const dataDir = join(scratch, "learner-store");
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !key.startsWith("LEARNING_OS_") && key !== "NODE_PATH" && key !== "NODE_OPTIONS"));
  Object.assign(env, {
    XDG_DATA_HOME: join(scratch, "xdg-data"),
    XDG_CONFIG_HOME: join(scratch, "xdg-config"),
    LEARNING_OS_DATA_DIR: dataDir,
  });
  const options = { cwd: scratch, env };
  const run = (command, args) => execFileSync(command, args, { ...options, timeout, encoding: "utf8" });
  assert.match(run(cli, ["--help"]), /Usage: learning-os\b/u);
  const doctor = JSON.parse(run(cli, ["doctor", "--json"]));
  assert.equal(doctor.state, "not_configured");
  assert.equal(doctor.exitCode, 0);
  assert.equal(doctor.checks.find((check) => check.id === "store")?.state, "not_configured");
  assert.equal(doctor.checks.find((check) => check.id === "sqlite")?.state, "healthy");
  assert.equal(existsSync(dataDir), false, "Empty-store doctor created the learner store");

  const tools = JSON.parse(run(cli, ["study", "describe"]));
  assertCatalog(tools);
  const teaching = JSON.parse(run(cli, ["study", "teach_topic", JSON.stringify({
    question: "Explain database transactions and concurrent correctness",
  })]));
  assert.equal(teaching.tracked, false);
  assert.equal(teaching.persistence, "none");
  assert.equal(teaching.provenance.sourceKind, "authored_curriculum");
  assert.equal(teaching.provenance.topicId, "backend-systems");
  assert.match(teaching.curriculumMatch.excerpt, /\S/u);
  assert.ok(teaching.teachingDirective.length > 0);

  await checkStdio(stdio, options, version, instructions, tools);
  await checkHttp(http, options, version, instructions, tools);
  assert.equal(existsSync(dataDir), false, "Ad-hoc teaching or discovery created the learner store");

  const dbPath = join(scratch, "native-sqlite.db");
  const methods = JSON.parse(run(process.execPath, [join(root, "dist/kernel-cli.js"), "--db", dbPath, "methods"]));
  assert.ok(methods.includes("findCalibratedCase"));
  assert.ok(statSync(dbPath).size > 0, "The installed kernel did not create its synthetic SQLite database");
  console.log("Installed CLI, doctor, curriculum, teacher guidance, native SQLite, and both MCP transports passed.");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
