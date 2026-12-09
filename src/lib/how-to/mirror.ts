import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { lookupInstance } from "@/lib/instances/registry";
import { howTo } from "@/lib/sync/datasets";
import { diffTable, planWrites, type Row, type TableDiff } from "@/lib/sync/diff";
import { assertNoStorageReferences, assertNotCompanyScoped, assertSourceNotEmpty, findStorageReferences } from "@/lib/sync/guards";

// THE HOW-TO CATALOG, ON EVERY INSTANCE (Jason, 2026-12-08).
//
// Grokbot saves a video on the primary (HQ) only. This copies the
// catalog from there to every other active instance, on the
// how-to-catalog cron, so a new video reaches them all within a quarter
// hour and a newly provisioned instance is filled on the first run after
// it goes active. The same dataset and the same diff as
// `npm run sync:content -- --dataset how-to`: one way, a full mirror,
// so a target's own edits are drift and are put back.
//
// A crossing file (src/lib/instances/isolation.test.ts): it runs on a
// schedule, never while serving anyone; it reads the catalog, which is
// help about the app and holds no company's data; and it only writes
// outward. Nothing it reads from a target reaches a response beyond
// counts.

const PRIMARY = "@";
const [CATALOG] = howTo.tables;

export type MirrorResult = { source: true } | { source: false; inserted: number; updated: number; deleted: number; unchanged: number };

// The primary's catalog, read once per run.
export async function readPrimaryCatalog(): Promise<Row[]> {
  const config = await lookupInstance(PRIMARY);
  if (!config) throw new Error("the primary instance (@) is not in the registry");
  const primary = await createSupabaseAdminClient(config);
  const rows = await fetchAll(primary);
  // A full mirror of nothing would delete every instance's videos. The
  // primary has had videos since 0343 shipped, so an empty read is a
  // fault (a wrong database, a failed query that returned no rows), and
  // the run stops red rather than act on it.
  assertSourceNotEmpty(CATALOG, rows);
  // The same guards sync:content applies, against the source, before
  // anything is written anywhere.
  assertNotCompanyScoped(howTo, { [CATALOG.table]: rows[0] ? Object.keys(rows[0]) : [] });
  assertNoStorageReferences(findStorageReferences(CATALOG, rows));
  return rows;
}

// One instance. The primary is the source and is left alone.
export async function mirrorCatalogTo(subdomain: string, target: SupabaseClient, source: readonly Row[]): Promise<MirrorResult> {
  if (subdomain === PRIMARY) return { source: true };
  const diff = diffTable({ spec: CATALOG, source, target: await fetchAll(target) });
  await apply(target, diff);
  return { source: false, inserted: diff.inserts.length, updated: diff.updates.length, deleted: diff.deletes.length, unchanged: diff.unchanged };
}

export function mirrorLine(r: MirrorResult): string {
  return r.source ? "source of the catalog" : `+${r.inserted} ~${r.updated} -${r.deleted} (${r.unchanged} unchanged)`;
}

// Paged, as sync:content reads. A missed page is not a smaller catalog:
// in a full mirror it reads as "these videos are gone" and deletes them
// from every target. Ordered by id so the pages do not overlap or skip.
const PAGE = 1000;
async function fetchAll(client: SupabaseClient): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client.from(CATALOG.table).select("*").order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(`reading ${CATALOG.table}: ${error.message}`);
    const page = (data ?? []) as Row[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

// Deletes before upserts, as sync:content does: task_key is unique, so a
// row re-created under a new id must leave before its replacement lands.
async function apply(client: SupabaseClient, diff: TableDiff): Promise<void> {
  const plan = planWrites([diff]);
  for (const d of plan.deletes) {
    const ids = d.deletes.map((r) => r.id as string);
    const { error } = await client.from(CATALOG.table).delete().in("id", ids);
    if (error) throw new Error(`deleting from ${CATALOG.table}: ${error.message}`);
  }
  for (const d of plan.upserts) {
    const { error } = await client.from(CATALOG.table).upsert([...d.inserts, ...d.updates], { onConflict: "id" });
    if (error) throw new Error(`writing ${CATALOG.table}: ${error.message}`);
  }
}
