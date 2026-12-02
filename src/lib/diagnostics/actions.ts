"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/current-user";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { CLIENT_SOURCES } from "./types";
import { BOT_CODE } from "./bots";

// Clients, their automation tasks and their bots: the writes. Allowed roles: system_admin, on
// every action (requireRole as courtesy; row security in 0294 is the
// boundary). Every write goes through the caller's own client, and
// checks rows affected rather than `error`, since a write that row
// security refuses on update matches nothing and returns no error.

export type DxResult = { ok: true; id?: string } | { ok: false; message: string };

const REFUSED: DxResult = { ok: false, message: "That didn't save. Reload the page and try again." };

async function caller() {
  await requireRole(["system_admin"]);
  return createSupabaseServerClient(getCurrentInstanceConfig());
}

function touched(clientId?: string) {
  revalidatePath("/diagnostics/clients");
  if (clientId) revalidatePath(`/diagnostics/clients/${clientId}`);
}

// ---- Field cleaning ------------------------------------------------

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function numberIn(v: unknown, lo: number, hi: number): number | null | "bad" {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n) || n < lo || n > hi) return "bad";
  return Math.round(n * 10) / 10;
}

function email(v: unknown): string | null | "bad" {
  const t = text(v, 320);
  if (!t) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t : "bad";
}

function isoDate(v: unknown): string | null | "bad" {
  const t = text(v, 10);
  if (!t) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(t) && !Number.isNaN(Date.parse(`${t}T00:00:00Z`)) ? t : "bad";
}

// ---- Clients -------------------------------------------------------

export type ClientInput = {
  name: string;
  owner_name?: string;
  owner_email?: string;
  industry?: string;
  employee_count?: string | number | null;
  city?: string;
  country?: string;
  source?: string;
  notes?: string;
};

function cleanClient(input: ClientInput): Record<string, unknown> | string {
  const name = text(input.name, 200);
  if (!name) return "Add the client's name.";
  const ownerEmail = email(input.owner_email);
  if (ownerEmail === "bad") return "That owner email doesn't look right.";
  const size = numberIn(input.employee_count, 1, 100000);
  if (size === "bad") return "Employees should be a whole number.";
  const country = input.country === "CA" || input.country === "US" ? input.country : null;
  const source = CLIENT_SOURCES.some((s) => s.value === input.source) ? input.source : null;
  return {
    name,
    owner_name: text(input.owner_name, 200),
    owner_email: ownerEmail,
    industry: text(input.industry, 200),
    employee_count: size == null ? null : Math.round(size),
    city: text(input.city, 200),
    country,
    source,
    notes: text(input.notes, 8000),
  };
}

export async function saveClientAction(id: string | null, input: ClientInput): Promise<DxResult> {
  const supabase = await caller();
  const row = cleanClient(input);
  if (typeof row === "string") return { ok: false, message: row };
  const q = id
    ? supabase.from("diagnostic_clients").update(row).eq("id", id).select("id")
    : supabase.from("diagnostic_clients").insert(row).select("id");
  const { data, error } = await q;
  if (error || !data?.length) return REFUSED;
  touched(data[0].id);
  return { ok: true, id: data[0].id };
}

export async function setClientArchivedAction(id: string, archived: boolean): Promise<DxResult> {
  const supabase = await caller();
  const { data } = await supabase
    .from("diagnostic_clients")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("id", id)
    .select("id");
  if (!data?.length) return REFUSED;
  touched(id);
  return { ok: true };
}

// ---- Automation tasks (0334) ---------------------------------------

export type ClientTaskStatus = "requirements" | "building" | "deployed";
const CLIENT_TASK_STATUSES: ClientTaskStatus[] = ["requirements", "building", "deployed"];

export type ClientTaskInput = {
  name: string;
  who?: string;
  category?: string;
  hours_saved?: string | number | null;
  status?: string;
  deployed_on?: string;
  // Every bot that does this task; the links are replaced with these.
  bot_ids?: string[];
};

const today = () => new Date().toISOString().slice(0, 10);

// Saves one task, and which bots do it. Deployed needs a day it started
// saving: today, unless one is given. Leaving Deployed clears it.
export async function saveClientTaskAction(clientId: string, id: string | null, input: ClientTaskInput): Promise<DxResult> {
  const supabase = await caller();
  const name = text(input.name, 300);
  if (!name) return { ok: false, message: "Name the task." };
  const status = (input.status ?? "requirements") as ClientTaskStatus;
  if (!CLIENT_TASK_STATUSES.includes(status)) return { ok: false, message: "Choose a status." };
  const hours = numberIn(input.hours_saved, 0, 1000);
  if (hours === "bad") return { ok: false, message: "Hours saved a week should be a number from 0 to 1000." };
  const deployed = isoDate(input.deployed_on);
  if (deployed === "bad") return { ok: false, message: "That date doesn't look right." };
  const row = {
    name,
    who: text(input.who, 200),
    category: text(input.category, 120),
    hours_saved: hours ?? 0,
    status,
    deployed_on: status === "deployed" ? deployed ?? today() : null,
  };
  let taskId = id;
  if (id) {
    const { data } = await supabase.from("diagnostic_client_tasks").update(row).eq("id", id).eq("client_id", clientId).select("id");
    if (!data?.length) return REFUSED;
  } else {
    const { data: last } = await supabase
      .from("diagnostic_client_tasks")
      .select("position")
      .eq("client_id", clientId)
      .order("position", { ascending: false })
      .limit(1)
      .maybeSingle<{ position: number }>();
    const { data } = await supabase
      .from("diagnostic_client_tasks")
      .insert({ ...row, client_id: clientId, position: (last?.position ?? 0) + 1 })
      .select("id");
    if (!data?.length) return REFUSED;
    taskId = data[0].id;
  }
  if (input.bot_ids) {
    const linked = await replaceLinks(supabase, clientId, "task_id", taskId!, "bot_id", input.bot_ids);
    if (!linked) return { ok: false, message: "The task is saved. Its bots aren't. Try again." };
  }
  touched(clientId);
  revalidatePath("/diagnostics/bots");
  return { ok: true, id: taskId! };
}

