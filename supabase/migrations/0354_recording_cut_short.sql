-- =============================================================
-- Migration 0354: say when a recording was cut short
--
-- WHY (Jason, 2026-12-29). Geo-Sci recorded one weekly meeting twice,
-- once in AiMS HQ and once in Teams. The Teams transcript ran 45m 48s;
-- the AiMS HQ one stopped at 26m 06s. Nothing said so: the recording
-- was saved as a complete meeting, and the only way to see it was to
-- read both transcripts side by side. The row could not say why it
-- stopped either, because it kept neither who ended it nor how long
-- the meeting was meant to be.
--
-- These columns keep that, so a recording that ended early says so
-- on its meeting and, next time, says how it ended:
--
--   ended_by       'stop'      somebody pressed Stop, or ended the meeting
--                  'sweep'     no audio for 30 minutes (the tab slept or
--                              closed); the cron finished it
--                  'replaced'  another screen started a recording while
--                              this one had gone quiet
--   expected_ms    how long the page's clock had run at Stop: the
--                  length the meeting was meant to have. Null when the
--                  page never got to say (sweep, replaced).
--   audio_ms       how much audio AssemblyAI heard.
--   missing_chunks minutes of audio that never arrived and were
--                  skipped when the rest was joined.
--
-- ACCESS. No role gains a write. meeting_recordings still has no rule
-- for anyone signed in; src/lib/recordings writes it with the service
-- role after checking canManageCompanyMeetings, as before (0353).
-- =============================================================

alter table public.meeting_recordings
  add column if not exists ended_by text
    check (ended_by is null or ended_by in ('stop', 'sweep', 'replaced')),
  add column if not exists expected_ms bigint check (expected_ms is null or expected_ms >= 0),
  add column if not exists audio_ms bigint check (audio_ms is null or audio_ms >= 0),
  add column if not exists missing_chunks integer not null default 0 check (missing_chunks >= 0);

comment on column public.meeting_recordings.ended_by is
  'How the recording ended: stop (a person), sweep (no audio for 30 minutes) or replaced (another screen started one). 0354.';
comment on column public.meeting_recordings.expected_ms is
  'The page clock at Stop: how long the meeting was meant to be. Null when the page never said. 0354.';
comment on column public.meeting_recordings.audio_ms is
  'Milliseconds of audio AssemblyAI heard. 0354.';
comment on column public.meeting_recordings.missing_chunks is
  'Minutes of audio that never arrived and were skipped. 0354.';
