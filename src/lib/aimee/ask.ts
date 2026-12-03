// ASK AIMEE FROM A PAGE (Jason, 2026-12-03, the meeting page's "Ask
// Aimee about this meeting").
//
// A page puts a question to Aimee by opening her panel with it: the
// launcher (AimeeLauncher) listens for this event, opens the panel and
// hands the question to the conversation. `send: true` sends it as the
// person's message; `send: false` puts it in the message box for them
// to finish and send. Either way it is the person's own turn, in a
// panel conversation, so Aimee reads the page they are on as she does
// for anything typed there.

export const AIMEE_ASK_EVENT = "aimee:ask";

export type AimeeAsk = { text: string; send: boolean };

export function askAimee(ask: AimeeAsk): void {
  window.dispatchEvent(new CustomEvent<AimeeAsk>(AIMEE_ASK_EVENT, { detail: ask }));
}

export function readAimeeAsk(e: Event): AimeeAsk | null {
  const d = (e as CustomEvent<unknown>).detail as Partial<AimeeAsk> | null;
  if (!d || typeof d.text !== "string" || !d.text.trim()) return null;
  return { text: d.text.slice(0, 2000), send: d.send === true };
}
