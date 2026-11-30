-- =============================================================
-- Migration 0335: a bot run's reply says the items it counted again
--
-- WHY. 0334 dropped `items` from assistant_record_bot_run()'s reply
-- when bots stopped saving by the item. Callers built on 0308 and 0314
-- (the harness probes "diagnostic bots · runs through the assistant"
-- and "automation accounts · their own bots only") still read it, and
-- the run row keeps its items, so the reply says them again: the items
-- recorded, 0 for a failed run. Nothing else changes.
--
-- ACCESS. Unchanged from 0334: system_admin (any bot) and a 'client'
-- bot_account (its own client's bots), on the primary instance.
-- =============================================================

-- Roles: system_admin (any bot) and a 'client' bot_account (its own
-- client's bots), on the primary instance. Writes one run.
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
    'result', p_result, 'items', n);
end;
$$;

revoke all on function public.assistant_record_bot_run(text, text, integer, text) from public, anon;
grant execute on function public.assistant_record_bot_run(text, text, integer, text) to authenticated;
