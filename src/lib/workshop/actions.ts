"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/auth/current-user";
import { canUseSoarIn } from "@/lib/workshop/access";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { extractTranscript } from "@/lib/transcripts/extract";
import { getCompanyBasics } from "@/lib/companies/basics";
import { createPracticeConversation } from "@/lib/practices/create";
import { canDeleteDesign, getWorkshopDesign, listTranscripts } from "./service";
import { briefInMessage, isWorkshopPhase, type StoredBrief } from "./phases";
import { SOAR_IN_AGENT_ID } from "./agent";
import { MAX_TRANSCRIPTS, MAX_TRANSCRIPT_BYTES, MAX_TRANSCRIPT_CHARS } from "./limits";

// SOAR-In's server actions (0332). Every write goes through the caller's
// own client, so the 0332 rules decide as well as the checks here: a
// system admin or the company's coach (canUseSoarIn: company admins are
// held back for now, though the 0332 rules admit them).

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function mimeFor(name: string): string | null {
  if (/\.txt$/i.test(name)) return "text/plain";
  if (/\.vtt$/i.test(name)) return "text/vtt";
  if (/\.docx$/i.test(name)) return DOCX;
  return null;
}

async function db() {
  return createSupabaseServerClient(getCurrentInstanceConfig());
}

// Design the workshop: a new design for the scoped company, then its page.
export async function createWorkshopDesignAction(): Promise<void> {
  const session = await requireProfile();
  const companyId = await getEffectiveCompanyId(session);
  if (!companyId || !canUseSoarIn(session.profile, companyId)) redirect("/scorecard");
  const company = await getCompanyBasics(companyId);
  const supabase = await db();
  const { data, error } = await supabase
    .from("workshop_designs")
    .insert({
      company_id: companyId,
      title: `${company?.name ?? "Your"} Strategic Planning Workshop`,
      created_by: session.profile.id,
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) redirect("/scorecard?workshop=failed");
  revalidatePath("/scorecard");
  redirect(`/workshop/${data.id}`);
}

export type TranscriptUploadState = { ok: boolean; message: string } | null;

export async function addWorkshopTranscriptsAction(
  _prev: TranscriptUploadState,
  form: FormData
): Promise<TranscriptUploadState> {
  const session = await requireProfile();
  const designId = String(form.get("design_id") ?? "");
  const supabase = await db();
  const design = await getWorkshopDesign(supabase, designId);
  if (!design || !canUseSoarIn(session.profile, design.companyId)) {
    return { ok: false, message: "You can't add transcripts to this workshop." };
  }
  const files = form.getAll("transcripts").filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) return { ok: false, message: "Choose a transcript file first." };
  const already = (await listTranscripts(supabase, designId)).length;
  if (already + files.length > MAX_TRANSCRIPTS) {
    return { ok: false, message: `A workshop holds up to ${MAX_TRANSCRIPTS} transcripts. Remove one first.` };
  }
  const added: string[] = [];
  const cut: string[] = [];
  for (const file of files) {
    const mimeType = mimeFor(file.name);
    if (!mimeType) return { ok: false, message: `${file.name}: upload a .docx, .txt or .vtt file.` };
    if (file.size > MAX_TRANSCRIPT_BYTES) return { ok: false, message: `${file.name} is over 4 MB.` };
    let text: string;
    try {
      text = (await extractTranscript({ buffer: Buffer.from(await file.arrayBuffer()), mimeType, name: file.name })).text;
    } catch {
      return { ok: false, message: `${file.name} couldn't be read. Check it is a .docx, .txt or .vtt transcript.` };
    }
    if (!text) return { ok: false, message: `${file.name} has no text in it.` };
    if (text.length > MAX_TRANSCRIPT_CHARS) {
      text = text.slice(0, MAX_TRANSCRIPT_CHARS);
      cut.push(file.name);
    }
    const { error } = await supabase.from("workshop_design_transcripts").insert({
      design_id: designId,
      company_id: design.companyId,
      file_name: file.name.slice(0, 255),
      body: text,
      added_by: session.profile.id,
    });
    if (error) return { ok: false, message: `${file.name} couldn't be saved. Try again.` };
    added.push(file.name);
  }
  revalidatePath(`/workshop/${designId}`);
  const note = cut.length ? ` ${cut.join(", ")} was long, so SOAR-In reads its first ${MAX_TRANSCRIPT_CHARS.toLocaleString()} characters.` : "";
  return { ok: true, message: `Added ${added.length === 1 ? added[0] : `${added.length} transcripts`}.${note}` };
}

export async function removeWorkshopTranscriptAction(form: FormData): Promise<void> {
  const session = await requireProfile();
  const designId = String(form.get("design_id") ?? "");
  const transcriptId = String(form.get("transcript_id") ?? "");
  const supabase = await db();
  const design = await getWorkshopDesign(supabase, designId);
  if (!design || !canUseSoarIn(session.profile, design.companyId)) return;
  await supabase.from("workshop_design_transcripts").delete().eq("id", transcriptId).eq("design_id", designId);
  revalidatePath(`/workshop/${designId}`);
}

