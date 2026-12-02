import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { CLIENT_COLUMNS, type ClientRow } from "./types";
import type { PortalBotData, PortalTaskData } from "./portal";
import { PROPOSAL_COLUMNS, isProposalSections, type ProposalRow } from "./proposals";
import { BOT_COLUMNS, botHealth, runsThisWeek, type BotHealth, type BotRow, type BotRun } from "./bots";

// Every read goes through the caller's own client, so row security
// (system admin only, 0294) is the boundary; the pages' requireRole is
// courtesy.

async function db() {
  return createSupabaseServerClient(getCurrentInstanceConfig());
}

export type ClientListRow = ClientRow;

export async function listClients(): Promise<ClientListRow[]> {
  const supabase = await db();
  const { data } = await supabase.from("diagnostic_clients").select(CLIENT_COLUMNS).order("created_at", { ascending: false }).limit(500);
  return (data ?? []) as ClientRow[];
}

export async function getClient(id: string): Promise<{ client: ClientRow } | null> {
  const supabase = await db();
  const { data: client } = await supabase.from("diagnostic_clients").select(CLIENT_COLUMNS).eq("id", id).maybeSingle<ClientRow>();
  return client ? { client } : null;
}

// ---- Client logins (0307) ------------------------------------------

export type ClientPerson = {
  id: string;
  full_name: string;
  status: "pending" | "active" | "inactive";
  invited_at: string | null;
  // From auth.users, which only the admin client reads: one lookup per
  // person, and a client has a handful (as listSystemAdmins).
  email: string | null;
  last_sign_in_at: string | null;
};

// The people at one client who can sign in to its dashboard. The
// member rows and profiles come through the caller's client (system
// admin only); email and last sign-in through the admin client.
export async function listClientPeople(clientId: string): Promise<ClientPerson[]> {
  const supabase = await db();
  const { data: members } = await supabase.from("diagnostic_client_members").select("profile_id").eq("client_id", clientId).limit(200);
  const ids = ((members ?? []) as Array<{ profile_id: string }>).map((m) => m.profile_id);
  if (ids.length === 0) return [];
  const { data: profiles } = await supabase.from("profiles").select("id, full_name, status, invited_at").in("id", ids).order("full_name");
  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  return Promise.all(
    ((profiles ?? []) as Array<Omit<ClientPerson, "email" | "last_sign_in_at">>).map(async (p) => {
      const { data } = await admin.auth.admin.getUserById(p.id);
      return { ...p, email: data?.user?.email ?? null, last_sign_in_at: data?.user?.last_sign_in_at ?? null };
    })
  );
}

// The automation accounts on one client (0314), or (clientId null) the
// management accounts that list every client's bots. System admins only
// (0314's rules); shaped as the people above.
export async function listAutomationAccounts(clientId: string | null): Promise<ClientPerson[]> {
  const supabase = await db();
  let q = supabase.from("diagnostic_bot_accounts").select("profile_id").limit(50);
  q = clientId ? q.eq("client_id", clientId) : q.eq("scope", "all");
  const { data: rows, error } = await q;
  // Before 0314 reaches the instance the table is missing: none.
  if (error) return [];
  const ids = ((rows ?? []) as Array<{ profile_id: string }>).map((r) => r.profile_id);
  if (ids.length === 0) return [];
  const { data: profiles } = await supabase.from("profiles").select("id, full_name, status, invited_at").in("id", ids).order("full_name");
  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  return Promise.all(
    ((profiles ?? []) as Array<Omit<ClientPerson, "email" | "last_sign_in_at">>).map(async (p) => {
      const { data } = await admin.auth.admin.getUserById(p.id);
      return { ...p, email: data?.user?.email ?? null, last_sign_in_at: data?.user?.last_sign_in_at ?? null };
    })
  );
}

// ---- The portal (0307) ---------------------------------------------

export type PortalView = {
  client: { id: string; name: string; country: string | null };
  // 0334: the tasks and the bots that do them, through
  // portal_dashboard(), as the person.
  tasks: PortalTaskData[];
  bots: PortalBotData[];
};

type PortalBody = { tasks?: PortalTaskData[]; bots?: PortalBotData[] } | null;

function portalBody(client: PortalView["client"], dash: unknown): PortalView {
  const d = (dash ?? null) as PortalBody;
  return {
    client,
    tasks: (d?.tasks ?? []).map((t) => ({ ...t, hours_saved: Number(t.hours_saved) || 0, bot_ids: t.bot_ids ?? [] })),
    bots: d?.bots ?? [],
  };
}

// What a client's person sees, read as them: their client
// through portal_client() (name and country only) and the dashboard
// through portal_dashboard(). Null when they belong to no live client.
export async function getPortal(): Promise<PortalView | null> {
  const supabase = await db();
  const { data: rows } = await supabase.rpc("portal_client");
  const client = ((rows ?? []) as PortalView["client"][])[0];
  if (!client) return null;
  const { data: dash } = await supabase.rpc("portal_dashboard");
  return portalBody(client, dash);
}

