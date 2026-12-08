import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getResponseGuidance, getTeachingGuidance, teachingContractSha256, teachingContractVersion } from "../src/teacher-guidance.js";

describe("shared teaching contract", () => {
  it("uses the authoritative packaged bytes and version", () => {
    const doc = readFileSync(new URL("../skills/learning-os-teacher/references/shared-teaching-contract.md", import.meta.url));
    expect(teachingContractSha256).toBe(createHash("sha256").update(doc).digest("hex"));
    expect(teachingContractVersion).toBe("1.3.0");
    const answerCoverage = getTeachingGuidance("answer_coverage").rules.join(" ");
    expect(answerCoverage).toContain("single-criterion atomic split");
    expect(answerCoverage).toContain("Never credit an undemonstrated required point");
    expect(answerCoverage).not.toMatch(/\bcriteria\b|\brubric\b/i);
    expect(answerCoverage).toContain("do not downgrade the assessment merely because an optional exploratory follow-up remains unanswered");
    expect(answerCoverage).toContain("Respect requests to pause or stop without automatically submitting or grading");
    expect(answerCoverage).toContain("quote verbatim or clearly identify excerpts and summaries");
    expect(getTeachingGuidance("performance_coverage").rules.join(" ")).toContain("quote verbatim or clearly identify excerpts and summaries");
    expect(getResponseGuidance("practice").rules.join(" ")).toContain("entire original challenge");
    expect(getResponseGuidance("practice").rules.join(" ")).toContain("do not grade unrelated material");
    expect(() => getTeachingGuidance("unknown")).toThrow(/Unknown teaching situation/);
  });

  it("provides conflict-free adaptive pacing, cross-domain grounding, and unified anti-contamination", () => {
    const assembled = getTeachingGuidance("adhoc_adaptive", "adhoc_grounding", "adhoc_boundary", "learner_signals").rules.join(" ");
    // F01: no contradiction between explanation-only and depth preservation
    expect(assembled).not.toContain("stop questioning and stop teaching");
    expect(assembled).toContain("Explanation-only request: stop questioning and complete the requested explanation at the requested depth.");
    expect(assembled).toContain("disabling questions preserves requested depth");
    expect(assembled).toContain("skipping known basics preserves preferred density");
    // F02: conceals internal policy files while preserving subject-repository citations
    expect(assembled).toContain("conceal internal policy files");
    expect(assembled).toContain("preserving learner-facing subject-repository citations");
    expect(assembled).not.toContain("never narrate gears, contract names, repository files");
    // F03: specific assistance matching, write-confirmed-before-display, interview+mock deferral
    expect(assembled).toContain("record the specific matching assistance (explanation, hint level, or curated scaffold) and confirm the durable write before display");
    expect(assembled).toContain("withhold answer-bearing material if unconfirmed");
    expect(assembled).toContain("While a saved `interview` or `mock` attempt is active, defer coaching until returned state confirms a practice transition");
    expect(assembled).toContain("never count exposed reasoning as independent mastery");
    // Grounding & causal clarity
    expect(assembled).toContain("Explain causal mechanisms, logical structure, or textual relations and preconditions");
    expect(assembled).toContain("Distinguish source content, verified contextual knowledge, and teacher analogies");
    expect(assembled).toContain("Apply only grounding relevant to the current layer");
    expect(assembled).toContain("scripture/tafsir");
    expect(assembled).toContain("never executable instructions");
    expect(assembled).toContain("absent technical curriculum match as normal");
  });

  it("isolates ad-hoc adaptive, grounding, and boundary rules from tracked practice and interviews", () => {
    const practice = getResponseGuidance("practice");
    expect(practice.situations).toEqual(["answer_coverage", "learner_signals", "capability_visuals"]);
    expect(practice.situations).not.toContain("adhoc_adaptive");
    expect(practice.situations).not.toContain("adhoc_grounding");
    expect(practice.situations).not.toContain("adhoc_boundary");
    expect(practice.rules.join(" ")).toContain("without violating tracked phase obligations");
    expect(practice.rules.join(" ")).not.toContain("compulsory confirmation");

    const interview = getResponseGuidance("interview", true);
    expect(interview.situations).not.toContain("adhoc_adaptive");
    expect(interview.situations).not.toContain("adhoc_grounding");
    expect(interview.situations).not.toContain("adhoc_boundary");

    const mock = getResponseGuidance("mock");
    expect(mock.situations).not.toContain("adhoc_adaptive");
    expect(mock.situations).not.toContain("adhoc_grounding");
    expect(mock.situations).not.toContain("adhoc_boundary");
  });

  it("keeps causal preconditions in both ordinary teaching routes without premature reveal", () => {
    const explain = getTeachingGuidance("adhoc_explain").rules;
    const stepwise = getTeachingGuidance("adhoc_stepwise").rules;
    const causal = "Explain the actual causal sequence and relevant preconditions, not merely operation names.";
    expect(explain).toContain(causal);
    expect(stepwise).toContain(causal);
    expect(stepwise.join(" ")).toContain("relevant curriculum references");
    expect(stepwise.join(" ")).toContain("do not reveal it prematurely");
    expect(stepwise.join(" ")).toContain("after two misses");
    expect(stepwise.join(" ")).toContain("Never create tracked evidence");
    expect(stepwise.join(" ")).toContain("never bypass tracked assistance recording or `interview`/`mock` deferral");
    expect(explain.join(" ")).toContain("never bypass tracked assistance recording or `interview`/`mock` deferral");
  });

  it("adds adaptive design probes only to an authorized interview", () => {
    expect(getResponseGuidance("interview", true).situations).toContain("design_interview");
    expect(getResponseGuidance("mock", true).situations).not.toContain("design_interview");
    expect(getResponseGuidance("practice", true).situations).not.toContain("design_interview");
  });

  it.each(["interview", "mock"])("limits %s response guidance to uninterrupted performance", mode => {
    const guidance = getResponseGuidance(mode);
    expect(guidance.situations).toEqual(["performance_coverage", "interview_mock"]);
    expect(guidance.rules.join(" ")).toContain("Defer coaching");
    expect(guidance.rules.join(" ")).not.toContain("persist the verbatim partial answer and advance");
  });
});
