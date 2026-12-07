// Single source of truth for the AiMS platform's user-facing
// vocabulary. Every label a client would read — the "Follow-Through
// Rate" number on the dashboard, the "Kept" chip on a resolved
// commitment, the "Success Measure" section title — is defined here
// so drift between screens stops happening.
//
// The `label` is what renders; the `definition` powers the
// TermTooltip glossary on first-encounter hover.
//
// Design note: labels are Title Case (proper nouns for AiMS
// concepts). Definitions are one plain-language sentence — no
// jargon, no acronyms, no AiMS-internal shorthand. Rewrite in the
// positive when possible ("Kept commitments" not "not-missed
// commitments").

export type TermKey =
  | "kept"
  | "missed"
  | "inProgress"
  | "followThroughRate"
  | "priority"
  | "strategicFocusArea"
  | "clarity"
  | "outcome"
  | "needsRewording";

export type Term = {
  label: string;
  definition: string;
};

export const TERMS: Record<TermKey, Term> = {
  kept: {
    label: "Kept",
    definition:
      "A commitment resolved on or before its due date. Kept commitments count toward the Follow-Through Rate.",
  },
  missed: {
    label: "Missed",
    definition:
      "A commitment that closed without being delivered on time. Missing a commitment is expected sometimes — the reflection captured on close is where the learning lives.",
  },
  inProgress: {
    label: "In progress",
    definition:
      "A commitment that's actively being worked on but isn't done yet. Excluded from the Follow-Through Rate the same way Open commitments are — the rate only counts commitments that have actually closed.",
  },
  followThroughRate: {
    label: "Follow-Through Rate",
    definition:
      "Of a person's or team's commitments this quarter that are kept, kept late, missed or still open past their due date, the share kept on time. Commitments not yet due are left out. A leading indicator of how reliably a team keeps the promises it makes to itself.",
  },
  priority: {
    label: "Priority",
    definition:
      "A quarterly priority is a focused result the team aims to deliver in the current quarter. Commitments roll up to their priority so weekly progress is visible against the quarterly aim.",
  },
  strategicFocusArea: {
    label: "Focus Area",
    definition:
      "A multi-year strategic theme. Goals sit inside a Focus Area, and Quarterly Priorities sit inside a Goal.",
  },
  clarity: {
    label: "Clarity",
    definition:
      "A commitment reads as clear when it has both a real deadline (not a placeholder date) and an agreed definition of what done looks like.",
  },
  outcome: {
    label: "Critical Success Factor",
    definition:
      "A result your function must deliver to be successful, tracked with its own target and value. Most functions have two or three. Sometimes shortened to CSF.",
  },
  needsRewording: {
    label: "Needs rewording",
    definition:
      "This mentions something personal about someone. Edit it to say only what is to be done, and the tag goes.",
  },
};

// Convenience: get just the label for a term. Useful when you're
// composing longer copy strings ("kept" as part of a sentence)
// without pulling the whole record.
export function label(key: TermKey): string {
  return TERMS[key].label;
}
