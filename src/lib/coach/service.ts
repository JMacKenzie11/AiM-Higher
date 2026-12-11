import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { messagePreviewText } from "./attachments";
import { companyMembers } from "@/lib/people/members";

// Read-side helpers for the /coach surface. RLS scopes everything to
// the current admin's created_by; server helpers here just return the
// rows the caller is allowed to see.

export type CoachingContextKind = "execution" | "strengths";
// 'about' — a person on file. 'general' — Ask Aimee, no subject.
// (Historical 'self' rows were migrated to 'general' in 0105.)
export type CoachingMode = "about" | "general";

export type CoachingConversation = {
  id: string;
  company_id: string;
  // Null for general (Ask Aimee) conversations — the user brings the
  // situation. Non-null for 'about' conversations.
  subject_profile_id: string | null;
  created_by: string;
  title: string;
  archived: boolean;
  // Which module owns the coaching context — drives prompt selection
  // and person-context assembly. Defaults to 'execution' on old rows
  // (migration 0018).
  context_kind: CoachingContextKind;
  mode: CoachingMode;
  // Practices layer (migration 0132). A practice_id promotes a
  // general conversation into a guided practice session: the
  // registered practice's prompt is appended after the base coach
  // prompt, and the user's own person_context is loaded (unlike
  // vanilla general mode which loads none). partner_profile_id, if
  // set, adds a strict-allow-list partner_context block (name,
  // position, reports_to, open commitments, current-quarter
  // follow-through rate — nothing else).
  practice_id: string | null;
  // An Agent Hub rehearsal of a draft (migration 0229). Kept out of
  // analytics, memory and the recent list.
  is_preview: boolean;
  // The config version this conversation runs on (migration 0228).
  // Null means registry-defined, which is every row that predates
  // phase 2 and every conversation on an agent nobody has published.
  // Stamped at creation and re-stamped when the agent is swapped;
  // never rewritten by a publish, which is the point of it.
  agent_version_id: string | null;
  // The role description a conversation was opened to revise (0224),
  // and the meeting a debrief was opened about (0235). Set once at
  // creation (practices/create.ts); null on every other conversation.
  revising_role_id: string | null;
  debriefing_meeting_id: string | null;
  // A SOAR-In phase conversation (0332): its workshop design and phase.
  // Absent on an instance 0332 has not reached.
  workshop_design_id?: string | null;
  workshop_phase?: string | null;
  partner_profile_id: string | null;
  // Where it was started (0240): the Aimee page or Aimee's panel. A
  // panel conversation never writes coach memory.
  origin: "page" | "panel";
  // A guided session started from Aimee's offer (0262, 0263): the
  // summary it carried over, and the message the offer was in. Null
  // otherwise.
  handoff_summary: string | null;
  offered_in_message_id: string | null;
  created_at: string;
  updated_at: string;
};

export type CoachingMessage = {
  id: string;
  conversation_id: string;
  created_by: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
};

export type ConversationWithSnippet = CoachingConversation & {
  lastMessageSnippet: string | null;
  // Set only for a mode:"about" row, so a list can say who it is
  // about. Null when the subject's profile could not be read, which
  // a caller should treat as "no name" rather than as an error.
  subjectName?: string | null;
};

export async function listConversationsForSubject(
  subjectProfileId: string,
  includeArchived = false
): Promise<ConversationWithSnippet[]> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  let query = supabase
    .from("coaching_conversations")
    .select("*")
    .eq("mode", "about")
    .eq("subject_profile_id", subjectProfileId)
    .order("updated_at", { ascending: false });
  if (!includeArchived) query = query.eq("archived", false);

  const { data: convos } = await query;
  const rows = (convos ?? []) as CoachingConversation[];
  if (rows.length === 0) return [];

  // One extra query to pull the last message of each conversation for
  // the snippet. v1 volumes are tiny; if this ever gets hot we can
  // move it into a view or a lateral join.
  const { data: messages } = await supabase
    .from("coaching_messages")
    .select("conversation_id, content, created_at")
    .in("conversation_id", rows.map((r) => r.id))
    .order("created_at", { ascending: false });
  const bySnippet = new Map<string, string>();
  for (const m of (messages ?? []) as Array<{
    conversation_id: string;
    content: string;
    created_at: string;
  }>) {
    if (!bySnippet.has(m.conversation_id)) {
      bySnippet.set(
        m.conversation_id,
        snippetOf(m.content)
      );
    }
  }

  return rows.map((r) => ({
    ...r,
    lastMessageSnippet: bySnippet.get(r.id) ?? null,
  }));
}

