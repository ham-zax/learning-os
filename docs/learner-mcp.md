# Learner MCP pilot

Both listeners and stdio default to `legacy`. Set `LEARNING_OS_MCP_CATALOG=learner` for the primary HTTP listener or stdio. Set `LEARNING_OS_MCP_SECONDARY_CATALOG=learner` independently for the secondary HTTP listener. An unset secondary stays on legacy even if the primary changes. Restart the process and refresh the affected client's tool list and chat. To roll back, unset the affected variable and repeat. A listener exposes only its selected catalog. Both share one runtime and journal. A lesson token identifies a question within a store. It does not grant access to the server or isolate learners sharing an authorized client.

## Capability map

| Existing operation | Learner action |
| --- | --- |
| teach_topic | `teach` with a question and optional teaching preferences |
| teach_codebase | `teach` with an approved repo, optional file and line |
| study_profile | `progress` with learners or goals, `next_lesson` with learner to select |
| study_status | `progress` overview or details for one goal, or `show="map"` for connections and standing across a learner's plans |
| study_notes | `progress` notes, note, note_material or evidence, `save_help` revision_note |
| study_onboard | `plan` for a new or existing learner, optional addToGoal, then `confirm_plan` with explicit approval |
| study_capture | `progress` repositories, `plan` with code and alreadySawFix, then `confirm_plan` |
| study_resume | `next_lesson` resumes first, otherwise recommends one episode or a time budget, with optional mode |
| study_open | `start_lesson` freezes the task, criteria, context and transfer identity |
| study_respond | `submit_answer` commits or advances with followUp, `save_help` smaller_question splits |
| study_assess | `submit_answer` with assessment, criterion numbers, confidence, skill results and claim observations |
| study_assist | `start_lesson` lesson, or `save_help` hint, explanation, worked_example, answer or prepared_example |
| study_repair | `submit_answer` feedback with an optional checkQuestion, then answer and linkDemonstrated, or an explicit decline. |
| study_lifecycle | `next_lesson` setAside for pause, drop or faulty question, returnToPaused to resume. `submit_answer` correctMark for a mistaken grade. |
| study_settings | `next_lesson` preferences for question size, discussion, dictation and focus |

The pilot deliberately keeps advanced controls in legacy. The agent cannot supply clock overrides, storage IDs for individual writes, manual elapsed time, raw curriculum records, source claims, custom dependency graphs or activation metadata. The server owns those decisions or uses the engine defaults. Notes are goal-scoped. Prepared examples use the existing pack and stage. Session-only settings, custom capture labels and capability overrides, bookmark next-move labels, alternate defect scopes, manual feedback close, arbitrary evidence invalidation or restoration and multi-skill grade revisions stay in legacy. These require additional targeting or audit fields. Use legacy for those workflows. No existing records are migrated.

## Learning map

Ask “Show my learning map” or call `progress` with `{"show":"map"}`. An optional `learner` selects one person. Omit `goal`. The map shows the next topic per plan, independent and assisted work, open corrections and due checks. Reading it leaves lesson order and the active session unchanged.

The teacher proposes connections when drafting a plan, including material outside the library. Use exact lesson names, or individual part names for a split topic. Compare with the same learner's earlier plans and include `otherPlan` to disambiguate. For example, a teacher drafting a filmmaking course could send the following fields to `plan`.

```json
{
  "topic": "Filmmaking",
  "topics": ["Focusing a lens", "Rack focus", "Camera blocking"],
  "connections": [
    { "topic": "Rack focus", "kind": "prerequisite", "other": "Focusing a lens" },
    { "topic": "Rack focus", "kind": "builds_on", "other": "Depth of field", "otherPlan": "Photography" },
    { "topic": "Camera blocking", "kind": "related", "other": "Rack focus" }
  ]
}
```

The photography plan and lesson must already exist in that example. A prerequisite puts the foundation first for a new custom lesson within the same plan. Connections to another plan or between existing lessons leave their schedules intact. `builds_on` means an extension and `related` means peers. Neither imposes study order. The map also uses saved prerequisites and optional course `buildsOn` metadata. It never assumes adjacent lessons depend on each other.

