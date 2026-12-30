/**
 * Quick recall: short cards for words, dates and names, each with its own review date.
 *
 * Remembering a card is not understanding a topic, so cards never reach evidence or topic progress.
 */
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listProfiles } from "../profile/index.js";
import { applyReviewRating, getCurrentSchedulerSnapshot } from "../scheduler/fsrs.js";
import { InputError } from "./input-error.js";
import type { privateStore } from "./private-store.js";

type Saved = { card: string; ask: string; answer: string; set?: string; at: string };
type Round = { round: string; cards: string[]; practice: boolean; at: string };
type Answered = { answered: string; of: string; said: string; right: boolean; at: string };
type Line = Saved | Round | Answered;
export type Card = Omit<Saved, "at"> & { dueAt: string; timesRight: number; timesAsked: number };

const DAY = 86_400_000;
/** Yesterday evening's card is ready this morning. */
const EARLY = DAY / 2;
const plain = (text: string) => text.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
const idOf = (ask: string) => createHash("sha256").update(plain(ask)).digest("hex").slice(0, 10);

export function createRecall(dataDir: string, store: ReturnType<typeof privateStore>) {
  const fileOf = (profile: string | null) => join(dataDir, "learner", profile === null ? "cards.jsonl" : `cards-${profile}.jsonl`);

  /** The first learner inherits cards made before they had a profile. */
  function adopt(profile: string | null) {
    const early = fileOf(null);
    if (profile !== null && existsSync(early) && !existsSync(fileOf(profile)) && listProfiles({ dataDir }).length === 1) renameSync(early, fileOf(profile));
  }
  function read(profile: string | null): Line[] {
    adopt(profile);
    if (!existsSync(fileOf(profile))) return [];
    // A crash can cut the last line short. Losing it is better than losing every card.
    return readFileSync(fileOf(profile), "utf8").split("\n").flatMap((line) => {
      try { return line ? [JSON.parse(line) as Line] : []; } catch { return []; }
    });
  }
  function append(profile: string | null, lines: Line[]) {
    if (!lines.length) return;
    adopt(profile);
    store.sign("cards"); // Creates the private folder and the key that backups require.
    appendFileSync(fileOf(profile), lines.map((line) => "\n" + JSON.stringify(line)).join(""), { mode: 0o600 });
  }

  function cardsIn(lines: Line[]): Card[] {
    const cards = new Map<string, Saved & { first: string }>();
    const practice = new Set<string>();
    const answers = new Map<string, Answered>();
    for (const line of lines) {
      if ("card" in line) cards.set(line.card, { ...line, first: cards.get(line.card)?.first ?? line.at });
      else if ("round" in line) { if (line.practice) practice.add(line.round); }
      else answers.set(`${line.of} ${line.answered}`, line); // A corrected mark replaces the first one.
    }
    return [...cards.values()].map(({ at: _at, first, ...card }) => {
      const all = [...answers.values()].filter((answer) => answer.answered === card.card);
      let state: Record<string, unknown> | null = null;
      let dueAt = new Date(Date.parse(first) + DAY).toISOString();
      for (const answer of all) {
        if (practice.has(answer.of)) continue;
        const next = applyReviewRating(state, answer.at, answer.right ? "Good" : "Again", getCurrentSchedulerSnapshot());
        state = next.cardJson;
        dueAt = next.dueAt;
      }
      return { ...card, dueAt, timesRight: all.filter((answer) => answer.right).length, timesAsked: all.length };
    });
  }
  const isDue = (card: Card, now: number) => Date.parse(card.dueAt) - EARLY <= now;
  const inSet = (card: Card, set?: string) => !set || (!!card.set && plain(card.set) === plain(set));

  return {
    add(profile: string | null, cards: { ask: string; answer: string; set?: string }[]) {
      const existing = new Map(cardsIn(read(profile)).map((card) => [card.card, card]));
      const at = new Date().toISOString();
      const lines: Saved[] = [];
      let changed = 0;
      for (const { ask, answer, set } of cards) {
        const card = idOf(ask);
        const old = existing.get(card);
        if (old && old.answer === answer && (!set || old.set === set)) continue;
        if (old) changed += 1;
        const line: Saved = { card, ask: old?.ask ?? ask, answer, ...(set ?? old?.set ? { set: set ?? old?.set } : {}), at };
        lines.push(line);
        existing.set(card, { ...line, dueAt: at, timesAsked: 0, timesRight: 0 });
      }
      append(profile, lines);
      return { added: lines.length - changed, changed, alreadySaved: cards.length - lines.length };
    },

    /** Due cards, longest waiting first. With none due, the least practised ones, which move no dates. */
    round(profile: string | null, count: number, set?: string) {
      const now = Date.now();
      const cards = cardsIn(read(profile)).filter((card) => inSet(card, set));
      const due = cards.filter((card) => isDue(card, now)).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
      const practice = !due.length;
      const chosen = (practice ? cards.sort((a, b) => a.timesRight - b.timesRight || a.dueAt.localeCompare(b.dueAt)) : due).slice(0, count);
      if (!chosen.length) return null;
      const round = randomBytes(6).toString("hex");
      append(profile, [{ round, cards: chosen.map(({ card }) => card), practice, at: new Date(now).toISOString() }]);
      return { round, practice, cards: chosen, left: practice ? 0 : due.length - chosen.length };
    },

    results(profile: string | null, round: string, results: { cardId: string; said: string; right: boolean }[]) {
      const lines = read(profile);
      const opened = lines.find((line): line is Round => "round" in line && line.round === round);
      if (!opened) throw new InputError("UNKNOWN_ROUND", "This roundId is not saved here. Nothing was saved. Call recall for a new round.");
      const strange = results.find(({ cardId }) => !opened.cards.includes(cardId));
      if (strange) throw new InputError("INVALID_ARGUMENT", "A cardId is not in this round. Nothing was saved.");
      const first = new Map(lines.flatMap((line) => "answered" in line && line.of === round ? [[line.answered, line] as const] : []));
      const fresh: Answered[] = [];
      let ignored = 0;
      for (const { cardId, said, right } of results) {
        const old = first.get(cardId);
        // The same words with another mark correct a mistake. Other words are a second try, and the first answer counts.
        if (old && (old.said !== said || old.right === right)) { if (old.said !== said) ignored += 1; continue; }
        const line: Answered = { answered: cardId, of: round, said, right, at: old?.at ?? new Date().toISOString() };
        fresh.push(line);
        first.set(cardId, line);
      }
      append(profile, fresh);
      const ids = new Set(results.map(({ cardId }) => cardId));
      const now = cardsIn(read(profile)).filter((card) => ids.has(card.card));
      return { practice: opened.practice, laterTriesIgnored: ignored, cards: now.map((card) => ({ ...card, right: first.get(card.card)!.right })) };
    },

    /** Really deletes the words and their answers. Takes card IDs, a set, or "all". */
    remove(profile: string | null, what: string[]): number {
      const lines = read(profile);
      const cards = cardsIn(lines);
      const goes = new Set(cards.filter((card) => what.some((name) => name === card.card || plain(name) === "all" || inSet(card, name))).map(({ card }) => card));
      if (!goes.size) return 0;
      const kept = lines.filter((line) => "card" in line ? !goes.has(line.card) : "answered" in line ? !goes.has(line.answered) : true);
      if (goes.size === cards.length) rmSync(fileOf(profile), { force: true });
      else writeFileSync(fileOf(profile), kept.map((line) => "\n" + JSON.stringify(line)).join(""), { mode: 0o600 });
      return goes.size;
    },

    summary(profile: string | null) {
      const cards = cardsIn(read(profile));
      const now = Date.now();
      const next = cards.filter((card) => !isDue(card, now)).map(({ dueAt }) => dueAt).sort()[0];
      return { cards: cards.length, due: cards.filter((card) => isDue(card, now)).length, next: next?.slice(0, 10) ?? null,
        sets: [...new Set(cards.flatMap(({ set }) => set ? [set] : []))].slice(0, 20) };
    },
    adopt,
  };
}
