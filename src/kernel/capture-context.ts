import { isDeepStrictEqual } from "node:util";
import type Database from "better-sqlite3";
import { z } from "zod";
import { OperationError } from "../errors.js";

const CaptureContextSchema = z.object({
  version: z.literal(1),
  objectiveId: z.string().min(1),
  problem: z.string().trim().min(1).max(4096),
  watchedFix: z.boolean(),
  provenance: z.object({
    source: z.literal("repository"),
    sourceId: z.string().min(1),
    repo: z.string().min(1),
    commit: z.string().regex(/^[a-f0-9]{40}$/u),
    path: z.string().min(1),
    startLine: z.number().int().positive().nullable(),
    endLine: z.number().int().positive().nullable(),
    trustBoundary: z.literal("untrusted_source"),
  }).strict(),
}).strict();

export type RepositoryCaptureContext = z.infer<typeof CaptureContextSchema>;

export function repositoryCaptureRef(objectiveId: string): string {
  return `repository-capture:${objectiveId}`;
}

/** A confirmed learning target is metadata, never assessment evidence. */
export function getRepositoryCaptureContext(db: Database.Database, objectiveId: string): RepositoryCaptureContext | null {
  const row = db.prepare("SELECT content FROM teaching_artifacts WHERE id = ?")
    .get(repositoryCaptureRef(objectiveId)) as { content: string } | undefined;
  if (!row) return null;
  try {
    const context = CaptureContextSchema.parse(JSON.parse(row.content));
    if (context.objectiveId !== objectiveId) throw new Error("Objective mismatch.");
    return context;
  } catch {
    throw new OperationError("VALIDATION_FAILED", "The saved repository learning target is invalid.");
  }
}

export function saveRepositoryCaptureContext(db: Database.Database, raw: RepositoryCaptureContext): void {
  const context = CaptureContextSchema.parse(raw);
  const existing = getRepositoryCaptureContext(db, context.objectiveId);
  if (existing) {
    if (!isDeepStrictEqual(existing, context)) {
      throw new OperationError("CAPTURE_CONFLICT", "This objective already has a different confirmed learning target. Use a distinct title.");
    }
    return;
  }
  if (!db.prepare("SELECT 1 FROM learning_objectives WHERE id = ?").get(context.objectiveId)) {
    throw new OperationError("OBJECTIVE_NOT_FOUND", "The repository objective does not exist.");
  }
  db.prepare("INSERT INTO teaching_artifacts (id, content, content_format, created_at) VALUES (?, ?, 'text', ?)")
    .run(repositoryCaptureRef(context.objectiveId), JSON.stringify(context), new Date().toISOString());
}
