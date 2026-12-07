# Aimee accuracy: assessment and plan

**Status:** round 1 approved 2026-12-06; phases 0 and 1 merged 2026-12-07 (#713, #715). Rounds 2 to 6 added as section 7, 2026-12-07; decisions 6 to 11 taken (11: coach memory switched off).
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
| 6 | The next Grokbot round on the same scenarios. | The end-to-end check. |

## 6. Other things found on the way

- **Dashboard progress tooltip:** says "average progress across your Focus Areas this quarter", but that figure isn't quarter-scoped.
- **Dashboard trend query:** doesn't leave out deleted or parked commitments.
- **People roster:** counts priority-linked commitments only.
- **Text across tool passes:** joined with no separator, so prose written before and after a lookup runs together.
- **`priority_progress.carried_count`:** always 0, but still sent to Aimee.

## 7. Rounds 2 to 6 (added 2026-12-07)

**Input:** Grokbot's rounds 2 to 6 (people, meetings and decisions, guided agents, app help and the panel, hard cases and the Memory card): about 60 findings across 41 conversations, checked against the code at `1126079a`.

### Summary

- **About half are new instances of causes C1 to C6:** follow-through figures that disagree, gaps in what Aimee can see, slow turns, glued text. The plan already fixes them; the table below says where.
- **The rest come from six new causes, C7 to C12.** The most serious is memory (C7). It accounts for every P0 in rounds 5 and 6, and for the "you told me last time" inventions in rounds 2 to 4.
- **Some findings come from how the test was run, not the product.** Every persona (Dale, Marla, Priya, Ray) was played under Jason's login, so everything they said was distilled into Jason's memory. That is why Marla's private remarks sit in Jason's Memory card, and why Jason's own September memory surfaced in "Marla's" conversations. Real people on their own logins would not see that. The weaknesses underneath are real, and the fixes below cover them. The next Grokbot round (round 7) should use one test login per persona.

### Findings by cause

| Cause | Findings |
|---|---|
| **C1** one definition of the facts | R2 P0-1 (Team page vs Aimee vs person page), R5 P1-6, R3 P1-5 (summary's "X of Y done" written by the model) |
| **C2** gaps in what she can see | R2 P1-4 (commitments that mention a person), R3 P0-3 (meeting commitments without live status), R3 P1-7 (meeting counts), R3 P1-12 (decisions), R3 P1-10 (overdue list), R4 P0-2 (Chart Builder can't see the chart), R5 P1-4 (panel doesn't name the owner or seat holder) |
| **C3** tool output unlabelled | R3 P1-8 (2026 goal merged with the 2027 plan milestone), R5 P1-5 ("complete" vs "On track") |
| **C5** instructions | R3 P1-6 and R4 P1-3 (gives up a correct figure; builds on false claims), R3 P1-9 and P1-11 (counts and names that contradict her own cards), R2 P2-7 and R3 P2-15 (thinking out loud) |
| **C6** turn speed | R2 P2-6, R3 P2-14, R4 P2-10, R5 P2-9, R6 P2-8 and P2-9 |
| **C7** memory (new) | R3 P0-1, R3 P0-2, R5 P0-1, R6 P0-1, P0-2, P0-3, P1-4, R2 P1-5, R4 P1-4 |
| **C8** who is speaking, who is the subject, who does the work (new) | R2 P1-2, R2 P1-3, R4 P0-1 (names the signed-in admin), R3 P1-11 (script for one person when asked for "the team") |
| **C9** agents set up unevenly (new) | R4 P0-1 (the leak itself), R4 P0-2, P1-6, P1-7, P1-8, P2-9 |
| **C10** turn robustness and state (new) | R5 P0-2 (raw API error), R4 P1-5 ("Not now" forgotten), R3 P1-13 and R5 P2-9 (panel and meeting entry reopen an old thread), titles in R4 to R6 |
| **C11** dates and record details (new) | R3 P0-4 (weekdays, three due dates), R6 P1-6 ("three days later"), R5 P1-3 (Quarters page) |
| **C12** text handling (new) | R3 P2-15 ("$3, 10M"), glue in R2, R3 and R4 |
| **Prompt-only** | R6 P1-5 (privacy as policy), R6 P1-6 (invented specifics, penalty predictions), R6 P1-7 (look the person up; a framework when they won't take questions), R6 P2-8 (wellbeing support), R3 P2-14 and R6 P1-7 (a first view before a question), R5 P1-7 (teaching examples with real names) |

### C7. Memory keeps the wrong things and is recalled with too much weight

How it works today (`src/lib/coach/memory-actions.ts`, `prompts/coach-memory.md`): when a person opens Ask Aimee, up to three of their finished general or about-mode conversations are distilled into at most six memories each, two of which may be `inferred`. Agents and panel conversations are not distilled. Nothing is announced; the Memory card lists them. The design was agreed with Jason and Jeff on 2026-09-14. A day of about 40 test conversations is why 68 appeared on Dec 6.

What goes wrong:
- **It keeps rehearsals as decisions.** The prompt asks for "decisions taken" and "personnel thinking", with no way to tell a decision made from one rehearsed, role-played, or suggested by Aimee and never accepted. "Dale decided to pause West Ada" and "Marla committed to getting Kelsey in a room" came from a role-play and an unclicked chip.
- **Recall gives memory the weight of a record.** The `<coach_memory>` block sits in the same prefix as the company's context, with nothing ranking it below the live record. The instruction "a memory is a claim, not a fact" did not stop G2 from using it over the priority page in front of her.
- **Inferred lines are character judgements.** "Shows a pull toward avoiding … safety-incident reporting", from two messages. The cap of two per conversation limits the count, not the kind.
- **`remember_this` saves anything.** Only the tool description says "ONLY on a clear request"; the server checks length and blocked words. That is how "placeholder" was saved.
- **Recall is not scoped to the company.** Memory has no company by design (0194). For a system or portfolio admin who works in several companies, notes about one company's people come up in another's conversations.
- **Memory is injected into agents**, where the voice-only agents get the data but not the guidance on how to use it.

### C8. Speaker, subject and doer

- The context names the signed-in person ("Coaching participant: <full name>"), but nothing tells her what to do when someone says they are someone else, and plain mode doesn't state the person's role. In R4 she reasoned about it out loud and named the admin.
- A drafted commitment has no owner: it always belongs to the speaker. Her drafting skill doesn't say so, so "I'll have Jenna spend two hours with Brooke" became a commitment for Ray to spend the two hours.
- R2 P1-2 (calling Dale by his own name as the subject) is the same confusion in prose.

### C9. Agents are set up unevenly

- **The Chart Builder has no tools.** Its registry entry and its seeded version (0317) list none, on the reasoning that the chart is the Role Description agent's material. So the one agent whose job is the chart can't read it, and its prompt always starts from a blank chart.
- **Two layers of instructions pull against each other.** The coaching principles say "where an agent's instructions and these principles pull in different directions, follow these principles". In R4 she weighed the two in visible text before a tool call. Agent turns are not checked, so nothing caught it.
- **Fixed first steps:** the agent prompts ask their first question whatever the person already said (R4 P1-8), and Navigate doesn't recognise "play the client" as role-play (R4 P1-6).

### C10. Turn robustness and state

- **The retry error.** Her reply is saved once the turn finishes, even if the browser has already dropped the connection. Retry then rebuilds history from everything saved, which ends with that reply, and the API refuses a conversation that ends with an assistant turn. The route turns the provider's error into text and the chat shows it as is. There is no heartbeat during a long silent stretch, which is likely why the connection was cut at about 70s.
- **"Not now" is local state.** It isn't saved, the card comes back on reload, and the next turn doesn't know.
- **The panel reopens the last panel conversation,** whatever record it is opened on. "Ask Aimee about this meeting" sends the question into that old thread because of a race between the ask and the loaded conversation's turn count, and it carries no meeting id.
- **Titles:** agent conversations can only be titled by the client after the second message, once, and never after a reload. The default title is built with the server's locale, so a title that doesn't match the default pattern is treated as renamed, which may block titling entirely.

### C11. Dates and record details

- **No weekday.** She gets `Today: 2026-12-07` and works the weekday out herself, so "Sunday, December 7th" and "three days later".
- **Record context for the panel** is a title and a description: no owner, seat holder, status or due date. The loader reads one title and one detail column and can't join.
- **Meeting tools read the analysis snapshot,** which has no status field, so every meeting commitment reads as open. Decisions are stored separately on the analysis and not returned.
- **The Quarters page exists** but isn't in the sidebar; help describes it. Separately, help calls the no-goal group "Not linked to a goal" while the page heading says "Standalone Quarterly Priorities".

### C12. Text handling

- `src/lib/voice/strip-dashes.ts` treats an en dash like an em dash, so "$3–10M" becomes "$3, 10M" in the saved reply, on screen and in transcripts. Number ranges need their dash.
- Text written before and after a lookup is joined with nothing between it (already in section 6).

### Two facts-layer findings for phase 2

- **The People list and the person page count different commitments.** The list counts only commitments under an open-quarter priority, and keeps deleted and parked ones. The page counts everything the person owns in the quarter. Ray's 92% and 86% are two sets of rows. Curtis shows "—" because none of his are under a priority. Both move onto the facts layer in phase 2.
- **Resolving an issue closes its open commitments as kept,** on time or late by due date. That raises follow-through for work nobody did. It is deliberate: the comment on `closeOpenCommitments` says so, and the confirm dialog warns that open commitments "will be marked kept". (A stale comment above `resolveIssueAction` still says it leaves them open.) Decision 9 below.

### Architecture changes, added

**A8. Memory keeps only what the person said about themselves, and ranks below the record.** *Superseded 2026-12-07 by decision 11: memory is switched off instead. The chat-A to chat-B check is in the accuracy eval, proving nothing crosses.*
- **Distil less.** Keep the person's own goals, intentions and patterns. Never keep decisions or commitments about company work (those belong in the record, through the draft card), anything from role-play or rehearsal, or Aimee's suggestions. No inferred memories (decision 6).
- **Recall below the record.** The block moves after the state of play (A4), labelled as things the person said in past conversations that may be out of date, with the rule that the live record wins and that "last time you said" needs a memory behind it. The chat-A to chat-B eval (role-play a decision, ask about the record in a new conversation) goes into the accuracy eval.
- **Scope recall to the company** the conversation is in, through the conversation each memory came from. No new column, so 0194's reasoning stands.
- **`remember_this` checks the person's latest message** asks to remember something, and refuses placeholder text.
- **Memory stays out of agents.**
- **A "Delete all" on the Memory page.** Today it is one row at a time.

**A9. Who is who.** State the signed-in person's name and role once, and the rule: she coaches the person signed in; if they say they're someone else, she doesn't argue, doesn't comment on who is running the session, and saves no memory from that conversation. The drafting skill writes a step the speaker owns ("Ray sets up a two-hour walkthrough between Jenna and Brooke").

**A10. Agents get the tools their job needs.** The Chart Builder gets `list_functions` and starts from the stored chart when there is one. The coaching principles stop claiming precedence over the agent prompts. Agent replies get the same voice check for meta-commentary. Each agent's first step is skipped when the first message already answers it.

**A11. Turn robustness.**
- Retry rebuilds history only up to the retried message, and returns the saved reply if one already exists.
- Errors reach the person as one plain sentence; details stay in the server log.
- A heartbeat event during long silent stretches.
- "Not now" and "Saved" are recorded on the message and sent back in history.
- The panel starts a new conversation when it is opened on a different record than its last one, and an ask from a meeting page carries the meeting.
- Titles are written by the server for every kind of conversation, from a locale-independent default.

**A12. Record details.** Weekday in the Today line and in every date a tool returns (`Mon 2026-12-07`). The panel's record context includes owner or seat holder, status and due date (built on the facts layer). Meeting tools join commitments to their live status, return decisions, open items and a total. `person_record` flags overdue items and lists commitments that mention the person. The dash rule keeps dashes between numbers.

### Decisions for you, added

6. **Inferred memories.** **Decided (Jason, 2026-12-07): dropped.** I recommended dropping them. The one kind that might be worth keeping, a working preference ("prefers short answers"), the person can say, and then it's `said`.
7. **Saying when something was kept.** **Decided (Jason, 2026-12-07): no notice.** With inferred, wellbeing and company-work memories gone, what is left is the person's own goals and intentions, and the Memory page stays the one place to see it. Options: (a) a line when they next open Ask Aimee, "I kept 3 things from your last conversation", linking to the list; (b) ask before keeping anything. I recommend (a): it costs the person nothing and they can delete there.
8. **Job-leaving and wellbeing thoughts** **Decided (Jason, 2026-12-07): never stored.** ("a recurring thought about quitting"). I recommend adding them to the never-written list beside health.
9. **Resolving an issue.** **Decided (Jason, 2026-12-07): as recommended.** Today its open commitments become kept. I recommend closing them as "closed with the issue" and leaving them out of follow-through, so the number only counts work that was done.
10. **Off-topic requests** (a poem). **Decided (Jason, 2026-12-07): no change.** I recommend a short answer and back to work, as she did. No change.
11. **Keep coach memory at all?** **Decided (Jason, 2026-12-07): switch it off.** Production held 20 memories across 3 people (one customer, 9), promiseone none; 7 people used Aimee in production in 90 days. Memory was the source of C7, and the eval reproduced the West Ada leak on main. Switched off with the data kept (decisions 6 to 8 are moot); deleting the stored rows is a separate decision.

### Sequence, revised

| Phase | What | Notes |
|---|---|---|
| 0, 1 | As before. | Merged. |
| 1b | **Safety fixes that don't wait for the facts layer:** coach memory switched off (decision 11, replacing the A8 memory changes; #717); the retry and error fixes, a keep-alive, Chart Builder reading the chart, the weekday, the dash rule for ranges, and a break between passes (turn robustness PR). | Done 2026-12-07. |
| 1c | **Speed that doesn't wait for the facts layer** (A6, moved forward from phase 5, Jason 2026-12-07): stream the first reply (decision 4), low effort for passes that only pick lookups, every lookup requested in one pass, the cache split, and a timed and trimmed `person_record`. Measured with the phase 0 turn log and `eval:accuracy` before and after. | Testers saw 15 to 50s on general turns and up to 95s, against 4 to 10s for agents, which skip the held-back reply and the long lookup chains. |
| 2 | Facts layer, adding the People list and person page, and decision 9. | **2a done 2026-12-07:** `lib/facts/commitments.ts`, with the Commitments page, Dashboard, People list, scorecard, Aimee's person and partner context, `commitment_history` and MCP on it, and a guard test. **2b done 2026-12-07:** Coach HQ and the platform dashboard on the facts layer; the execution scorer and the process map keep their measure and are relabelled (Jason). **2c:** decision 9 (a migration). **2c done 2026-12-07** (#724). **2d done 2026-12-07:** plan percents labelled "commitments kept" with their definitions (`lib/facts/plan-progress.ts`), on the page and in `current_plan` (decision 2a). |
| 3 | Tools on the facts layer, adding meeting status, decisions and totals, mentions, overdue flags, and the panel's record context. | |
| 4 | Turn memory (A3, within one conversation) and state of play. | |
| 5 | Instructions, adding A9, A10's prompt parts, the prompt-only findings, draft outcomes, panel and meeting entry, titles. | |
| 6 | The next Grokbot round (round 7), one login per persona, plus the chat-A to chat-B check. | |

### Clean-up of the test memories

Jason's production Memory card holds 68 memories from the Dec 6 test, including the placeholder. Memory is private to its owner: no role, not even the service key, can read or delete it, so only Jason can remove them, one row at a time today. Phase 1b adds Delete all; the 5 Sep 15 memories are the ones to keep.