// A client's dashboard as the client sees it, for a system admin
// (0313): the same body as portal_dashboard(), through
// portal_preview_dashboard(), and the proposals the owner would see
// (published, not replaced). Read as the admin. Null for an unknown
// client.
export type PortalPreview = { view: PortalView; proposals: PortalProposalListItem[] };

export async function getPortalPreview(clientId: string): Promise<PortalPreview | null> {
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) return null;
  const supabase = await db();
  const { data: client } = await supabase
    .from("diagnostic_clients")
    .select("id, name, country")
    .eq("id", clientId)
    .maybeSingle<PortalView["client"]>();
  if (!client) return null;
  const [{ data: dash }, { data: props }] = await Promise.all([
    supabase.rpc("portal_preview_dashboard", { p_client: clientId }),
    supabase
      .from("diagnostic_proposals")
      .select("id, title, version, published_at, client_signed_at")
      .eq("client_id", clientId)
      .not("published_at", "is", null)
      .is("withdrawn_at", null)
      .order("published_at", { ascending: false })
      .limit(100),
  ]);
  return {
    view: portalBody(client, dash),
    proposals: (props ?? []) as PortalProposalListItem[],
  };
}

// ---- Bots (0308) ----------------------------------------------------

export type ClientTask = {
  id: string;
  client_id: string;
  name: string;
  who: string | null;
  category: string | null;
  hours_saved: number;
  status: "requirements" | "building" | "deployed";
  deployed_on: string | null;
  position: number;
  created_at: string;
  bot_ids: string[];
};

const CLIENT_TASK_COLUMNS = "id, client_id, name, who, category, hours_saved, status, deployed_on, position, created_at";

export type BotView = {
  bot: BotRow;
  client: { id: string; name: string };
  tasks: Array<{ id: string; name: string; status: ClientTask["status"]; deployed_on: string | null }>;
  health: BotHealth;
  runsThisWeek: number;
  runs: number;
  // Newest first, the last ten, notes included (system admins only).
  recent: BotRun[];
  lastRunAt: string | null;
};

type BotJoined = BotRow & { diagnostic_clients: { id: string; name: string; archived_at: string | null } | null };

// A client's automation tasks (0334), in their order, each with the
// ids of the bots that do it. System admins only.
export async function listClientTasks(clientId: string): Promise<ClientTask[]> {
  const supabase = await db();
  const [{ data: rows }, { data: links }] = await Promise.all([
    supabase.from("diagnostic_client_tasks").select(CLIENT_TASK_COLUMNS).eq("client_id", clientId).order("position").order("created_at").limit(1000),
    supabase.from("diagnostic_bot_tasks").select("bot_id, task_id").eq("client_id", clientId).limit(5000),
  ]);
  const botsOf = new Map<string, string[]>();
  for (const l of (links ?? []) as Array<{ bot_id: string; task_id: string }>) botsOf.set(l.task_id, [...(botsOf.get(l.task_id) ?? []), l.bot_id]);
  return ((rows ?? []) as Omit<ClientTask, "bot_ids">[]).map((t) => ({ ...t, hours_saved: Number(t.hours_saved) || 0, bot_ids: botsOf.get(t.id) ?? [] }));
}

// Every bot (a client's, or every unarchived client's), with its tasks,
// health and recent runs. System admins only.
export async function listBots(clientId?: string): Promise<BotView[]> {
  const supabase = await db();
  let q = supabase.from("diagnostic_bots").select(`${BOT_COLUMNS}, diagnostic_clients(id, name, archived_at)`).order("created_at").limit(1000);
  if (clientId) q = q.eq("client_id", clientId);
  let lq = supabase
    .from("diagnostic_bot_tasks")
    .select("bot_id, diagnostic_client_tasks(id, name, status, deployed_on, position)")
    .limit(5000);
  if (clientId) lq = lq.eq("client_id", clientId);
  const [{ data }, { data: links }] = await Promise.all([q, lq]);
  type Link = { bot_id: string; diagnostic_client_tasks: { id: string; name: string; status: ClientTask["status"]; deployed_on: string | null; position: number } | null };
  const tasksOf = new Map<string, NonNullable<Link["diagnostic_client_tasks"]>[]>();
  for (const l of (links ?? []) as unknown as Link[]) {
    if (l.diagnostic_client_tasks) tasksOf.set(l.bot_id, [...(tasksOf.get(l.bot_id) ?? []), l.diagnostic_client_tasks]);
  }
  const bots = ((data ?? []) as unknown as BotJoined[]).filter((b) => b.diagnostic_clients && (clientId || !b.diagnostic_clients.archived_at));
  const now = new Date();
  return Promise.all(
    bots.map(async (b) => {
      const { data: runRows } = await supabase
        .from("diagnostic_bot_runs")
        .select("ran_at, result, items, note")
        .eq("bot_id", b.id)
        .order("ran_at", { ascending: false })
        .limit(10000);
      const runs = (runRows ?? []) as BotRun[];
      const tasks = (tasksOf.get(b.id) ?? []).sort((x, y) => x.position - y.position);
      const deployed = tasks.filter((t) => t.status === "deployed").map((t) => t.deployed_on);
      return {
        bot: { ...b, hourly_rate: Number(b.hourly_rate) || 0 },
        client: { id: b.diagnostic_clients!.id, name: b.diagnostic_clients!.name },
        tasks: tasks.map(({ id, name, status, deployed_on }) => ({ id, name, status, deployed_on })),
        health: botHealth(b, deployed, runs, now),
        runsThisWeek: runsThisWeek(runs, now),
        runs: runs.length,
        recent: runs.slice(0, 10),
        lastRunAt: runs[0]?.ran_at ?? null,
      };
    })
  );
}

