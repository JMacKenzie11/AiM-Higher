# Aimee accuracy: assessment and plan

**Status:** proposal, 2026-12-06. Nothing here is built yet.
**Input:** Grokbot's round 1 (8 conversations as Meridian's leaders, production), checked against Meridian's production data and the code at `1126079a`.

## Summary

Grokbot's ten findings are not ten bugs. Six causes produce them:

- **Three are architectural.** The company's facts have no single definition. Aimee sees the company through narrow tools that leave gaps. What those tools return is unlabelled and forgotten after one turn.
- **One is an app data-model bug.** Lower-is-better measures are scored as misses on the dashboard and Critical Success Factors pages too, not only by Aimee.
- **Two are in her turn handling.** Her instructions tell her to trust a tool's figure over the person in front of her, nothing catches her voice slips in streamed text, and the way a turn runs makes the first reply slow.

Patching each symptom, for example teaching one tool the dashboard formula, would leave the next disagreement waiting. The plan fixes the causes in six phases. Five decisions are yours (section 4).

## 1. The findings, checked

| # | Finding | Verdict | Cause |
|---|---|---|---|
| P0-1 | Aimee said follow-through was 100%; the dashboard said 88% | **Real.** Data: 128 on time, 8 late, 0 missed, 13 open (10 overdue). The dashboard's 128/146 = 88%. Aimee's `commitment_history` uses (on time + late) / closed = 100% and never sees open items. The Commitments page header shows a **third** number: 128/136 = 94%. | C1, C5 |
| P0-2 | She can't list commitments, and contradicts herself | **Real.** No tool returns team-wide or per-priority commitments. She can list them only for a named person (`person_record`), under an issue (`open_issues`), or from a meeting's extraction. Her "I can't see them" was true; her earlier list came from one of those routes. | C2 |
| P0-3 | TRIR and AR days show "off" while beating target | **Real, and an app bug.** The target history has "higher is better" from May and "lower is better" only from Dec 4, when the Meridian seed corrected it. Every week is judged by the direction in force that week, so every logged week is a miss everywhere in the app. The scoring logic is correct; the data model treats fixing a setup mistake as a change of policy. | C4 |
| P0-4 | "100% progress" on the $9M goal | **Real.** A goal's percent is the average of its priorities' commitment follow-through, **across every quarter**, and is forced to 100 when the goal is marked complete. It does not measure dollars or the goal itself. The tool sends a bare `progress_pct` with no definition, and the UI labels it "done". | C1, C3 |
| P1-5 | Gave West Ada's 72% for Field Labor | **Real.** `current_plan` returns one deeply nested line of JSON. Tool results are dropped from history, so the next turn works from her own earlier prose. | C3 |
| P1-6 | West Ada "in 3, then 4 meetings"; it is in all 6 | **Real.** `recent_meetings` returns 3 by default and the first 1,500 characters of each summary (a summary is about 20,000). It never says how many meetings exist. There is no search across meetings, and reading 6 in full takes more passes than a turn allows. | C2 |
| P1-7 | "Hank's TRIR" invented? | **Not invented.** Hank leads Safety & Quality, the function that holds TRIR. The tool calls him `function_lead`; measures have no owner of their own. Wording only. | C3 |
| P1-8 | "logged good... wait, no" in the answer | **Real.** Text streams as it is written. No rule covers self-correction, and no check catches it. | C5 |
| P2-9 | 15–28s first replies; 25–30s after a quick reply | **Real.** Explained in C6. | C6 |
| P2-10 | Disputed the user's number; stock phrases | **Real.** Her instructions make a tool figure authoritative and never say that definitions differ. "Good catch" is detected but only counted. "That was my mistake" is not checked at all. | C5 |

## 2. Causes

### C1. No single definition of the company's facts
- **Five follow-through formulas are in use:**
  - the canonical rule, `commitments/follow-through.ts`: on time ÷ (on time + late + missed + open overdue);
  - the legacy rule, `utils.ts`, which leaves overdue out;
  - Aimee's `commitment_history`, which counts late as kept;
  - the execution scorer;
  - Coach HQ.
- **They also count different things:** with or without recurring occurrences, with or without deleted and parked rows, priority-linked only or all commitments.
- **The legacy rule is still used** by the Commitments page, the person scorecard, the people roster, the quick view, and Aimee's own person context.
- **"Progress"** is a fourth kind of number with no stated meaning anywhere.
- **The facts layer is unfinished.** Pages and Aimee's plan and measures tools share loaders (`getCascade`, `loadMeasuresSpine`). Commitments have no shared layer, and every reader writes its own query.

