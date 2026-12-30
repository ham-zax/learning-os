import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, linkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { OperationError } from "../errors.js";
import type { PendingConnections } from "./connections.js";

// Publish whole files even if two clients race or the server stops during a write.
function publish(path: string, content: string) {
  const tmp = path + "." + randomBytes(12).toString("hex");
  try {
    writeFileSync(tmp, content, { mode: 0o600, flag: "wx", flush: true });
    linkSync(tmp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    try { unlinkSync(tmp); } catch { /* No temporary file if creation failed. */ }
  }
}

export function privateStore(dataDir: string) {
  const dir = join(dataDir, "learner");
  const keyPath = join(dir, "key");
  let key: Buffer | undefined;
  function sign(...parts: unknown[]) {
    if (!key) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { key = readFileSync(keyPath); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        publish(keyPath, randomBytes(32).toString("hex"));
        key = readFileSync(keyPath);
      }
    }
    if (key.length !== 64) throw new Error("Invalid lesson key.");
    return createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
  }
  return {
    sign,
    // The engine saves an answer and a new question atomically. Preserve the
    // original words before inspecting the proposed successor, even on a crash.
    pending(token: string, answer?: string) {
      const path = join(dir, "pending-" + sign("pending", token));
      if (answer !== undefined) publish(path, answer);
      try {
        const words = readFileSync(path, "utf8");
        if (answer !== undefined && words !== answer) throw new OperationError("DIFFERENT_ANSWER_SAVED", "Resume the pending answer.");
        return { words, clear: () => unlinkSync(path) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" && answer === undefined) return null;
        throw error;
      }
    },
    draft(args: object) {
      const content = JSON.stringify(args);
      const token = sign("draft", content);
      publish(join(dir, token), content);
      return token;
    },
    approved(token: string) {
      if (/^[0-9a-f]{64}$/u.test(token)) {
        try {
          const content = readFileSync(join(dir, token), "utf8");
          if (sign("draft", content) === token) return JSON.parse(content) as {
            tool: string; args: Record<string, unknown>; split?: { topic: string; parts: string[] }[];
            placed?: unknown[]; connections?: PendingConnections;
          };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      throw new OperationError("PROPOSAL_NOT_FOUND", "Request a fresh plan and wait for approval.");
    },
  };
}
