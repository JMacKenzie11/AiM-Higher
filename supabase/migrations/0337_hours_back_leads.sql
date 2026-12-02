-- 0337: Hours Back leads, from the public scorecard at /hours.
--
-- An owner fills in "Where does my week go?" and leaves a first name,
-- an email and their answers. Each start is one row. A lead is not a
-- Capacity Diagnostic client: most never book, and a client is made by
-- a system admin who has spoken to them.
--
-- Primary instance only, like the rest of the diagnostic module (0295):
-- the table exists everywhere because every migration runs everywhere,
-- and answers nobody off HQ.
--
-- WHO WRITES: nobody signed in. The public page writes through the
-- service role, from server actions that check every field. A system
-- admin reads, on the primary instance, and nothing else is granted.

create table if not exists public.hours_back_leads (
  id uuid primary key default gen_random_uuid(),
  first_name text not null check (length(btrim(first_name)) between 1 and 100),
  email text not null check (length(email) <= 320 and position('@' in email) > 1),
  arrived_via text not null default 'link' check (arrived_via in ('link', 'kit')),
  answers jsonb not null default '{}'::jsonb,
  hours_a_week numeric(5, 1) not null default 0 check (hours_a_week >= 0),
  hourly_value integer check (hourly_value is null or hourly_value between 1 and 1000),
  top_tasks text[] not null default '{}',
  plan_seen_at timestamptz,
  booking_clicked_at timestamptz,
  kit_subscriber_id text,
  kit_synced_at timestamptz,
  ip_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.hours_back_leads is
  'Hours Back scorecard leads (0337), from the public page /hours. Written by the service role only; read by system admins on the primary instance.';

create index if not exists hours_back_leads_created_idx on public.hours_back_leads (created_at desc);
create index if not exists hours_back_leads_email_idx on public.hours_back_leads (lower(email));
create index if not exists hours_back_leads_ip_idx on public.hours_back_leads (ip_hash, created_at);

alter table public.hours_back_leads enable row level security;
alter table public.hours_back_leads force row level security;
revoke all on public.hours_back_leads from public, anon, authenticated;
grant select on public.hours_back_leads to authenticated;
grant select, insert, update on public.hours_back_leads to service_role;

-- Roles: system_admin reads. No write rule for any signed-in role.
drop policy if exists hours_back_leads_select on public.hours_back_leads;
create policy hours_back_leads_select on public.hours_back_leads
  for select to authenticated using ((select public.auth_role()) = 'system_admin');

-- Roles: none added. Narrows every role's rules to the primary instance (0295).
drop policy if exists hours_back_leads_primary_only on public.hours_back_leads;
create policy hours_back_leads_primary_only on public.hours_back_leads
  as restrictive for all to authenticated
  using ((select public.is_primary_instance()))
  with check ((select public.is_primary_instance()));
