#!/usr/bin/env node
/**
 * Canonical stdio Model Context Protocol (MCP) server for Learning OS.
 *
 * Uses the single LearningOsRuntime composition root and async JSON-RPC 2.0
 * dispatcher shared with Streamable HTTP MCP.
 */
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { OperationError, serializeOperationError } from "./errors.js";
import {
  catalogSetting, createLearningOsRuntime,
  type LearningOsRuntime,
  type LearningOsRuntimeOptions,
} from "./runtime.js";

export const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);
export const DEFAULT_PROTOCOL_VERSION = "2025-11-25";

export function loadPackagedSkillInstructions(): string {
  const skillPath = fileURLToPath(new URL("../skills/learning-os-teacher/SKILL.md", import.meta.url));
  const raw = readFileSync(skillPath, "utf8");
  const stripped = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/u, "").trim();
  if (!stripped) {
    throw new Error(`Packaged teacher skill is empty: ${skillPath}`);
  }
  return stripped;
}

const SERVER_INSTRUCTIONS = loadPackagedSkillInstructions();

export interface JsonRpcRequest {
  jsonrpc: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function handleJsonRpcMessage(
  raw: unknown,
  runtime: LearningOsRuntime,
): Promise<JsonRpcResponse | null> {
  if (!isObject(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string") {
    return {
      jsonrpc: "2.0",
      id: isObject(raw) && (typeof raw.id === "string" || typeof raw.id === "number") ? raw.id : null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." },
    };
  }

  const hasId = Object.hasOwn(raw, "id") && raw.id !== undefined;
  const id = hasId ? (raw.id as string | number | null) : null;
  if (hasId && typeof id !== "string" && !(typeof id === "number" && Number.isSafeInteger(id))) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request id." },
    };
  }
  if ("params" in raw && raw.params !== undefined && !isObject(raw.params)) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 params." },
    };
  }

  const method = raw.method;
  const params = isObject(raw.params) ? raw.params : {};

  // JSON-RPC notifications have no id and must not receive a response.
  if (!hasId) {
    return null;
  }

  switch (method) {
    case "initialize": {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: "learning-os",
            version: runtime.version,
          },
          instructions: runtime.instructions ?? SERVER_INSTRUCTIONS,
        },
      };
    }

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    case "tools/list":
      try {
        return { jsonrpc: "2.0", id, result: { tools: runtime.getTools() } };
      } catch (error) {
        const safeError = error instanceof OperationError && error.code === "INVALID_CONFIG"
          ? error : new OperationError("OPERATION_FAILED", "Tool catalog unavailable.");
        return {
          jsonrpc: "2.0", id,
          error: { code: -32603, message: "Tool catalog unavailable.", data: serializeOperationError(safeError, "mcp:tools/list") },
        };
      }

    case "tools/call": {
      const toolName = typeof params.name === "string" ? params.name : "";
      if (!toolName) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "tools/call requires params.name." },
        };
      }
      const toolArgs = params.arguments ?? {};
      try {
        const output = await runtime.callTool(toolName, toolArgs);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(output) }],
          },
        };
      } catch (error) {
        if (error instanceof OperationError && error.code === "UNKNOWN_TOOL") {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: error.message },
          };
        }
        const serialized = serializeOperationError(error, `mcp:${toolName}`);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(serialized) }],
          },
        };
      }
    }

    default:
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: runtime.instructions ? "Method not found." : `Method not found: ${method}` },
      };
  }
}

export function startStdioServer(options: LearningOsRuntimeOptions = {}): { close: () => void } {
  const runtime = createLearningOsRuntime({ catalog: catalogSetting((options.env ?? process.env).LEARNING_OS_MCP_CATALOG), deferTrackedStartup: true, ...options });
  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  // Serialize stdin line processing so writes remain ordered and safe.
  let queue: Promise<void> = Promise.resolve();
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    rl.close();
    runtime.close();
  };

  rl.on("line", (line) => {
    queue = queue.then(async () => {
      if (closed) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        const errResp: JsonRpcResponse = {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON." },
        };
        process.stdout.write(`${JSON.stringify(errResp)}\n`);
        return;
      }

      const response = await handleJsonRpcMessage(parsed, runtime);
      if (response !== null) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    }).catch(() => {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error." } })}\n`);
    });
  });

  rl.once("close", () => {
    void queue.then(close, close);
  });
  process.once("SIGINT", close);
  process.once("SIGTERM", close);

  return { close };
}

function isDirectEntrypoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    const argvPath = realpathSync(resolve(process.argv[1]));
    const modulePath = realpathSync(fileURLToPath(import.meta.url));
    return argvPath === modulePath;
  } catch {
    return import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
  }
}

if (isDirectEntrypoint()) {
  startStdioServer();
}
