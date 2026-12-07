// WHAT THE PERSON READS WHEN A TURN FAILS (2026-12-07, Grokbot round 4).
// The route used to send the raw error, so people read things like
// "Claude API error (400): messages: final assistant content cannot end
// with trailing whitespace". The raw text still goes to the log and to
// error reporting; the person gets a sentence they can act on.
export function friendlyTurnError(error: unknown): string {
  const status =
    error && typeof error === "object" && "status" in error && typeof (error as { status: unknown }).status === "number"
      ? (error as { status: number }).status
      : null;
  const name = error instanceof Error ? error.name : "";
  if (status === 429 || status === 529) {
    return "Aimee is very busy right now. Give it a minute, then try again.";
  }
  if (status !== null && status >= 500) {
    return "Aimee couldn't be reached just now. Try again in a moment.";
  }
  if (status === 400 || status === 413) {
    return "Aimee couldn't answer that turn. Try again, and if it keeps happening, start a new conversation.";
  }
  if (/Timeout|Connection/.test(name) || (status === null && error instanceof Error && /timed? ?out|ECONNRESET|socket|network/i.test(error.message))) {
    return "The connection dropped before Aimee finished. Try again.";
  }
  return "Something went wrong on our side. Try again.";
}

// The raw text, for the log line and error reporting only.
export function rawTurnError(error: unknown): string {
  if (error && typeof error === "object" && "status" in error && error instanceof Error) {
    return `Claude API error (${(error as { status: unknown }).status}): ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error ?? "unknown");
}
