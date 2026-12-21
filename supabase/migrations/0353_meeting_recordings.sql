-- =============================================================
-- Migration 0353: record the weekly meeting in the room
--
-- WHY (Jason, 2026-12-21). Run meeting gets a Record switch. The
-- laptop running AiMS HQ records the room's microphone; AssemblyAI
-- turns the audio into a transcript with each speaker marked; the
-- transcript becomes a meeting of the company, analysed exactly as an
-- uploaded one. Decisions: meetings are held in one room; an outside
-- transcription service is fine; keep the transcript only, not the
-- audio.
--
-- 1. meeting_recordings: one row per recording, from Start to the
--    meeting it became. No rule for anyone signed in: the server
--    actions (src/lib/recordings/actions.ts) check who may and write
--    with the service role, as transcript uploads do. AI apps are
--    refused it by 0270's trigger, as every new table.
-- 2. The private bucket meeting-recordings. No rule on storage.objects
--    for it: the browser uploads each minute of audio through a
--    one-off signed upload URL the server action makes after its
--    check; only the service role reads or deletes. The audio is
--    deleted once its transcript is saved (and a failed recording's
--    after seven days).
--
-- ACCESS. No role gains a write. Who may record is
-- canManageCompanyMeetings (system admin, the company's admin, an
-- assigned guide, a portfolio admin switched on as the company's admin):
-- the same people who may upload a transcript.
-- =============================================================

-- ---- 1. Recordings -------------------------------------------------------

create table if not exists public.meeting_recordings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  started_by uuid references public.profiles(id) on delete set null,
  status text not null default 'recording'
    check (status in ('recording', 'transcribing', 'saving', 'done', 'failed', 'discarded')),
  -- The browser's audio type (audio/webm or audio/mp4), for the upload.
  mime_type text not null check (mime_type ~ '^audio/[a-z0-9.+-]+' and char_length(mime_type) <= 80),
  -- Minutes of audio uploaded so far: pieces 0 .. chunk_count-1.
  chunk_count integer not null default 0 check (chunk_count between 0 and 600),
  -- Where AssemblyAI's "done" call goes (this instance's address), and
  -- a hash of the one-off value it must carry. Null on a local machine:
  -- the page and the cron ask AssemblyAI instead.
  webhook_base text check (webhook_base is null or webhook_base ~ '^https://'),
  webhook_token_hash text,
  -- AssemblyAI's transcript id, once submitted.
  provider_id text check (provider_id is null or provider_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  attempts integer not null default 0,
  -- The meeting it became.
  meeting_id uuid references public.meetings(id) on delete set null,
  error text,
  audio_deleted boolean not null default false,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);

comment on table public.meeting_recordings is
  'Meetings recorded on Run meeting: audio in the meeting-recordings bucket until AssemblyAI has transcribed it, then a meeting (0353). Written by src/lib/recordings with the service role.';

-- One recording at a time per company.
create unique index if not exists meeting_recordings_one_live
  on public.meeting_recordings (company_id) where status = 'recording';

create index if not exists meeting_recordings_open
  on public.meeting_recordings (status, updated_at)
  where status in ('recording', 'transcribing', 'saving') or audio_deleted = false;

alter table public.meeting_recordings enable row level security;

-- Roles: none. No select, insert, update or delete rule for anyone
-- signed in; the recordings actions check canManageCompanyMeetings and
-- write with the service role.

-- ---- 2. The audio bucket -------------------------------------------------

-- Private, and no rule on storage.objects for it: only the service role
-- reads or deletes, and uploads arrive through signed upload URLs.
-- A minute of audio is about a quarter of a megabyte; 10 MB is room
-- for a browser that ignores the bitrate it was asked for.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('meeting-recordings', 'meeting-recordings', false, 10485760, array['audio/*'])
on conflict (id) do nothing;
