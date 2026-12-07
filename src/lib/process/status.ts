// WHERE A COMPANY IS IN THE AiMS PROCESS (2026-11-29). Pure: the facts
// come from load.ts, the rule is here so it can be tested.
//
// Four steps: build a team, build the team's planning and execution muscle, the
// strategic plan, the rhythms. A company may start anywhere (Jeff,
// 2026-11-26: "if you want to start with your strategic plan, that's
// fine"), so each step is judged on its own facts. The step it is ON is
// the first one not done; that one shows "You are here". A later step
// with some progress shows Underway, and one with none shows Next.

export type StepState = "done" | "underway" | "now" | "next";
export type StepStatus = { state: StepState; detail: string };
export type ProcessStatus = {
  current: 1 | 2 | 3 | 4;
  team: StepStatus;
  muscle: StepStatus;
  plan: StepStatus;
  rhythms: StepStatus;
};

export type ProcessFacts = {
  people: number; // active people at the company
  functions: number; // functions on the functional chart
  meetingsLast8Weeks: number; // team meetings analysed in the last 8 weeks
  keptPct: number | null; // commitments kept, as the scorecard counts them
  focusAreas: number; // active focus areas
  goals: number; // active annual goals
  quartersClosed: number;
};

type Raw = { done: boolean; started: boolean; detail: string };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const TEAM_DONE = { people: 3, functions: 1 };
export const MUSCLE_DONE = { meetings: 6, keptPct: 70 };

function team(f: ProcessFacts): Raw {
  const done = f.people >= TEAM_DONE.people && f.functions >= TEAM_DONE.functions;
  const detail =
    f.functions > 0
      ? `${plural(f.people, "person", "people")} in. Functional chart set.`
      : `${plural(f.people, "person", "people")} in. No functional chart yet.`;
  return { done, started: f.people > 1 || f.functions > 0, detail };
}

function muscle(f: ProcessFacts): Raw {
  const done = f.meetingsLast8Weeks >= MUSCLE_DONE.meetings && (f.keptPct ?? 0) >= MUSCLE_DONE.keptPct;
  const parts: string[] = [];
  parts.push(
    f.meetingsLast8Weeks > 0
      ? `${plural(f.meetingsLast8Weeks, "weekly meeting", "weekly meetings")} in the last 8 weeks.`
      : "No weekly meetings summarized in the last 8 weeks."
  );
  if (f.keptPct !== null) parts.push(`${Math.round(f.keptPct)}% of commitments kept, on time or late.`);
  return { done, started: f.meetingsLast8Weeks > 0 || f.keptPct !== null, detail: parts.join(" ") };
}

function plan(f: ProcessFacts): Raw {
  const done = f.focusAreas > 0 && f.goals > 0;
  const detail =
    f.focusAreas > 0
      ? `${plural(f.focusAreas, "focus area", "focus areas")} and ${plural(f.goals, "goal", "goals")} on the plan.`
      : "No strategic plan in the app yet.";
  return { done, started: f.focusAreas > 0 || f.goals > 0, detail };
}

function rhythms(f: ProcessFacts): Raw {
  // Never done: the rhythms are what the company keeps doing.
  const detail =
    f.quartersClosed > 0
      ? `${plural(f.quartersClosed, "quarter", "quarters")} planned and closed.`
      : "Your quarterly sessions and the annual plan, once the strategic plan is set.";
  return { done: false, started: f.quartersClosed > 0, detail };
}

export function processStatus(f: ProcessFacts): ProcessStatus {
  const raw = [team(f), muscle(f), plan(f), rhythms(f)];
  const firstOpen = raw.findIndex((r) => !r.done);
  const current = ((firstOpen === -1 ? 3 : firstOpen) + 1) as 1 | 2 | 3 | 4;
  const view = (r: Raw, step: number): StepStatus => ({
    state: step === current ? "now" : r.done ? "done" : r.started ? "underway" : "next",
    detail: r.detail,
  });
  return {
    current,
    team: view(raw[0], 1),
    muscle: view(raw[1], 2),
    plan: view(raw[2], 3),
    rhythms: view(raw[3], 4),
  };
}