// General (Ask Aimee) conversations belong to their creator only. RLS
// already restricts SELECT to created_by = auth.uid(); the filter
// here is a scoping convenience so the query stays cheap even if the
// caller ever creates conversations in multiple companies.
//
// companyId, when provided, further narrows the list to the caller's
// currently active company scope — a system_admin or guide who's
// worked in two tenants will otherwise see both stacks mixed on the
// Ask Aimee landing. Pass null to skip the scope filter (regular
// members always have exactly one, so it never matters for them).
// ---- EVERY CONVERSATION THE CALLER STARTED, NOT ONLY "general" --
//
// This used to filter mode = "general", so a conversation ABOUT a
// person was missing from the one screen that lists your
// conversations. It was not lost — it lives on that person's coach
// page — but nothing on the landing said so, and in a company where
// the only conversation was an "about" one the page read "No
// conversations yet" while the conversation was one click away.
//
// The page's own subtitle offers "an employee not on the platform"
// as a reason to use it, so a conversation about a person is
// precisely what somebody expects to find here.
//
// The split remains everywhere it earns its keep: an "about"
// conversation still LIVES at /coach/<subject>/<id>, still carries
// the subject's memory, and this list links there rather than
// pulling it onto a page that cannot show its context.
export async function listConversationsForUser(
  userId: string,
  companyId: string | null,
  includeArchived = false
): Promise<ConversationWithSnippet[]> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  let query = supabase
    .from("coaching_conversations")
    .select("*")
    .eq("created_by", userId)
    .order("updated_at", { ascending: false });
  if (companyId) query = query.eq("company_id", companyId);
  if (!includeArchived) query = query.eq("archived", false);
  // Not a system admin's Agent Hub previews (migration 0229). They are
  // rehearsals of a draft, opened from the Hub, and already kept out of
  // analytics and memory; in the recent list they read as the admin's
  // own coaching conversations (Aimee panel investigation, 2026-09-28).
  query = query.eq("is_preview", false);

  const { data: convos } = await query;
  const rows = (convos ?? []) as CoachingConversation[];
  if (rows.length === 0) return [];

  // Names for the "about" rows. One query for all of them, and a
  // miss is a missing name rather than a missing row: the profile
  // may be deactivated or outside what this caller can read, and
  // dropping the conversation for that would put us back where we
  // started.
  const subjectIds = [
    ...new Set(
      rows
        .map((r) => r.subject_profile_id)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const nameById = new Map<string, string>();
  if (subjectIds.length > 0) {
    const { data: people } = await supabase
      .from("profiles")
      .select("id, full_name")
      .in("id", subjectIds);
    for (const p of (people ?? []) as Array<{
      id: string;
      full_name: string | null;
    }>) {
      if (p.full_name) nameById.set(p.id, p.full_name);
    }
  }

  const { data: messages } = await supabase
    .from("coaching_messages")
    .select("conversation_id, content, created_at")
    .in("conversation_id", rows.map((r) => r.id))
    .order("created_at", { ascending: false });
  const bySnippet = new Map<string, string>();
  for (const m of (messages ?? []) as Array<{
    conversation_id: string;
    content: string;
    created_at: string;
  }>) {
    if (!bySnippet.has(m.conversation_id)) {
      bySnippet.set(
        m.conversation_id,
        snippetOf(m.content)
      );
    }
  }

  return rows.map((r) => ({
    ...r,
    lastMessageSnippet: bySnippet.get(r.id) ?? null,
    subjectName: r.subject_profile_id
      ? nameById.get(r.subject_profile_id) ?? null
      : null,
  }));
}

export async function getConversation(
  conversationId: string
): Promise<CoachingConversation | null> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data } = await supabase
    .from("coaching_conversations")
    .select("*")
    .eq("id", conversationId)
    .maybeSingle<CoachingConversation>();
  return data ?? null;
}

