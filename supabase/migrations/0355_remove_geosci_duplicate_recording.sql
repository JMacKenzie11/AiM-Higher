-- =============================================================
-- Migration 0355: remove one duplicate meeting at Geo-Sci
--
-- WHY (Jason, 2026-12-29/30). Geo-Sci recorded their 2026-12-29 weekly
-- meeting twice: in AiMS HQ ("Weekly meeting, December 29, 2026",
-- overall score 6.7) and in Teams ("2026-12-29 Weekly Leadership
-- Meeting (Geo Sci)", 7.7). Jason asked for the 6.7 one to be deleted.
-- The cause of its being cut short was found (someone clicked out of
-- Run meeting at about 26 minutes; PR #771), and the Teams transcript
-- is the full meeting.
--
-- ONE ROW. The delete names the meeting by id AND company AND title AND
-- that it was a recording, so on any database where those do not all
-- match (every instance but this one, the dev clone) it removes nothing.
-- What goes with it: its analysis, its score video row and its guide
-- notes (on delete cascade); links from commitments, issues, headlines
-- and the recording row are set null and those rows stay.
--
-- ACCESS. No policy changes and no role gains a write. This is a
-- one-off data change, run by the migration role.
-- =============================================================

do $$
declare
  removed integer;
begin
  delete from public.meetings
   where id = '34294584-9753-47a0-9bfa-e322b9a842c7'
     and company_id = '2eb772b2-74a3-4073-af27-f6c078aa0cf2'
     and meeting_title = 'Weekly meeting, December 29, 2026'
     and provider_file_id like 'recording:%';
  get diagnostics removed = row_count;
  raise notice '0355: removed % meeting(s)', removed;
end
$$;