// Start a phase: a SOAR-In conversation pinned to this design and phase.
// Its first reply is generated, from the transcripts and the company.
export async function startWorkshopPhaseAction(form: FormData): Promise<void> {
  const session = await requireProfile();
  const designId = String(form.get("design_id") ?? "");
  const phase = String(form.get("phase") ?? "");
  if (!isWorkshopPhase(phase)) redirect(`/workshop/${designId}`);
  const supabase = await db();
  const design = await getWorkshopDesign(supabase, designId);
  if (!design || !canUseSoarIn(session.profile, design.companyId)) redirect("/scorecard");
  const created = await createPracticeConversation(SOAR_IN_AGENT_ID, {
    companyId: design.companyId,
    workshopDesignId: designId,
    workshopPhase: phase,
  });
  if (!created.ok) redirect(`/workshop/${designId}?start=failed`);
  await supabase
    .from("coaching_conversations")
    .update({ title: `${design.title}: ${phase[0].toUpperCase()}${phase.slice(1)}` })
    .eq("id", created.item.id);
  redirect(`/workshop/${designId}`);
}

export type ConfirmBriefResult = { ok: true; designId: string } | { ok: false; message: string };

// Confirm the brief the agent wrote: read back from the saved message on
// the server (never from the browser), in a SOAR-In conversation pinned
// to a design this person can write.
export async function confirmWorkshopBriefAction(input: {
  conversationId: string;
  messageId: string;
}): Promise<ConfirmBriefResult> {
  const session = await requireProfile();
  const supabase = await db();
  const { data: convo } = await supabase
    .from("coaching_conversations")
    .select("id, created_by, workshop_design_id, workshop_phase")
    .eq("id", input.conversationId)
    .maybeSingle<{ id: string; created_by: string; workshop_design_id: string | null; workshop_phase: string | null }>();
  if (!convo?.workshop_design_id || convo.workshop_phase !== "initiate") {
    return { ok: false, message: "This conversation isn't part of a workshop design." };
  }
  const { data: msg } = await supabase
    .from("coaching_messages")
    .select("content, role")
    .eq("id", input.messageId)
    .eq("conversation_id", convo.id)
    .maybeSingle<{ content: string; role: string }>();
  const brief = msg && msg.role === "assistant" ? briefInMessage(msg.content) : null;
  if (!brief) return { ok: false, message: "That brief couldn't be read. Ask SOAR-In to write it again." };
  const design = await getWorkshopDesign(supabase, convo.workshop_design_id);
  if (!design || !canUseSoarIn(session.profile, design.companyId)) {
    return { ok: false, message: "You can't change this workshop design." };
  }
  const stored: StoredBrief = { ...brief, confirmedAt: new Date().toISOString(), confirmedBy: session.profile.id };
  const { data, error } = await supabase
    .from("workshop_designs")
    .update({ briefs: { ...design.briefs, initiate: stored }, updated_at: new Date().toISOString() })
    .eq("id", design.id)
    .select("id");
  if (error || !data || data.length === 0) return { ok: false, message: "Couldn't save. Try again." };
  revalidatePath(`/workshop/${design.id}`);
  revalidatePath("/scorecard");
  return { ok: true, designId: design.id };
}

// Whether a brief card's brief is the one confirmed on its design.
export async function workshopBriefStateAction(input: {
  conversationId: string;
  messageId: string;
}): Promise<{ confirmed: boolean; canConfirm: boolean } | null> {
  const session = await requireProfile();
  const supabase = await db();
  const { data: convo } = await supabase
    .from("coaching_conversations")
    .select("workshop_design_id")
    .eq("id", input.conversationId)
    .maybeSingle<{ workshop_design_id: string | null }>();
  if (!convo?.workshop_design_id) return null;
  const [design, msg] = await Promise.all([
    getWorkshopDesign(supabase, convo.workshop_design_id),
    supabase.from("coaching_messages").select("content").eq("id", input.messageId).maybeSingle<{ content: string }>(),
  ]);
  if (!design) return null;
  const brief = msg.data ? briefInMessage(msg.data.content) : null;
  const saved = design.briefs.initiate;
  const confirmed = Boolean(
    brief && saved && saved.why === brief.why && saved.what === brief.what && saved.affirmativeTask === brief.affirmativeTask && saved.who === brief.who
  );
  return { confirmed, canConfirm: canUseSoarIn(session.profile, design.companyId) };
}

// Archive a design, or bring one back (0333). Archived, it leaves the
// lists and step 3 of the process; its briefs still carry forward.
export async function archiveWorkshopDesignAction(form: FormData): Promise<void> {
  const session = await requireProfile();
  const designId = String(form.get("design_id") ?? "");
  const restore = form.get("restore") === "1";
  const back = String(form.get("back") ?? "");
  const supabase = await db();
  const design = await getWorkshopDesign(supabase, designId);
  if (!design || !canUseSoarIn(session.profile, design.companyId)) redirect("/scorecard");
  await supabase
    .from("workshop_designs")
    .update({ archived_at: restore ? null : new Date().toISOString() })
    .eq("id", designId);
  revalidatePath("/scorecard");
  revalidatePath(`/workshop/${designId}`);
  // Archiving the design you are on takes you back to AiMS Implementation.
  if (!restore && back === designId) redirect("/scorecard");
  if (back && back !== designId) revalidatePath(`/workshop/${back}`);
}

// Delete a design with nothing confirmed in it (0333; the rule refuses
// any other). Its transcripts go with it.
export async function deleteWorkshopDesignAction(form: FormData): Promise<void> {
  const session = await requireProfile();
  const designId = String(form.get("design_id") ?? "");
  const back = String(form.get("back") ?? "");
  const supabase = await db();
  const design = await getWorkshopDesign(supabase, designId);
  if (!design || !canUseSoarIn(session.profile, design.companyId)) redirect("/scorecard");
  if (!canDeleteDesign(design)) redirect(`/workshop/${designId}?delete=refused`);
  await supabase.from("workshop_designs").delete().eq("id", designId);
  revalidatePath("/scorecard");
  if (back === designId || !back) redirect("/scorecard");
  revalidatePath(`/workshop/${back}`);
}