### C2. Aimee's view of the company has gaps
- Her live tools answer "what's the plan" and "what are the numbers". Nothing answers "whose commitments are late" or "what's under this priority".
- The meetings tools give a short excerpt of the newest few meetings, with no total and no search.
- **The general and panel conversations get no company state up front** (only purpose, values and focus area names). Every factual question costs at least one lookup round.

### C3. Tool output is unlabelled and forgotten
- Figures arrive bare (`progress_pct`, `follow_through_pct`, `function_lead`), with no definition and no window, as one compact line of nested JSON.
- After the reply, only her prose is saved. The next turn either repeats every lookup (slow) or trusts her own earlier sentence (how a wrong figure travels).

### C4. Target direction is versioned as if it were policy
- `success_measure_targets` stores `target_direction` with each week's target, on purpose, so that lowering a target in September can't rewrite August.
- That reasoning holds for the target number. It doesn't hold for direction: nobody decides mid-year that safety incidents are now bad. A change of direction is nearly always a correction, and every week judged under the wrong direction is wrong.

### C5. Instructions and checks
- **She sides with the tool against the person.** `leadership-coach.md` says "never guess at a number a tool can fetch" and "any claim … comes from a tool result", and tells her to report a tool's limits. With C1 in place, that tells her to contradict a person reading a correct number off the dashboard.
- **Stale promises:** the prompt still promises "carried commitment counts" (gone since 0011; the field is always 0).
- **Wrong scope:** `commitment_history`'s description says closed quarters, but it includes the open one.
- **Voice slips are counted, not stopped.** The voice checks only rewrite a few turn types, and none of them catches a self-correction.

### C6. The way a turn runs makes it slow
In order of impact:
1. **Her first reply in a conversation is held back.** Plain Aimee's first reply is generated in full, checked, and sometimes regenerated (non-streamed, with thinking) before anything shows. That is most of the 15–28s.
2. **Every pass thinks at full effort.** No effort setting is passed; the code's own measurement is 2.4s to first token with thinking against 0.6s without.
3. **Lookups are spread over several passes.** Each pass is a full model call.
4. **Lookups are repeated every turn** because results are dropped (C3). A quick-reply chip is a follow-up question, so it pays the full price again: hence 25–30s.
5. **The cache is cold** for the first pass of a conversation, because one system block mixes the shared base with per-person parts. Turn 2 also misses on history.

The timing log can't confirm this split yet:
- `first_text_ms` measures when text was generated, not when it was shown;
- it has no per-pass or per-tool timing;
- nothing is logged when a turn fails or the person gives up.

## 3. Architecture changes

### A1. A company facts layer (`src/lib/facts/`)
One module that every reader uses: pages, the dashboard, briefs, MCP, Aimee's context and tools.
- **Commitments:**
  - one population (company, person, priority or issue; a window; occurrences merged; deleted and parked left out);
  - one summary returning every count (on time, late, missed, open overdue, open not yet due) plus the rate;
  - item listings with filters (open, overdue, owner, priority, issue).
- **Plan:** progress with a stated definition and scope. Fix the quarter mismatch: a goal's percent covers all quarters while only this quarter's priorities are shown.
- **Measures:** value, target, direction and status per week.
- **Each figure carries its definition** (a short name and one line saying what it counts), so a page tooltip and Aimee's explanation come from the same text.
- **Rule:** a page or tool that computes one of these itself fails a test, the way `rls:hazards` guards policies.

This is the change that stops the next disagreement. It also moves numbers people already see (the Commitments page goes from 94% to 88% for Meridian), so it ships with the docs and help changes.

### A2. Aimee's tools rebuilt on the facts layer
- **`commitments`:** listings and counts with filters, so she can answer "what's overdue, whose, under which priority". This replaces the gap behind P0-2, the most common failure (4 of 8 conversations).
- **`current_plan`:** each figure as a labelled, flat line tied to its entity's name ("Field Labor Productivity — commitments kept 91% (on time ÷ due this quarter)"), and a way to list a priority's commitments.
- **Meetings:**
  - a window and a total ("6 of 6 meetings since Oct 26");
  - a **search across meeting summaries** for a topic ("which meetings discussed West Ada");
  - so "has this kept coming up" is one call, not six.
- **`measures_now`:** say the person is the function's lead, not the measure's owner.
- **Every payload states its coverage** (what was included, what was left out), so she can say what she looked at.

### A3. Turn memory: carry what she looked up
Save a compact digest of each turn's tool results with her reply, and send it back in history, where it is cached. Follow-ups and chips then answer from the same figures without another lookup. This fixes the wrong-entity carry-over and most of the 20–30s follow-ups together.

### A4. A "state of play" for general and panel conversations
A short block computed by the facts layer and sent with the person's message (never in the system prompt, per rule 5):
- quarter follow-through;
- open overdue count;
- priorities at risk;
- off-target measures;
- the latest meeting's date.

