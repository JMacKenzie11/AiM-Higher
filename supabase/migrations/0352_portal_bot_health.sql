-- =============================================================
-- Migration 0352: the client's dashboard shows its bots' health
--
-- WHY (Jason, 2026-12-19). The client's dashboard (/portal) gets a Bot
-- health card: each of the client's bots, the tasks it does, how it is
-- running, when it first ran, its last run and its runs this week.
-- portal_dashboard_of() already returns each bot's timing and runs; it
-- did not return the bot's plain name (0336) or when it first ran.
--
-- FIRST RUN. diagnostic_bots.first_ran_on, the day a bot first ran.
-- Bots that ran before they reported to AiMS HQ have it set here, from
-- Jason's dates (2026-12-19). After that it fills itself: a run
-- recorded with an earlier day than the one held (or none) moves it
-- back to that day, so it is always the earliest run we know of.
-- Days are UTC, as savings.ts counts them. It is information only:
-- health and savings still go by recorded runs and deployed days.
--
-- WHAT CHANGES IN THE DASHBOARD. portal_dashboard_of() as 0334 left
-- it, plus 'name' and 'first_ran_on' on each bot. Still never a bot's
-- code or why a run failed, still only the one client's rows.
--
-- ACCESS. No role gains anything. portal_dashboard_of() stays callable
-- by nobody signed in; it is reached only through portal_dashboard()
-- (an active diagnostic_client, their own client, primary instance)
-- and portal_preview_dashboard() (a system admin, primary instance),
-- both unchanged. The new column rides on diagnostic_bots' policies
-- (0308: system admin only). The trigger's one write is below, with
-- its roles. Harness probe "diagnostic client · own client only" now
-- checks the bot's name and first run day are there (red before this
-- migration).
-- =============================================================

alter table public.diagnostic_bots
  add column if not exists first_ran_on date;

comment on column public.diagnostic_bots.first_ran_on is
  'The day (UTC) the bot first ran: set by hand for bots that ran before they reported (0352), then moved back by any earlier recorded run.';

-- Bots that were running before they reported to AiMS HQ (Jason,
-- 2026-12-19). By code, so an instance without these bots changes
-- nothing.
update public.diagnostic_bots b
   set first_ran_on = v.d
  from (values
    ('propstream-research', date '2026-11-02'),
    ('zemens-expired-property', date '2026-11-03'),
    ('appointment-confirmation', date '2026-11-04'),
    ('zemens-sherriff', date '2026-11-23')
  ) as v(code, d)
 where b.code = v.code
   and (b.first_ran_on is null or b.first_ran_on > v.d);

-- Any other bot: its earliest recorded run.
update public.diagnostic_bots b
   set first_ran_on = r.d
  from (
    select bot_id, min((ran_at at time zone 'UTC')::date) as d
      from public.diagnostic_bot_runs
     group by bot_id
  ) r
 where r.bot_id = b.id
   and (b.first_ran_on is null or b.first_ran_on > r.d);

-- A recorded run moves first_ran_on back when it is earlier (or sets
-- it when none). Roles: whoever may insert a run, which is
-- assistant_record_bot_run() (a system admin, or a client bot account
-- for its own client's bots; 0334/0335) and a system admin through
-- 0308's policies. It writes only first_ran_on, and only on the run's
-- own bot.
create or replace function public.diagnostic_bot_first_run()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.diagnostic_bots
     set first_ran_on = (new.ran_at at time zone 'UTC')::date
   where id = new.bot_id
     and (first_ran_on is null or first_ran_on > (new.ran_at at time zone 'UTC')::date);
  return null;
end;
$$;

revoke all on function public.diagnostic_bot_first_run() from public, anon, authenticated;

drop trigger if exists diagnostic_bot_runs_first_run on public.diagnostic_bot_runs;
create trigger diagnostic_bot_runs_first_run
  after insert on public.diagnostic_bot_runs
  for each row execute function public.diagnostic_bot_first_run();

-- Internal: the dashboard for one client (0313, 0334). Called only by
-- portal_dashboard() and portal_preview_dashboard(), which decide
-- whose it is. Returns what a client may see: their tasks, and for
-- each bot its name, first run day, timing, rate and runs (when,
-- worked or failed). Never a bot's code or why a run failed.
create or replace function public.portal_dashboard_of(cid uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if cid is null then
    return null;
  end if;
  return jsonb_build_object(
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'name', t.name, 'category', t.category, 'hours_saved', t.hours_saved,
        'status', t.status, 'deployed_on', t.deployed_on,
        'bot_ids', coalesce((select jsonb_agg(bt.bot_id) from public.diagnostic_bot_tasks bt where bt.task_id = t.id), '[]'::jsonb)
      ) order by t.position, t.created_at)
        from public.diagnostic_client_tasks t
       where t.client_id = cid
    ), '[]'::jsonb),
    'bots', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'name', b.name, 'first_ran_on', b.first_ran_on, 'run_every', b.run_every, 'hourly_rate', b.hourly_rate, 'currency', b.currency,
        'created_at', b.created_at,
        'runs', coalesce((
          select jsonb_agg(jsonb_build_object('ran_at', r.ran_at, 'result', r.result) order by r.ran_at desc)
            from (
              select r.ran_at, r.result from public.diagnostic_bot_runs r
               where r.bot_id = b.id
               order by r.ran_at desc
               limit 5000
            ) r
        ), '[]'::jsonb)
      ) order by b.created_at)
        from public.diagnostic_bots b
       where b.client_id = cid
    ), '[]'::jsonb),
    'readout_published_at', (
      select max(d.published_at) from public.diagnostics d
       where d.client_id = cid and d.published_at is not null and d.archived_at is null
    )
  );
end;
$$;

revoke all on function public.portal_dashboard_of(uuid) from public, anon, authenticated;
