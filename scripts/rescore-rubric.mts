// RE-SCORE MEETINGS AN OLDER RUBRIC SCORED, and ask for their score
// videos again.
//
//   npx tsx --tsconfig scripts/tsconfig.json scripts/rescore-rubric.mts [--apply] [--instance <sub>] [meetingId ...]
//   ... --webhook-only <meetingId ...>   post the webhook again with the
//       score already stored, no readings, nothing written (a resend
//       after the receiver refused one)
//
// Finds every team meeting whose stored rubric score is older than
// RUBRIC_VERSION (rubric.ts), on every active instance or the one named,
// or only the meeting ids given. For each it reads the meeting again
// against the current rubric (three readings, as the pipeline does),
// with AiMS HQ's facts as they stand now and the speaker names stored
// on the analysis, and prints the old score beside the new one.
//
// Without --apply it reads, reports, and changes nothing. The readings
// are model calls, so a dry run costs what a real one does.
//
// With --apply, for each meeting:
//   1. facilitation_review_json.rubric and .overall, and score_overall,
//      are replaced with the new score. Nothing else on the analysis
//      row changes, and no commitment, issue or email is touched.
//   2. On the primary instance only, the "meeting ready" webhook is
//      posted again with the new score, so the Grok Bot remakes the
//      score video and hands it back with set_meeting_score_video
//      (the page shows the newest). Its URL, header and key are read
//      from the Vercel project's Production env for this run and are
//      never printed or written down.
//
// Production and every live instance: Jason's explicit go, per run
// (CLAUDE.md).

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import Anthropic from "@anthropic-ai/sdk";
import { runWithInstance } from "@/lib/instances/context";
import { listActiveInstances, lookupInstance } from "@/lib/instances/registry";
import { instanceOrigin } from "@/lib/instances/instance-origin";
import { loadCompanyContext, formatCompanyContext } from "@/lib/transcripts/analyze";
import { formatSpeakerMap, type SpeakerMap, type StoredSpeaker } from "@/lib/transcripts/speakers";
import { meetingDateIn } from "@/lib/transcripts/due-phrase";
import { transcriptModel } from "@/lib/transcripts/model";
import { loadRubricFacts } from "@/lib/leadership/rubric/facts";
import { scoreMeeting } from "@/lib/leadership/rubric/score-meeting";
import { RUBRIC_VERSION } from "@/lib/leadership/rubric/rubric";
import { readStoredRubric, storedOutOf, toStoredRubric, type StoredRubric } from "@/lib/leadership/rubric/stored";
import { meetingReadyPayload, webhookConfig, type MeetingReadyConfig } from "@/lib/meeting-webhook/payload";

