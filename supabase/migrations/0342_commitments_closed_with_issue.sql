-- =============================================================
-- Migration 0342 — commitments closed with their issue
--
-- Decision 9 (Jason, 2026-12-07; docs/aimee-accuracy-plan.md).
--
-- Resolving an issue closed its open commitments as KEPT, on time or
-- late by due date (resolveIssueAction), which raised follow-through
-- for work nobody said was done. From now they close as
-- 'closed_with_issue': finished, neither kept nor missed, and outside
-- follow-through and every kept count.
--
-- This migration:
--   1. admits 'closed_with_issue' in commitments.status. Occurrences
--      are untouched: the cascade never closes an ongoing commitment.
--   2. leaves such commitments out of priority_progress, whose
--      denominator counted every status. company_follow_through names
--      the statuses it counts, so it leaves them out already.
--
-- Existing rows are NOT changed. Commitments the cascade already
-- closed as kept stay kept: which kept rows came from the cascade
-- and which an owner ticked is not recorded, so any rewrite would be
-- a guess. Changing them is a separate decision.
--
-- No write rule changes. Who may set the status is who may update the
-- commitment, as before (the cascade runs on the resolver's session).
-- =============================================================

alter table public.commitments
  drop constraint if exists commitments_status_check;
alter table public.commitments
  add constraint commitments_status_check
  check (status in ('open', 'kept_on_time', 'kept_late', 'missed', 'closed_with_issue'));

-- As 0210, with the commitment's own row left out when it was closed
-- with its issue. Column names, order and types unchanged, so CREATE
-- OR REPLACE is legal and the goal and focus area views need nothing.
create or replace view public.priority_progress as
with units as (
  -- The commitment's own row. For a one-off this is the resolution;
  -- for an ongoing commitment it is the week currently outstanding,
  -- which is exactly one open unit.
  select
    c.priority_id,
    c.status
  from public.commitments c
  where c.deleted_at is null
    and c.parked_at is null
    and c.priority_id is not null
    and c.status <> 'closed_with_issue'

  union all

  -- One unit per resolved week. Occurrences only ever exist for
  -- ongoing commitments and only carry resolved statuses — the
  -- CHECK in 0140 admits kept_on_time, kept_late and missed, and
  -- there is no 'open' occurrence to worry about.
  select
    c.priority_id,
    o.status
  from public.commitments c
  join public.commitment_occurrences o
    on o.commitment_id = c.id
  where c.deleted_at is null
    and c.parked_at is null
    and c.priority_id is not null
)
select
  p.id            as priority_id,
  p.company_id,
  p.status,
  p.archived,
  coalesce(
    sum(case when u.status in ('kept_on_time', 'kept_late') then 1 else 0 end),
    0
  )               as kept_count,
  coalesce(sum(case when u.status = 'open'   then 1 else 0 end), 0) as open_count,
  coalesce(sum(case when u.status = 'missed' then 1 else 0 end), 0) as missed_count,
  -- Vestigial since 0011, kept so the row shape is stable. The
  -- ::bigint cast is required: CREATE OR REPLACE VIEW cannot change
  -- a column's type and the original expression was bigint.
  0::bigint       as carried_count,
  count(u.status) as denominator,
  case
    when p.status = 'complete' then 100
    when count(u.status) = 0 then null
    else round(
      100.0
      * sum(
          case when u.status in ('kept_on_time', 'kept_late') then 1 else 0 end
        )::numeric
      / nullif(count(u.status), 0)::numeric
    )::int
  end             as percent
from public.priorities p
-- Join condition rather than a where clause: a priority with no
-- live commitments must still produce a row with percent null,
-- which an inner filter would drop entirely.
left join units u
  on u.priority_id = p.id
group by p.id;

-- security_invoker must be re-asserted: CREATE OR REPLACE VIEW does
-- not preserve it, and without it the view runs as its owner and
-- bypasses RLS — a cross-tenant read, not a cosmetic regression.
-- Same note as 0007 and 0163.
--
-- It also now reaches commitment_occurrences, whose select policy
-- (0140) mirrors the parent commitment's, so an invoker who can see
-- the commitment can see its weeks.
alter view public.priority_progress set (security_invoker = on);
