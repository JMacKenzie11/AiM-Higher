import type { NotesDoc } from "@/lib/notes/clean";
// Shared TypeScript types for domain rows the app reads/writes.
// These stay in one place so route handlers, server actions, and views
// agree on shape.

export type Role =
  | "system_admin"
  | "company_admin"
  // Works the team's commitments and the Critical Success Factors in
  // their own company, and is otherwise a team member: never people,
  // the plan, the chart or settings (0321).
  | "facilitator"
  | "team_member"
  | "aims_guide"
  // A PE operating partner who owns this instance's portfolio.
  // Instance-wide READ on every company's content, and a closed list
  // of three administrative writes on the container around them
  // (create a company, manage its settings and features, invite
  // company-scoped users). Never a content write. Like system_admin
  // and aims_guide it has no company_id: having one would make every
  // `auth_company_id() = company_id` predicate in the schema quietly
  // true for one tenant. See migration 0190.
  | "portfolio_admin"
  // A Capacity Diagnostic client's person (0307). Signs in at the usual
  // address and reaches only /portal: their client's dashboard, read
  // only. No company_id; tied to one diagnostic client by
  // diagnostic_client_members. Added by a system admin inside the
  // diagnostic module, never through the users admin.
  | "diagnostic_client"
  // An automation account (0314): the sign-in a client's bots (or
  // Jason's Bot Management bot) connect to AiMS HQ through. Reaches the
  // three bot tools on the connector and nothing else; no page but
  // /automation-account. No company_id; its scope is a
  // diagnostic_bot_accounts row a system admin adds.
  | "bot_account";

// Every role, as a value. For code that has to check a string against
// the list at runtime, like a help doc's `roles:` frontmatter. The
// `satisfies` and the exhaustiveness check below keep it and the type
// the same list: a role added to one and not the other fails the build.
export const ROLES = [
  "system_admin",
  "company_admin",
  "facilitator",
  "team_member",
  "aims_guide",
  "portfolio_admin",
  "diagnostic_client",
  "bot_account",
] as const satisfies readonly Role[];
type MissingFromRoles = Exclude<Role, (typeof ROLES)[number]>;
const rolesAreComplete: MissingFromRoles extends never ? true : never = true;
void rolesAreComplete;

// The roles a company's own people hold, and the only ones a company
// admin, an assigned guide or a portfolio admin may grant (0321 added
// facilitator). The profiles insert, update and delete rules carry the
// same list.
export const COMPANY_ROLES = ["company_admin", "facilitator", "team_member"] as const satisfies readonly Role[];
export function isCompanyRole(role: string): role is (typeof COMPANY_ROLES)[number] {
  return (COMPANY_ROLES as readonly string[]).includes(role);
}

// A single (guide -> company) assignment. Guides have no primary
// company_id on their profile; their access is derived from these
// rows via the is_guide_for() SQL helper.
export type GuideAssignment = {
  guide_id: string;
  company_id: string;
  created_at: string;
};
export type ProfileStatus = "pending" | "active" | "inactive";
export type CompanyStatus = "active" | "archived";
export type QuarterStatus = "open" | "closed";
export type UserStrengthKind = "strength" | "superpower";

export type Profile = {
  id: string;
  company_id: string | null;
  // full_name is trigger-maintained from first_name + last_name
  // (migration 0017). Reads keep working everywhere; writes to
  // either side stay in sync automatically.
  full_name: string;
  first_name: string | null;
  last_name: string | null;
  hire_date: string | null; // ISO date YYYY-MM-DD
  position_start_date: string | null;
  reports_to: string | null; // profile FK, lays groundwork for org chart
  position: string | null;
  avatar_url: string | null;
  role: Role;
  // Where the app takes a cross-tenant operator when they open it.
  // A landing preference, never a permission: auth_company_id() does
  // not return it and no policy reads it. See migration 0200 and
  // product-spec §1a.
  home_company_id: string | null;
  status: ProfileStatus;
  invited_at: string | null;
  created_at: string;
  updated_at: string;
};