// Removes a task. Its bots stay; they just stop doing it.
export async function deleteClientTaskAction(clientId: string, id: string): Promise<DxResult> {
  const supabase = await caller();
  const { data } = await supabase.from("diagnostic_client_tasks").delete().eq("id", id).eq("client_id", clientId).select("id");
  if (!data?.length) return REFUSED;
  touched(clientId);
  revalidatePath("/diagnostics/bots");
  return { ok: true };
}

// The tasks in the order given (drag to reorder).
export async function reorderClientTasksAction(clientId: string, ids: string[]): Promise<DxResult> {
  const supabase = await caller();
  const results = await Promise.all(
    ids.slice(0, 1000).map((id, i) => supabase.from("diagnostic_client_tasks").update({ position: i + 1 }).eq("id", id).eq("client_id", clientId).select("id"))
  );
  if (results.some((r) => !r.data?.length)) return REFUSED;
  touched(clientId);
  return { ok: true };
}

type Db = Awaited<ReturnType<typeof caller>>;

// Makes one side's links exactly `want`: deletes the rest, adds the new.
async function replaceLinks(supabase: Db, clientId: string, side: "task_id" | "bot_id", id: string, other: "task_id" | "bot_id", want: string[]): Promise<boolean> {
  const unique = [...new Set(want.filter((x) => typeof x === "string" && x))].slice(0, 200);
  const { data: have, error } = await supabase.from("diagnostic_bot_tasks").select("bot_id, task_id").eq(side, id).eq("client_id", clientId);
  if (error) return false;
  const current = new Set(((have ?? []) as Array<Record<"bot_id" | "task_id", string>>).map((l) => l[other]));
  const remove = [...current].filter((x) => !unique.includes(x));
  const add = unique.filter((x) => !current.has(x));
  if (remove.length) {
    const { error: e } = await supabase.from("diagnostic_bot_tasks").delete().eq(side, id).eq("client_id", clientId).in(other, remove);
    if (e) return false;
  }
  if (add.length) {
    const { error: e } = await supabase.from("diagnostic_bot_tasks").insert(add.map((x) => ({ [side]: id, [other]: x, client_id: clientId })));
    if (e) return false;
  }
  return true;
}

// ---- Bots (0308, simplified in 0334) -------------------------------

export type BotInput = {
  name: string;
  code: string;
  run_every?: string;
  hourly_rate?: string | number | null;
  currency?: string;
  // Every task this bot does; the links are replaced with these.
  task_ids?: string[];
};

const RUN_EVERY = ["day", "week", "month", "quarter"];

export async function saveBotAction(clientId: string, id: string | null, input: BotInput): Promise<DxResult> {
  const supabase = await caller();
  const name = (input.name ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 100) return { ok: false, message: "Give the bot a name, up to 100 characters." };
  const code = (input.code ?? "").trim().toLowerCase();
  if (code.length < 3 || code.length > 60 || !BOT_CODE.test(code)) {
    return { ok: false, message: "A bot code is 3 to 60 lower case letters and digits, joined by hyphens." };
  }
  const every = input.run_every ?? "week";
  if (!RUN_EVERY.includes(every)) return { ok: false, message: "Choose how often it should run at least." };
  const rate = numberIn(typeof input.hourly_rate === "string" ? input.hourly_rate.replace(/^\$/, "") : input.hourly_rate, 0, 100000);
  if (rate === "bad") return { ok: false, message: "The hourly rate should be a number, like 50." };
  // kind stays 'triggered' with no safety net: the old schedule columns
  // (0308) are no longer read, and that pair satisfies their checks.
  const row = { name, code, run_every: every, hourly_rate: rate ?? 0, currency: input.currency === "USD" ? "USD" : "CAD" };
  let botId = id;
  if (id) {
    const { data, error } = await supabase.from("diagnostic_bots").update(row).eq("id", id).eq("client_id", clientId).select("id");
    if (error?.code === "23505") return { ok: false, message: "Another bot already has that code." };
    if (!data?.length) return REFUSED;
  } else {
    const { data, error } = await supabase.from("diagnostic_bots").insert({ ...row, kind: "triggered", client_id: clientId }).select("id");
    if (error?.code === "23505") return { ok: false, message: "Another bot already has that code." };
    if (!data?.length) return REFUSED;
    botId = data[0].id;
  }
  if (input.task_ids) {
    const linked = await replaceLinks(supabase, clientId, "bot_id", botId!, "task_id", input.task_ids);
    if (!linked) return { ok: false, message: "The bot is saved. Its tasks aren't. Try again." };
  }
  touched(clientId);
  revalidatePath("/diagnostics/bots");
  return { ok: true, id: botId! };
}

// Removes a bot and every run it reported. Its tasks stay.
export async function deleteBotAction(clientId: string, botId: string): Promise<DxResult> {
  const supabase = await caller();
  const { data } = await supabase.from("diagnostic_bots").delete().eq("id", botId).eq("client_id", clientId).select("id");
  if (!data?.length) return REFUSED;
  touched(clientId);
  revalidatePath("/diagnostics/bots");
  return { ok: true };
}