for (const f of [".env.provisioning", ".env.local"]) {
  try {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {}
}

function fail(msg: string): never {
  console.error(`\n  ${msg}\n`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const WEBHOOK_ONLY = argv.includes("--webhook-only");
const APPLY = argv.includes("--apply") || WEBHOOK_ONLY;
if (WEBHOOK_ONLY && argv.filter((a) => !a.startsWith("--")).length === 0) fail("--webhook-only needs meeting ids.");
const instanceArg = argv.includes("--instance") ? argv[argv.indexOf("--instance") + 1] : null;
const ids = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--instance");

// The webhook's Production settings for this run. Each is read
// decrypted from the Vercel project's Production env (the project
// listing returns values still encrypted). A variable Vercel holds as
// sensitive returns no value: pass it in this run's environment instead
// (MEETING_READY_WEBHOOK_KEY=... npx tsx ...), never in a file. The app's
// address defaults to the primary instance's.
async function productionWebhook(): Promise<{ config: MeetingReadyConfig; appUrl: string }> {
  const token = process.env.VERCEL_TOKEN;
  const project = process.env.VERCEL_PROJECT_ID;
  if (!token || !project) fail("VERCEL_TOKEN and VERCEL_PROJECT_ID are needed to read the webhook settings.");
  const team = process.env.VERCEL_TEAM_ID ? `teamId=${process.env.VERCEL_TEAM_ID}` : "";
  const auth = { headers: { authorization: `Bearer ${token}` } };
  const res = await fetch(`https://api.vercel.com/v9/projects/${project}/env?${team}`, auth);
  if (!res.ok) fail(`Vercel answered ${res.status} listing the project's env.`);
  const body = (await res.json()) as { envs: Array<{ id: string; key: string; target?: string[]; type: string }> };
  const env: Record<string, string | undefined> = {};
  for (const key of ["MEETING_READY_WEBHOOK_URL", "MEETING_READY_WEBHOOK_HEADER", "MEETING_READY_WEBHOOK_KEY"]) {
    if (process.env[key]) {
      env[key] = process.env[key];
      continue;
    }
    const row = body.envs.find((e) => e.key === key && (e.target ?? []).includes("production"));
    if (!row) continue;
    if (row.type === "sensitive") fail(`${key} is sensitive in Vercel; pass it in this run's environment.`);
    const one = await fetch(`https://api.vercel.com/v1/projects/${project}/env/${row.id}?${team}`, auth);
    if (!one.ok) fail(`Vercel answered ${one.status} reading ${key}.`);
    env[key] = ((await one.json()) as { value?: string }).value;
  }
  // An Authorization header carries a bearer token. The receiver (a
  // Cursor automation) refused the bare key with 401 (2026-12-02).
  if (env.MEETING_READY_WEBHOOK_HEADER?.toLowerCase() === "authorization" && env.MEETING_READY_WEBHOOK_KEY && !/^bearer /i.test(env.MEETING_READY_WEBHOOK_KEY)) {
    env.MEETING_READY_WEBHOOK_KEY = `Bearer ${env.MEETING_READY_WEBHOOK_KEY}`;
  }
  const config = webhookConfig(env);
  if (!config) fail("MEETING_READY_WEBHOOK_URL is not set in Production.");
  if (env.MEETING_READY_WEBHOOK_HEADER && !config.header) fail("The webhook header has no key; pass MEETING_READY_WEBHOOK_KEY.");
  return { config, appUrl: process.env.RESCORE_APP_URL ?? "https://www.aims-hq.com" };
}

type AnalysisRow = {
  id: string;
  meeting_id: string;
  facilitation_review_json: Record<string, unknown> | null;
  speaker_map: StoredSpeaker[] | null;
};
type MeetingRow = {
  id: string;
  company_id: string;
  created_at: string;
  transcript_text: string;
  meeting_title: string | null;
  file_name: string;
  kind: string;
};

function levels(r: StoredRubric): string {
  return r.parts.map((p) => p.level).join("");
}

const webhook = APPLY ? await productionWebhook() : null;

// The meeting ready webhook, with this score. Primary instance only.
async function post(sub: string, m: MeetingRow, companyName: string, title: string, date: string, rubric: StoredRubric) {
  if (sub !== "@") {
    console.log("  webhook: not the primary instance, not sent");
    return;
  }
  const payload = meetingReadyPayload({
    meetingId: m.id,
    companyId: m.company_id,
    companyName,
    meetingTitle: title,
    meetingDateIso: date,
    origin: instanceOrigin("@", webhook!.appUrl),
    rubric,
  });
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (webhook!.config.header) headers[webhook!.config.header.name] = webhook!.config.header.value;
  try {
    const res = await fetch(webhook!.config.url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    console.log(`  webhook: receiver answered ${res.status}`);
    if (!res.ok) failed++;
  } catch (err) {
    failed++;
    console.log(`  webhook: not sent (${err instanceof Error ? err.message : String(err)})`);
  }
}
const client = new Anthropic();
const model = transcriptModel();

const subs = instanceArg ? [instanceArg] : (await listActiveInstances()).map((i) => i.subdomain);
let found = 0;
let failed = 0;
let unchecked = 0;

for (const sub of subs) {
  const instance = await lookupInstance(sub).catch(() => null);
  if (!instance) {
    // Named: a mistake. Listed: an instance this machine has no keys
    // for, reported so it is not mistaken for one with nothing to do.
    if (instanceArg) fail(`No instance "${sub}" in the registry.`);
    console.log(`${sub}: cannot be opened from here (missing keys); not checked`);
    unchecked++;
    continue;
  }
  const db = createClient(instance.supabaseUrl, instance.supabaseServiceKey, { auth: { persistSession: false } });

  await runWithInstance(instance, async () => {
    // meetings-kind: rubric scores exist only on team meetings.
    let q = db
      .from("meeting_analyses")
      .select("id, meeting_id, facilitation_review_json, speaker_map")
      .not("facilitation_review_json->rubric", "is", null);
    if (ids.length > 0) q = q.in("meeting_id", ids);
    const { data, error } = await q;
    if (error) {
      console.log(`${sub}: could not read analyses (${error.message})`);
      return;
    }
    const due = ((data ?? []) as AnalysisRow[]).filter((a) => {
      const r = readStoredRubric(a.facilitation_review_json?.rubric);
      return r !== null && (ids.length > 0 || r.version < RUBRIC_VERSION);
    });
    if (due.length === 0) return;

    for (const a of due) {
      found++;
      const old = readStoredRubric(a.facilitation_review_json!.rubric)!;
      // meetings-kind: the analysis carries a rubric, so a team meeting.
      const { data: m } = await db
        .from("meetings")
        .select("id, company_id, created_at, transcript_text, meeting_title, file_name, kind")
        .eq("id", a.meeting_id)
        .maybeSingle<MeetingRow>();
      if (!m || m.kind !== "team") {
        console.log(`${sub} ${a.meeting_id}: not a team meeting, skipped`);
        continue;
      }
      const ctx = await loadCompanyContext(db as never, m.company_id);
      const timezone = ctx.timezone ?? "UTC";
      const facts = await loadRubricFacts(db as never, {
        meetingId: m.id,
        companyId: m.company_id,
        createdAt: m.created_at,
        timezone,
      });
      // The stored map has no shared-label flag; a label is counted
      // under a name only when the map was confident, as the pipeline does.
      const speakers = (a.speaker_map ?? []).map((s) => ({ ...s, shared_label: false, evidence: "" }));
      const map = speakers.length ? ({ speakers } as unknown as SpeakerMap) : null;
      const names: Record<string, string> = {};
      for (const s of speakers) {
        if (s.name && (s.confidence === "high" || s.confidence === "medium")) names[s.label] = s.name;
      }
      const speakerBlock = formatSpeakerMap(map);
      const companyBlock = formatCompanyContext(ctx);

      const title = m.meeting_title ?? m.file_name.replace(/\.(txt|vtt|docx)$/i, "").replace(/[_-]+/g, " ").trim();
      const date = meetingDateIn(m.created_at, timezone);
      if (WEBHOOK_ONLY) {
        console.log(`${sub} ${ctx.companyName} ${date} ${m.id}: resending with the stored v${old.version} ${old.outOfTen}`);
        await post(sub, m, ctx.companyName, title, date, old);
        continue;
      }
      const run = await scoreMeeting(client, {
        model,
        transcript: m.transcript_text,
        contextBlock: speakerBlock ? `${companyBlock}\n\n${speakerBlock}` : companyBlock,
        facts,
        names,
      });
      if (!run) {
        failed++;
        console.log(`${sub} ${ctx.companyName} ${date} ${m.id}: the readings failed; left as it was`);
        continue;
      }
      const fresh = toStoredRubric(run);
      console.log(
        `${sub} ${ctx.companyName} ${date} "${title}" ${m.id}\n` +
          `  v${old.version} ${old.outOfTen} (${old.total}/${storedOutOf(old)}, ${levels(old)})  ->  v${fresh.version} ${fresh.outOfTen} (${fresh.total}/${fresh.outOf}, ${levels(fresh)})`
      );
      for (const p of fresh.parts) {
        console.log(`    ${p.name}: ${p.level}${p.better.length ? `  next: ${p.better.map((b) => b.text).join(" | ")}` : ""}`);
      }
      if (run.momentsRejected.length) console.log(`  moments not found: ${[...new Set(run.momentsRejected)].join(", ")}`);
      if (!APPLY) continue;

      const review = { ...a.facilitation_review_json!, rubric: fresh, overall: fresh.value };
      // meetings-kind: the one analysis row read above, a team meeting's.
      const { error: upErr } = await db
        .from("meeting_analyses")
        .update({ facilitation_review_json: review, score_overall: fresh.value })
        .eq("id", a.id);
      if (upErr) {
        failed++;
        console.log(`  NOT STORED: ${upErr.message}`);
        continue;
      }
      console.log("  stored");

      await post(sub, m, ctx.companyName, title, date, fresh);
    }
  });
}

console.log(
  `\n${found} meeting(s) ${WEBHOOK_ONLY ? "resent" : APPLY ? "re-scored" : "read (dry run, nothing written)"}${failed ? `, ${failed} problem(s)` : ""}${unchecked ? `, ${unchecked} instance(s) not checked` : ""}.`
);
if (failed) process.exit(1);
