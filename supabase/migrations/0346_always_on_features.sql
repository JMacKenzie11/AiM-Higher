-- =============================================================
-- Migration 0346 — Classroom and External Measures are on for every
-- company, always
--
-- Jason, 2026-12-09: "turn on the classroom setting for everyone and
-- then remove it from the company settings, and make sure when a new
-- company is created it's always on. Every company will always have
-- the classroom enabled." Then the same for External Measures, once
-- it was established that a company with it on and nothing connected
-- still types its numbers by hand: the flag only offers connecting a
-- measure, it takes nothing away.
--
-- Each row in company_features stays the gate the app and the read
-- policies check; this makes sure every company holds both. In the
-- app, both leave the settings and create forms (features.ts: hidden,
-- defaultOnCreate), createCompany() always adds them, and
-- setCompanyFeaturesAction never removes them.
--
-- 1. Backfill: every company without a row gets it. When written:
--    classroom was missing from one production company, and
--    external_measures from seven production companies and all
--    thirteen on promiseone. company_feature_events (0173) records
--    each as 'enabled' with a null actor: a migration, not a person.
--
-- 2. A trigger on companies gives every new company both rows,
--    whatever created it: the app's createCompany(), the provisioning
--    CLI, a seed script, or SQL by hand.
--
-- Writes (roles): the trigger function is SECURITY DEFINER and writes
-- two company_features rows, for the company just inserted, for
-- whichever role inserted the company (system_admin or
-- portfolio_admin through the app, service_role from provisioning and
-- seeds). It widens no role: anyone who can create a company could
-- already tick both on the create form. No policy changes.
-- =============================================================

insert into public.company_features (company_id, feature)
select c.id, f.feature
  from public.companies c
 cross join (values ('classroom'), ('external_measures')) as f(feature)
on conflict (company_id, feature) do nothing;

create or replace function public.give_new_company_always_on_features()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Writes: company_features, two rows for NEW.id only (see header).
  insert into public.company_features (company_id, feature)
  values (new.id, 'classroom'), (new.id, 'external_measures')
  on conflict (company_id, feature) do nothing;
  return new;
end;
$$;

revoke all on function public.give_new_company_always_on_features() from public, anon, authenticated;

drop trigger if exists companies_always_on_features on public.companies;
create trigger companies_always_on_features
  after insert on public.companies
  for each row execute function public.give_new_company_always_on_features();
