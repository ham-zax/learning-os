import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createConcept, createDatabase, createGoal, createTopic, setGoalObjective } from "../src/db/database.js";
import { createLearningObjective } from "../src/kernel/foundation.js";
import { createHostedListeners, createLearningOsHttpServer, parseHostedHttpConfigFromEnv } from "../src/mcp-http.js";
import { createProfile, selectProfile } from "../src/profile/index.js";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const knowledgeRoot = join(repoRoot, "knowledge");

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function startTestServer(options: Parameters<typeof createLearningOsHttpServer>[0] = {}) {
  const server = createLearningOsHttpServer(options);
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
  const { port } = server.address() as AddressInfo;
  cleanups.push(
    () =>
      new Promise<void>((res, rej) => {
        server.close((err) => (err ? rej(err) : res()));
      }),
  );
  return { baseUrl: `http://127.0.0.1:${port}` };
}

function seedManagedDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-http-mcp-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, "data");
  createProfile({ id: "demo", displayName: "Demo" }, { dataDir });
  selectProfile("demo", { dataDir });
  const dbPath = join(dataDir, "profiles", "demo", "tutor.db");
  const db = createDatabase(dbPath);
  try {
    createTopic(db, { id: "js", name: "JavaScript" });
    createConcept(db, { id: "js-closures", topicId: "js", title: "Closures" });
    createLearningObjective(db, { id: "js-closures:explain", conceptId: "js-closures", capabilityId: "explain" });
    createGoal(db, { id: "goal-demo", name: "Demo Goal", purpose: "interview" });
    setGoalObjective(db, { goalId: "goal-demo", objectiveId: "js-closures:explain", importance: "core" });
  } finally {
    db.close();
  }
  return dataDir;
}

