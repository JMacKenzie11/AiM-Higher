import "server-only";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ClassroomAttachment } from "./types";
import { getCurrentInstanceConfig } from "@/lib/instances/current";

// A section's files, for the people reading it.
//
// Who may have a file is decided by ONE thing: whether RLS lets them
// read its classroom_attachments row, which follows the section
// (published, and a company with the Classroom, or a portfolio admin,
// or a system admin). The storage policy (0120) is narrower: it knows
// only a profile's own company_id, so it would refuse a portfolio
// admin a file on a lesson they can read. So the row is always read as
// the caller, and only then is that row's path signed with the service
// role. Never sign a path that did not come from a caller-scoped read.

const BUCKET = "classroom-attachments";

// Signed at the click, not when the page renders, so a lesson left
// open all afternoon still downloads. The link only has to survive the
// redirect that follows it.
const SIGNED_URL_TTL_SECONDS = 60;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listAttachments(
  trainingId: string
): Promise<ClassroomAttachment[]> {
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data } = await supabase
    .from("classroom_attachments")
    .select("*")
    .eq("training_id", trainingId)
    .order("sort_order");
  return (data ?? []) as ClassroomAttachment[];
}

export function attachmentHref(id: string): string {
  return `/api/classroom/attachments/${id}`;
}

// Null when there is no such file or the caller may not read it. The
// two are deliberately indistinguishable.
export async function signAttachmentDownload(
  id: string
): Promise<string | null> {
  if (!UUID_RE.test(id)) return null;

  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data: att } = await supabase
    .from("classroom_attachments")
    .select("file_name, storage_path")
    .eq("id", id)
    .maybeSingle<Pick<ClassroomAttachment, "file_name" | "storage_path">>();
  if (!att) return null;

  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  const { data } = await admin.storage
    .from(BUCKET)
    .createSignedUrl(att.storage_path, SIGNED_URL_TTL_SECONDS, {
      download: att.file_name,
    });
  return data?.signedUrl ?? null;
}
