"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/current-user";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Brand } from "./instance-brand";

// Flip this instance's branding (0339). Write rule: system_admin only,
// checked here; the write is service_role because authenticated holds
// select only on instance_settings.
export async function setInstanceBrandAction(
  brand: Brand,
): Promise<{ ok: boolean; message: string }> {
  await requireRole(["system_admin"]);
  if (brand !== "aims" && brand !== "soar") {
    return { ok: false, message: "Unknown branding." };
  }
  const db = await createSupabaseAdminClient(getCurrentInstanceConfig());
  const { error } = await db
    .from("instance_settings")
    .update({ brand, updated_at: new Date().toISOString() })
    .eq("singleton", true);
  if (error) return { ok: false, message: "Could not change the branding. Try again." };
  revalidatePath("/", "layout");
  return { ok: true, message: brand === "soar" ? "SOAR branding is on." : "AiMS branding is back." };
}