Show the connections with the plan and wait for approval before `confirm_plan`. To connect existing lessons, call `plan` with `addToGoal` alone to see the learner's subjects, then send `addToGoal` and `connections` for approval. Removing a lesson hides its links until it returns. A teacher that omits connections can still create a plan.

Stdio and unconfigured servers return the map in words. To enable a browser link, set `LEARNING_OS_MAP_ORIGIN` to an exact HTTPS origin such as `https://learn.example.org` and route `GET /map/*` to a learner HTTP listener. Both clients can use one origin. Keep request URLs and referrers out of proxy logs and disable caching. Leave the setting unset to disable links.

Anyone with the signed URL can read the selected learner's current plan and topic names and progress for seven days, including updates on reload. Keep it private. The page omits questions, responses, notes and evaluation details. The link cannot call MCP tools. Ask for a new map after expiry.

## Teaching decisions

For an unfamiliar practice topic, ask first if two of the last three graded attempts in this goal were correct without help on different topics in the past 14 days. Respect requests for the basics. Start due reviews unaided and defer coaching during interviews and mocks. After two hints on a step, explain that step on the next request and stop. For a one-off question, answer first and skip a quiz unless the learner wants practice or one specific distinction remains unclear.

On a check, judge only the missing link. Clarify once in chat if necessary, then submit the learner’s exact words from both messages if relevant. A missing `linkDemonstrated` leaves the words pending. Resume with `next_lesson` and supply only the verdict and token. Use `declined` only for an explicit refusal.

Help given while a check is open is recorded with `save_help`, and the question stays open.

A task tests one idea. The lesson before it teaches only what that task needs at the learner's level, with no fixed length, and goes deeper when they ask. A hint points to where to look and never states the cause or fix. The server does not check either.

A miss, including “no idea”, gets `linkDemonstrated: false`. The exchange ends with `gap_still_open`. Record the full walkthrough with `save_help` (kind `answer`) before showing it, then stop without another question. The first answer and mark stand. Session completion ends the exchange, and an attempt-specific marker preserves the gap until a later effective attempt supersedes it in the learner view.

## Recovery and privacy

- Present drafts and defaults first. Approval applies to the returned plan token only. The server stores private proposal inputs and a signing key under the data directory's `learner/` folder. Whole-store backup and restore include this folder, including pending answers. Snapshots made before the pilot still restore. The engine checks the original proposal or pinned code again at confirmation. Drafts remain available for retries. There is no automatic expiry or cleanup yet.
- Use the latest lesson token from the server. The original recommendation can be retried after a lost start response. Check questionSaved and lessonSaved separately. Do not display refused teaching. Use the returned question when a retry differs.
- Record assistance before displaying it. Extra help, including a smaller question, counts as assisted. Interview and mock limits still apply.
- Send the exact answer. A pending follow-up temporarily stores the words privately until the engine accepts the step or the fallback answer. Resume after interruption. If assessmentPending is true, send only the assessment with the current token. A rejected mark or correction does not erase the answer. Use returned phase and nextAction to distinguish an answer, an assessment and a finished lesson.
- Treat any tool error, ignored input, rejected mark or partial refusal as a failure in comparisons. Count each affected call once. Check answers against the synthetic learner transcript and completed sessions in disposable stores. Count planning and ad hoc code questions separately from tracked lesson calls.

## Questions outside lessons

`teach` needs a short `topic`, and takes `partOf` (the subject it is a piece of) and `cameFrom` (the earlier topic that led to it). The server keeps the question, these names and the time, so later questions, chats and plans can build on them. It is interest only. It never reaches evidence, marks or reviews.

- **Later questions:** the reply lists earlier questions on the same subject. A topic in the learner's own plan is recognised even when the course library has no page on it, including when a lesson on it is open.
- **Offer:** made once per subject, after a third question on it or on returning to it after another subject. It proposes a short plan. If a plan already covers something nearby, a second question on the new topic offers to add it instead.
- **Plan:** `plan` with only the subject returns the topics they asked about, and nearby ones, as choices. The teacher drafts the list and the learner approves it as usual.
- **Lessons:** `next_lesson` returns their earlier questions on that topic.
- **Control:** `progress` with show explored lists them. `next_lesson` preferences `rememberQuestions` turns remembering off or on, and `forgetQuestions` deletes one subject or all. Both work before a plan exists. It is on by default.

