-- =============================================================
-- 0350: a coach deletes a coaching call
-- =============================================================
--
-- Jason, 2026-12-14: a coach's folder brings every call in on its own,
-- and some are sensitive enough that the coach does not want them in
-- AiMS HQ at all. A coach can now delete one.
--
-- What deleting does. The call's words, its title, its file name and
-- its summary go, and it leaves every list. A blank row stays behind,
-- holding only the folder file's id and the text's hash. That row is
-- what keeps it out: the folder check skips a file it has already
-- recorded ((source_id, provider_file_id) is unique), so the call does
-- not come back even if the file is edited in Drive. A call that was
-- uploaded has no folder, so uploading the same file again brings it
-- back, which is what someone doing that means.
--
-- Also removed: the Guide notification raised from the call
-- (guide_nudges) and any score video made from it. Both name the call's
-- content, and both would have gone with a hard delete (on delete
-- cascade).
--
-- Write rule (a privileged function that writes). Who may run it:
--   * an assigned coach of the company the call is filed under
--     (is_assigned_coach(): an active aims_guide or system_admin with a
--     guide_assignments row for it). Not a company admin, not a
--     portfolio admin, not an unassigned system admin.
--   * for a call not yet filed, the coach whose own folder it came from
--     and nobody else.
-- Never an assistant session (MCP). The function refuses everyone else
-- with 42501, and refuses a team meeting: it deletes coaching calls only.
--
-- Probe: scripts/rls-harness.ts, "a coach deletes a coaching call".
-- =============================================================

create or replace function public.delete_coaching_call(p_meeting_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  m record;
begin
  if (select auth.uid()) is null or public.is_assistant() then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select id, company_id, source_id, kind
    into m
    from public.meetings
   where id = p_meeting_id
   for update;

  if not found or m.kind <> 'coaching' then
    raise exception 'not a coaching call' using errcode = '42501';
  end if;

  if not (
    (m.company_id is not null and public.is_assigned_coach(m.company_id))
    or (m.company_id is null and m.source_id is not null and exists (
      select 1
        from public.transcript_sources s
       where s.id = m.source_id
         and s.scope = 'coach'
         and s.owner_profile_id = (select auth.uid())
    ))
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  delete from public.meeting_analyses where meeting_id = p_meeting_id;
  delete from public.guide_nudges where meeting_id = p_meeting_id;
  delete from public.meeting_score_videos where meeting_id = p_meeting_id;

  update public.meetings
     set company_id = null,
         status = 'failed',
         error = 'deleted',
         transcript_text = '',
         meeting_title = null,
         file_name = 'Deleted call',
         routed_by_alias = null,
         routed_by_person_id = null
   where id = p_meeting_id;
end;
$$;

comment on function public.delete_coaching_call(uuid) is
  'A coach deletes a coaching call (0350): its words, title, file name, '
  'summary, Guide nudge and score video go; a blank row stays so its '
  'folder never brings it back. Assigned coaches of its company, or for '
  'an unfiled call the coach whose folder it came from. Never MCP.';

revoke all on function public.delete_coaching_call(uuid) from public, anon;
grant execute on function public.delete_coaching_call(uuid) to authenticated;
