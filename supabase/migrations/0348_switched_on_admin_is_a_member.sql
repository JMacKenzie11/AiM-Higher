-- 0348: a portfolio admin switched on as a company's admin is one of
-- its people, exactly like a company admin added in the company.
--
-- WHY. Jason, 2026-12-11: "I want adding a portfolio admin who is
-- added to a company as a company admin through [the Portfolio page]
-- to function exactly like a company admin who is added directly in
-- the company. They should be exactly the same." Steve Kessen, switched
-- on for Soarion Digital, could do its admin's work (0245) but was not
-- on its chart, its scorecard or its plan's owner lists: those read the
-- company's people as `profiles.company_id = company`, and a portfolio
-- admin's company_id names at most one company (0330).
--
-- WHAT.
--
--   1. acts_as_company_admin(profile, company): is this person a
--      portfolio admin a system admin switched on as this company's
--      admin? Security definer, so a company's people can ask it
--      about anyone without reading assignments they cannot see. It
--      answers yes or no and nothing else.
--
--   2. company_members(company): the company's people. Its own
--      (company_id) and its switched-on portfolio admins. Security
--      INVOKER, so profiles' read rules still decide which rows the
--      caller sees; this only says who counts as a member. The app's
--      people lists read through it (lib/people/members.ts).
--
--   3. The two removals a company admin has and a switched-on
--      portfolio admin did not: ending a coach's assignment
--      (guide_assignments_delete) and taking a portfolio admin off the
--      Team list (portfolio_assignments_delete). One added delete
--      policy each, and the read each delete needs to see its row.
--
--   4. Aimee's two telemetry inserts (aimee_panel_events,
--      voice_rule_breaks) admitted a company's own people and its
--      guides. A switched-on portfolio admin talking to Aimee in that
--      company now writes its own rows too.
--
-- NOT CHANGED. Every other company-admin write already has a sibling
-- that admits is_content_admin_for() (0245 onward), measured on
-- promiseone 2026-12-11. A portfolio admin who is only assigned (not
-- switched on) is not a member by this definition: they stay on the
-- Team list and in owner pickers as before, through their assignment.
--
-- PERMISSIONS (CLAUDE.md). The added write policies reach the
-- portfolio_admin role only through is_content_admin_for(), which is
-- the 0245 exception: a company's admin writes, where a system admin
-- switched them on. Harness probe "a switched-on portfolio admin is a
-- member".

-- ---- 1. who is switched on ---------------------------------------

-- Roles: none. Reads; admits nobody.
create or replace function public.acts_as_company_admin(
  p_profile_id uuid,
  p_company_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.portfolio_assignments pa
      join public.profiles p on p.id = pa.portfolio_admin_id
     where pa.portfolio_admin_id = p_profile_id
       and pa.company_id = p_company_id
       and pa.acts_as_company_admin
       and p.role = 'portfolio_admin'
  )
$$;

revoke all on function public.acts_as_company_admin(uuid, uuid) from public;
grant execute on function public.acts_as_company_admin(uuid, uuid) to authenticated, service_role;

-- ---- 2. a company's people ---------------------------------------

-- Roles: none. Reads through the caller's own rules (invoker).
create or replace function public.company_members(p_company_id uuid)
returns setof public.profiles
language sql
stable
security invoker
set search_path = public
as $$
  select p.*
    from public.profiles p
   where p.company_id = p_company_id
  union all
  select p.*
    from public.profiles p
   where p.role = 'portfolio_admin'
     and p.company_id is distinct from p_company_id
     and public.acts_as_company_admin(p.id, p_company_id)
$$;

revoke all on function public.company_members(uuid) from public;
grant execute on function public.company_members(uuid) to authenticated, service_role;

-- ---- 3. the two removals -----------------------------------------

-- A delete reaches only rows the SELECT rules show (failure mode
-- E11), and neither table showed a switched-on portfolio admin the
-- company's rows: guide_assignments_select admits a company_admin of
-- the company, portfolio_assignments_select its own members by
-- company_id. Reads, so outside the closed list of writes.
drop policy if exists guide_assignments_select_content_admin on public.guide_assignments;
create policy guide_assignments_select_content_admin on public.guide_assignments
  for select to authenticated
  using (public.is_content_admin_for(guide_assignments.company_id));

drop policy if exists portfolio_assignments_select_content_admin on public.portfolio_assignments;
create policy portfolio_assignments_select_content_admin on public.portfolio_assignments
  for select to authenticated
  using (public.is_content_admin_for(portfolio_assignments.company_id));

-- Roles: a portfolio admin a system admin switched on as this
-- company's admin (is_content_admin_for, 0245). Not an assigned guide:
-- is_content_admin_for admits one, and ending a fellow coach's
-- engagement is not a guide's. A company_admin and a system_admin are
-- admitted by guide_assignments_delete (0201), unchanged.
drop policy if exists guide_assignments_delete_switched_on_admin on public.guide_assignments;
create policy guide_assignments_delete_switched_on_admin on public.guide_assignments
  for delete to authenticated
  using (
    public.is_content_admin_for(guide_assignments.company_id)
    and not public.is_assigned_guide_for(guide_assignments.company_id)
  );

-- Roles: as above, a switched-on portfolio admin of this company, not
-- an assigned guide. A system_admin, a company_admin of the company
-- and a portfolio admin for its own row are admitted by
-- portfolio_assignments_delete (0205), unchanged. The keep-own-company
-- trigger (0330) still refuses removing someone's own company.
drop policy if exists portfolio_assignments_delete_switched_on_admin on public.portfolio_assignments;
create policy portfolio_assignments_delete_switched_on_admin on public.portfolio_assignments
  for delete to authenticated
  using (
    public.is_content_admin_for(portfolio_assignments.company_id)
    and not public.is_assigned_guide_for(portfolio_assignments.company_id)
  );

-- ---- 4. Aimee's telemetry, their own rows ------------------------

-- Roles: the caller's own row, as a switched-on portfolio admin or an
-- assigned guide of the company (is_content_admin_for). The company's
-- own people and system admins: voice_rule_breaks_insert (0244).
drop policy if exists voice_rule_breaks_insert_content_admin on public.voice_rule_breaks;
create policy voice_rule_breaks_insert_content_admin on public.voice_rule_breaks
  for insert to authenticated
  with check (
    profile_id = (select auth.uid())
    and public.is_content_admin_for(voice_rule_breaks.company_id)
  );

-- Roles: as voice_rule_breaks_insert_content_admin above.
drop policy if exists aimee_panel_events_insert_content_admin on public.aimee_panel_events;
create policy aimee_panel_events_insert_content_admin on public.aimee_panel_events
  for insert to authenticated
  with check (
    profile_id = (select auth.uid())
    and public.is_content_admin_for(aimee_panel_events.company_id)
  );
