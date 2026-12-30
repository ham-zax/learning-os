import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { getLearningObjective } from "../kernel/foundation.js";
import { objectiveOfAttempt } from "../learner-view.js";

export const noCourseNotes = "There are no course notes on this topic. If you can browse, open a page you can trust before teaching: the official documentation for software, or a museum, university, public body or good reference work for other subjects. Teach from it, pass the pages as sources and give the learner the link. If you cannot browse, teach from memory and never invent a link, quotation or date. When a detail may be outdated or you are unsure of it, say so once.";

const prefix = (conceptId: string) => `source:${conceptId}:`;

/** Pages the teacher taught from. The table is insert-only, so each page is one row per topic and day. The server never opens them. */
export function saveSources(db: Database.Database, attemptId: number, urls: readonly string[]): void {
  const objective = objectiveOfAttempt(db, attemptId);
  const conceptId = objective && getLearningObjective(db, objective)?.concept_id;
  if (!conceptId) return;
  const insert = db.prepare("INSERT OR IGNORE INTO teaching_artifacts (id, content, content_format, created_at) VALUES (?, ?, 'text', ?)");
  const at = new Date().toISOString();
  for (const url of urls) insert.run(prefix(conceptId) + createHash("sha256").update(`${at.slice(0, 10)} ${url}`).digest("hex").slice(0, 32), url, at);
}

/** The latest pages for a topic, with the date they were used so an old one can be checked again. */
export function sourcesOf(db: Database.Database, conceptId: string) {
  const rows = db.prepare("SELECT content AS url, MAX(created_at) AS created_at FROM teaching_artifacts WHERE substr(id, 1, ?) = ? GROUP BY content ORDER BY 2 DESC, MAX(rowid) DESC LIMIT 5")
    .all(prefix(conceptId).length, prefix(conceptId)) as { url: string; created_at: string }[];
  return rows.map(({ url, created_at }) => ({ url, usedOn: created_at.slice(0, 10) }));
}