// ---- Sharing ------------------------------------------------
// A conversation share grants another profile read or write access
// to a specific conversation. Sharing is same-company-only (enforced
// by RLS + a before-insert trigger in migration 0150); nothing in
// this file needs to re-check that boundary.

export type ShareAccess = "read" | "write";
export type ConversationAccess = "owner" | "write" | "read";

export type ConversationShare = {
  conversation_id: string;
  profile_id: string;
  access: ShareAccess;
  created_by: string;
  created_at: string;
};

export type ShareeSummary = {
  profile_id: string;
  full_name: string;
  avatar_url: string | null;
  access: ShareAccess;
};

// Resolves how the caller can interact with a conversation. Returns
// null when the caller has neither ownership nor a share row — that
// case should 403/404 depending on surface.
//
// One helper so every place that branches on "can I do X here?"
// speaks the same vocabulary (owner | write | read | none). The API
// route, the chat page, the share modal, and the auto-title guard
// all funnel through this.
export async function getAccessForConversation(
  conversationId: string,
  userId: string
): Promise<ConversationAccess | null> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  const { data: convo } = await supabase
    .from("coaching_conversations")
    .select("id, created_by")
    .eq("id", conversationId)
    .maybeSingle<{ id: string; created_by: string }>();
  if (!convo) return null;
  if (convo.created_by === userId) return "owner";

  const { data: share } = await supabase
    .from("coaching_conversation_shares")
    .select("access")
    .eq("conversation_id", conversationId)
    .eq("profile_id", userId)
    .maybeSingle<{ access: ShareAccess }>();
  if (!share) return null;
  return share.access;
}

// Full share list for a conversation, hydrated with profile
// display info so the share modal doesn't need extra round-trips
// per row. Only the owner can call this productively — RLS on
// shares SELECT admits owner + sharee (own row), so a sharee
// calling this only sees themselves, which is fine for their
// read-only view.
//
// Profile hydration uses the admin client. Reason: a guide
// sharee's profiles.company_id is null, and profiles RLS admits
// same-company / sysadmin / self. A company_admin owner viewing
// their own thread's shares would otherwise silently drop the
// guide from the list because the join comes back empty. The
// share row visibility check is still gated by RLS; only the
// name/avatar hydration bypasses it.
export async function listSharesForConversation(
  conversationId: string
): Promise<ShareeSummary[]> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data: shareRows } = await supabase
    .from("coaching_conversation_shares")
    .select("profile_id, access")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true });
  const shares = (shareRows ?? []) as Array<{
    profile_id: string;
    access: ShareAccess;
  }>;
  if (shares.length === 0) return [];

  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  const { data: profiles } = await admin
    .from("profiles")
    .select("id, full_name, avatar_url")
    .in("id", shares.map((s) => s.profile_id));
  const byId = new Map(
    ((profiles ?? []) as Array<{
      id: string;
      full_name: string;
      avatar_url: string | null;
    }>).map((p) => [p.id, p])
  );

  return shares
    .map((s) => {
      const p = byId.get(s.profile_id);
      if (!p) return null;
      return {
        profile_id: p.id,
        full_name: p.full_name,
        avatar_url: p.avatar_url,
        access: s.access,
      } satisfies ShareeSummary;
    })
    .filter((row): row is ShareeSummary => row !== null);
}

