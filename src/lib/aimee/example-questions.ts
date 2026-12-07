// The example above Aimee's pill (AimeeLauncher; Jason, 2026-12-07:
// "encourage people to ask Aimee anything"). Deliberately wide: the
// plan, people, the person's own week, meetings and how to lead, so the
// range of "anything" shows without a long label. Each is something she
// answers from what she can read or from coaching; none needs a page.
export const EXAMPLE_QUESTIONS: readonly string[] = [
  "How do I talk to someone who keeps missing deadlines?",
  "What should I focus on this week?",
  "How are we tracking on our goals?",
  "Help me prepare for a tough conversation",
  "What came out of our last leadership meeting?",
  "How do I run a better weekly meeting?",
  "What's overdue across the team?",
];

export function exampleQuestion(n: number): string {
  const i = ((Math.trunc(n) % EXAMPLE_QUESTIONS.length) + EXAMPLE_QUESTIONS.length) % EXAMPLE_QUESTIONS.length;
  return EXAMPLE_QUESTIONS[i];
}
