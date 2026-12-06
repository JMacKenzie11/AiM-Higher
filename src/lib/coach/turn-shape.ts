// The shape of one Aimee turn, written as a single line to the server
// log (Vercel's logs, searchable for "coach.turn_shape").
//
// It was a PostHog event until PostHog came out (Jason, 2026-12-06:
// "we never use it"). The timing it carries is what docs/aimee-rules.md
// rule 11 asks to be quoted before and after a speed change, so it
// stays, written where it costs nothing and needs no outside service.
// One synchronous line after the reply: never on the person's wait.

export type TurnShape = Record<string, unknown> & {
  pre_stream_ms: number;
  first_text_ms: number | null;
  total_ms: number;
  retried: boolean;
};

export function logTurnShape(shape: TurnShape): void {
  try {
    console.info(JSON.stringify({ event: "coach.turn_shape", ...shape }));
  } catch {
    // A log line never fails a turn.
  }
}
