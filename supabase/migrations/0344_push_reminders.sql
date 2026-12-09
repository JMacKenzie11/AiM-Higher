-- 0344: push reminders on a person's phone or computer.
--
-- Jason, 2026-12-08. A person who turns reminders on gets one short
-- reminder a weekday at 8:00 in their company's timezone, when they
-- have a commitment due today or one still open from the day before,
-- summing up everything they have open. Sent with web push (VAPID),
-- through the installed app's service worker (public/sw.js).
--
-- 1. push_subscriptions: one row per device a person turned reminders
--    on for. It belongs to a person, not a company: no company_id. The
--    person reads and deletes their own rows, and nobody else's, system
--    admins included. Rows arrive through save_push_subscription() (2).
--    The sender reads them with the service role.
-- 2. save_push_subscription(): turning reminders on. Saves the device
--    for the caller. A browser's subscription is one device: if that
--    device was still subscribed for someone else (who never turned it
--    off or signed out), it moves to the caller, so a shared computer
--    never shows one person's commitments to the next.
-- 3. push_log: one row per send, the outcome only, never the text.
--    Read by a system admin. Written by the sender (service role).
-- 4. push_reminder_runs: the daily reminder's ledger, one row per
--    person, kind and local day, written before sending. A second run
--    of the job the same day finds the row and sends nothing. Service
--    role only.
--
-- All three tables are closed to an AI app: they are created after
-- 0270, so the event trigger gives each assistant_refused, and the
-- function is not on the assistant menu (assistant_request_gate). The
-- function also refuses an assistant itself.
--
-- Harness: "push subscriptions · the person only", red before 0344.

-- ---- 1. Subscriptions ----------------------------------------------------

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  -- The push service's address for this browser: a capability URL.
  endpoint text not null unique
    check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  -- The browser's encryption keys for the message (base64url).
  p256dh text not null check (char_length(p256dh) between 20 and 200),
  auth text not null check (char_length(auth) between 8 and 100),
  -- "iPhone", "Chrome on Mac": from the browser, for the person's list.
  device_label text check (device_label is null or char_length(device_label) <= 120),
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  failure_count integer not null default 0 check (failure_count >= 0)
);

comment on table public.push_subscriptions is
  'Devices a person turned reminders on for (0344). Their own rows only; written through save_push_subscription(); sent to with the service role.';

create index if not exists push_subscriptions_profile on public.push_subscriptions (profile_id);

alter table public.push_subscriptions enable row level security;

-- Roles: the row's own person, any role. Nobody else, system_admin
-- included: a device is personal, and nothing in the product reads
-- another person's.
drop policy if exists push_subscriptions_select_own on public.push_subscriptions;
create policy push_subscriptions_select_own on public.push_subscriptions
for select to authenticated
using (profile_id = (select auth.uid()));

-- Roles: the row's own person, any role (turning a device off).
drop policy if exists push_subscriptions_delete_own on public.push_subscriptions;
create policy push_subscriptions_delete_own on public.push_subscriptions
for delete to authenticated
using (profile_id = (select auth.uid()));

-- No insert or update rule: rows arrive through
-- save_push_subscription(), and the sender's bookkeeping
-- (last_success_at, failure_count) is the service role's.

-- ---- 2. Turning reminders on --------------------------------------------

-- Roles that may call it: any signed-in person, for themselves only
-- (the row's profile is always auth.uid()). Not an AI app.
create or replace function public.save_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_device_label text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_me uuid := (select auth.uid());
  v_id uuid;
begin
  if v_me is null or (select public.is_assistant()) then
    raise exception 'push_not_allowed' using errcode = '42501',
      hint = 'Reminders are turned on by the person, in AiMS-HQ.';
  end if;
  -- The endpoint is this browser's own; only that browser holds it. A
  -- row for it under someone else is a device that changed hands.
  insert into public.push_subscriptions as s (profile_id, endpoint, p256dh, auth, device_label)
  values (v_me, p_endpoint, p_p256dh, p_auth, nullif(left(btrim(coalesce(p_device_label, '')), 120), ''))
  on conflict (endpoint) do update
     set profile_id = excluded.profile_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         device_label = excluded.device_label,
         created_at = case when s.profile_id = excluded.profile_id then s.created_at else now() end,
         last_success_at = case when s.profile_id = excluded.profile_id then s.last_success_at else null end,
         failure_count = 0
  returning id into v_id;
  return v_id;
end;
$$;

comment on function public.save_push_subscription(text, text, text, text) is
  'Turns reminders on for this device, for the caller (0344). A device subscribed for someone else moves to the caller.';

revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;

-- ---- 3. The send log ------------------------------------------------------

create table if not exists public.push_log (
  id bigint generated always as identity primary key,
  profile_id uuid references public.profiles(id) on delete set null,
  kind text not null check (kind in ('daily_reminder', 'test')),
  -- sent: the push service took it. gone: the device is no longer
  -- subscribed (404/410) and its row was deleted. failed: anything
  -- else, after one retry.
  outcome text not null check (outcome in ('sent', 'gone', 'failed')),
  status_code integer,
  created_at timestamptz not null default now()
);

comment on table public.push_log is
  'One row per push sent to one device: the outcome, never the message (0344). Written by the sender with the service role.';

create index if not exists push_log_created on public.push_log (created_at desc);

alter table public.push_log enable row level security;

-- Roles: read only, system_admin. No write rule: the service role.
drop policy if exists push_log_select on public.push_log;
create policy push_log_select on public.push_log
for select to authenticated
using ((select public.auth_role()) = 'system_admin');

-- ---- 4. The daily reminder's ledger --------------------------------------

create table if not exists public.push_reminder_runs (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('daily_reminder')),
  local_date date not null,
  created_at timestamptz not null default now(),
  primary key (profile_id, kind, local_date)
);

comment on table public.push_reminder_runs is
  'One row per person, reminder kind and local day, written before sending, so a second run sends nothing twice (0344). Service role only.';

-- RLS on and no rule at all: only the service role reads or writes it.
alter table public.push_reminder_runs enable row level security;
