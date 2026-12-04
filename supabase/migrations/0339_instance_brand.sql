-- =============================================================
-- Migration 0339 — the SOAR demo branding switch, per instance
--
-- Temporary (Jason, 2026-12-04: "a temporary thing for a demo").
-- An instance can show the SOAR colours and logo, and call Aimee
-- "SOAR-In", instead of AiMS. A system admin flips it on the Platform
-- page of that instance and it takes effect on the next page load.
--
-- It lives on instance_settings (0231) because that is the one row of
-- facts about THIS deployment: each instance has its own database, so
-- the switch is per instance with nothing else to scope it.
--
-- Writes: system_admin only, through the Platform page's server
-- action, which checks the role and writes with service_role.
-- service_role already holds update on this table (0231);
-- authenticated keeps select only. No policy changes.
--
-- When the demo is over: a migration dropping the column, with the
-- code in src/lib/brand and src/components/brand.
-- =============================================================

alter table public.instance_settings
  add column if not exists brand text not null default 'aims'
    check (brand in ('aims', 'soar'));

comment on column public.instance_settings.brand is
  'Which branding this instance shows: aims (default) or soar (the '
  'temporary SOAR demo look). Set on the Platform page by a system admin.';