## Changing a plan, sources and varied questions

- **Change:** `plan` with `change` takes topics out, puts them back, or changes minutes, days or the deadline. The learner sees what changes and approves it with `confirm_plan`. Past answers stay. An unanswered question on a removed topic is closed without a mark. An approval made before a later change is refused, so a repeated call cannot undo newer work. `addToGoal` only adds topics and refuses other fields.
- **Sources:** when a topic has no course notes, the reply asks the teacher to open a page it can trust if it can browse: official documentation for software, or a museum, university or good reference work for other subjects. `start_lesson` takes the pages in `sources`, and later lessons and side questions on that topic return the latest five with their dates. The server stores the links and never opens them. It cannot check that the teacher read them.
- **Varied questions:** topics outside the library record one skill, explaining. After a right answer, `questionStyle` asks for a different kind of question each time: using it, finding a mistake, comparing, or changing a condition. The teacher fits it to the subject: history asks about causes, sources and other sides, a language asks the learner to produce it, and a debated question is marked on its reasoning. The recorded skill stays the same. Interviews and mocks are unaffected.
- **Topics with parts:** one right answer cannot show a broad topic is known. `plan` topics can list `parts`. Each part is a skill with its own lessons, marks and reviews, and `progress` returns `topicProgress`, where a topic is complete only when every part is. Changing a plan by the topic's name changes all its parts. A subject outside the library no longer becomes a one-topic plan; the reply asks for its topics. The server cannot tell whether a topic is broad, so this relies on the teacher and the learner's approval.
- **Study time is optional:** a plan without a daily time has no schedule, and nothing is assumed. Lessons come one at a time and reviews keep their dates. A given time only helps size the plan; actual study time is not measured. `change` can set a time or drop it with `noFixedTime`.
- **Questions so far:** a topic already answered returns up to five earlier questions, so the next one can test another side of it.
- **Coming back to an open lesson:** `next_lesson` returns `savedLesson`, so the teacher recaps it before the question.
- **Backups:** an unfinished file left by a crash in `learner/` is skipped. Any other unknown file still stops the backup.

`teach` is therefore no longer labelled read-only, so a client may ask before calling it. Questions are stored in `learner/trail-<learner>.jsonl`, or `learner/trail.jsonl` before the first learner exists; the first learner inherits that file. Nothing is saved when several learners exist and none is selected. Backups include these files. A release from before this feature refuses to back up a store that has them. Only the learner catalog does this. Matching compares words, so a synonym counts as a new topic.

## Teaching before a task

`start_lesson` requires `learnerWorksOut` whenever it carries a `lesson`. The teacher names the conclusion the learner must reach alone, then writes teaching that stops short of it. The server checks only that the field is present. It cannot tell whether the lesson gives the answer away. The field is not saved or returned. A refusal saves nothing, so the same token can be used again. Omit both fields when the learner answers unaided. The question and lesson travel in one call, so losing the chat between them does not leave an untaught question. If the server refuses the lesson, the reply says lessonSaved is false.

### Blind comparison, 2026-12-30

Each pair used the same scenario on both catalogs, with throwaway stores and a simulated learner. Scenarios were a wrong answer, a hint request, an unclear answer and an interruption. GPT 6.3 Astra (medium) and Claude Sonnet 5.6 (high) judged each pair in both orders without knowing the catalog. Gap is the learner catalog's mean score minus legacy, out of 30. Before and after rows are separate runs. Before rows use the same scenarios and repeats as the after rows.

