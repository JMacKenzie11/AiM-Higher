-- =============================================================
-- Migration 0345 — remove the SOAR demo branding switch
--
-- Jason, 2026-12-09: remove the SOAR branding functionality. 0339
-- added instance_settings.brand ('aims' | 'soar') for a temporary
-- demo; the code that read and wrote it (src/lib/brand,
-- src/components/brand, the Platform page's switch) goes in the same
-- PR. Every instance read 'aims' when this was written (production
-- and promiseone, checked 2026-12-09), so nothing anyone sees changes.
--
-- Writes: none. No policy changes: the column had none of its own.
--
-- Not to be confused with SOAR-In, the workshop design feature (0332,
-- 0333), which stays.
-- =============================================================

alter table public.instance_settings
  drop column if exists brand;