export type Company = {
  id: string;
  name: string;
  timezone: string;
  industry: string | null;
  status: CompanyStatus;
  // Display position among the companies on this instance, lowest
  // first (migration 0203). Null means never ordered and sorts after
  // everything that has a position. Not unique and not contiguous: a
  // reorder rewrites only the rows that moved, so ties are normal and
  // resolve by name.
  sort_order: number | null;
  // Outside assistants may read and add for this company only while
  // true (0279). Off by default; optional on the type because loaders
  // that name their columns may not ask for it.
  assistants_enabled?: boolean;
  created_at: string;
  updated_at: string;
  // Soft-delete timestamp (migration 0148). Non-null rows are
  // hidden from every SELECT via the companies_hide_deleted RLS
  // policy, so app-facing queries will never see them — the column
  // is here for typing completeness when we do explicitly load
  // rows via the service role (e.g. backups).
  deleted_at: string | null;
};

export type UserStrength = {
  id: string;
  user_id: string;
  kind: UserStrengthKind;
  label: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type Quarter = {
  id: string;
  company_id: string;
  label: string;
  start_date: string;
  end_date: string;
  status: QuarterStatus;
  created_at: string;
  updated_at: string;
};

// ---- cascade ----------------------------------------------------
export type CascadeStatus =
  | "not_started"
  | "on_track"
  | "behind"
  | "complete"
  | "ongoing";

export type StrategicFocusArea = {
  id: string;
  company_id: string;
  title: string;
  description: string | null;
  sponsor_id: string | null;
  status: CascadeStatus;
  sort_order: number;
  archived: boolean;
  created_at: string;
  // Who created the row (migration 0225). Null on anything created
  // before it, and on rows the service role writes. Stamped by a
  // database trigger from auth.uid(), not by any action — see the
  // migration for why it overrules a value an authenticated client
  // supplies.
  created_by: string | null;
  updated_at: string;
};

export type AnnualGoal = {
  id: string;
  company_id: string;
  sfa_id: string | null;
  title: string;
  description: string | null;
  owner_id: string | null;
  target_date: string | null;
  status: CascadeStatus;
  sort_order: number;
  archived: boolean;
  created_at: string;
  // Who created the row (migration 0225). Null on anything created
  // before it, and on rows the service role writes. Stamped by a
  // database trigger from auth.uid(), not by any action — see the
  // migration for why it overrules a value an authenticated client
  // supplies.
  created_by: string | null;
  updated_at: string;
};

export type Priority = {
  id: string;
  company_id: string;
  // A priority hangs off ONE parent or none: a goal, or a focus area
  // directly (migration 0209, for a focus area whose whole life is
  // one quarter). Both at once is refused by
  // `priorities_parent_exclusive`, so treat these as a tagged union
  // rather than two independent fields. `parentRefOf` in
  // lib/plan/parent-ref.ts is the one place that reads them together.
  annual_goal_id: string | null;
  sfa_id: string | null;
  quarter_id: string;
  title: string;
  description: string | null;
  owner_id: string | null;
  due_date: string | null;
  status: CascadeStatus;
  sort_order: number;
  archived: boolean;
  created_at: string;
  // Who created the row (migration 0225). Null on anything created
  // before it, and on rows the service role writes. Stamped by a
  // database trigger from auth.uid(), not by any action — see the
  // migration for why it overrules a value an authenticated client
  // supplies.
  created_by: string | null;
  updated_at: string;
};

// ---- commitments ------------------------------------------------
// Resolution model (as of migration 0139):
//   open          — still to do.
//   kept_on_time  — resolved on/before the due date.
//   kept_late     — resolved after the due date. Same "did it" signal,
//                   distinct display (check + clock badge, never X or
//                   red), NOT counted in the Follow-Through numerator.
//   missed        — not done.
//   closed_with_issue — still open when its issue was resolved, and
//                   closed with it (0342, decision 9, Jason 2026-12-07).
//                   Neither kept nor missed: outside follow-through and
//                   every kept count, because nobody said the work was
//                   done.
// The old `in_progress` and `kept` values are retired; `in_progress`
// collapses into `open`, `kept` becomes `kept_on_time`.
export type CommitmentStatus =
  | "open"
  | "kept_on_time"
  | "kept_late"
  | "missed"
  | "closed_with_issue";

// Roles allowed to resolve a commitment, recorded on the row so
// downstream (coaching context, scoring) can distinguish "no reason
// given by owner" from "resolved by admin in the meeting."
export type CommitmentResolverRole = "owner" | "admin" | "guide";

export type Commitment = {
  id: string;
  company_id: string;
  // null = operational (not tied to a strategic priority). Only strategic
  // commitments feed priority progress; every non-issue flavor counts
  // identically toward keep rate.
  //
  // Link taxonomy (unified per migration 0143). A commitment has AT
  // MOST ONE of priority_id / issue_id / functional_area_id. Zero =
  // operational; one = strategic (priority), Solution Seeking
  // (issue), or functional-area work. The DB check constraint
  // enforces exclusivity; the app surfaces route based on which
  // link is set. Issue-linked commitments do NOT appear on the
  // company-wide /commitments page (they live on Issues/Solutions),
  // but they remain included in every person-scoped surface
  // (scorecard, Guide HQ my commitments, coaching context,
  // follow-through math).
  priority_id: string | null;
  issue_id: string | null;
  functional_area_id: string | null;
  // null = unassigned. Extraction from meeting transcripts may create
  // a commitment without a matched roster owner; a company_admin
  // reassigns, or a team member claims it for themselves via the
  // dedicated action.
  owner_id: string | null;
  description: string;
  week_ending: string;
  due_date: string;
  // The one-week floor supplied this date because nobody named a
  // day. Shown as "By next meeting". See migration 0236.
  due_date_defaulted: boolean;
  status: CommitmentStatus;
  completed_at: string | null;
  missed_reason: string | null;
  carried_from_id: string | null;
  // Set when this row was created by the meeting-transcript analysis
  // pipeline. Null for hand-entered commitments.
  source_meeting_id: string | null;
  // Set when it was saved from Aimee's draft card: the Aimee message
  // the card was in (0255). Unique, so a card saves once.
  coaching_message_id: string | null;
  // Clarity assessment — two booleans that answer "is this
  // commitment clear enough to keep?". Null means "unassessed" (a
  // different state from an explicit false). The analyzer may
  // populate these on extraction; the owner or an admin can
  // override at any time via the row's clarity strip.
  clarity_timeline: boolean | null;
  clarity_success: boolean | null;
  clarity_note: string | null;
  // The description mentions somebody's private life and could not be
  // reworded automatically: shown as "Needs rewording" to whoever can
  // edit it, and cleared by the database when the text changes (0250).
  needs_rewording: boolean;
  // Notes, a cleaned document (src/lib/notes/clean.ts), null when
  // empty (0287). Optional because loaders that name their columns
  // may not ask for it.
  notes?: NotesDoc | null;
  // Soft-delete: filtered from every UI + metric. Retention only for
  // future coaching-signal work — see migration 0139 rationale.
  deleted_at: string | null;
  // Parking lot: excluded from weekly flow, overdue logic, and
  // Follow-Through. Bring-back nulls this and sets a fresh due_date.
  parked_at: string | null;
  // Repeating weekly commitment. Per-week resolutions live in
  // commitment_occurrences; the commitments row itself stays 'open'
  // and rolls its due_date forward on each resolution.
  is_ongoing: boolean;
  // Populated at resolution time; null for open rows.
  resolved_by_role: CommitmentResolverRole | null;
  resolved_by_profile_id: string | null;
  created_at: string;
  // Who created the row (migration 0225). Null on anything created
  // before it, and on rows the service role writes. Stamped by a
  // database trigger from auth.uid(), not by any action — see the
  // migration for why it overrules a value an authenticated client
  // supplies.
  created_by: string | null;
  updated_at: string;
  // Set by the database only, from the token, when an outside
  // assistant added this (0278): its OAuth client_id and its name.
  // Optional on the type because loaders that name their columns may
  // not ask for them.
  added_via_client_id?: string | null;
  added_via_assistant?: string | null;
};

// ---- Issues / Solution Seeking (migration 0143) ----------------
// A named problem, tension, or unresolved question. Carries a
// desired_outcome ("what we want") and hosts issue-linked
// commitments (the "way / who-by-when"). Ranks manually within
// its company; rank order is shared across users, not per-user.
// Resolves; never hard-deletes. Historical open commitments stay
// live when the parent issue resolves.
export type IssueStatus = "open" | "resolved";

export type Issue = {
  id: string;
  company_id: string;
  title: string;
  desired_outcome: string | null;
  status: IssueStatus;
  rank: number;
  // Set when the issue was created via the meeting-summary
  // "Add to open issues" action. Null for hand-entered issues.
  source_meeting_id: string | null;
  resolved_at: string | null;
  // True when the issue was created already-resolved by the
  // meeting-summary "Resolved in meeting" shortcut, so the /issues
  // Commitment column can say so instead of showing a bare dash.
  // Optional on the type because the column arrives in migration
  // 0162 and the loader selects "*": before that migration runs the
  // field is simply absent, which reads as falsy.
  resolved_in_meeting?: boolean;
  // As on Commitment, for the title (0250).
  needs_rewording: boolean;
  // Notes, a cleaned document (src/lib/notes/clean.ts), null when
  // empty (0287). Optional because loaders that name their columns
  // may not ask for it.
  notes?: NotesDoc | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  // Set by the database only, from the token, when an outside
  // assistant added this (0278): its OAuth client_id and its name.
  // Optional on the type because loaders that name their columns may
  // not ask for them.
  added_via_client_id?: string | null;
  added_via_assistant?: string | null;
};

// Per-week resolution row for ongoing commitments (migration 0140).
// One row per (commitment_id, week_ending). Non-ongoing commitments
// don't produce these — their single resolution lives on the
// commitments row itself.
export type CommitmentOccurrence = {
  id: string;
  commitment_id: string;
  week_ending: string;
  status: "kept_on_time" | "kept_late" | "missed";
  missed_reason: string | null;
  resolved_at: string;
  resolved_by_profile_id: string | null;
  resolved_by_role: CommitmentResolverRole | null;
  created_at: string;
};

// ---- derived-progress views -------------------------------------
export type PriorityProgressRow = {
  priority_id: string;
  company_id: string;
  status: CascadeStatus;
  archived: boolean;
  kept_count: number;
  open_count: number;
  missed_count: number;
  carried_count: number;
  denominator: number;
  percent: number | null;
};

export type AnnualGoalProgressRow = {
  annual_goal_id: string;
  company_id: string;
  status: CascadeStatus;
  archived: boolean;
  percent: number | null;
};

export type SfaProgressRow = {
  sfa_id: string;
  company_id: string;
  status: CascadeStatus;
  archived: boolean;
  percent: number | null;
};

// ---- Functional scorecard (Section 4.8) -------------------------
// "currency" added 2026-09-20. It says the quantity is money, which
// is what makes a $ renderable; how big the number is written is a
// separate axis, MeasureScale in measures/value-format.ts.
export type MetricValueType = "number" | "percent" | "text" | "currency";

export type FunctionalArea = {
  id: string;
  company_id: string;
  name: string;
  accountable_id: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type ScorecardMetric = {
  id: string;
  company_id: string;
  functional_area_id: string;
  name: string;
  target: string | null;
  value_type: MetricValueType;
  sort_order: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
};

export type ScorecardEntry = {
  id: string;
  company_id: string;
  metric_id: string;
  week_ending: string;
  value_number: number | null;
  value_text: string | null;
  entered_by: string | null;
  created_at: string;
  updated_at: string;
};

// ---- Chart (Functions → Outcomes → Success Measures) ------------
// Replaces the older Scorecard model. Functions form a tree via
// parent_function_id. Each function owns Outcomes; each outcome owns
// Success Measures; each measure has weekly entries.
export type FunctionNode = {
  id: string;
  company_id: string;
  parent_function_id: string | null;
  title: string;
  description: string | null;
  // The function's Lead, who holds Lead, Track and Decide: one seat
  // (Jason, 2026-10-14). Historically leader_id; 0020 renamed it and
  // added track_id and decide_id as separate seats, which 0274 retired
  // and 0277 dropped.
  lead_id: string | null;
  sort_order: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
};

// The shape the functional chart renders for a critical success
// factor. There is no table behind it any more: migration 0168
// dropped function_outcomes, and `csfAsOutcome` maps a CSF row into
// this. Kept because the chart's own vocabulary still says "outcome".
export type FunctionOutcome = {
  id: string;
  function_id: string;
  title: string;
  description: string | null;
  sort_order: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
};

// Roles & Responsibilities under a function. Every function has one
// row with is_default=true holding "Lead, Track, Decide" — the
// baseline responsibility of any seat holder. That row can't be
// edited or deleted (enforced by RLS + the UI).
export type FunctionRole = {
  id: string;
  function_id: string;
  title: string;
  body: string | null;
  sort_order: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
};

// Independent decisions the seat holder can make without escalation.
// Feeds the Role Description generator's Decision Rights section and
// shows on /chart/function/[id] when the company has the
// role_descriptions feature on. No default row.
export type FunctionDecisionRight = {
  id: string;
  function_id: string;
  title: string;
  body: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

// Observable behaviors / measurable standards that indicate what
// excellence looks like in the seat. Feeds the Role Description
// generator's Competency Indicators (Development Framework) section.
// No default row. RD interview recommends 3–5 when generating.
export type FunctionCompetency = {
  id: string;
  function_id: string;
  title: string;
  body: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type TargetDirection = "higher_is_better" | "lower_is_better";

// How often a measure is expected to be logged (migration 0167).
// Weekly for most; monthly for the numbers that only close once a
// month, which the flat grid shows against that month's last week.
export type UpdateFrequency = "weekly" | "biweekly" | "monthly";

export type SuccessMeasure = {
  id: string;
  // The function this measure belongs to. Required since 0168: it is
  // how every measure reaches its company, and every RLS policy on
  // this table is keyed on it.
  function_id: string;
  description: string;
  // Longer descriptive text: the why-this-matters copy under the
  // name. Often null.
  detail: string | null;
  target: string | null;
  value_type: MetricValueType;
  // Direction determines what "at or above target" means. Higher-is-
  // better (revenue, on-time %) sees a value >= target as good;
  // lower-is-better (defect rate, incident count) flips the comparison.
  target_direction: TargetDirection;
  // Opt-out for context measures (headcount, cash on hand) that are
  // worth tracking but shouldn't fire "you didn't update" commitments.
  update_frequency: UpdateFrequency;
  // Where this measure's weekly value comes from when it is not
  // typed. Null for an ordinary measure. Shape is checked by the
  // database (0212) and again by parseMapping; see
  // src/lib/external-measures/mapping.ts. Left as `unknown` here on
  // purpose — a caller that wants the mapping has to go through the
  // parser rather than trusting the column.
  external_source: unknown;
  // Short AI-generated coaching hint about the target. Populated
  // when Performance Tracking is on and the model thinks the target
  // could be sharper (vague, not time-bound, not measurable, or
  // direction doesn't match the wording). Null when the target
  // passes or hasn't been scored yet.
  target_hint: string | null;
  sort_order: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
};

// Which KPIs drive which CSF. Many-to-many in the data from day one
// even though the authoring UI enforces one CSF per KPI, so widening
// the rule later is a UI change rather than a migration.
export type CsfKpiLink = {
  csf_id: string;
  kpi_id: string;
  created_at: string;
};

export type SuccessMeasureEntry = {
  id: string;
  measure_id: string;
  week_ending: string;
  value_number: number | null;
  value_text: string | null;
  entered_by: string | null;
  // Null means a person typed it. 'google_sheet' means a pull wrote
  // it and external_pull_log holds the receipt (migration 0212).
  // Constrained to move with pulled_at, so a caller reading one can
  // rely on the other.
  origin: string | null;
  pulled_at: string | null;
  created_at: string;
  updated_at: string;
  // Set by the database only, from the token, when an outside
  // assistant added this (0278): its OAuth client_id and its name.
  // Optional on the type because loaders that name their columns may
  // not ask for them.
  added_via_client_id?: string | null;
  added_via_assistant?: string | null;
};

// ---- Foundation + marketing (Sections 4.6 + 4.7) -----------------
export type FoundationItemKind =
  | "core_value"
  | "differentiator"
  | "key_success_metric";

export type MarketingSnippetKind =
  | "short_hook"
  | "long_hook"
  | "website_copy"
  | "avoid"
  | "icp_best_fit"
  | "icp_psychographic"
  | "elevated_phrase";

export type CompanyFoundation = {
  company_id: string;
  purpose_statement: string | null;
  purpose_context: string | null;
  // Consolidated in migration 0106 — vision is a single field now.
  // Legacy vision_title, vision_tagline, and vision_milestone items
  // were merged into it.
  vision: string | null;
  created_at: string;
  updated_at: string;
};

export type FoundationItem = {
  id: string;
  company_id: string;
  kind: FoundationItemKind;
  title: string;
  body: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type MarketingStrategy = {
  company_id: string;
  positioning_statement: string | null;
  executive_summary: string | null;
  anchoring_message: string | null;
  created_at: string;
  updated_at: string;
};

export type MessagingPillar = {
  id: string;
  company_id: string;
  name: string;
  message: string | null;
  language_bank: string[];
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type MarketingSnippet = {
  id: string;
  company_id: string;
  kind: MarketingSnippetKind;
  content: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

// ---- Meeting transcripts (Section: ingestion pipeline) ----------
// "coach": a coach's own folder holding calls with all their clients
// (0326). company_id is null and owner_profile_id is the coach.
export type TranscriptSourceScope = "company" | "shared" | "coach";
export type TranscriptProviderKind = "google_drive" | "teams";
export type TranscriptSourceStatus = "active" | "paused" | "error";

export type TranscriptSource = {
  id: string;
  company_id: string | null;
  scope: TranscriptSourceScope;
  provider: TranscriptProviderKind;
  folder_id: string;
  folder_name: string | null;
  cursor: string | null;
  status: TranscriptSourceStatus;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  // 0326. Optional so rows written before the migration still type.
  kind?: MeetingKind;
  owner_profile_id?: string | null;
};

export type TranscriptAlias = {
  id: string;
  company_id: string;
  alias: string;
  created_at: string;
  updated_at: string;
};

export type MeetingStatus =
  | "unrouted"
  | "pending"
  | "analyzing"
  | "complete"
  | "failed";

// team: a company meeting, read by the company. coaching: a coach's
// call with the company's leaders, read only by its assigned coaches,
// its admins and the people they have added (0329), and never by Aimee
// (0326).
export type MeetingKind = "team" | "coaching";

export type Meeting = {
  id: string;
  company_id: string | null;
  source_id: string;
  provider_file_id: string;
  file_name: string;
  content_hash: string;
  routed_by_alias: string | null;
  meeting_title: string | null;
  transcript_text: string;
  status: MeetingStatus;
  error: string | null;
  created_at: string;
  updated_at: string;
  // 0326. Optional so rows written before the migration still type.
  kind?: MeetingKind;
  routed_by_person_id?: string | null;
};

// Shape of the extraction call's parsed JSON — validated server-side
// before rows are created.
// Extracted issue from the transcript. Never auto-created — the
// meeting summary surfaces each with an "Add to open issues"
// action that creates an issues row on demand (title only,
// desired_outcome + commitments left empty for the team to work
// live). Cap 8 per meeting; titles under 200 characters.
// Set when the issue mentioned somebody's private life and could not
// be reworded without it: kept, for the company admin to reword
// (transcripts/redact.ts). Never dropped.
export type ExtractedIssue = {
  title: string;
  needs_rewording?: boolean;
};

export type ExtractedCommitment = {
  owner_profile_id: string | null;
  description: string;
  // What the person SAID about when — "tonight", "end of the month".
  // Resolved to a date in code against the meeting's own date, so
  // the same words always give the same day. See due-phrase.ts.
  due_phrase?: string | null;
  due_date: string | null;
  // True when the date came from the one-week floor, not from
  // anything said. Carried onto the commitment row.
  due_defaulted?: boolean;
  priority_id: string | null;
  // Clarity scoring: analyzer's assessment of whether the
  // commitment as spoken meets each of the two AiMS criteria,
  // plus an optional short refinement suggestion when any is false.
  // Optional because raw model output may omit them; validation
  // coerces missing/unexpected values to null so the DB stores
  // "unassessed" rather than a spurious explicit false.
  clarity_timeline?: boolean | null;
  clarity_success?: boolean | null;
  clarity_note?: string | null;
  // As on ExtractedIssue: kept and marked, never dropped.
  needs_rewording?: boolean;
};

export type OAuthCredentials = {
  id: string;
  company_id: string;
  provider: TranscriptProviderKind;
  account_email: string;
  refresh_token: string;
  access_token: string | null;
  access_token_expires_at: string | null;
  created_at: string;
  updated_at: string;
};

// Narrow projections of Meeting for list surfaces. Meeting itself
// carries transcript_text (the entire meeting transcript), so any
// list that selects "*" drags megabytes per page. List queries select
// these column sets instead; Pick keeps them honest if Meeting is
// renamed.
export type MeetingListRow = Pick<
  Meeting,
  "id" | "meeting_title" | "file_name" | "status" | "error" | "created_at"
>;

export type MeetingAdminRow = Pick<
  Meeting,
  | "id"
  | "meeting_title"
  | "file_name"
  | "status"
  | "error"
  | "created_at"
  | "source_id"
>;

export type MeetingAnalysis = {
  id: string;
  meeting_id: string;
  analysis_markdown: string;
  // True when the analysis call ended on stop_reason=max_tokens, so
  // the markdown stops mid-flow (migration 0233). Recorded at write
  // time from the API response, never inferred from the text —
  // a summary legitimately ending on a bullet reads the same.
  // Optional so rows written before 0233 still type.
  truncated?: boolean;
  commitments_json: ExtractedCommitment[];
  // Second array on the extraction pipeline (migration 0144).
  // Null when the extraction pre-dated the issues rollout OR the
  // model returned no issues for that meeting. Empty array means
  // the model ran and emitted zero. Both cases render the same
  // in the UI (no Issues Identified section).
  issues_json: ExtractedIssue[] | null;
  // Structured facilitation review (see FacilitationReview in
  // src/lib/leadership/facilitation/types.ts). Null when the
  // meeting_facilitation_review feature is off or the second pass
  // failed. Rendered by the FacilitationReview component.
  facilitation_review_json: unknown | null;
  // The score's parts, its computed overall, and the weights used
  // (migration 0236). Null on rows written before it; the page then
  // computes from the review JSON (score.ts, overallForRow).
  score_positive_framing?: number | null;
  score_rhythm?: number | null;
  score_accountability?: number | null;
  score_alignment?: number | null;
  score_agenda?: number | null;
  score_overall?: number | null;
  score_weights?: Record<string, number> | null;
  model: string;
  created_at: string;
};
