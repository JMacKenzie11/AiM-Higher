// RE-SCORE MEETINGS AN OLDER RUBRIC SCORED, and ask for their score
// videos again.
//
//   npx tsx --tsconfig scripts/tsconfig.json scripts/rescore-rubric.mts [--apply] [--instance <sub>] [meetingId ...]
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

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const instanceArg = argv.includes("--instance") ? argv[argv.indexOf("--instance") + 1] : null;
const ids = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--instance");

function fail(msg: string): never {
  console.error(`\n  ${msg}\n`);
  process.exit(1);
}

// The webhook's Production settings, read from Vercel for this run.
async function productionWebhook(): Promise<{ config: MeetingReadyConfig; appUrl: string }> {
  const token = process.env.VERCEL_TOKEN;
  const project = process.env.VERCEL_PROJECT_ID;
  if (!token || !project) fail("VERCEL_TOKEN and VERCEL_PROJECT_ID are needed to read the webhook settings.");
  const team = process.env.VERCEL_TEAM_ID ? `&teamId=${process.env.VERCEL_TEAM_ID}` : "";
  const res = await fetch(`https://api.vercel.com/v9/projects/${project}/env?decrypt=true${team}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) fail(`Vercel answered ${res.status} reading the project's env.`);
  const body = (await res.json()) as { envs: Array<{ key: string; value?: string; target?: string[]; type: string }> };
  const wanted = ["MEETING_READY_WEBHOOK_URL", "MEETING_READY_WEBHOOK_HEADER", "MEETING_READY_WEBHOOK_KEY", "NEXT_PUBLIC_APP_URL"];
  const env: Record<string, string | undefined> = {};
  for (const key of wanted) {
    const row = body.envs.find((e) => e.key === key && (e.target ?? []).includes("production"));
    if (row && row.type === "sensitive") fail(`${key} is a sensitive variable; Vercel does not return its value.`);
    env[key] = row?.value;
  }
  const config = webhookConfig(env);
  if (!config) fail("MEETING_READY_WEBHOOK_URL is not set in Production.");
  if (!env.NEXT_PUBLIC_APP_URL) fail("NEXT_PUBLIC_APP_URL is not set in Production.");
  return { config, appUrl: env.NEXT_PUBLIC_APP_URL };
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

      const run = await scoreMeeting(client, {
        model,
        transcript: m.transcript_text,
        contextBlock: speakerBlock ? `${companyBlock}\n\n${speakerBlock}` : companyBlock,
        facts,
        names,
      });
      const title = m.meeting_title ?? m.file_name.replace(/\.(txt|vtt|docx)$/i, "").replace(/[_-]+/g, " ").trim();
      const date = meetingDateIn(m.created_at, timezone);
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

      if (sub !== "@") {
        console.log("  webhook: not the primary instance, not sent");
        continue;
      }
      const payload = meetingReadyPayload({
        meetingId: m.id,
        companyId: m.company_id,
        companyName: ctx.companyName,
        meetingTitle: title,
        meetingDateIso: date,
        origin: instanceOrigin("@", webhook!.appUrl),
        rubric: fresh,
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
  });
}

console.log(
  `\n${found} meeting(s) ${APPLY ? "re-scored" : "read (dry run, nothing written)"}${failed ? `, ${failed} problem(s)` : ""}${unchecked ? `, ${unchecked} instance(s) not checked` : ""}.`
);
if (failed) process.exit(1);
