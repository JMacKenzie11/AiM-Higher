-- 0338: correct a meeting's summary through Aimee (Jason, 2026-12-03).
--
-- The meeting page's summary is presented as Aimee's, with "Did I get
-- something wrong? Tell me and I'll fix it". She fixes it by calling
-- this, as the person, after they have confirmed the exact change.
--
-- Nothing could change a stored summary before: meeting_analyses has
-- read rules only, and `authenticated` holds no UPDATE on it. That
-- stays so. This definer function is the one way in, it changes one
-- key (facilitation_review_json.page_summary), and only for a team
-- meeting: a coaching call is never Aimee's to touch.
--
-- WHO MAY (the roles this write allows):
--   * system_admin
--   * company_admin of the meeting's own company
--   * is_content_admin_for(the meeting's company): an aims_guide
--     assigned to it, or a portfolio_admin a system admin has switched
--     on as that company's admin (0245)
-- Not a team_member, and not a portfolio_admin who is only assigned.
-- These are the people who manage the company's meetings
-- (canManageCompanyMeetings), plus the switched-on portfolio admin who
-- is that company's admin since 0322.
--
-- COMPARE AND SET: the caller passes the summary it read. If the row
-- has changed since (another correction, or a reanalysis), nothing is
-- written and the caller reads again. Each correction is noted in
-- facilitation_review_json.summary_corrections: who, when, and what
-- the person said was wrong.

create or replace function public.correct_meeting_page_summary(
  p_meeting_id uuid,
  p_expected jsonb,
  p_summary jsonb,
  p_note text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_kind text;
  v_review jsonb;
  v_caller record;
begin
  select m.company_id, m.kind into v_company, v_kind
    from public.meetings m
   where m.id = p_meeting_id;
  if v_company is null or v_kind is distinct from 'team' then
    raise exception 'meeting not found' using errcode = 'P0002';
  end if;

  select * into v_caller from public.auth_profile() limit 1;
  -- Roles allowed: system_admin; company_admin of this company;
  -- is_content_admin_for (assigned aims_guide, switched-on portfolio_admin).
  if not (
    v_caller.role = 'system_admin'
    or (v_caller.role = 'company_admin' and v_caller.company_id = v_company)
    or public.is_content_admin_for(v_company)
  ) then
    raise exception 'not allowed to correct this summary' using errcode = '42501';
  end if;

  if jsonb_typeof(p_summary) is distinct from 'object' then
    raise exception 'a summary is an object' using errcode = '22023';
  end if;

  select a.facilitation_review_json into v_review
    from public.meeting_analyses a
   where a.meeting_id = p_meeting_id
   for update;
  if v_review is null or (v_review -> 'page_summary') is null then
    raise exception 'this meeting has no summary to correct' using errcode = 'P0002';
  end if;
  if (v_review -> 'page_summary') is distinct from p_expected then
    raise exception 'the summary changed since it was read' using errcode = '40001';
  end if;

  update public.meeting_analyses
     set facilitation_review_json =
           jsonb_set(v_review, '{page_summary}', p_summary)
           || jsonb_build_object(
                'summary_corrections',
                coalesce(v_review -> 'summary_corrections', '[]'::jsonb)
                  || jsonb_build_array(jsonb_build_object(
                       'by', v_caller.uid,
                       'at', now(),
                       'note', left(coalesce(p_note, ''), 500)
                     ))
              )
   where meeting_id = p_meeting_id;
end
$$;

revoke all on function public.correct_meeting_page_summary(uuid, jsonb, jsonb, text) from public;
grant execute on function public.correct_meeting_page_summary(uuid, jsonb, jsonb, text) to authenticated;

comment on function public.correct_meeting_page_summary(uuid, jsonb, jsonb, text) is
  'Aimee corrects a team meeting''s page summary as the person (0338). '
  'Allowed: system_admin, company_admin of the meeting''s company, '
  'is_content_admin_for (assigned guide, switched-on portfolio admin). '
  'Compare and set on the summary the caller read.';
