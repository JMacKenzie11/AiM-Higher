import "server-only";

// KIT (kit.com, formerly ConvertKit) sends the emails; AiMS HQ keeps the
// answers. Every call here is best effort: a lead is saved whether or
// not Kit answers, and kit_synced_at on the lead says whether it did.
//
// Settings (Vercel environment, production only):
//   KIT_API_KEY                      a Kit v4 API key
//   KIT_HOURS_BACK_STARTED_TAG_ID    tag added when someone starts
//   KIT_HOURS_BACK_FINISHED_TAG_ID   tag added when they reach their plan
// Custom fields (create them in Kit with exactly these keys):
//   hours_back_hours, hours_back_yearly_cost, hours_back_top_tasks,
//   hours_back_results_link
// With no API key, nothing is sent and the tool still works.

const BASE = "https://api.kit.com/v4";
const TIMEOUT_MS = 6000;

export type KitFields = Partial<
  Record<"hours_back_hours" | "hours_back_yearly_cost" | "hours_back_top_tasks" | "hours_back_results_link", string>
>;

function apiKey(): string | null {
  return process.env.KIT_API_KEY?.trim() || null;
}

export function kitEnabled(): boolean {
  return apiKey() !== null;
}

async function kit(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<unknown> {
  const key = apiKey();
  if (!key) throw new Error("Kit is not set up");
  const res = await fetch(BASE + path, {
    method: init.method,
    headers: { "X-Kit-Api-Key": key, Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Kit ${init.method} ${path.split("?")[0]} answered ${res.status}`);
  return res.status === 204 ? null : res.json();
}

// Creates the subscriber, or updates the name and fields of one Kit
// already has. Returns Kit's id for them.
export async function upsertSubscriber(input: { email: string; firstName: string; fields?: KitFields }): Promise<string | null> {
  const data = (await kit("/subscribers", {
    method: "POST",
    body: { email_address: input.email, first_name: input.firstName, fields: input.fields ?? {} },
  })) as { subscriber?: { id?: number | string } } | null;
  const id = data?.subscriber?.id;
  return id === undefined ? null : String(id);
}

export async function tagSubscriber(tagId: string | undefined, email: string): Promise<void> {
  const tag = tagId?.trim();
  if (!tag || !/^\d+$/.test(tag)) return;
  await kit(`/tags/${tag}/subscribers`, { method: "POST", body: { email_address: email } });
}

// Someone arriving from a Kit email: is this address on the list, and
// under what first name? Null when it is not, or when Kit cannot say.
export async function findSubscriber(email: string): Promise<{ firstName: string } | null> {
  if (!kitEnabled()) return null;
  try {
    const data = (await kit(`/subscribers?email_address=${encodeURIComponent(email)}&status=active`, { method: "GET" })) as {
      subscribers?: { first_name?: string | null; email_address?: string }[];
    } | null;
    const hit = data?.subscribers?.find((s) => s.email_address?.toLowerCase() === email.toLowerCase());
    return hit ? { firstName: (hit.first_name ?? "").trim() } : null;
  } catch {
    return null;
  }
}
