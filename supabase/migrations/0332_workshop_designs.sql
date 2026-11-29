-- 0332: SOAR-In workshop designs (Jason and Jeff, 2026-11-29).
--
-- A company's strategic planning workshop, designed phase by phase with
-- the SOAR-In agent (Jackie Stavros' 5-I cycle: Initiate, Inquire,
-- Imagine, Innovate, Implement). Opened from step 3 of the AiMS process
-- on AiMS Implementation.
--
-- WHAT CHANGES.
--   1. workshop_designs: one row per workshop. `briefs` holds each
--      phase's confirmed brief, keyed by phase ({"initiate": {...}}), so
--      a later phase needs no migration.
--   2. workshop_design_transcripts: design-call transcripts uploaded to a
--      design, their text kept (Jason, 2026-11-29: keep them). They are
--      not meetings: never on Meeting Summaries, never scored, never read
--      by Aimee. SOAR-In reads them for the design they belong to.
--   3. coaching_conversations.workshop_design_id and workshop_phase: the
--      phase conversation a design is worked in, so the agent's prompt
--      can carry that design's transcripts and briefs.
--
-- WHO. Reads and writes, on both tables: a system admin, the company's
-- own company admin, and whoever is_content_admin_for() admits (an
-- assigned coach, or a portfolio admin a system admin switched on as the
-- company's admin, 0245). The same people the agent is open to. Team
-- members get nothing: a design and its transcripts are the facilitator's
-- working material.

create table if not exists public.workshop_designs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  briefs jsonb not null default '{}'::jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.workshop_designs is
  'A strategic planning workshop designed with SOAR-In (0332). briefs: each phase''s confirmed brief, keyed by phase.';

create index if not exists workshop_designs_company_newest
  on public.workshop_designs (company_id, created_at desc);

create table if not exists public.workshop_design_transcripts (
  id uuid primary key default gen_random_uuid(),
  design_id uuid not null references public.workshop_designs(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  file_name text not null check (char_length(file_name) between 1 and 255),
  body text not null check (char_length(body) between 1 and 120000),
  added_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.workshop_design_transcripts is
  'Design-call transcripts uploaded to a SOAR-In workshop design (0332). Text only; the file is not kept. Not meetings.';

create index if not exists workshop_design_transcripts_design
  on public.workshop_design_transcripts (design_id, created_at);

-- A transcript belongs to its design's company, so the company_id the
-- policies check is the design's own.
create or replace function public.workshop_transcript_company_matches()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.workshop_designs d
     where d.id = new.design_id and d.company_id = new.company_id
  ) then
    raise exception 'workshop_transcript_company: not this design''s company' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists workshop_transcript_company_matches on public.workshop_design_transcripts;
create trigger workshop_transcript_company_matches
  before insert or update of design_id, company_id on public.workshop_design_transcripts
  for each row execute function public.workshop_transcript_company_matches();

alter table public.coaching_conversations
  add column if not exists workshop_design_id uuid references public.workshop_designs(id) on delete set null,
  add column if not exists workshop_phase text
    check (workshop_phase is null or workshop_phase in ('initiate', 'inquire', 'imagine', 'innovate', 'implement'));

create index if not exists coaching_conversations_workshop
  on public.coaching_conversations (workshop_design_id)
  where workshop_design_id is not null;

alter table public.workshop_designs enable row level security;
alter table public.workshop_design_transcripts enable row level security;

-- One rule for every policy below. Writers and readers alike: system_admin;
-- company_admin of this company; is_content_admin_for() (assigned coach,
-- or switched-on portfolio admin, 0245).
drop policy if exists workshop_designs_select on public.workshop_designs;
create policy workshop_designs_select on public.workshop_designs
for select to authenticated
using (
  (select public.auth_role()) = 'system_admin'
  or ((select public.auth_role()) = 'company_admin' and (select public.auth_company_id()) = company_id)
  or public.is_content_admin_for(company_id)
);

-- Roles: system_admin; company_admin (own company); is_content_admin_for().
drop policy if exists workshop_designs_insert on public.workshop_designs;
create policy workshop_designs_insert on public.workshop_designs
for insert to authenticated
with check (
  (select public.auth_role()) = 'system_admin'
  or ((select public.auth_role()) = 'company_admin' and (select public.auth_company_id()) = company_id)
  or public.is_content_admin_for(company_id)
);

-- Roles: system_admin; company_admin (own company); is_content_admin_for().
drop policy if exists workshop_designs_update on public.workshop_designs;
create policy workshop_designs_update on public.workshop_designs
for update to authenticated
using (
  (select public.auth_role()) = 'system_admin'
  or ((select public.auth_role()) = 'company_admin' and (select public.auth_company_id()) = company_id)
  or public.is_content_admin_for(company_id)
)
with check (
  (select public.auth_role()) = 'system_admin'
  or ((select public.auth_role()) = 'company_admin' and (select public.auth_company_id()) = company_id)
  or public.is_content_admin_for(company_id)
);

drop policy if exists workshop_design_transcripts_select on public.workshop_design_transcripts;
create policy workshop_design_transcripts_select on public.workshop_design_transcripts
for select to authenticated
using (
  (select public.auth_role()) = 'system_admin'
  or ((select public.auth_role()) = 'company_admin' and (select public.auth_company_id()) = company_id)
  or public.is_content_admin_for(company_id)
);

-- Roles: system_admin; company_admin (own company); is_content_admin_for().
drop policy if exists workshop_design_transcripts_insert on public.workshop_design_transcripts;
create policy workshop_design_transcripts_insert on public.workshop_design_transcripts
for insert to authenticated
with check (
  (select public.auth_role()) = 'system_admin'
  or ((select public.auth_role()) = 'company_admin' and (select public.auth_company_id()) = company_id)
  or public.is_content_admin_for(company_id)
);

-- Roles: system_admin; company_admin (own company); is_content_admin_for().
drop policy if exists workshop_design_transcripts_delete on public.workshop_design_transcripts;
create policy workshop_design_transcripts_delete on public.workshop_design_transcripts
for delete to authenticated
using (
  (select public.auth_role()) = 'system_admin'
  or ((select public.auth_role()) = 'company_admin' and (select public.auth_company_id()) = company_id)
  or public.is_content_admin_for(company_id)
);

grant select, insert, update on public.workshop_designs to authenticated;
grant select, insert, delete on public.workshop_design_transcripts to authenticated;
grant select, insert, update, delete on public.workshop_designs to service_role;
grant select, insert, update, delete on public.workshop_design_transcripts to service_role;
