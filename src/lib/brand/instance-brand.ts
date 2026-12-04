import "server-only";

import { cache } from "react";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

// THE SOAR DEMO BRANDING SWITCH (Jason, 2026-12-04: "a temporary thing
// for a demo").
//
// instance_settings.brand (0339), flipped by a system admin on the
// Platform page of the instance. 'soar' shows the SOAR colours
// (brand/tokens-soar.css), the SOAR logo with "powered by AiMS-HQ" in
// the sidebar and on the sign-in pages, and calls Aimee "SOAR-In"
// (components/brand/SoarRename.tsx). Takes effect on the next page
// load.
//
// Read with service_role because the sign-in pages have no session,
// and instance_settings grants select only to authenticated.
//
// Temporary: when the demo is over, delete src/lib/brand,
// src/components/brand, brand/tokens-soar.css and its import,
// public/brand/soar-logo-white.png, the brand props that read it, and
// drop the column.

export type Brand = "aims" | "soar";

export function parseBrand(value: unknown): Brand {
  return value === "soar" ? "soar" : "aims";
}

// Fails to AiMS: a page is never broken over its colours, and an
// instance behind on migrations (no column yet) simply stays AiMS.
export const getInstanceBrand = cache(async (): Promise<Brand> => {
  try {
    const db = await createSupabaseAdminClient(getCurrentInstanceConfig());
    const { data, error } = await db
      .from("instance_settings")
      .select("brand")
      .maybeSingle<{ brand: string }>();
    if (error) return "aims";
    return parseBrand(data?.brand);
  } catch {
    return "aims";
  }
});