| Teacher and topic | Pairs | Astra learner / legacy | Astra gap | Sonnet learner / legacy | Sonnet gap |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sol, scaling, before | 12 | 3 / 21 | -1.9 | 1 / 23 | -2.4 |
| Sol, scaling, after | 12 | 18 / 6 | +0.5 | 21 / 3 | +1.6 |
| Helium, scaling, before | 12 | 8 / 16 | -1.9 | 9 / 13, 2 ties | -1.1 |
| Helium, scaling, after | 12 | 17 / 7 | +0.6 | 21 / 3 | +1.2 |
| Sol, tokenization, after | 12 | 16 / 8 | +0.1 | 11 / 13 | 0.0 |

All 36 learner lessons after the change finished, with every saved answer verbatim, at about 4.7 calls against 9.1 on legacy.

Limits: in this run, lessons after a wrong answer still scored below legacy for Helium and for tokenization, by 1.0 to 2.0 points. The next section addresses that. Clarity was lower in every run because opening explanations were dense. Tokenization was not measured before the change. The new wording and the required field were not tested separately. Saving the question before asking the learner's level was also tried. It scored worse because an interruption could leave a question that was never taught. Hosted connectors and real learners were not tested. Keep the legacy default.

### Second try after a wrong answer, 2026-12-30

The first wrong answer is saved and marked as before. The correction now names the wrong belief but leaves the missed question unsolved, and `checkQuestion` lets the learner try again. The second answer is saved without a new mark, so it cannot improve the record. Same judges and method as above, wrong-answer scenario only.

| Teacher and topic | Pairs | Astra learner / legacy | Astra gap | Sonnet learner / legacy | Sonnet gap |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sol, scaling | 5 | 9 / 1 | +2.0 | 9 / 1 | +2.4 |
| Helium, scaling | 5 | 5 / 5 | +0.8 | 5 / 5 | +0.4 |
| Sol, tokenization | 5 | 9 / 1 | +2.5 | 7 / 3 | +1.5 |

A final check of the committed teaching code covered all four scenarios, two repeats each.

| Teacher and topic | Pairs | Astra learner / legacy | Astra gap | Sonnet learner / legacy | Sonnet gap |
| --- | ---: | ---: | ---: | ---: | ---: |
| Helium, scaling | 8 | 14 / 2 | +1.4 | 13 / 3 | +1.5 |
| Sol, scaling | 8 | 9 / 7 | +0.1 | 5 / 11 | -0.4 |

All 31 learner lessons finished with every saved answer verbatim. In the extended comparison of Sol’s hint, unclear-answer and interruption lessons, the two catalogs were about level over 15 pairs (Astra −0.1, Sonnet +0.65). Judges often said the question was a choice between two options that its own facts settled. The simulated learner always got the second try right, so a second wrong answer was not exercised.

## Pre-review comparison against 09e0730

These measurements predate the fixes for verbatim content, teaching decisions, errors, planning, recovery and backups. They do not measure the revised teaching behavior.

The test driver sent each model-selected JSON call through MCP over loopback HTTP. It supplied the advertised tools, initialization instructions and conversation to a fresh agy Gemini Helium Medium invocation for each teacher decision. A separate invocation generated synthetic learner turns from the visible chat. No model had access to a real store. Each scenario used a new throwaway store. Four scenarios ran at most concurrently.

| Scenario | Legacy calls | Learner calls | Observed outcome |
| --- | ---: | ---: | --- |
| Caching fundamentals, 25 minutes per day, five days a week, long-term mastery | 2 | 1 | Legacy requested more information. Learner produced a draft. |
| Distributed systems, 25 minutes per day, ask for choices | 2 | 1 | Legacy requested more information. Learner offered topics. |
| New learner Sam, Caching, show first, approve then stop | 3 | 2 | Both provisioned after approval. |
| Wrong answer, then correction | 8 | 4 | Both completed. |
| Ask for a hint, then answer | 7 | 4 | Legacy completed. Learner saved the answer and correction. The synthetic learner ended before answering the follow-up. |
| Vague answer, then clarification | 8 | 5 | Both completed. |
| Interrupt after a question is saved, clear teacher history, resume and answer | 10 | 7 | Both completed. |
| Explain total in a pinned synthetic math.js sum function | 1 | 1 | Both read approved material. |

