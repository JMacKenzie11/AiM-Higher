-- 0349: a portfolio admin has no company of its own again. Company
-- admin on the Portfolio page is how they belong to a company.
--
-- WHY. Jason, 2026-12-11. 0330 gave a portfolio admin one company of
-- their own (profiles.company_id) so they could be on its chart and in
-- its owner lists. 0348 makes every portfolio admin a system admin
-- switched on as a company's admin one of that company's people,
-- exactly like an admin added in the company, in as many companies as
-- they are switched on for. Asked whether that removes the need for
-- their own company: "correct", and "build both".
--
-- WHAT.
--
--   1. Each portfolio admin's own company keeps them: their assignment
--      to it is switched on as company admin (all three on promiseone
--      already were, measured 2026-12-11) and becomes their landing
--      company (home_company_id, 0200) if they had none.
--   2. Their company_id is cleared.
--   3. profiles_portfolio_admin_has_no_company (0190, dropped by 0330)
--      is back, so the database says what the app now does.
--   4. 0330's two triggers go: with company_id always null, neither
--      can fire.
--
-- NOT CHANGED. A coach's or a system admin's own company (0300) stays:
-- that is the AiMS Guides card, not the Portfolio page. Rights do not
-- move: everything a portfolio admin did in its own company it does as
-- that company's switched-on admin (0245, 0322, 0348).
--
-- Harness probe "a portfolio admin has no company of its own", which
-- replaces 0330's "a portfolio admin's own company".

-- ---- 1. their own company keeps them ------------------------------

-- Roles: none (a migration; the 0245 switch admits a caller with no
-- auth.uid()).
insert into public.portfolio_assignments (portfolio_admin_id, company_id, acts_as_company_admin)
select p.id, p.company_id, true
  from public.profiles p
 where p.role = 'portfolio_admin'
   and p.company_id is not null
on conflict (portfolio_admin_id, company_id)
do update set acts_as_company_admin = true;

-- ---- 2. clear it --------------------------------------------------

update public.profiles
   set home_company_id = coalesce(home_company_id, company_id),
       company_id = null
 where role = 'portfolio_admin'
   and company_id is not null;

-- ---- 3. the rule, back --------------------------------------------

alter table public.profiles
  drop constraint if exists profiles_portfolio_admin_has_no_company;
alter table public.profiles add constraint profiles_portfolio_admin_has_no_company
  check (role <> 'portfolio_admin' or company_id is null);

-- ---- 4. 0330's triggers -------------------------------------------

drop trigger if exists profiles_portfolio_admin_company_assigned on public.profiles;
drop function if exists public.profiles_portfolio_admin_company_assigned();

drop trigger if exists portfolio_assignments_keep_own_company on public.portfolio_assignments;
drop function if exists public.portfolio_assignments_keep_own_company();
