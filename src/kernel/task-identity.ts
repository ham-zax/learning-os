import type Database from "better-sqlite3";
import { TaskIdentitySchema, type TaskIdentity } from "../db/types.js";
import { OperationError } from "../errors.js";

export function taskSurface(prompt: string): string {
  return prompt.normalize("NFC").replace(/\r\n?/gu, "\n").trim();
}

export function hasDeclaredTaskIdentity(identity: TaskIdentity | undefined): identity is TaskIdentity {
  return identity !== undefined && identity.familyId !== "unproven" && !identity.familyId.startsWith("unproven:");
}

function artifactId(challengeId: string, version: number): string {
  return `task-identity:${challengeId}@${version}`;
}

export function readTaskIdentity(db: Database.Database, challengeId: string, version: number): TaskIdentity | undefined {
  const row = db.prepare("SELECT content FROM teaching_artifacts WHERE id = ?")
    .get(artifactId(challengeId, version)) as { content: string } | undefined;
  if (!row) return undefined;
  try { return TaskIdentitySchema.parse(JSON.parse(row.content)); }
  catch { throw new OperationError("VALIDATION_FAILED", "The frozen task identity is invalid."); }
}

export function saveTaskIdentity(db: Database.Database, challengeId: string, version: number, identity: TaskIdentity): void {
  db.prepare("INSERT INTO teaching_artifacts (id, content, content_format, created_at) VALUES (?, ?, 'text', ?)")
    .run(artifactId(challengeId, version), JSON.stringify(TaskIdentitySchema.parse(identity)), new Date().toISOString());
}
