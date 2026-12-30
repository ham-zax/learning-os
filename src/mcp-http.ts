#!/usr/bin/env node
/**
 * Canonical Streamable HTTP Model Context Protocol (MCP) server for Learning OS.
 *
 * Uses the shared LearningOsRuntime composition root and async JSON-RPC 2.0
 * dispatcher (`handleJsonRpcMessage`) with strict hosted transport safeguards:
 * mandatory strong auth (bearer token or secret path), Origin validation,
 * Content-Type/Accept/MCP-Protocol-Version negotiation, 1 MiB body limit,
 * safe error serialization, and coordinated runtime/journal shutdown.
 */
import { timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { expiredMap, MAP_HEADERS } from "./learner/map-page.js";
import {
  handleJsonRpcMessage,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "./mcp-server.js";
import {
  catalogSetting, createLearningOsRuntime,
  type LearningOsRuntime,
  type LearningOsRuntimeOptions,
} from "./runtime.js";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 3090;
const DEFAULT_ENDPOINT_PATH = "/mcp";
const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

export interface McpHttpServerOptions {
  host?: string;
  port?: number;
  endpointPath?: string;
  bearerToken?: string;
  pathSecret?: string;
  allowedOrigins?: readonly string[];
  /** Provide an existing runtime (caller owns lifecycle) or runtime options (server owns lifecycle). */
  runtime?: LearningOsRuntime;
  runtimeOptions?: LearningOsRuntimeOptions;
}

export interface HostedHttpEnvConfig {
  host: string;
  port: number;
  endpointPath: string;
  bearerToken?: string;
  pathSecret?: string;
  allowedOrigins: string[];
  runtimeOptions: LearningOsRuntimeOptions;
}

export function normalizeEndpointPath(rawPath = DEFAULT_ENDPOINT_PATH): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return DEFAULT_ENDPOINT_PATH;
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const normalized = withLeading.length > 1 && withLeading.endsWith("/")
    ? withLeading.slice(0, -1)
    : withLeading;
  if (!/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/iu.test(normalized) || normalized === "/health") {
    throw new Error("Invalid MCP endpoint path.");
  }
  return normalized;
}

function authenticatedEndpoint(path?: string, bearerToken?: string, pathSecret?: string): string {
  if (bearerToken && !/^[A-Za-z0-9_~.+/=-]{24,}$/u.test(bearerToken)) {
    throw new Error("LEARNING_OS_MCP_BEARER_TOKEN must be at least 24 safe characters.");
  }
  if (pathSecret && !/^[A-Za-z0-9_-]{24,}$/u.test(pathSecret)) {
    throw new Error("LEARNING_OS_MCP_PATH_SECRET must be at least 24 URL-safe characters.");
  }
  if (!bearerToken && !pathSecret) {
    throw new Error("Set a strong LEARNING_OS_MCP_BEARER_TOKEN or LEARNING_OS_MCP_PATH_SECRET before starting the HTTP MCP server.");
  }

  const endpointPath = normalizeEndpointPath(path?.trim() || (pathSecret ? `/${pathSecret}/mcp` : DEFAULT_ENDPOINT_PATH));
  if (!bearerToken && endpointPath !== `/${pathSecret}/mcp`) {
    throw new Error("Without a bearer token the MCP path must be /<configured path secret>/mcp.");
  }
  return endpointPath;
}

export function parseHostedHttpConfigFromEnv(env: NodeJS.ProcessEnv = process.env): HostedHttpEnvConfig {
  const host = env.LEARNING_OS_MCP_HOST?.trim() || DEFAULT_HOST;
  const rawPort = env.LEARNING_OS_MCP_PORT?.trim();
  const port = rawPort ? Number(rawPort) : DEFAULT_PORT;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid LEARNING_OS_MCP_PORT: ${String(rawPort)}`);
  }

  const bearerToken = env.LEARNING_OS_MCP_BEARER_TOKEN?.trim() || undefined;
  const pathSecret = env.LEARNING_OS_MCP_PATH_SECRET?.trim() || undefined;
  const allowedOrigins = (env.LEARNING_OS_MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  for (const value of allowedOrigins) {
    let parsedOrigin: string;
    try {
      parsedOrigin = new URL(value).origin;
    } catch {
      throw new Error("LEARNING_OS_MCP_ALLOWED_ORIGINS must contain valid exact HTTPS origins.");
    }
    if (!value.startsWith("https://") || parsedOrigin !== value) {
      throw new Error("LEARNING_OS_MCP_ALLOWED_ORIGINS must contain exact HTTPS origins.");
    }
  }

  const endpointPath = authenticatedEndpoint(env.LEARNING_OS_MCP_PATH, bearerToken, pathSecret);
  // Never derive a private link from a request's Host or forwarded headers.
  const mapOrigin = env.LEARNING_OS_MAP_ORIGIN?.trim() || undefined;
  if (mapOrigin && (!mapOrigin.startsWith("https://") || URL.parse(mapOrigin)?.origin !== mapOrigin)) {
    throw new Error("LEARNING_OS_MAP_ORIGIN must be an exact HTTPS origin.");
  }

  return {
    host,
    port,
    endpointPath,
    bearerToken,
    pathSecret,
    allowedOrigins,
    runtimeOptions: { env, catalog: catalogSetting(env.LEARNING_OS_MCP_CATALOG), mapOrigin },
  };
}

function rpcError(code: number, message: string, id: string | number | null = null) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function constantTimeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isAuthorized(req: IncomingMessage, bearerToken?: string): boolean {
  if (!bearerToken) return true;
  const header = req.headers.authorization;
  if (typeof header !== "string") return false;
  const match = /^Bearer ([^\s,]+)$/iu.exec(header);
  if (!match) return false;
  return constantTimeEquals(match[1]!, bearerToken);
}

function acceptsMediaType(header: string | undefined, mediaType: string): boolean {
  if (header === undefined) return true;
  const [family] = mediaType.split("/");
  const ranks = [mediaType, `${family}/*`, "*/*"];
  let rank = ranks.length;
  let quality = 0;
  for (const range of header.toLowerCase().split(",")) {
    const [media, ...params] = range.trim().split(";").map((part) => part.trim());
    const index = ranks.indexOf(media ?? "");
    if (index < 0 || index > rank) continue;
    const q = Number(params.find((part) => part.startsWith("q="))?.slice(2) ?? "1");
    if (index < rank) quality = 0;
    rank = index;
    if (Number.isFinite(q) && q > 0 && q <= 1) quality = Math.max(quality, q);
  }
  return quality > 0;
}

function readBody(req: IncomingMessage, limitBytes: number): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > limitBytes) {
        settled = true;
        rejectBody(Object.assign(new Error("Request body too large."), { statusCode: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.once("end", () => {
      if (settled) return;
      settled = true;
      try {
        resolveBody(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
      } catch {
        rejectBody(Object.assign(new Error("Invalid UTF-8 request body."), { statusCode: 400 }));
      }
    });

    req.once("error", (err) => {
      if (settled) return;
      settled = true;
      rejectBody(err);
    });

    req.once("aborted", () => {
      if (settled) return;
      settled = true;
      rejectBody(Object.assign(new Error("Request disconnected."), { statusCode: 400 }));
    });
  });
}

function sendResponse(
  res: ServerResponse,
  statusCode: number,
  body?: string,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(statusCode, {
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    ...(body === undefined ? {} : { "Content-Type": "application/json; charset=utf-8" }),
    ...extraHeaders,
  });
  res.end(body);
}

export function createLearningOsHttpServer(options: McpHttpServerOptions = {}): Server {
  const bearerToken = options.bearerToken?.trim() || undefined;
  const endpointPath = authenticatedEndpoint(options.endpointPath, bearerToken, options.pathSecret?.trim());
  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  const ownsRuntime = !options.runtime;
  const runtime = options.runtime ?? createLearningOsRuntime(options.runtimeOptions);

  const server = createServer(async (req, res) => {
    try {
      const rawUrl = req.url ?? "/";
      if (!rawUrl.startsWith("/") || rawUrl.startsWith("//")) {
        sendResponse(res, 400, JSON.stringify(rpcError(-32600, "Invalid request target.")));
        return;
      }
      const pathname = rawUrl.split("?", 1)[0]!.replace(/\/$/u, "") || "/";

      const origin = req.headers.origin;
      if (typeof origin === "string" && !allowedOrigins.has(origin)) {
        sendResponse(res, 403, JSON.stringify(rpcError(-32600, "Origin is not allowed.")));
        return;
      }

      if (req.method === "GET" && pathname === "/health") {
        sendResponse(res, 200, JSON.stringify({
          status: "ok",
          ready: true,
          service: "learning-os-mcp",
          version: runtime.version,
          coreRevision: runtime.coreRevision,
          contractVersion: runtime.contract.version,
        }));
        return;
      }

      if (req.method === "GET" && runtime.mapPage && pathname.startsWith("/map/") && pathname !== endpointPath) {
        const html = await runtime.mapPage(pathname.slice("/map/".length));
        sendResponse(res, html ? 200 : 404, html ?? expiredMap(), MAP_HEADERS);
        return;
      }

      if (pathname !== endpointPath) {
        sendResponse(res, 404, JSON.stringify(rpcError(-32600, "MCP endpoint not found.")));
        return;
      }

      if (!isAuthorized(req, bearerToken)) {
        sendResponse(
          res,
          401,
          JSON.stringify(rpcError(-32600, "Authorization required.")),
          { "WWW-Authenticate": 'Bearer realm="learning-os-mcp"' },
        );
        return;
      }

      if (req.method !== "POST") {
        sendResponse(res, 405, undefined, { Allow: "POST" });
        return;
      }

      const protocolHeader = req.headers["mcp-protocol-version"];
      const protocolVersionHeader = typeof protocolHeader === "string" ? protocolHeader : undefined;
      if (protocolVersionHeader !== undefined && !SUPPORTED_PROTOCOL_VERSIONS.has(protocolVersionHeader)) {
        sendResponse(res, 400, JSON.stringify(rpcError(-32600, "Unsupported MCP-Protocol-Version header.")));
        return;
      }

      if (req.headers["mcp-session-id"] !== undefined) {
        sendResponse(res, 404, JSON.stringify(rpcError(-32600, "No MCP session exists. Initialize without a session ID.")));
        return;
      }

      const contentType = req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
      if (contentType !== "application/json") {
        sendResponse(res, 415, JSON.stringify(rpcError(-32600, "Use Content-Type application/json.")));
        return;
      }

      const acceptHeader = typeof req.headers.accept === "string" ? req.headers.accept : undefined;
      const acceptsJson = acceptsMediaType(acceptHeader, "application/json");
      const acceptsSse = acceptsMediaType(acceptHeader, "text/event-stream");
      if (!acceptsJson && !acceptsSse) {
        sendResponse(res, 406, JSON.stringify(rpcError(-32600, "Accept application/json or text/event-stream.")));
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readBody(req, MAX_BODY_BYTES);
      } catch (err) {
        const statusCode =
          typeof err === "object" && err !== null && "statusCode" in err
            ? Number((err as { statusCode: unknown }).statusCode)
            : 400;
        sendResponse(
          res,
          statusCode,
          JSON.stringify(rpcError(statusCode === 413 ? -32600 : -32700, err instanceof Error ? err.message : "Failed to read request body.")),
        );
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        sendResponse(res, 400, JSON.stringify(rpcError(-32700, "Parse error: invalid JSON.")));
        return;
      }

      const sendPayload = (payload: unknown, extraHeaders: Record<string, string> = {}) => {
        if (acceptsJson) {
          sendResponse(res, 200, JSON.stringify(payload), extraHeaders);
        } else {
          sendResponse(res, 200, `event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
            ...extraHeaders,
            "Content-Type": "text/event-stream; charset=utf-8",
          });
        }
      };

      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          sendResponse(res, 400, JSON.stringify(rpcError(-32600, "Invalid JSON-RPC batch: empty array.")));
          return;
        }
        const responses = [];
        for (const msg of parsed) {
          const resp = await handleJsonRpcMessage(msg, runtime);
          if (resp !== null) responses.push(resp);
        }
        if (responses.length === 0) {
          sendResponse(res, 202);
          return;
        }
        sendPayload(responses, protocolVersionHeader ? { "MCP-Protocol-Version": protocolVersionHeader } : {});
        return;
      }

      const response = await handleJsonRpcMessage(parsed, runtime);
      if (response === null) {
        sendResponse(res, 202);
        return;
      }

      const negotiated =
        typeof parsed === "object" &&
        parsed !== null &&
        (parsed as { method?: unknown }).method === "initialize" &&
        typeof (response.result as { protocolVersion?: unknown } | undefined)?.protocolVersion === "string"
          ? (response.result as { protocolVersion: string }).protocolVersion
          : protocolVersionHeader;

      sendPayload(response, negotiated ? { "MCP-Protocol-Version": negotiated } : {});
    } catch {
      if (res.destroyed || res.headersSent) {
        res.destroy();
        return;
      }
      sendResponse(res, 500, JSON.stringify(rpcError(-32603, "Internal server error.")));
    }
  });

  if (ownsRuntime) {
    server.once("close", () => runtime.close());
  }
  return server;
}

/** Separate client credentials, one runtime and one journal owner. */
export function createHostedListeners(env: NodeJS.ProcessEnv) {
  const primary = parseHostedHttpConfigFromEnv(env);
  const configs = [primary];
  const port = env.LEARNING_OS_MCP_SECONDARY_PORT?.trim();
  const secret = env.LEARNING_OS_MCP_SECONDARY_PATH_SECRET?.trim();
  if (port || secret) {
    if (!port || !secret || !primary.bearerToken || primary.pathSecret) {
      throw new Error("A secondary listener requires a bearer-only primary, a secondary port and a secondary path secret.");
    }
    const secondary = parseHostedHttpConfigFromEnv({
      LEARNING_OS_MCP_HOST: primary.host,
      LEARNING_OS_MCP_CATALOG: env.LEARNING_OS_MCP_SECONDARY_CATALOG,
      LEARNING_OS_MCP_PORT: port,
      LEARNING_OS_MCP_PATH_SECRET: secret,
      LEARNING_OS_MCP_ALLOWED_ORIGINS: env.LEARNING_OS_MCP_ALLOWED_ORIGINS,
    });
    if (primary.port === secondary.port) throw new Error("MCP listener ports must differ.");
    configs.push(secondary);
  }

  const runtime = createLearningOsRuntime(primary.runtimeOptions);
  let remaining = configs.length;
  return configs.map(config => {
    const server = createLearningOsHttpServer({ ...config, runtime: runtime.forCatalog(config.runtimeOptions.catalog ?? "legacy") });
    server.once("close", () => {
      if (--remaining === 0) runtime.close();
    });
    const authMode = config.bearerToken ? "bearer" : "secret-path";
    return { server, host: config.host, port: config.port, authMode };
  });
}

export function startFromEnv(env: NodeJS.ProcessEnv = process.env): Server {
  const listeners = createHostedListeners(env);
  const shutdown = () => {
    for (const { server } of listeners) server.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  for (const { server, port, host, authMode } of listeners) {
    server.listen(port, host, () => {
      process.stderr.write(
        `learning-os Streamable HTTP MCP listening on http://${host}:${port} (auth=${authMode})\n`,
      );
    });
  }
  return listeners[0]!.server;
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  (() => {
    try {
      return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
    } catch {
      return false;
    }
  })();

if (isDirectEntry) {
  startFromEnv();
}
