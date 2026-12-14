-- =============================================================
-- 0351: a deleted coaching call stays deleted
-- =============================================================
--
-- Review finding on #760 (0350). A coach can delete a call while its
-- analysis is still running. The analysis job runs as the service role
-- and, when it finishes, inserts the call's summary and marks the row
-- complete with a title, which would put back exactly what the coach
-- deleted.
--
-- So deletion is made final in the database, where the job cannot step
-- round it:
--   1. A meetings row marked deleted (kind 'coaching', error 'deleted')
--      ignores every later update: the row is returned unchanged.
--   2. A meeting_analyses or guide_nudges row for a deleted call is
--      never inserted (skipped, not an error, so the job finishes
--      quietly).
--
-- Write rule: no role gains a write here. Both triggers only narrow
-- writes, for everyone including the service role. The one way to mark
-- a call deleted is still delete_coaching_call() (0350: an assigned
-- coach of its company, or the coach whose folder it came from).
--
-- Probe: scripts/rls-harness.ts, "a coach deletes a coaching call"
-- (the late summary and the late "complete" are both refused).
-- =============================================================

create or replace function public.coaching_call_is_deleted(p_meeting_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.meetings m
     where m.id = p_meeting_id and m.kind = 'coaching' and m.error = 'deleted'
  )
$$;

revoke all on function public.coaching_call_is_deleted(uuid) from public, anon;
-- authenticated too: the triggers run as whoever writes, and the answer
-- (whether one call id was deleted) tells nobody anything else.
grant execute on function public.coaching_call_is_deleted(uuid) to authenticated, service_role;

-- 1. The row itself.
create or replace function public.meetings_deleted_call_is_final()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.kind = 'coaching' and old.error = 'deleted' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists meetings_deleted_call_is_final on public.meetings;
create trigger meetings_deleted_call_is_final
  before update on public.meetings
  for each row execute function public.meetings_deleted_call_is_final();

-- 2. Anything written about it afterwards.
create or replace function public.skip_for_deleted_coaching_call()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.meeting_id is not null and public.coaching_call_is_deleted(new.meeting_id) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists meeting_analyses_skip_deleted_call on public.meeting_analyses;
create trigger meeting_analyses_skip_deleted_call
  before insert on public.meeting_analyses
  for each row execute function public.skip_for_deleted_coaching_call();

drop trigger if exists guide_nudges_skip_deleted_call on public.guide_nudges;
create trigger guide_nudges_skip_deleted_call
  before insert on public.guide_nudges
  for each row execute function public.skip_for_deleted_coaching_call();
