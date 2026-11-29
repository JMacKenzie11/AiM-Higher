-- 0333: archive or delete a SOAR-In workshop design (Jason, 2026-11-29).
--
-- WHAT CHANGES.
--   1. workshop_designs.archived_at: set to hide a design from the
--      company's list and from step 3 of the AiMS process. An archived
--      design keeps its briefs, and SOAR-In still carries its last
--      confirmed brief forward. Cleared to bring it back. An update, so
--      0332's update policy already covers it.
--   2. Delete, for a design with nothing confirmed in it (briefs empty).
--      Its transcripts go with it (0332's on delete cascade); its phase
--      conversation stays and loses the link (on delete set null). A
--      design with a confirmed brief can be archived, never deleted: a
--      later workshop may be drawing on it.
--
-- WHO. The same people as every other workshop_designs rule: a system
-- admin, the company's own company admin, and whoever
-- is_content_admin_for() admits (an assigned coach, or a portfolio admin
-- a system admin switched on as the company's admin, 0245).

alter table public.workshop_designs
  add column if not exists archived_at timestamptz;

comment on column public.workshop_designs.archived_at is
  'Set when the design is archived (0333): hidden from lists; its briefs still carry forward.';

-- Roles: system_admin; company_admin (own company); is_content_admin_for().
-- Only a design with nothing confirmed in it.
drop policy if exists workshop_designs_delete on public.workshop_designs;
create policy workshop_designs_delete on public.workshop_designs
for delete to authenticated
using (
  briefs = '{}'::jsonb
  and (
    (select public.auth_role()) = 'system_admin'
    or ((select public.auth_role()) = 'company_admin' and (select public.auth_company_id()) = company_id)
    or public.is_content_admin_for(company_id)
  )
);

-- 3. Titles: "Strategic Planning Workshop" in capitals (Jason,
--    2026-11-29). New designs are named that way by the app; this brings
--    the ones already made into line. Only the generated ending changes.
update public.workshop_designs
   set title = left(title, char_length(title) - char_length('strategic planning workshop')) || 'Strategic Planning Workshop',
       updated_at = now()
 where title like '% strategic planning workshop';
