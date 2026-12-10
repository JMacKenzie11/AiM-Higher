-- 0347: Other headlines, a weekly headline that belongs to no area.
--
-- WHY. Jason, 2026-12-10: the meeting's Headlines step gets an
-- "Other headlines" box under the functional areas, for company news,
-- wins and shout-outs that are not one area's update.
--
-- WHAT. meeting_headlines.function_id may be null: that row is the
-- company's Other headline for the week. One per company per week
-- (meeting_headlines_other_once, a partial unique index; the area rows
-- keep their unique (function_id, week_ending), under which nulls never
-- clash). The stamp trigger checks an area row's function as before
-- and lets a null through; everything else it does is unchanged, so a
-- signed-in write still clears source_meeting_id.
--
-- WHO READS AND WRITES. Unchanged: 0288's policies decide by
-- company_id, not by function, so an Other headline is read and
-- written by exactly the people who read and write the areas'.
--
-- Harness probe "headlines · other, one company's own, once a week".

alter table public.meeting_headlines
  alter column function_id drop not null;

create unique index if not exists meeting_headlines_other_once
  on public.meeting_headlines (company_id, week_ending)
  where function_id is null;

comment on column public.meeting_headlines.function_id is
  'The functional area this headline is for; null for the company''s Other headline for the week, one per week (0347).';

-- Roles: none. Stamps the row; admits nobody. As 0292, except that a
-- row with no function (an Other headline, 0347) is not checked
-- against one.
create or replace function public.stamp_meeting_headline()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.function_id is not null and not exists (
    select 1 from public.functions f
    where f.id = new.function_id and f.company_id = new.company_id
  ) then
    raise exception 'function % is not in company %', new.function_id, new.company_id
      using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := now();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.company_id := old.company_id;
    new.function_id := old.function_id;
    new.week_ending := old.week_ending;
  end if;
  if auth.uid() is not null then
    new.source_meeting_id := null;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.stamp_meeting_headline() from public, anon, authenticated;
