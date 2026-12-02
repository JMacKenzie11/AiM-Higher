-- =============================================================
-- Migration 0336: a bot has a name
--
-- WHY (Jason, 2026-12-02). A bot had only its code, the lower-case
-- hyphenated key it reports runs under. The Bots lists showed that
-- code. A bot now has a plain name ("Invoice reminders"), entered first
-- on the bot's form and shown in the lists; the code stays the key the
-- bot reports with.
--
-- BACKFILL. An existing bot is named from its code, hyphens as spaces,
-- the first letter capitalised ("benson-invoice-reminders" becomes
-- "Benson invoice reminders"). It can be renamed on the client's page.
--
-- ACCESS. A column only. The table's policies (system_admin writes,
-- 0308) and assistant_bots() (whole row, 0334) are unchanged.
-- =============================================================

alter table public.diagnostic_bots
  add column if not exists name text;

update public.diagnostic_bots
   set name = upper(left(replace(code, '-', ' '), 1)) || substr(replace(code, '-', ' '), 2)
 where name is null;

alter table public.diagnostic_bots
  alter column name set not null;

alter table public.diagnostic_bots
  drop constraint if exists diagnostic_bots_name_length;
alter table public.diagnostic_bots
  add constraint diagnostic_bots_name_length check (length(btrim(name)) between 1 and 100);

comment on column public.diagnostic_bots.name is
  'The bot''s plain name, shown in the Bots lists (0336). code is the key it reports runs under.';