The four lesson prompts requested a short question on scaling for Sam, whose disposable profile had a Scalability Fundamentals goal. Calls per lesson include all four starts, including the unfinished one. Verbatim checks compared each saved subquestion response to the synthetic learner's words. Counts include check answers. The models asked different numbers of questions.

| Measure | Legacy | Learner |
| --- | ---: | ---: |
| Saved verbatim | 7/7 | 8/8 |
| Finished lessons | 4/4 | 3/4 |
| Calls per tracked scenario | 8.25 | 5 |
| Total calls | 41 | 25 |
| Failed calls including ignored fields and rejected marks | 0 | 0 |
| Ignored fields observed | 0 | 0 |
| Rejected marks observed | 0 | 0 |
| Tools and compact JSON bytes at review | 15 / 24,632 | 8 / 11,465 |
| Blind scores out of 40, first and reversed orders | 35, 35 | 34, 32 |

The judge saw only anonymized pairs of visible chats in alternating order and again in reverse. Helium scored each on a five-point scale for accuracy, clarity, relevance, scaffolding, agency and feedback. The learner catalog did well at simple planning and code explanation. Familiarity checks, hints and follow-up teaching were less consistent. This small comparison does not establish teaching parity or a reduction in failures. Keep the legacy default.

The first learner run took 25 calls and finished two lessons. Four requests using the goal's original wording failed. One hint omitted the learner's request from the artifact. Counting that ignored field gives five failures. The first legacy run took 39 calls with zero failures and four completions. The initial driver reset history on the first reply even when no task had opened, and capped learner replies at three. The corrected driver waits for an open question and allows six replies. The comparison above reuses unaffected trials, repeats all four learner lessons after the goal and hint fixes, and repeats the interrupted legacy lesson. The earlier learner tool list was 11,430 bytes before the goal description changed. Subsequent rejection checks for incompatible argument combinations were covered by local tests rather than another full model run.

Short checks used the same simple planning prompt. Claude reached a draft in three legacy calls and one learner call. Codex requested clarification after two legacy calls and reached a draft in one learner call. These checks used the HTTP driver. They do not verify hosted connectors.

## Quick recall

`recall` keeps short cards for words, dates and names. With no fields it returns the cards due now, longest waiting first. `add` keeps new cards, `results` saves the answers of a round, and `remove` deletes cards for good. It works before any plan exists.

- **Dates:** each card has its own FSRS review date. A new card is first due the next day, and a card counts as due twelve hours early so an evening round is ready the next morning.
- **First answers count:** a second try in the same round is ignored. Resending the same words with the other mark corrects a marking mistake.
- **Extra practice:** with nothing due, a round is marked `practiceOnly` and moves no dates.
- **Not evidence:** cards never change topic progress, marks or readiness.
- **Offers:** `progress` and `next_lesson` return `recallDue` when cards are waiting. There are no reminders outside a chat.
- **Storage:** `learner/cards-<learner>.jsonl`, included in whole-store backups. Releases before this one refuse to back up a store that has this file.

## Learning from a repository

`plan` with `fromRepo` builds a path from a public GitHub repository of notes or code. The repository must be on github.com.

- **Reading:** the server keeps a bare copy at one commit in `<data dir>/sources/` and reads text from it. It runs nothing, uses no login, and leaves out links, submodules, dependency folders, `.env` files and files over 256 KB. It keeps at most 30 copies.
- **Talk first:** with only `topic` and `fromRepo` the reply holds the folders, page titles and readme, what the learner already studies, and what to ask. The teacher asks short questions one at a time, four at most, and says what is missing for the goal. `look` reads a page or lists a folder. A new plan without a repository starts with the same talk. If no learner is named, plans kept under other learner names are compared too, and the teacher sends the fitting name.
- **Plan:** each topic or part names the exact pages it is taught from. An unknown page is refused. `phase` groups topics into stages, and `progress` shows each stage.
- **Lessons:** `next_lesson` returns the text of those pages with links to the saved commit, so later changes to the repository do not change the course. `teach` does the same for a planned topic.
- **Lost copy:** copies are not in backups. The same commit is fetched again when needed. If that fails, the lesson still opens and the teacher says it is working from memory.
