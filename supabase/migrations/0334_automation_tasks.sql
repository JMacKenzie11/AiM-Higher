-- =============================================================
-- Migration 0334: a client's automation tasks, and bots that do them
--
-- WHY. Jason, 2026-11-30: the diagnostic steps, automations and bot
-- schedules were too much. What he needs now:
--   1. a list of each client's tasks that could be automated, with the
--      hours a week each would save and a status: requirements,
--      building or deployed;
--   2. bots linked to tasks, many to many: a task can have several
--      bots and a bot can do several tasks; each bot has a dollar
--      figure per hour;
--   3. an owner dashboard of the time saved.
-- A bot now has one timing setting, "should run at least once every"
-- day, week, month or quarter, which is all its health needs. A
-- deployed task counts its hours a week from the day it was deployed,
-- for each day one of its bots was running (lib/diagnostics/savings.ts).
--
-- WHAT IT ADDS.
--   diagnostic_client_tasks  a client's tasks: name, who does it now,
--                            category, hours saved a week, status, the
--                            day it was deployed, order
--   diagnostic_bot_tasks     which bots do which tasks (same client)
--   diagnostic_bots          run_every (backfilled from the old
--                            schedule); automation_id becomes optional,
--                            since a bot now hangs off tasks
--
-- WHAT IT COPIES. Every task already entered on a client's diagnostics
-- (Zemens Brothers LLC's among them) becomes a client task at
-- Requirements, with its hours a week, who does it and its category.
-- Each copy keeps source_task_id, so running this again copies nothing
-- twice. The diagnostic tasks themselves are untouched.
--
-- WHAT IT REPLACES. portal_dashboard_of() (0313) returns the tasks and
-- the bots that do them; assistant_record_bot_run() and assistant_bots()
-- (0314) no longer need an automation. Same names, arguments and
-- callers, so the gate (0314) is unchanged.
--
-- ACCESS. Both new tables as 0308's: system admin only for every verb,
-- primary instance only (0295), stamp_created_by, and refused to
-- outside assistants from birth (0270: not on any assistant menu).
-- Client people see their tasks only through portal_dashboard(), as
-- before. No role gains anything. Harness probes "diagnostics · system
-- admin only" and "diagnostic client · own client only" cover them.
-- =============================================================

-- ---- Client tasks --------------------------------------------------

create table if not exists public.diagnostic_client_tasks (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.diagnostic_clients(id) on delete restrict,
  name text not null check (length(btrim(name)) between 1 and 300),
  who text check (who is null or length(who) <= 200),
  category text check (category is null or length(category) <= 120),
  hours_saved numeric(6, 1) not null default 0 check (hours_saved >= 0 and hours_saved <= 1000),
  status text not null default 'requirements' check (status in ('requirements', 'building', 'deployed')),
  -- The day it started saving time. Set when it is deployed.
  deployed_on date,
  position integer not null default 0,
  -- The diagnostic task it was copied from, by this migration.
  source_task_id uuid unique references public.diagnostic_tasks(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check (status <> 'deployed' or deployed_on is not null),
  unique (id, client_id)
);

create index if not exists diagnostic_client_tasks_client on public.diagnostic_client_tasks (client_id, position);

comment on table public.diagnostic_client_tasks is
  'Automation tasks (0334): a client''s work that could be automated, the hours a week it would save, and its status. System admins only.';

-- ---- Bots: one timing setting, tasks instead of an automation ------

alter table public.diagnostic_bots
  alter column automation_id drop not null,
  add column if not exists run_every text not null default 'week'
    check (run_every in ('day', 'week', 'month', 'quarter'));

-- From the old schedule: hourly, daily and weekday bots should run at
-- least daily; weekly and monthly keep theirs; a triggered bot takes
-- its safety net, or a week.
update public.diagnostic_bots
   set run_every = case
     when kind = 'scheduled' and every in ('hours', 'day', 'weekday') then 'day'
     when kind = 'scheduled' and every = 'month' then 'month'
     when kind = 'triggered' and safety_every in ('day', 'weekday') then 'day'
     else 'week'
   end;

alter table public.diagnostic_bots
  drop constraint if exists diagnostic_bots_id_client_unique;
alter table public.diagnostic_bots
  add constraint diagnostic_bots_id_client_unique unique (id, client_id);

-- ---- Which bots do which tasks -------------------------------------

create table if not exists public.diagnostic_bot_tasks (
  bot_id uuid not null,
  task_id uuid not null,
  client_id uuid not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (bot_id, task_id),
  -- Both ends belong to the same client.
  foreign key (bot_id, client_id) references public.diagnostic_bots (id, client_id) on delete cascade,
  foreign key (task_id, client_id) references public.diagnostic_client_tasks (id, client_id) on delete cascade
);

create index if not exists diagnostic_bot_tasks_task on public.diagnostic_bot_tasks (task_id);

comment on table public.diagnostic_bot_tasks is
  'Automation tasks (0334): which bots do which of a client''s tasks. System admins only.';

-- ---- Grants, row security, authorship ------------------------------

do $$
declare t text;
begin
  foreach t in array array['diagnostic_client_tasks', 'diagnostic_bot_tasks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop trigger if exists stamp_created_by on public.%I', t);
    execute format(
      'create trigger stamp_created_by before insert on public.%I for each row execute function public.stamp_created_by()',
      t
    );
    -- Roles: system_admin only, for every verb granted.
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select public.auth_role()) = ''system_admin'')',
      t || '_select', t
    );
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check ((select public.auth_role()) = ''system_admin'')',
      t || '_insert', t
    );
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using ((select public.auth_role()) = ''system_admin'') with check ((select public.auth_role()) = ''system_admin'')',
      t || '_update', t
    );
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format(
      'create policy %I on public.%I for delete to authenticated using ((select public.auth_role()) = ''system_admin'')',
      t || '_delete', t
    );
    -- Roles: none added. Narrows every role's rules to the primary
    -- instance (0295).
    execute format('drop policy if exists %I on public.%I', t || '_primary_only', t);
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated '
      'using ((select public.is_primary_instance())) '
      'with check ((select public.is_primary_instance()))',
      t || '_primary_only', t
    );
  end loop;
