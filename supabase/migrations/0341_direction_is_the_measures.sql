-- =============================================================
-- Migration 0341 — a measure's direction is not history
--
-- Jason, 2026-12-06 (docs/aimee-accuracy-plan.md, A5 / P0-3).
--
-- success_measure_targets carried target_direction per week, so a
-- correction of a measure's direction (Meridian's TRIR and AR days
-- were created "higher is better" and corrected to "lower") applied
-- only from the week it was made. Every earlier week stayed judged
-- the wrong way round: 1.28 against a lower-is-better 1.5 read "off"
-- on the grid, the board, the AI-apps read and in Aimee's answers.
--
-- The target NUMBER keeps its history (lowering a target must not
-- turn old misses into hits). The DIRECTION is the measure's: the app
-- now judges every week by success_measures.target_direction
-- (src/lib/measures/judge.ts) and no longer reads the column here.
--
-- This migration:
--   1. stops the trigger writing a history row for a change of
--      direction alone;
--   2. deletes the rows such changes already wrote: a row whose
--      target, value_type and value_scale equal the row before it for
--      the same measure. They change nothing about how a week reads
--      now, and the grid would mark each as a "target change" from a
--      number to the same number.
--
-- The column itself is dropped by a follow-up migration once no
-- deployed code selects it (code deploys after this migration runs).
--
-- Write rule: the trigger function is SECURITY DEFINER and writes
-- success_measure_targets on behalf of whoever may UPDATE the measure
-- (unchanged from 0215/0220). The delete below runs as the migration.
-- =============================================================

create or replace function public.record_measure_target()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tz text;
  v_effective date;
begin
  -- Nothing judged has moved. sort_order, description and archived
  -- all update this row constantly and none of them changes how a
  -- week reads.
  --
  -- value_scale JOINS that list, because it changes how a week reads
  -- as surely as the target does: the same 18000000 is eighteen
  -- million or eighteen thousand depending on it.
  --
  -- target_direction LEAVES it (0341). Direction belongs to the
  -- measure and every week is judged by its current one, so a change
  -- of direction alone is not history.
  if tg_op = 'UPDATE'
     and new.target is not distinct from old.target
     and new.value_type is not distinct from old.value_type
     and new.value_scale is not distinct from old.value_scale
  then
    return new;
  end if;

  -- A measure created without a target needs no row saying it has
  -- none. Absence already reads as no target.
  if tg_op = 'INSERT' and btrim(coalesce(new.target, '')) = '' then
    return new;
  end if;

  -- The company's Friday, not the server's. A measure with no
  -- function_id is a legacy row from before 0166; UTC is the only
  -- answer available and it is better than refusing the update.
  select c.timezone into v_tz
    from public.functions f
    join public.companies c on c.id = f.company_id
   where f.id = new.function_id;

  v_effective := public.friday_of(
    ((now() at time zone coalesce(v_tz, 'UTC'))::date)
  );

  insert into public.success_measure_targets
    (measure_id, target, value_type, value_scale, target_direction,
     effective_from, created_by)
  values (
    new.id,
    -- Blank and null are the same statement: there is no target now.
    case when btrim(coalesce(new.target, '')) = '' then null else new.target end,
    new.value_type,
    new.value_scale,
    new.target_direction,
    v_effective,
    auth.uid()
  )
  on conflict (measure_id, effective_from) do update
    set target           = excluded.target,
        value_type       = excluded.value_type,
        value_scale      = excluded.value_scale,
        target_direction = excluded.target_direction,
        created_by       = excluded.created_by,
        created_at       = now();

  return new;
end;
$$;

revoke all on function public.record_measure_target() from public;
revoke all on function public.record_measure_target() from anon;
revoke all on function public.record_measure_target() from authenticated;
revoke all on function public.record_measure_target() from service_role;

comment on function public.record_measure_target() is
  'Writes the target history row for a measure whose target, value_type or value_scale just changed (not target_direction: since 0341 direction is the measure''s and every week is judged by the current one). Runs as the definer so this table needs no write policy: the gate is the UPDATE on success_measures that fired it.';

-- 2. Rows that only recorded a change of direction.
delete from public.success_measure_targets t
 using (
   select id,
          lag(target)      over w as prev_target,
          lag(value_type)  over w as prev_type,
          lag(value_scale) over w as prev_scale,
          row_number()     over w as n
     from public.success_measure_targets
   window w as (partition by measure_id order by effective_from)
 ) p
 where p.id = t.id
   and p.n > 1
   and t.target      is not distinct from p.prev_target
   and t.value_type  is not distinct from p.prev_type
   and t.value_scale is not distinct from p.prev_scale;