"How's our quarter going?" can then be answered without a lookup, with the dashboard's own numbers. The cost is roughly 1–2k uncached tokens a turn. I'd send it only to general and panel conversations, not to the guided agents.

### A5. Direction belongs to the measure
- Stop versioning `target_direction`: judge every week by the measure's current direction. Keep versioning the target number.
- A migration fixes existing history rows. Meridian's TRIR and AR days then read correctly everywhere.

### A6. The turn pipeline
- **The held-back first reply:** stream it, and check rule breaks after, counting them (or rewrite only the severe ones). Or keep the check but make the retry a streamed, low-effort call. Either way, measure with `eval:aimee` before and after.
- **Effort:** set a low thinking effort for passes that only pick lookups, and keep full thinking for the answer. Tell her to request every lookup she needs in one pass; they already run in parallel.
- **Cache:** split the system prompt into a shared base and a per-person tail, each with its own mark, using the fourth mark the API allows.
- **Setup:** fold the memory read and the feature check into the first parallel batch (2–3 fewer round trips).
- **Logging:** add to `coach.turn_shape`:
  - when text was first **shown**;
  - per-pass time to first token, duration and cache reads;
  - per-tool time;
  - check and retry time;
  - turn number and origin;
  - a line on error or abort.

### A7. An accuracy evaluation
`eval:aimee` measures voice, not truth. Add a scripted fact check:
- a fixed set of Meridian questions (Grokbot's section A, B and C prompts);
- Aimee's answers compared with the facts layer's figures;
- scored on wrong numbers, wrong entities, invented owners and claims of "I can't see".

Run it before and after each phase, beside the voice eval. Grokbot stays the end-to-end check; this one runs on every change.

### Instructions (last, once the tools tell the truth)
- **When a person quotes a number from the app** that differs from a tool, explain the difference in definitions; never tell them they're wrong.
- **Name the entity beside every figure.**
- **Work out a figure before stating it.** Add "wait, no" and "actually, it's" style self-corrections to the voice check.
- **Move "good catch / good question" to the sent-back list,** and add "that was my mistake".
- **Remove the stale "carried" promises,** and fix `commitment_history`'s description.

## 4. Decisions for you

1. **One follow-through definition.** I recommend the dashboard's: on time ÷ (on time + late + missed + open overdue). Late counts as not on time, and overdue counts against you. The Commitments page, scorecards and Aimee would all move to it, and Meridian's Commitments page would go from 94% to 88%.
2. **What a goal's progress means.** Today it is commitment follow-through on its priorities, every quarter, labelled "done". Options:
   - (a) rename it to say what it is ("commitments kept");
   - (b) make it the share of the goal's priorities complete;
   - (c) let a goal carry its own measure (for $9M: dollars booked).

   I'd do (a) now and consider (c) later.
3. **Correcting a measure's direction re-judges its history.** I recommend yes (A5).
4. **The held-back first reply.** Streaming it saves most of the first-turn wait. The check exists because first replies were sent back for voice 33–52% of the time. I'd stream it and measure.
5. **The "state of play" block.** It costs roughly 1–2k tokens on general and panel turns. I recommend yes.

## 5. Sequence

Each phase is its own PR, with migrations, docs and the Aimee real-model tests as the conventions require.

| Phase | What | Why this order |
|---|---|---|
| 0 | Turn-shape logging (A6 logging) and the accuracy eval (A7). Baseline both on Meridian. | Every later phase is measured against this. |
| 1 | Measure direction (A5): migration plus the history lookup. | Smallest, fixes a wrong number people see today, independent. |
| 2 | Facts layer (A1). Move the dashboard, Commitments page, scorecards, briefs, MCP and Aimee's person context to it. Docs and help for changed numbers. | Everything after depends on it. |
| 3 | Aimee's tools on the facts layer (A2), including commitment listings and meeting search. | Fixes P0-1, P0-2, P0-4, P1-6 at the root. |
| 4 | Turn memory (A3) and state of play (A4). | Accuracy across turns, and fewer lookups. |
| 5 | Turn pipeline (A6) and the instruction changes. | Speed. Measured with both evals and the turn log. |
| 6 | Grokbot round 2 on the same scenarios. | The end-to-end check. |

## 6. Other things found on the way

- **Dashboard progress tooltip:** says "average progress across your Focus Areas this quarter", but that figure isn't quarter-scoped.
- **Dashboard trend query:** doesn't leave out deleted or parked commitments.
- **People roster:** counts priority-linked commitments only.
- **Text across tool passes:** joined with no separator, so prose written before and after a lookup runs together.
- **`priority_progress.carried_count`:** always 0, but still sent to Aimee.
