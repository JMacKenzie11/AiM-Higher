-- 0343: how-to videos, recorded by Claude, voiced by a Grok Bot, shown by Aimee.
--
-- Jason, 2026-12-07. When someone asks Aimee how to do something in
-- AiMS HQ and there is a video for it, her reply opens with a card for
-- it. Each video is at most a minute. Claude writes the narration and
-- records the screen, silent, on the dev copy of Meridian; the
-- recording is saved here (scripts/how-to/publish.mts, with the service
-- role). A Grok Bot fetches it through the MCP tool
-- get_how_to_recording, voices it in Aimee's voice, posts it to Vimeo
-- and hands the link back through save_how_to_video.
--
-- 1. how_to_recordings: one row per recording made, with what the Grok
--    Bot needs to voice it (narration, cues) and what the catalog
--    copies from it (title, page, roles, phrases, length). Read by a
--    system admin. No write rule: the publish script writes it.
-- 2. how_to_videos: the catalog Aimee reads, one row per task, the
--    newest video for it. Read by everyone signed in (it is help about
--    the app, not a company's data; Aimee shows a video only to the
--    roles it lists). No write rule: rows arrive through the function.
-- 3. The private bucket how-to-recordings. No rule at all: only the
--    service role reads or writes it. The MCP tool signs a one-hour
--    link after assistant_how_to_recordings() has said the caller may.
-- 4. assistant_how_to_recordings() and assistant_save_how_to_video():
--    the Grok Bot's way in. A system admin only: the videos are one
--    library for every company, like the Classroom.
-- 5. The gate: both functions on an AI app's menu. Both tables stay
--    closed to an AI app (assistant_refused, from 0270's trigger).
--
-- Harness: "how-to videos · a system admin saves one, nobody else can",
-- red before 0343: the functions do not exist.

-- ---- 1. Recordings ------------------------------------------------------

create table if not exists public.how_to_recordings (
  id uuid primary key default gen_random_uuid(),
  task_key text not null check (task_key ~ '^[a-z0-9][a-z0-9_.-]{2,79}$'),
  title text not null check (char_length(title) between 3 and 120),
  route text not null check (route ~ '^/' and char_length(route) <= 200),
  -- Who the task is for. Empty: everyone.
  roles text[] not null default '{}',
  -- What a person might ask, for Aimee's match.
  match_phrases text[] not null default '{}',
  narration text not null check (char_length(narration) between 10 and 1500),
  -- [{ "at": seconds, "text": line }], one per narration line.
  cues jsonb not null default '[]'::jsonb check (jsonb_typeof(cues) = 'array'),
  duration_seconds numeric(5,1) not null check (duration_seconds > 0 and duration_seconds <= 60),
  storage_path text not null check (char_length(storage_path) <= 300),
  -- The commit the recording was made from.
  recorded_from text check (recorded_from is null or recorded_from ~ '^[0-9a-f]{7,40}$'),
  created_at timestamptz not null default now()
);

comment on table public.how_to_recordings is
  'Silent screen recordings of one AiMS HQ task, with narration and cues for a Grok Bot to voice (0343). Written by scripts/how-to/publish.mts.';

create index if not exists how_to_recordings_task_newest
  on public.how_to_recordings (task_key, created_at desc);

alter table public.how_to_recordings enable row level security;

-- Roles: read only, system_admin. No insert, update or delete rule:
-- the publish script writes with the service role.
drop policy if exists how_to_recordings_select on public.how_to_recordings;
create policy how_to_recordings_select on public.how_to_recordings
for select to authenticated
using ((select public.auth_role()) = 'system_admin');

-- ---- 2. The catalog -----------------------------------------------------

create table if not exists public.how_to_videos (
  id uuid primary key default gen_random_uuid(),
  task_key text not null unique check (task_key ~ '^[a-z0-9][a-z0-9_.-]{2,79}$'),
  title text not null,
  route text not null,
  roles text[] not null default '{}',
  match_phrases text[] not null default '{}',
  duration_seconds numeric(5,1) not null check (duration_seconds > 0 and duration_seconds <= 60),
  video_url text not null check (char_length(video_url) <= 500),
  vimeo_id text not null check (vimeo_id ~ '^[0-9]{3,15}$'),
  vimeo_hash text check (vimeo_hash is null or vimeo_hash ~ '^[0-9a-f]{4,32}$'),
  -- The recording this video voices: a newer recording for the task
  -- means the video needs re-voicing.
  recording_id uuid references public.how_to_recordings(id) on delete set null,
  archived boolean not null default false,
  added_by uuid references public.profiles(id) on delete set null,
  added_via text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.how_to_videos is
  'How-to videos Aimee shows, one per task (Vimeo). Written only by assistant_save_how_to_video() (0343).';

alter table public.how_to_videos enable row level security;

-- Roles: read, everyone signed in (unarchived rows; a system admin sees
-- all). Help about the app, not a company's data; who is SHOWN a video
-- is decided by its roles, in the app. No insert, update or delete
-- rule: rows arrive through assistant_save_how_to_video() only.
drop policy if exists how_to_videos_select on public.how_to_videos;
create policy how_to_videos_select on public.how_to_videos
for select to authenticated
using (not archived or (select public.auth_role()) = 'system_admin');

-- ---- 3. The recordings bucket -------------------------------------------

-- Private, and no rule on storage.objects for it: only the service role
-- reads or writes it.
insert into storage.buckets (id, name, public)
values ('how-to-recordings', 'how-to-recordings', false)
on conflict (id) do nothing;

-- ---- 4a. A recording to voice -------------------------------------------

-- Roles that may call it: system_admin only.
create or replace function public.assistant_how_to_recordings(p_task_key text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_out jsonb;
begin
  if coalesce((select public.auth_role()), '') <> 'system_admin' then
    raise exception 'how_to_not_allowed' using errcode = '42501',
      hint = 'Only a system admin can work on how-to videos.';
  end if;
  with latest as (
    select distinct on (r.task_key) r.*
      from public.how_to_recordings r
     where p_task_key is null or r.task_key = p_task_key
     order by r.task_key, r.created_at desc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'recording_id', l.id,
      'task_key', l.task_key,
      'title', l.title,
      'route', l.route,
      'roles', to_jsonb(l.roles),
      'narration', l.narration,
      'cues', l.cues,
      'duration_seconds', l.duration_seconds,
      'storage_path', l.storage_path,
      'recorded_at', l.created_at,
      'video_url', v.video_url,
      'needs_voicing', v.id is null or v.recording_id is distinct from l.id
    ) order by l.task_key), '[]'::jsonb)
    into v_out
    from latest l
    left join public.how_to_videos v on v.task_key = l.task_key
   where p_task_key is not null or v.id is null or v.recording_id is distinct from l.id;
  return v_out;
end;
$$;

comment on function public.assistant_how_to_recordings(text) is
  'The newest recording of a how-to task, or every task whose newest recording has no video yet. A system admin only (0343).';

revoke all on function public.assistant_how_to_recordings(text) from public, anon;
grant execute on function public.assistant_how_to_recordings(text) to authenticated;

-- ---- 4b. The finished video ---------------------------------------------

-- Roles that may write through it: system_admin only.
create or replace function public.assistant_save_how_to_video(p_task_key text, p_video_url text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_url text := btrim(coalesce(p_video_url, ''));
  v_match text[];
  v_id text;
  v_hash text;
  v_rec public.how_to_recordings;
  v_row public.how_to_videos;
begin
  if coalesce((select public.auth_role()), '') <> 'system_admin' then
    raise exception 'how_to_not_allowed' using errcode = '42501',
      hint = 'Only a system admin can save a how-to video.';
  end if;
  select * into v_rec from public.how_to_recordings
   where task_key = p_task_key order by created_at desc limit 1;
  if v_rec.id is null then
    raise exception 'how_to_no_recording: % has no recording', left(coalesce(p_task_key, ''), 80) using errcode = '22023';
  end if;
  if char_length(v_url) > 500 then
    raise exception 'how_to_url: too long' using errcode = '22023';
  end if;
  v_match := regexp_match(v_url, '^https://(?:www\.)?vimeo\.com/([0-9]{3,15})(?:/([0-9a-f]{4,32}))?/?(?:[?#].*)?$');
  if v_match is not null then
    v_id := v_match[1];
    v_hash := v_match[2];
  else
    v_match := regexp_match(v_url, '^https://player\.vimeo\.com/video/([0-9]{3,15})/?(?:[?#].*)?$');
    if v_match is null then
      raise exception 'how_to_url: % is not a Vimeo video link', left(v_url, 120) using errcode = '22023',
        hint = 'Use the video''s Vimeo link, such as https://vimeo.com/123456789.';
    end if;
    v_id := v_match[1];
    v_hash := (regexp_match(v_url, '[?&]h=([0-9a-f]{4,32})(?:&|#|$)'))[1];
  end if;
  insert into public.how_to_videos as h (
    task_key, title, route, roles, match_phrases, duration_seconds,
    video_url, vimeo_id, vimeo_hash, recording_id, archived, added_by, added_via
  ) values (
    v_rec.task_key, v_rec.title, v_rec.route, v_rec.roles, v_rec.match_phrases, v_rec.duration_seconds,
    v_url, v_id, v_hash, v_rec.id, false, auth.uid(),
    nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'client_id', '')
  )
  on conflict (task_key) do update set
    title = excluded.title,
    route = excluded.route,
    roles = excluded.roles,
    match_phrases = excluded.match_phrases,
    duration_seconds = excluded.duration_seconds,
    video_url = excluded.video_url,
    vimeo_id = excluded.vimeo_id,
    vimeo_hash = excluded.vimeo_hash,
    recording_id = excluded.recording_id,
    archived = false,
    added_by = excluded.added_by,
    added_via = excluded.added_via,
    updated_at = now()
  returning * into v_row;
  return jsonb_build_object(
    'task_key', v_row.task_key,
    'title', v_row.title,
    'route', v_row.route,
    'vimeo_id', v_row.vimeo_id,
    'vimeo_hash', v_row.vimeo_hash,
    'recording_id', v_row.recording_id,
    'updated_at', v_row.updated_at
  );
end;
$$;

comment on function public.assistant_save_how_to_video(text, text) is
  'Saves a Vimeo link as the how-to video for a task, from its newest recording. A system admin only (0343).';

revoke all on function public.assistant_save_how_to_video(text, text) from public, anon;
grant execute on function public.assistant_save_how_to_video(text, text) to authenticated;

-- ---- 5. The gate: 0331's, with both functions on the menu ---------------

create or replace function public.assistant_request_gate()
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  m text;
  p text;
begin
  if not public.is_assistant() then
    return;
  end if;
  if not public.assistant_session_live() then
    raise exception 'assistant_session_ended'
      using errcode = 'PT401',
            hint = 'This assistant''s access was revoked or has expired. Connect it again.';
  end if;
  if not public.assistant_client_trusted(
       nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'client_id') then
    raise exception 'assistant_client_not_approved'
      using errcode = '42501',
            hint = 'This assistant isn''t approved for AiMS.';
  end if;
  -- The roles AI apps are open to (lib/mcp/switch.ts, OPEN_ROLES).
  if coalesce((select public.auth_role()), '') not in ('system_admin', 'company_admin', 'aims_guide', 'facilitator', 'team_member', 'bot_account') then
    raise exception 'assistant_role_not_open'
      using errcode = '42501',
            hint = 'AI apps aren''t open to this account.';
  end if;
  if not public.assistant_through_route() then
    raise exception 'assistant_outside_route'
      using errcode = '42501',
            hint = 'An outside assistant reaches AiMS only through its MCP server.';
  end if;
  m := upper(coalesce(current_setting('request.method', true), ''));
  p := rtrim(coalesce(current_setting('request.path', true), ''), '/');
  -- An automation account (0314) has a menu of its own: its own
  -- profile row (the MCP route checks it is active), a bot's run and
  -- the bot list. Nothing else, whatever the rest of the menu allows.
  if (select public.auth_role()) = 'bot_account' then
    if (m in ('GET', 'HEAD') and p = '/profiles')
       or (m = 'POST' and p = '/rpc/assistant_record_bot_run')
       or (m in ('GET', 'POST') and p = '/rpc/assistant_bots') then
      return;
    end if;
    raise exception 'assistant_not_on_menu: % %', m, p
      using errcode = '42501',
            hint = 'An automation account may only report and list bots.';
  end if;
  if m in ('GET', 'HEAD') and p in (
       '/commitments', '/commitment_occurrences', '/issues',
       '/success_measures', '/success_measure_entries', '/success_measure_targets',
       '/functions', '/function_roles', '/function_decision_rights', '/function_competencies',
       '/companies', '/profiles', '/guide_assignments', '/portfolio_assignments',
       '/quarters', '/strategic_focus_areas', '/annual_goals', '/priorities',
       '/company_foundation', '/foundation_items') then
    return;
  end if;
  if m = 'POST' and p in ('/commitments', '/issues', '/success_measure_entries', '/aimee_handoffs') then
    return;
  end if;
  if m in ('GET', 'POST') and p in (
       '/rpc/assistant_meeting_summaries', '/rpc/assistant_meetings', '/rpc/assistant_meeting_full',
       '/rpc/assistant_company_people') then
    return;
  end if;
  -- A company's recap video (0328). The function checks who may.
  if m = 'POST' and p = '/rpc/assistant_set_recap_video' then
    return;
  end if;
  -- A team meeting's score video (0331). The function checks who may.
  if m = 'POST' and p = '/rpc/assistant_set_meeting_score_video' then
    return;
  end if;
  -- How-to videos (0343): a recording to voice, and the finished video
  -- handed back. The functions check who may (a system admin only).
  if m = 'POST' and p in ('/rpc/assistant_how_to_recordings', '/rpc/assistant_save_how_to_video') then
    return;
  end if;
  if m = 'POST' and p = '/rpc/assistant_record_bot_run' then
    return;
  end if;
  if m in ('GET', 'POST') and p = '/rpc/assistant_bots' then
    return;
  end if;
  raise exception 'assistant_not_on_menu: % %', m, p
    using errcode = '42501',
          hint = 'An outside assistant may only use the AiMS menu.';
end;
$$;
