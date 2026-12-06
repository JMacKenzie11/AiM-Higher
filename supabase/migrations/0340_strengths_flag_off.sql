-- =============================================================
-- Migration 0340 — strengths off, fleet-wide
--
-- Jason, 2026-12-06: the strengths assessment is not being offered
-- for now. The settings page stops showing the switch (features.ts,
-- `hidden`) and this turns it off where it is on.
--
-- ---- WHAT THIS DOES NOT DO ------------------------------------
--
-- Nothing is dropped. strengths_assessments, strengths_results,
-- strengths_responses, user_strengths and the strengths team tables
-- keep every row and every policy. Turning a flag off hides a
-- surface; it must not be the thing that loses a company's data.
-- Switching the flag back on restores exactly what was there.
--
-- The delete is logged by the 0173 trigger on company_features like
-- any other disable (actor null: no signed-in user), so the
-- entitlement history records what happened and when. Same shape
-- as 0223.
-- =============================================================

delete from public.company_features
 where feature = 'strengths';
