import "server-only";
import type { createSupabaseServerClient } from "@/lib/supabase/server";
import type { StoredBrief, WorkshopPhase } from "./phases";

type Db = Awaited<ReturnType<typeof createSupabaseServerClient>>;

// SOAR-In workshop designs (0332), read through the caller's own client:
// the read rules admit a system admin, the company's admin and its coach,
// and nobody else. An instance 0332 has not reached answers with an
// error, which reads here as "no design".

export type WorkshopDesign = {
  id: string;
  companyId: string;
  title: string;
  briefs: Partial<Record<WorkshopPhase, StoredBrief>>;
  createdBy: string | null;
  createdAt: string;
  // Set when archived (0333): hidden from lists, briefs still carried forward.
  archivedAt: string | null;
};

export type WorkshopTranscript = { id: string; fileName: string; chars: number; createdAt: string };

type DesignRow = {
  id: string;
  company_id: string;
  title: string;
  briefs: Record<string, StoredBrief> | null;
  created_by: string | null;
  created_at: string;
  archived_at: string | null;
};

const DESIGN_COLUMNS = "id, company_id, title, briefs, created_by, created_at, archived_at";

function fromRow(r: DesignRow): WorkshopDesign {
  return {
    id: r.id,
    companyId: r.company_id,
    title: r.title,
    briefs: (r.briefs ?? {}) as WorkshopDesign["briefs"],
    createdBy: r.created_by,
    createdAt: r.created_at,
    archivedAt: r.archived_at ?? null,
  };
}

export async function getWorkshopDesign(db: Db, id: string): Promise<WorkshopDesign | null> {
  const { data, error } = await db.from("workshop_designs").select(DESIGN_COLUMNS).eq("id", id).maybeSingle<DesignRow>();
  return error || !data ? null : fromRow(data);
}

// The company's newest design that is not archived (0333): the one step
// 3 of the process continues.
export async function latestWorkshopDesign(db: Db, companyId: string): Promise<WorkshopDesign | null> {
  const { data, error } = await db
    .from("workshop_designs")
    .select(DESIGN_COLUMNS)
    .eq("company_id", companyId)
    .is("archived_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<DesignRow>();
  return error || !data ? null : fromRow(data);
}

// Every design the company has, newest first, archived ones included
// (each carries archivedAt): the workshop page lists the others.
export async function listWorkshopDesigns(db: Db, companyId: string): Promise<WorkshopDesign[]> {
  const { data, error } = await db
    .from("workshop_designs")
    .select(DESIGN_COLUMNS)
    .eq("company_id", companyId)
    .order("created_at", { ascending: false })
    .limit(50);
  return error ? [] : ((data ?? []) as DesignRow[]).map(fromRow);
}

// A design is the one to carry on with until it is six months old;
// after that, step 3 offers a new one first (Jason, 2026-11-29: a company
// planning again a year or two on starts a new design).
export const FRESH_DESIGN_DAYS = 180;
export function isFreshDesign(design: WorkshopDesign, now = new Date()): boolean {
  return now.getTime() - Date.parse(design.createdAt) < FRESH_DESIGN_DAYS * 86400000;
}

export async function listTranscripts(db: Db, designId: string): Promise<WorkshopTranscript[]> {
  const { data } = await db
    .from("workshop_design_transcripts")
    .select("id, file_name, body, created_at")
    .eq("design_id", designId)
    .order("created_at", { ascending: true });
  return ((data ?? []) as Array<{ id: string; file_name: string; body: string; created_at: string }>).map((t) => ({
    id: t.id,
    fileName: t.file_name,
    chars: t.body.length,
    createdAt: t.created_at,
  }));
}

// The phase conversation, newest first: the one the tab opens.
export async function phaseConversationId(db: Db, designId: string, phase: WorkshopPhase, profileId: string): Promise<string | null> {
  const { data } = await db
    .from("coaching_conversations")
    .select("id")
    .eq("workshop_design_id", designId)
    .eq("workshop_phase", phase)
    .eq("created_by", profileId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string }>();
  return data?.id ?? null;
}

// What SOAR-In reads for a design, every turn, in its system prompt (so
// the prompt cache carries the transcripts rather than every message).
export async function workshopPromptBlock(db: Db, designId: string): Promise<string> {
  const [design, transcripts] = await Promise.all([
    getWorkshopDesign(db, designId),
    db
      .from("workshop_design_transcripts")
      .select("file_name, body, created_at")
      .eq("design_id", designId)
      .order("created_at", { ascending: true }),
  ]);
  if (!design) return "";
  // The last workshop before this one with a confirmed brief, so a
  // company planning again starts from what it agreed last time.
  const { data: earlier } = await db
    .from("workshop_designs")
    .select(DESIGN_COLUMNS)
    .eq("company_id", design.companyId)
    .lt("created_at", design.createdAt)
    .order("created_at", { ascending: false })
    .limit(10);
  const previous = ((earlier ?? []) as DesignRow[]).map(fromRow).find((d) => d.briefs.initiate);
  const rows = (transcripts.data ?? []) as Array<{ file_name: string; body: string; created_at: string }>;
  const parts: string[] = [`<workshop_design title="${design.title.replace(/"/g, "'")}">`];
  if (previous?.briefs.initiate) {
    const b = previous.briefs.initiate;
    parts.push(
      `<previous_workshop title="${previous.title.replace(/"/g, "'")}" started="${previous.createdAt.slice(0, 10)}">\nWHY: ${b.why}\nWHAT: ${b.what}\nAFFIRMATIVE TASK: ${b.affirmativeTask}\nWHO: ${b.who}\n</previous_workshop>`
    );
  }
  const initiate = design.briefs.initiate;
  if (initiate) {
    parts.push(
      `<confirmed_brief phase="initiate">\nWHY: ${initiate.why}\nWHAT: ${initiate.what}\nAFFIRMATIVE TASK: ${initiate.affirmativeTask}\nWHO: ${initiate.who}\nIMPORTANT CONTEXT: ${initiate.context}\n</confirmed_brief>`
    );
  }
  if (rows.length === 0) {
    parts.push("<design_call_transcripts>None uploaded.</design_call_transcripts>");
  } else {
    for (const t of rows) {
      parts.push(
        `<design_call_transcript file="${t.file_name.replace(/"/g, "'")}" added="${t.created_at.slice(0, 10)}">\n${t.body}\n</design_call_transcript>`
      );
    }
  }
  parts.push("</workshop_design>");
  return parts.join("\n\n");
}

// Only a design with nothing confirmed can be deleted (0333's rule says
// the same); one with a confirmed brief can be archived.
export function canDeleteDesign(design: Pick<WorkshopDesign, "briefs">): boolean {
  return Object.keys(design.briefs).length === 0;
}

// How many of the five phases have a confirmed brief.
export function confirmedPhases(design: Pick<WorkshopDesign, "briefs">): number {
  return Object.keys(design.briefs).length;
}