describe("Learning OS canonical Streamable HTTP MCP server", () => {
  it("rejects incomplete authentication before acquiring a learner store", () => {
    const secret = "secondary-path-secret-0123456789";
    expect(() => createLearningOsHttpServer()).toThrow(/BEARER_TOKEN/);
    expect(() => createLearningOsHttpServer({ bearerToken: "short" })).toThrow(/24/);
    expect(() => createLearningOsHttpServer({ pathSecret: secret, endpointPath: "/mcp" })).toThrow(/configured path secret/);
    const env = { LEARNING_OS_MCP_BEARER_TOKEN: "primary-token-012345678901234", LEARNING_OS_MCP_SECONDARY_PORT: "3090" };
    expect(() => createHostedListeners(env)).toThrow(/secondary path secret/);
    expect(() => createHostedListeners({ ...env, LEARNING_OS_MCP_SECONDARY_PATH_SECRET: secret })).toThrow(/ports must differ/);
  });

  it("isolates both authentication routes while sharing one tracked runtime", async () => {
    const dataDir = seedManagedDataDir();
    const token = "primary-token-012345678901234";
    const secret = "secondary-path-secret-0123456789";
    const env = {
      LEARNING_OS_DATA_DIR: dataDir, LEARNING_OS_KNOWLEDGE_ROOT: knowledgeRoot,
      LEARNING_OS_MCP_BEARER_TOKEN: token, LEARNING_OS_MCP_SECONDARY_PORT: "3093",
      LEARNING_OS_MCP_SECONDARY_PATH_SECRET: secret,
    };
    const listeners = createHostedListeners(env);
    const urls: string[] = [];
    for (const { server } of listeners) {
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
      urls.push("http://127.0.0.1:" + (server.address() as AddressInfo).port);
    }
    const call = (index: number, path: string, auth = "") => fetch(urls[index] + path, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: auth },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "study_status", arguments: {} } }),
    });
    const path = `/${secret}/mcp`;
    expect((await call(0, "/mcp")).status).toBe(401);
    expect((await call(0, path)).status).toBe(404);
    expect((await call(1, "/mcp", "Bearer " + token)).status).toBe(404);
    for (const result of [await call(0, "/mcp", "Bearer " + token), await call(1, path)]) {
      expect(result.status).toBe(200);
      const rpc = await result.json() as { result: { content: [{ text: string }] } };
      expect(JSON.parse(rpc.result.content[0].text).profile).toBe("demo");
    }
  });

  it("handles initialize, notification 202, tools/list, tools/call, SSE-only Accept, Origin validation, and blocks raw dbPath", async () => {
    const dataDir = seedManagedDataDir();
    const pathSecret = "secret-token-xyz-0123456789";
    const secretPath = `/${pathSecret}/mcp`;
    const { baseUrl } = await startTestServer({
      endpointPath: secretPath,
      pathSecret,
      allowedOrigins: ["https://allowed.example"],
      runtimeOptions: { dataDir, knowledgeRoot },
    });

    // Wrong path returns 404; health returns 200
    expect((await fetch(`${baseUrl}/mcp`, { method: "POST", body: "{}" })).status).toBe(404);
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ status: "ok", ready: true, service: "learning-os-mcp" });

    // Origin checks: disallowed origin -> 403, allowed origin -> passes
    expect(
      (await fetch(`${baseUrl}${secretPath}`, {
        method: "POST",
        headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      })).status,
    ).toBe(403);
    expect(
      (await fetch(`${baseUrl}${secretPath}`, {
        method: "POST",
        headers: { Origin: "https://allowed.example", "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      })).status,
    ).toBe(200);

    // GET on MCP endpoint returns 405; non-JSON content-type returns 415; unsupported Accept returns 406
    expect((await fetch(`${baseUrl}${secretPath}`, { method: "GET" })).status).toBe(405);
    expect((await fetch(`${baseUrl}${secretPath}`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" })).status).toBe(415);
    expect((await fetch(`${baseUrl}${secretPath}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "text/plain" }, body: "{}" })).status).toBe(406);

    // Initialize negotiates protocol version and sets MCP-Protocol-Version header
    const initRes = await fetch(`${baseUrl}${secretPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
    });
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get("mcp-protocol-version")).toBe("2025-11-25");
    const initBody = (await initRes.json()) as { result: { protocolVersion: string; instructions: string } };
    expect(initBody.result.protocolVersion).toBe("2025-11-25");
    expect(initBody.result.instructions.length).toBeGreaterThan(50);

    // Notification returns 202 Accepted
    const notifRes = await fetch(`${baseUrl}${secretPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifRes.status).toBe(202);

    // tools/list returns the canonical unified public contract
    const listRes = await fetch(`${baseUrl}${secretPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const listBody = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listBody.result.tools.map((t) => t.name)).toEqual([
      "teach_topic",
      "teach_codebase",
      "study_onboard",
      "study_profile",
      "study_capture",
      "study_resume",
      "study_open",
      "study_respond",
      "study_assess",
      "study_assist",
      "study_repair",
      "study_lifecycle",
      "study_status",
      "study_settings",
      "study_notes",
    ]);

    // Managed profile study_resume works through the canonical runtime
    const nextRes = await fetch(`${baseUrl}${secretPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "study_resume", arguments: { profile: "demo", oneEpisode: true } },
      }),
    });
    const nextBody = (await nextRes.json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(nextBody.result.content[0]!.text)).toMatchObject({
      profile: "demo",
      state: { phase: "recommendation", intent: { objectiveId: "js-closures:explain" } },
    });

    // Direct dbPath is rejected strictly by schema validation
    const rawDbRes = await fetch(`${baseUrl}${secretPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "study_status", arguments: { dbPath: "/tmp/should-be-blocked.db" } },
      }),
    });
    const rawDbBody = (await rawDbRes.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(rawDbBody.result.isError).toBe(true);
    expect(JSON.parse(rawDbBody.result.content[0]!.text)).toMatchObject({ code: "INVALID_ARGUMENT" });

    // SSE-only Accept wraps JSON-RPC response in text/event-stream
    const sseRes = await fetch(`${baseUrl}${secretPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "ping" }),
    });
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    expect(await sseRes.text()).toContain('data: {"jsonrpc":"2.0","id":5,"result":{}}');
  });

  it("enforces Bearer auth, rejects invalid JSON with 400, and enforces strong hosted env config", async () => {
    const dataDir = seedManagedDataDir();
    const { baseUrl } = await startTestServer({
      endpointPath: "/mcp",
      bearerToken: "top-secret-bearer-token-1234567890",
      runtimeOptions: { dataDir, knowledgeRoot },
    });

    expect((await fetch(`${baseUrl}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/mcp`, {
          method: "POST",
          headers: { Authorization: "Bearer wrong-token", "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(401);

    const badJson = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { Authorization: "Bearer top-secret-bearer-token-1234567890", "Content-Type": "application/json" },
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);

    const okPing = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { Authorization: "Bearer top-secret-bearer-token-1234567890", "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(okPing.status).toBe(200);
    expect(await okPing.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });

    // Hosted env config requires strong bearer token or path secret and exact HTTPS origins
    expect(() => parseHostedHttpConfigFromEnv({})).toThrow(/BEARER_TOKEN|PATH_SECRET/);
    expect(() => parseHostedHttpConfigFromEnv({ LEARNING_OS_MCP_BEARER_TOKEN: "short" })).toThrow(/24/);
    expect(() => parseHostedHttpConfigFromEnv({
      LEARNING_OS_MCP_BEARER_TOKEN: "top-secret-bearer-token-1234567890",
      LEARNING_OS_MCP_ALLOWED_ORIGINS: "http://insecure.example",
    })).toThrow(/HTTPS/);
    expect(() => parseHostedHttpConfigFromEnv({
      LEARNING_OS_MCP_PATH_SECRET: "secret-path-segment-0123456789",
      LEARNING_OS_MCP_PATH: "/mcp",
    })).toThrow(/configured path secret/);
    expect(parseHostedHttpConfigFromEnv({
      LEARNING_OS_MCP_PATH_SECRET: "secret-path-segment-0123456789",
      LEARNING_OS_MCP_ALLOWED_ORIGINS: "https://chat.example",
    })).toMatchObject({
      endpointPath: "/secret-path-segment-0123456789/mcp",
      allowedOrigins: ["https://chat.example"],
    });
  });
});
