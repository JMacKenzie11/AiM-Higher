import type { SupabaseClient } from "@supabase/supabase-js";

import {
  COMPANY_FEATURES,
  VALID_COMPANY_FEATURES,
} from "@/lib/companies/features";
import type { Company } from "@/lib/types";

// Creating a company, as data work, with every decision inside.
//
// Extracted from createCompanyAction so the provisioning CLI can build
// a new instance's first company through the same code rather than a
// second implementation that drifts. The action keeps what only it can
// do — authorization, redirects, cache revalidation — and calls this
// for the rest.
//
// THE BOUNDARY IS THE POINT. Callers supply true inputs only —
// things a human actually chose. That a Visionary and an Integrator
// exist, that a quarter covering today is open, what a valid feature
// name is: decided here, not expressible by a caller, and impossible
// to forget.
//
// Features are the one input that is genuinely a choice: the create
// form has a checkbox per feature and a system_admin picks them. So
// they are accepted, and the rule is still enforced here rather than
// by the caller — the set is validated against the catalogue, an empty
// or all-invalid set is refused rather than producing a featureless
// company, and omitting the field gets the defaults. A caller cannot
// half-configure a company because there is no way to express one.
//
// That matters more than it looks. A company missing its default
// quarter cannot accept a commitment; one missing its chart roots
// cannot open the org chart. Both are silent until someone tries.

// The features a company starts with. Marked on the catalogue entries
// rather than listed here, so adding a feature is one edit.
export function defaultFeatures(): string[] {
  return COMPANY_FEATURES.filter((f) => f.defaultOnCreate).map((f) => f.value);
}

// Defaults nobody can untick: hidden from the create and settings
// forms, so their checkboxes never send them, and still every
// company's (Execution Platform, Classroom). Added to whatever set a
// caller supplies, and never removed by setCompanyFeaturesAction.
export function alwaysOnFeatures(): string[] {
  return COMPANY_FEATURES.filter((f) => f.defaultOnCreate && f.hidden).map(
    (f) => f.value
  );
}

export const DEFAULT_TIMEZONE = "America/Anchorage";

export type CreateCompanyInput = {
  name: string;
  // All optional, all genuinely someone's input.
  timezone?: string | null;
  industry?: string | null;
  // Omit to get defaultFeatures(). Supply only what a human chose;
  // invalid names are dropped and an empty result is refused.
  features?: readonly string[];
};

export type CreateCompanyResult =
  | { ok: true; company: Company; features: string[] }
  | { ok: false; message: string };

// Takes a SupabaseClient rather than a narrowed structural type. Both
// callers already have one — the action its request-scoped server
// client, the provisioning CLI a service-role client for the new
// instance — and the alternative was a hand-written shape full of
// casts that described the query builder worse than its own types do.
export async function createCompany(
  db: SupabaseClient,
  input: CreateCompanyInput
): Promise<CreateCompanyResult> {
  const name = input.name.trim();
  if (!name) return { ok: false, message: "Give the company a name." };

  const timezone = (input.timezone ?? "").trim() || DEFAULT_TIMEZONE;
  const industryRaw = (input.industry ?? "").trim();
  const industry = industryRaw.length > 0 ? industryRaw : null;

  // Validated here, before anything is written, so a company row can
  // never exist alongside a feature set that was silently emptied.
  // The always-on defaults are added to a chosen set, since the form
  // has no checkbox for them; with them in, an empty choice still
  // makes a company with the platform.
  const features =
    input.features === undefined
      ? defaultFeatures()
      : [
          ...new Set([
            ...alwaysOnFeatures(),
            ...input.features.map((f) => f.trim()),
          ]),
        ].filter((f) => VALID_COMPANY_FEATURES.has(f));
  if (features.length === 0) {
    return { ok: false, message: "Pick at least one feature." };
  }

  const { data, error } = await db
    .from("companies")
    .insert({ name, timezone, industry })
    .select("*")
    .single<Company>();

  if (error || !data) {
    return { ok: false, message: "Couldn't create that company." };
  }
  const company = data;

  // ---- Features -----------------------------------------------
  //
  // An upsert that ignores duplicates, not a plain insert: 0346's
  // trigger has already given the new company Classroom and External
  // Measures by the time this runs, and a plain insert of either would
  // fail on the primary key. ON CONFLICT DO NOTHING needs only the
  // insert policy.
  const { error: featuresError } = await db
    .from("company_features")
    .upsert(
      features.map((feature) => ({ company_id: company.id, feature })),
      { onConflict: "company_id,feature", ignoreDuplicates: true }
    );
  if (featuresError) {
    return {
      ok: false,
      message:
        "Company created, but its features didn't save. Open its settings and set them.",
    };
  }

  // ---- Chart roots and opening quarter ------------------------
  //
  // Seeded by a SECURITY DEFINER database function rather than by two
  // inserts from here, and the reason is a permissions one rather
  // than a tidiness one.
  //
  // `functions` and `quarters` are CONTENT tables. portfolio_admin
  // may create a company and may never write content, and those two
  // sentences are only compatible if creating a company does not
  // require content INSERT rights. Doing the seeding under the
  // caller's identity would have forced a portfolio_admin write
  // policy onto two content tables to make the button work — a grant
  // that then sits there for every other purpose, which is exactly
  // what the closed list in 0192 exists to prevent.
  //
  // seed_company_roots decides for itself who may call it
  // (system_admin, portfolio_admin, or the service role, which is
  // provisioning and the seed scripts) and refuses a company that
  // already has functions. Every caller reaches it the same way; no
  // branch on role here.
  //
  // Best-effort, as the quarter seed always was: a company with no
  // chart roots is recoverable by hand, and failing the whole create
  // would leave a company row behind anyway.
  const { error: seedError } = await db.rpc("seed_company_roots", {
    p_company_id: company.id,
  });
  if (seedError) {
    console.error("createCompany: seed_company_roots failed", {
      companyId: company.id,
      supabaseError: seedError,
    });
  }

  return { ok: true, company, features };
}