end $$;

-- ---- Copy the tasks already entered --------------------------------

-- Every task on a client's diagnostics, oldest diagnostic first and in
-- the order they were entered. Who does it: the task's role, else the
-- participant's name. Runs as the migration, so no policy applies.
insert into public.diagnostic_client_tasks (client_id, name, who, category, hours_saved, status, position, source_task_id, created_at)
select d.client_id,
       left(btrim(t.title), 300),
       nullif(left(btrim(coalesce(t.role_title, p.name, '')), 200), ''),
       nullif(left(btrim(coalesce(c.name, '')), 120), ''),
       least(coalesce(t.hours_per_week, 0), 1000),
       'requirements',
       (row_number() over (partition by d.client_id order by d.created_at, t.created_at, t.id))::integer,
       t.id,
       t.created_at
  from public.diagnostic_tasks t
  join public.diagnostics d on d.id = t.diagnostic_id
  left join public.diagnostic_participants p on p.id = t.participant_id
  left join public.diagnostic_task_categories c on c.id = t.category_id
 where d.client_id is not null
   and d.archived_at is null
   and not exists (select 1 from public.diagnostic_client_tasks x where x.source_task_id = t.id);

-- ---- The client dashboard ------------------------------------------

-- Internal: the dashboard for one client. Called only by
-- portal_dashboard() and portal_preview_dashboard() (0313), which
-- decide whose it is. Returns what a client may see: their tasks, and
-- for each bot its timing, rate and runs (when, worked or failed).
-- Never a bot's code or why a run failed.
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
        'id', b.id, 'run_every', b.run_every, 'hourly_rate', b.hourly_rate, 'currency', b.currency,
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

-- ---- The two doors, without automations ----------------------------

