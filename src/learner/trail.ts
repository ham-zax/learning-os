/**
 * What a learner has been asking about, outside any lesson.
 *
 * It shows interest, never knowledge: nothing here reaches evidence, marks or reviews. It lets a later
 * question, chat or plan build on earlier ones. One append-only file per learner, plus one for questions
 * asked before the first learner exists, which that learner then inherits.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listProfiles } from "../profile/index.js";
import type { privateStore } from "./private-store.js";

export interface Asked { at: string; topic: string; question: string; partOf?: string; cameFrom?: string }
type Line = Asked | { offered: string } | { remember: boolean };

/** One spelling per topic: "LangGraph checkpoint", "langgraph-checkpoints" and "LangGraph Checkpoints" are the same. */
export function topicKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[-_/\s]+/gu, " ").replace(/[?!.,;:"'`]+(?=\s|$)/gu, "").trim()
    .replace(/ (?:basics|fundamentals)$/u, "").split(" ").map((word) => word.length > 3 ? word.replace(/(?<![su])s$/u, "") : word).join(" ");
}
const words = (name: string) => new Set(topicKey(name).split(" "));
const within = (part: Set<string>, whole: Set<string>) => [...part].every((word) => whole.has(word));

/** How a topic title relates to what was asked: the same thing, or near it. */
export function compareTopic(title: string, topic: string, partOf?: string): "same" | "near" | null {
  if (!topicKey(title) || !topicKey(topic)) return null;
  if (topicKey(title) === topicKey(topic)) return "same";
  const [named, asked, full] = [words(title), words(topic), words(`${topic} ${partOf ?? ""}`)];
  if (partOf && named.size === full.size && within(named, full)) return "same";
  if (partOf && topicKey(title) === topicKey(partOf)) return "near";
  return within(asked, named) || (partOf && within(words(partOf), named)) ? "near" : null;
}

export function createTrail(dataDir: string, store: ReturnType<typeof privateStore>) {
  const fileOf = (profile: string | null) => join(dataDir, "learner", profile === null ? "trail.jsonl" : `trail-${profile}.jsonl`);

  /** The first learner inherits what was asked before they had a profile. */
  function adopt(profile: string | null) {
    const early = fileOf(null);
    if (profile !== null && existsSync(early) && !existsSync(fileOf(profile)) && listProfiles({ dataDir }).length === 1) renameSync(early, fileOf(profile));
  }
  function read(profile: string | null): Line[] {
    adopt(profile);
    if (!existsSync(fileOf(profile))) return [];
    return readFileSync(fileOf(profile), "utf8").split("\n").flatMap((line) => {
      // A crash can cut the last line short. Losing that one question is better than losing the trail.
      try { return line ? [JSON.parse(line) as Line] : []; } catch { return []; }
    });
  }
  function append(profile: string | null, line: Line) {
    adopt(profile);
    store.sign("trail"); // Creates the private folder and the key that backups require.
    appendFileSync(fileOf(profile), "\n" + JSON.stringify(line), { mode: 0o600 });
  }
  const asked = (lines: Line[]) => lines.filter((line): line is Asked => "topic" in line);
  const isOn = (lines: Line[]) => lines.reduce((on, line) => "remember" in line ? line.remember : on, true);

  /** Saves one question. False when the learner turned this off. */
  function add(profile: string | null, entry: Omit<Asked, "at">): boolean {
    const lines = read(profile);
    if (!isOn(lines)) return false;
    // One question can need two calls: a retry, or a library page or repository chosen after the first reply.
    const last = asked(lines).at(-1);
    const [a, b] = [last?.question.toLowerCase() ?? "", entry.question.toLowerCase()];
    const repeated = last && topicKey(last.topic) === topicKey(entry.topic) && (a.includes(b) || b.includes(a));
    // "checkpoints" inside LangGraph is the "LangGraph checkpoints" asked about before.
    const known = asked(lines).findLast((item) => compareTopic(item.topic, entry.topic, entry.partOf) === "same");
    if (!repeated) append(profile, { at: new Date().toISOString(), ...entry, topic: known?.topic ?? entry.topic });
    return true;
  }

  /** Everything asked about one subject, and the topics that led to it or from it. */
  function around(profile: string | null, subject: string) {
    const all = asked(read(profile));
    const root = topicKey(subject);
    const isIn = (entry: Asked) => topicKey(entry.topic) === root || (!!entry.partOf && topicKey(entry.partOf) === root);
    const inside = all.filter(isIn);
    const keys = new Set([root, ...inside.map((entry) => topicKey(entry.topic))]);
    // Follow the path both ways: LangGraph led to LangSmith, which led to LangChain.
    const reached = new Set(keys);
    const linked: string[] = [];
    const reach = (topic: string) => { if (!reached.has(topicKey(topic))) { reached.add(topicKey(topic)); linked.push(topic); } };
    for (let size = -1; size !== reached.size;) {
      size = reached.size;
      for (const { topic, cameFrom } of all) if (cameFrom && reached.has(topicKey(topic)) !== reached.has(topicKey(cameFrom))) { reach(topic); reach(cameFrom); }
    }
    const unique = (names: string[]) => [...new Map(names.reverse().map((name) => [topicKey(name), name])).values()].reverse();
    const first = all.findIndex(isIn);
    const wentAndCameBack = inside.length > 1 && all.slice(first, all.findLastIndex(isIn)).some((entry) => !isIn(entry));
    return { inside, topics: unique(inside.map(({ topic }) => topic)), linked: linked.slice(0, 8), keen: inside.length > 2 || wentAndCameBack };
  }

  return {
    add, adopt, around,
    /** True once per subject, so the learner is never asked twice. */
    offerOnce(profile: string | null, subject: string): boolean {
      const subjectKey = topicKey(subject);
      if (read(profile).some((line) => "offered" in line && line.offered === subjectKey)) return false;
      append(profile, { offered: subjectKey });
      return true;
    },
    about: (profile: string | null, title: string) =>
      asked(read(profile)).filter((entry) => compareTopic(title, entry.topic, entry.partOf) === "same"),
    /** Newest first, one line per topic. */
    summary(profile: string | null, limit: number) {
      const byTopic = new Map<string, { topic: string; partOf?: string; times: number; lastAsked: string }>();
      for (const entry of asked(read(profile)).reverse()) {
        const seen = byTopic.get(topicKey(entry.topic));
        if (seen) seen.times += 1;
        else byTopic.set(topicKey(entry.topic), { topic: entry.topic, partOf: entry.partOf, times: 1, lastAsked: entry.at.slice(0, 10) });
      }
      return [...byTopic.values()].slice(0, limit);
    },
    questions: (profile: string | null, limit: number) => asked(read(profile)).slice(-limit).reverse(),
    isOn: (profile: string | null) => isOn(read(profile)),
    remember(profile: string | null, on: boolean) {
      if (isOn(read(profile)) !== on) append(profile, { remember: on });
    },
    /** Really deletes the words, with every topic inside a named subject. "all" keeps only the on or off choice. */
    forget(profile: string | null, what: string): number {
      const lines = read(profile);
      const everything = what.trim().toLowerCase() === "all";
      const named = (name?: string) => name !== undefined && topicKey(name) === topicKey(what);
      const goes = (line: Line) => "topic" in line ? everything || named(line.topic) || named(line.partOf)
        : "offered" in line && (everything || line.offered === topicKey(what));
      const kept = lines.filter((line) => !goes(line)).map((line) => "topic" in line && named(line.cameFrom) ? { ...line, cameFrom: undefined } : line);
      if (kept.length) writeFileSync(fileOf(profile), kept.map((line) => "\n" + JSON.stringify(line)).join(""), { mode: 0o600 });
      else rmSync(fileOf(profile), { force: true });
      return asked(lines).length - asked(kept).length;
    },
  };
}
