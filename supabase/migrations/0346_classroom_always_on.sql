-- =============================================================
-- Migration 0346 — Classroom is on for every company, always
--
-- Jason, 2026-12-09: "turn on the classroom setting for everyone and
-- then remove it from the company settings, and make sure when a new
-- company is created it's always on. Every company will always have
-- the classroom enabled."
--
-- The 'classroom' row in company_features stays the gate the app and
-- the classroom read policies check; this makes sure every company
-- holds it. In the app, Classroom leaves the settings and create forms
-- (features.ts: hidden, defaultOnCreate), createCompany() always adds
-- it, and setCompanyFeaturesAction never removes it.
--
-- 1. Backfill: every company without the row gets it. When written:
--    production had one (Centre North Physiotherapy Clinic),
--    promiseone none. company_feature_events (0173) records each as
--    'enabled' with a null actor: a migration, not a person.
--
-- 2. A trigger on companies gives every new company the row, whatever
--    created it: the app's createCompany(), the provisioning CLI, a
--    seed script, or SQL by hand.
--
-- Writes (roles): the trigger function is SECURITY DEFINER and writes
-- one company_features row, for the company just inserted, for
-- whichever role inserted the company (system_admin through the app,
-- service_role from provisioning and seeds). It widens no role: anyone
-- who can create a company could already give it Classroom on the
-- create form. No policy changes.
-- =============================================================

insert into public.company_features (company_id, feature)
select c.id, 'classroom'
  from public.companies c
on conflict (company_id, feature) do nothing;

create or replace function public.give_new_company_classroom()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Writes: company_features, one row for NEW.id only (see header).
  insert into public.company_features (company_id, feature)
  values (new.id, 'classroom')
  on conflict (company_id, feature) do nothing;
  return new;
end;
$$;

revoke all on function public.give_new_company_classroom() from public, anon, authenticated;

drop trigger if exists companies_classroom_always_on on public.companies;
create trigger companies_classroom_always_on
  after insert on public.companies
  for each row execute function public.give_new_company_classroom();