// Conversations shared TO the caller, scoped to the currently
// active company (same scoping story as listConversationsForUser
// — a system_admin or guide bouncing between tenants shouldn't see
// mixed stacks). Rows include the owner's name + avatar so the
// "Shared with you" section can render "from Jane Doe · Aug 12"
// without a second query per row.
export type SharedInboxRow = ConversationWithSnippet & {
  access: ShareAccess;
  owner_name: string;
  owner_avatar_url: string | null;
};

export async function listSharedWithMe(
  userId: string,
  companyId: string | null
): Promise<SharedInboxRow[]> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  // Two-step: pull the share rows for this user (indexed by profile_id),
  // then hydrate conversations. Simpler than a nested embed and keeps
  // the RLS story crisp — the conversations SELECT policy will admit
  // each of these because a matching share row exists.
  const { data: shareRows } = await supabase
    .from("coaching_conversation_shares")
    .select("conversation_id, access")
    .eq("profile_id", userId);
  const shares = (shareRows ?? []) as Array<{
    conversation_id: string;
    access: ShareAccess;
  }>;
  if (shares.length === 0) return [];

  const accessById = new Map(shares.map((s) => [s.conversation_id, s.access]));

  let convoQuery = supabase
    .from("coaching_conversations")
    .select("*, owner:profiles!created_by(full_name, avatar_url)")
    .in("id", shares.map((s) => s.conversation_id))
    .eq("archived", false)
    .order("updated_at", { ascending: false });
  if (companyId) convoQuery = convoQuery.eq("company_id", companyId);
  const { data: convos } = await convoQuery;
  const rows = (convos ?? []) as Array<
    CoachingConversation & {
      owner: { full_name: string; avatar_url: string | null } | null;
    }
  >;
  if (rows.length === 0) return [];

  const { data: messages } = await supabase
    .from("coaching_messages")
    .select("conversation_id, content, created_at")
    .in("conversation_id", rows.map((r) => r.id))
    .order("created_at", { ascending: false });
  const bySnippet = new Map<string, string>();
  for (const m of (messages ?? []) as Array<{
    conversation_id: string;
    content: string;
    created_at: string;
  }>) {
    if (!bySnippet.has(m.conversation_id)) {
      bySnippet.set(
        m.conversation_id,
        snippetOf(m.content)
      );
    }
  }

  return rows.map((r) => {
    const { owner, ...convo } = r;
    return {
      ...convo,
      lastMessageSnippet: bySnippet.get(r.id) ?? null,
      access: accessById.get(r.id) ?? "read",
      owner_name: owner?.full_name ?? "Someone",
      owner_avatar_url: owner?.avatar_url ?? null,
    };
  });
}

// Candidate people for the share modal: active members of the
// conversation's company, minus the owner and anyone already
// shared with. Kept minimal — the modal only needs id/name/avatar
// for the autocomplete list.
export type ShareCandidate = {
  id: string;
  full_name: string;
  avatar_url: string | null;
  position: string | null;
};

