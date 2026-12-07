// WHICH CONVERSATION AIMEE'S PANEL OPENS (Jason, 2026-12-07).
//
// It used to reopen the person's last panel conversation, however long
// ago: someone coming back the next day found yesterday's thread
// waiting, and their new question went into the middle of it. Now:
//
//   - the conversation this browser tab was already in (a reload, or a
//     panel closed and opened again on this visit) carries on;
//   - otherwise a new one, so a new visit starts fresh;
//   - except that a panel conversation nobody has said anything in yet
//     is already new, and is reused rather than adding another empty
//     one to the list every visit.
//
// Earlier conversations are not lost: the panel links to the Aimee
// page, where they are listed and can be reopened and continued.

export type PanelCandidate = {
  id: string;
  createdBy: string;
  companyId: string | null;
  origin: string | null;
  mode: string;
  archived: boolean;
  practiceId: string | null;
};

// A conversation the panel may carry on with: the person's own, plain
// (no agent), started in the panel, in the company they are looking at.
export function isOwnPanelConversation(
  c: PanelCandidate,
  profileId: string,
  companyId: string
): boolean {
  return (
    c.createdBy === profileId &&
    c.companyId === companyId &&
    c.origin === "panel" &&
    c.mode === "general" &&
    !c.archived &&
    c.practiceId === null
  );
}

export function choosePanelConversation(args: {
  // The conversation this tab last showed in the panel, if it is still
  // one the panel may carry on with (checked by the caller).
  continued: { id: string } | null;
  // The person's most recent panel conversation in this company.
  latest: { id: string } | null;
  // Whether the person has said anything in `latest`.
  latestHasTurns: boolean;
}): { kind: "continue"; id: string } | { kind: "reuse-empty"; id: string } | { kind: "new" } {
  if (args.continued) return { kind: "continue", id: args.continued.id };
  if (args.latest && !args.latestHasTurns) return { kind: "reuse-empty", id: args.latest.id };
  return { kind: "new" };
}