-- Roles: system_admin (any bot) and a 'client' bot_account (its own
-- client's bots), on the primary instance. Writes one run. As 0314,
-- except that a bot no longer needs an automation, and the reply names
-- the bot's tasks.
create or replace function public.assistant_record_bot_run(
  p_code text,
  p_result text,
  p_items integer default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  scope_client uuid;
  b record;
  run_id uuid;
  n integer;
begin
  scope_client := public.bot_account_client();
  if not public.is_primary_instance()
     or (coalesce((select public.auth_role()), '') <> 'system_admin' and scope_client is null) then
    raise exception 'bot_run_not_allowed' using errcode = '42501',
      hint = 'Only a system admin or the client''s automation account can report a bot run.';
  end if;
  if p_result is null or p_result not in ('worked', 'failed') then
    raise exception 'bot_run_result: % is not worked or failed', p_result using errcode = '22023';
  end if;
  if p_items is not null and (p_items < 0 or p_items > 1000000) then
    raise exception 'bot_run_items: % is out of range', p_items using errcode = '22023';
  end if;
  select bt.id, bt.code, bt.client_id, c.name as client
    into b
    from public.diagnostic_bots bt
    join public.diagnostic_clients c on c.id = bt.client_id
   where bt.code = lower(btrim(p_code));
  -- Another client's bot is, to an automation account, no bot at all.
  if b.id is null
     or ((select public.auth_role()) = 'bot_account' and b.client_id is distinct from scope_client) then
    raise exception 'bot_unknown: no bot has the code %', p_code using errcode = 'P0002',
      hint = 'Check the bot code on the client''s Bots in AiMS HQ.';
  end if;
  n := case when p_result = 'failed' then 0 else coalesce(p_items, 1) end;
  insert into public.diagnostic_bot_runs (bot_id, result, items, note, created_by)
  values (b.id, p_result, n, nullif(left(btrim(coalesce(p_note, '')), 500), ''), auth.uid())
  returning id into run_id;
  return jsonb_build_object('run_id', run_id, 'bot_id', b.id, 'bot', b.code, 'client', b.client,
    'tasks', coalesce((
      select jsonb_agg(t.name order by t.position)
        from public.diagnostic_bot_tasks x join public.diagnostic_client_tasks t on t.id = x.task_id
       where x.bot_id = b.id
    ), '[]'::jsonb),
    'result', p_result);
end;
$$;

revoke all on function public.assistant_record_bot_run(text, text, integer, text) from public, anon;
grant execute on function public.assistant_record_bot_run(text, text, integer, text) to authenticated;

-- Roles: system_admin and an 'all' bot_account (every bot), a 'client'
-- bot_account (its own client's), on the primary instance. As 0314,
-- with each bot's tasks in place of its automation.
create or replace function public.assistant_bots()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r text := coalesce((select public.auth_role()), '');
  scope text := public.bot_account_scope();
  scope_client uuid := public.bot_account_client();
begin
  if not public.is_primary_instance() or (r <> 'system_admin' and scope is null) then
    raise exception 'bots_not_allowed' using errcode = '42501',
      hint = 'Only a system admin or an automation account can list bots.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'bot', to_jsonb(bt) - 'created_by',
      'tasks', coalesce((
        select jsonb_agg(jsonb_build_object('name', t.name, 'status', t.status, 'deployed_on', t.deployed_on, 'hours_saved', t.hours_saved) order by t.position)
          from public.diagnostic_bot_tasks x join public.diagnostic_client_tasks t on t.id = x.task_id
         where x.bot_id = bt.id
      ), '[]'::jsonb),
      'client', c.name,
      'runs', coalesce((
        select jsonb_agg(jsonb_build_object('ran_at', r.ran_at, 'result', r.result, 'items', r.items, 'note', r.note) order by r.ran_at desc)
          from (select * from public.diagnostic_bot_runs r where r.bot_id = bt.id order by r.ran_at desc limit 20) r
      ), '[]'::jsonb)
    ) order by c.name, bt.code)
      from public.diagnostic_bots bt
      join public.diagnostic_clients c on c.id = bt.client_id
     where c.archived_at is null
       and (r = 'system_admin' or scope = 'all' or bt.client_id = scope_client)
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.assistant_bots() from public, anon;
grant execute on function public.assistant_bots() to authenticated;