// ---- Proposals (0312) ----------------------------------------------

// Every version of every proposal to one client, newest first. System
// admins only (0312's rules).
export async function listProposals(clientId: string): Promise<ProposalRow[]> {
  const supabase = await db();
  const { data } = await supabase
    .from("diagnostic_proposals")
    .select(PROPOSAL_COLUMNS)
    .eq("client_id", clientId)
    .order("created_at", { ascending: false })
    .limit(200);
  return ((data ?? []) as ProposalRow[]).map((p) => ({ ...p, sections: isProposalSections(p.sections) ? p.sections : [] }));
}

export type ProposalBundle = { proposal: ProposalRow; versions: ProposalRow[]; client: ClientRow };

// One version, every version in its series (newest first), and its client.
export async function getProposal(id: string): Promise<ProposalBundle | null> {
  const supabase = await db();
  const { data } = await supabase.from("diagnostic_proposals").select(PROPOSAL_COLUMNS).eq("id", id).maybeSingle<ProposalRow>();
  if (!data) return null;
  const [{ data: versions }, { data: client }] = await Promise.all([
    supabase.from("diagnostic_proposals").select(PROPOSAL_COLUMNS).eq("series_id", data.series_id).order("version", { ascending: false }).limit(100),
    supabase.from("diagnostic_clients").select(CLIENT_COLUMNS).eq("id", data.client_id).maybeSingle<ClientRow>(),
  ]);
  if (!client) return null;
  const fix = (p: ProposalRow) => ({ ...p, sections: isProposalSections(p.sections) ? p.sections : [] });
  return { proposal: fix(data), versions: ((versions ?? []) as ProposalRow[]).map(fix), client };
}

export type PortalProposalListItem = { id: string; title: string; version: number; published_at: string; client_signed_at: string | null };

// The owner's published proposals, through portal_proposals() (0312):
// their own client's, addressed to their sign-in email.
export async function getPortalProposals(): Promise<PortalProposalListItem[]> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("portal_proposals");
  // Before 0312 reaches the instance the function is missing: no proposals.
  if (error || !Array.isArray(data)) return [];
  return data as PortalProposalListItem[];
}

export type PortalProposal = Omit<ProposalRow, "client_id" | "created_at" | "updated_at"> & { latest_id: string | null };

export async function getPortalProposal(id: string): Promise<PortalProposal | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const supabase = await db();
  const { data, error } = await supabase.rpc("portal_proposal", { p_id: id });
  if (error || !data || typeof data !== "object") return null;
  const p = data as PortalProposal;
  return { ...p, sections: isProposalSections(p.sections) ? p.sections : [] };
}

// ---- Hours Back leads (0337) ---------------------------------------
//
// From the public scorecard at /hours. Read as the signed-in system
// admin; RLS admits nobody else, and nobody off the primary instance.
export type HoursBackLead = {
  id: string;
  first_name: string;
  email: string;
  arrived_via: "link" | "kit";
  hours_a_week: number;
  hourly_value: number | null;
  top_tasks: string[];
  plan_seen_at: string | null;
  booking_clicked_at: string | null;
  kit_synced_at: string | null;
  created_at: string;
};

export async function listHoursBackLeads(limit = 200): Promise<HoursBackLead[]> {
  const { data, error } = await (await db())
    .from("hours_back_leads")
    .select("id, first_name, email, arrived_via, hours_a_week, hourly_value, top_tasks, plan_seen_at, booking_clicked_at, kit_synced_at, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Could not read Hours Back leads: ${error.message}`);
  return (data ?? []).map((r) => ({ ...r, hours_a_week: Number(r.hours_a_week) })) as HoursBackLead[];
}
