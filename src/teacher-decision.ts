import type { SessionFeedback } from "./kernel/feedback.js";
import type { TrackedSessionState } from "./operations/tracked-projection.js";
import type { ConfidenceFeedbackDirective } from "./teacher-pedagogy.js";

/** A teacher-only suggestion for the next turn. No text grading or scheduling. */
export interface TeachingDecision {
  learnerState: "unassessed" | "in_progress" | "assisted_practice" | "committed" | "correct"
    | "assisted_success" | "partial_understanding" | "incorrect" | "ungradable" | "reconstruction_pending"
    | "reconstructed" | "opted_out";
  demonstrated: readonly string[];
  missingLink: string | null;
  observedClaim?: string;
  correctionStrategy?: string;
  recommendedMove: "author_challenge" | "contrast_conditions" | "offer_worked_example" | "offer_completion"
    | "ask_independently" | "ask_without_cues" | "continue_performance" | "continue_saved_question"
    | "fade_worked_example" | "finish_remaining_step" | "explain_directly" | "change_representation"
    | "verify_work" | "assess_reasoning" | "confirm_and_advance" | "reinforce_reasoning"
    | "diagnose_gap" | "contrast_counterexample" | "verify_reconstruction" | "explain_limitation" | "stop";
  assistanceLevel: "none" | "minimal" | "guided" | "direct";
  stopWhen: string;
  nextIndependentCheck: "unseen_variant" | "scheduled_review" | null;
}

type ActiveResponse = Extract<TrackedSessionState, { phase: "awaiting_response" }>;

// Keep free-form assessment text bounded. The full record remains in feedback.
function excerpt(text: string): string {
  return text.length > 160 ? text.slice(0, 159) + "…" : text;
}

function responseDecision(state: ActiveResponse): TeachingDecision {
  const base = {
    learnerState: "unassessed", demonstrated: [], missingLink: null,
    assistanceLevel: "none", nextIndependentCheck: null,
    stopWhen: "Wait for the learner's response to the saved question.",
  } as const;
  if (state.deliveryContext === "interview" || state.deliveryContext === "mock") {
    return { ...base, recommendedMove: "continue_performance" };
  }
  if (state.hasAssistance) {
    const history = state.assistanceHistory;
    const lastExposure = history?.exposures.at(-1);
    // Keep assistance for credit, but only act on help given since the last step.
    const stepAt = state.currentQuestion?.openedAt ?? state.answeredSubquestions.at(-1)?.answeredAt;
    const currentExposure = lastExposure && (!stepAt || lastExposure.occurredAt >= stepAt)
      ? lastExposure : undefined;
    const recentHints = history?.hints.filter(hint =>
      (!stepAt || hint.recordedAt >= stepAt) &&
      (!currentExposure || hint.recordedAt > currentExposure.occurredAt)) ?? [];
    const assisted = {
      ...base, learnerState: "assisted_practice", assistanceLevel: "minimal", nextIndependentCheck: "unseen_variant",
    } as const;
    if (!currentExposure && !recentHints.length && (state.answeredSubquestions.length || state.currentQuestion?.chunking === "atomic")) {
      return { ...assisted, recommendedMove: "continue_saved_question", assistanceLevel: "none" };
    }
    if (!recentHints.length && currentExposure?.sourceRef === "learner_teaching_request" && currentExposure.exposureType !== "worked_example_shown") {
      return { ...assisted, recommendedMove: "explain_directly", assistanceLevel: "direct",
        stopWhen: "The requested explanation is clear. Leave the saved task pending until the learner wants to continue." };
    }
    if (recentHints.length >= 2) {
      return { ...assisted, recommendedMove: "change_representation",
        stopWhen: "If still stuck, isolate one prerequisite or change the example. Pause once the next step is clear." };
    }
    if (!recentHints.length && currentExposure?.exposureType === "worked_example_shown") {
      return { ...assisted, recommendedMove: "fade_worked_example",
        stopWhen: "Leave one step for the learner to explain or complete. Return to the saved task when ready." };
    }
    return { ...assisted, recommendedMove: "finish_remaining_step",
      stopWhen: "Let the learner finish the saved step without adding another cue." };
  }
  if (state.answeredSubquestions.length || state.currentQuestion?.chunking === "atomic") {
    return { ...base, learnerState: "in_progress", recommendedMove: "continue_saved_question",
      ...(state.pedagogy?.stage === "transfer" ? { stopWhen: "Wait for the saved step without giving retrieval cues." } : {}) };
  }
  switch (state.pedagogy?.stage) {
    case "worked_example": return { ...base, recommendedMove: "offer_worked_example", assistanceLevel: "guided",
      stopWhen: "After one example or a decline, leave the next step to the learner." };
    case "completion": return { ...base, recommendedMove: "offer_completion", assistanceLevel: "minimal",
      stopWhen: "Leave one meaningful step open, or proceed without help if declined." };
    case "transfer": return { ...base, recommendedMove: "ask_without_cues" };
    default: return { ...base, recommendedMove: "ask_independently" };
  }
}