export async function listShareCandidatesForConversation(
  conversationId: string
): Promise<ShareCandidate[]> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  const { data: convo } = await supabase
    .from("coaching_conversations")
    .select("id, company_id, created_by")
    .eq("id", conversationId)
    .maybeSingle<{ id: string; company_id: string; created_by: string }>();
  if (!convo) return [];

  const { data: shareRows } = await supabase
    .from("coaching_conversation_shares")
    .select("profile_id")
    .eq("conversation_id", conversationId);
  const alreadyShared = new Set(
    ((shareRows ?? []) as Array<{ profile_id: string }>).map((r) => r.profile_id)
  );
  alreadyShared.add(convo.created_by);

  // Two disjoint sources of candidates, unioned:
  //   1. Regular members of the conversation's company — profiles
  //      whose company_id matches.
  //   2. aims_guides assigned to the conversation's company — their
  //      company_id is null, so they don't match #1; membership is
  //      derived from guide_assignments. Per the platform-wide
  //      "guide = company_admin on assigned companies" rule they
  //      belong in this picker too.
  //
  // Both queries use the admin client. Reason: guide_assignments
  // SELECT admits sysadmin or the guide themselves (not
  // company_admin), and guide profiles have company_id = null so
  // profiles RLS blocks a company_admin owner from seeing them.
  // Without the admin client, a company_admin who owns a chat
  // couldn't invite their assigned guide via the picker. The
  // caller has already been proven the conversation owner by the
  // shareConversationAction / listShareCandidatesAction gate
  // upstream, so bypassing RLS here is safe.
  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  const [
    { data: members },
    { data: assignments },
  ] = await Promise.all([
    companyMembers(admin, convo.company_id)
      .select("id, full_name, avatar_url, position")
      .eq("status", "active")
      .order("full_name", { ascending: true }),
    admin
      .from("guide_assignments")
      .select("guide_id")
      .eq("company_id", convo.company_id),
  ]);

  const byId = new Map<string, ShareCandidate>();
  for (const p of (members ?? []) as ShareCandidate[]) {
    byId.set(p.id, p);
  }

  // Second round-trip for the assigned-guide (or sysadmin) profiles.
  // Kept split from the embed pattern (which supabase-js types as an
  // array on to-one FKs) so the shape is unambiguous and doesn't
  // need an unknown cast.
  const guideIds = ((assignments ?? []) as Array<{ guide_id: string }>).map(
    (a) => a.guide_id
  );
  if (guideIds.length > 0) {
    const { data: guides } = await admin
      .from("profiles")
      .select("id, full_name, avatar_url, position, status, role")
      .in("id", guideIds)
      .eq("status", "active");
    const guideRows = (guides ?? []) as Array<{
      id: string;
      full_name: string;
      avatar_url: string | null;
      position: string | null;
      status: "active";
      role: "system_admin" | "company_admin" | "team_member" | "aims_guide";
    }>;
    for (const g of guideRows) {
      // Members list wins on the (unlikely) tie so a guide who's
      // also a company member — future case, not today — shows once.
      if (!byId.has(g.id)) {
        // Prefer the profile's own position label when set; fall
        // back to a role-accurate hint (sysadmins carrying a
        // caseload showed as "AiMS Guide" before — misleading for
        // a leader who knows the difference).
        const fallbackLabel =
          g.role === "system_admin" ? "System admin" : "AiMS Coach";
        byId.set(g.id, {
          id: g.id,
          full_name: g.full_name,
          avatar_url: g.avatar_url,
          position: g.position ?? fallbackLabel,
        });
      }
    }
  }

  return Array.from(byId.values())
    .filter((p) => !alreadyShared.has(p.id))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}

// Sender display info for a set of message authors. Used by the
// chat view to render "name + avatar" attribution on user bubbles
// once a thread has any shares. Returns a Map keyed by profile id
// so the caller can look up each message.created_by in O(1).
//
// Uses the admin client because a guide sharee has company_id =
// null and would be invisible to a company_admin owner under
// profiles RLS. Callers of this function have already been
// authorized to see the messages (page-level access check via
// getAccessForConversation); attribution display doesn't need
// to re-litigate that boundary.
export async function getMessageSenders(
  profileIds: readonly string[]
): Promise<Map<string, { full_name: string; avatar_url: string | null }>> {
  if (profileIds.length === 0) return new Map();
  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  const { data } = await admin
    .from("profiles")
    .select("id, full_name, avatar_url")
    .in("id", profileIds);
  const rows = (data ?? []) as Array<{
    id: string;
    full_name: string;
    avatar_url: string | null;
  }>;
  return new Map(
    rows.map((r) => [r.id, { full_name: r.full_name, avatar_url: r.avatar_url }])
  );
}

export async function getMessages(
  conversationId: string
): Promise<CoachingMessage[]> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data } = await supabase
    .from("coaching_messages")
    .select("*")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true });
  return (data ?? []) as CoachingMessage[];
}

// A conversation list's one line: a message's files by name, not their text.
function snippetOf(content: string): string {
  const t = messagePreviewText(content);
  return t.length > 120 ? `${t.slice(0, 117)}…` : t;
}