const repairInstructions = [
  "Correct a slip briefly. For a causal gap, call study_repair with action='repair', explanation and reconstructionQuestion together before display.",
  "Confirm the receipt has repairSaved=true and the saved question, then quote reconstructionPrompt.question verbatim.",
  "If saving fails, withhold the question and recover the current state. Never invent prior wording.",
].join(" ");

function feedbackDecision(feedback: SessionFeedback, confidence = feedback.confidenceGuidance): TeachingDecision {
  const { objectives } = feedback;
  const demonstrated = objectives.flatMap(o => o.criteria.filter(c => c.status === "met"))
    .slice(0, 2).map(c => excerpt(c.description));
  if (feedback.nextAction === "complete_feedback") {
    const assisted = objectives.some(o => !o.retrievalValid || o.hintLevel > 0);
    const uncertain = confidence === "confirm_uncertain_success";
    return {
      learnerState: assisted ? "assisted_success" : "correct", demonstrated, missingLink: null,
      recommendedMove: uncertain ? "reinforce_reasoning" : "confirm_and_advance",
      assistanceLevel: uncertain ? "minimal" : "none",
      stopWhen: uncertain ? "Name the decisive reason once, then advance without a quiz." : "Briefly confirm what was demonstrated and advance.",
      nextIndependentCheck: assisted ? "unseen_variant" : "scheduled_review",
    };
  }

  // Scope the claim and the missing requirement to the same assessed target.
  const gaps = objectives.filter(o => o.result === "incorrect" || o.result === "partially_correct");
  const observed = gaps.flatMap(objective => objective.claimObservations
    .filter(c => c.disposition === "observed").map(claim => ({ objective, claim })));
  const target = observed.find(item => item.claim.isBlocking) ?? observed[0];
  const gap = target?.objective ?? gaps.find(o => o.repeatedGap) ?? gaps[0];
  const unmet = gap?.criteria.filter(c => c.status === "unmet") ?? [];
  const link = unmet.find(c => c.id === target?.claim.criterionId) ?? unmet.find(c => c.required) ?? unmet[0];
  const focus = {
    demonstrated, missingLink: link ? excerpt(link.description) : null,
    ...(target ? { observedClaim: excerpt(target.claim.description) } : {}),
    ...(target?.claim.correctionStrategy ? { correctionStrategy: excerpt(target.claim.correctionStrategy) } : {}),
    assistanceLevel: "minimal", nextIndependentCheck: "unseen_variant",
  } as const;
  if (feedback.nextAction === "reconstruct") {
    return { ...focus, learnerState: "reconstruction_pending", recommendedMove: "verify_reconstruction",
      stopWhen: "When presenting the question, quote reconstructionPrompt.question verbatim. Wait for the learner's own explanation or an explicit decline. A pause keeps the question pending." };
  }
  const contrast = target || confidence === "hypercorrection_repair";
  return {
    ...focus, learnerState: demonstrated.length || gap?.result === "partially_correct" ? "partial_understanding" : "incorrect",
    recommendedMove: gap?.repeatedGap ? "change_representation" : contrast ? "contrast_counterexample" : "diagnose_gap",
    assistanceLevel: gap?.repeatedGap ? "guided" : "minimal",
    stopWhen: repairInstructions,
  };
}

export function deriveTeachingDecision(
  state: TrackedSessionState,
  confidence?: ConfidenceFeedbackDirective,
  reconstructionOutcome?: "completed" | "opted_out",
): TeachingDecision | undefined {
  const base = { demonstrated: [], missingLink: null, assistanceLevel: "none", nextIndependentCheck: null } as const;
  switch (state.phase) {
    case "recommendation":
      return { ...base, learnerState: "unassessed",
        recommendedMove: state.intent.discriminationHint && state.pedagogy?.stage !== "transfer" ? "contrast_conditions" : "author_challenge",
        stopWhen: "Freeze one observable task before presenting it." };
    case "awaiting_response":
      return responseDecision(state);
    case "awaiting_verification":
    case "awaiting_assessment":
      return { ...base, learnerState: "committed",
        recommendedMove: state.phase === "awaiting_verification" ? "verify_work" : "assess_reasoning",
        stopWhen: "Account for all required work, including the reasoning, before giving feedback." };
    case "feedback_repair":
    case "reconstruction":
      return feedbackDecision(state.feedback, confidence);
    case "completion":
    case "pending_attempt":
      if (reconstructionOutcome) {
        return { ...base, learnerState: reconstructionOutcome === "completed" ? "reconstructed" : "opted_out",
          recommendedMove: "stop", stopWhen: "End this repair without a further question or mastery claim.",
          nextIndependentCheck: "unseen_variant" };
      }
      if (state.assessmentStatus === "ungradable") {
        return { ...base, learnerState: "ungradable", recommendedMove: "explain_limitation",
          stopWhen: "Explain the assessment limitation without inferring a misconception." };
      }
      if (state.feedback?.nextAction === "complete_feedback") return feedbackDecision(state.feedback, confidence);
      return undefined;
    default:
      return undefined;
  }
}
