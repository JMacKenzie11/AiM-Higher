// SEND A HOW-TO RECORDING TO THE MAIN INSTANCE (Jason, 2026-12-07).
//
//   npm run how-to:publish -- <task_key> [outDir]            dry run
//   npm run how-to:publish -- <task_key> [outDir] --apply    send it
//   npm run how-to:publish -- <task_key> --notify            only tell the Grok Bot again
//
// --notify uploads nothing: it tells the Grok Bot about the task's
// newest recording already on the main instance (a webhook that failed,
// or a video to make again from the same recording).
//
// Takes what record.mts wrote (outDir/<task_key>/recording.webm and
// meta.json), uploads the recording to the main instance's private
// bucket how-to-recordings and adds a how_to_recordings row (0343).
// The Grok Bot then finds it with get_how_to_recording. It is also told,
// on the webhook the meeting videos use (lib/meeting-webhook): the same
// URL and header, event how_to.recording_ready. Those three values live
// in Vercel; copy them into .env.provisioning (MEETING_READY_WEBHOOK_URL,
// _HEADER, _KEY) for the script to read. Unset, nobody is told.
//
// A WRITE TO PRODUCTION: one file and one row, nothing else. A dry run
// by default; --apply sends it. The service key is read from the
// Supabase Management API for the run and never stored.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { createManagementClient } from "../lib/provisioning/supabase-management.ts";
import { pickApiKeys } from "../lib/provisioning/state.ts";

process.loadEnvFile(".env.provisioning");

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const notifyOnly = args.includes("--notify");
const [key, outArg] = args.filter((a) => !a.startsWith("--"));
if (!key) throw new Error("Usage: npm run how-to:publish -- <task_key> [outDir] [--apply | --notify]");

const prodUrl = process.env.PROD_SUPABASE_URL!;
const ref = new URL(prodUrl).hostname.split(".")[0];

// The meeting videos' webhook (lib/meeting-webhook/payload.ts,
// webhookConfig): a header name and its key, both or neither.
const hookUrl = process.env.MEETING_READY_WEBHOOK_URL?.trim();
const hookName = process.env.MEETING_READY_WEBHOOK_HEADER?.trim();
const hookKey = process.env.MEETING_READY_WEBHOOK_KEY?.trim();
const hookHeader = hookName && hookKey ? { [hookName]: hookKey } : {};

async function connect() {
  const management = createManagementClient({ token: process.env.SUPABASE_MANAGEMENT_TOKEN! });
  const { serviceKey } = pickApiKeys(await management.getApiKeys(ref));
  if (!serviceKey) throw new Error("The Management API returned no service key for the main instance.");
  return createClient(prodUrl, serviceKey, { auth: { persistSession: false } });
}

// Tells the Grok Bot a recording is ready, with the task's current
// video when it has one (a re-record replaces it on Vimeo, so its link
// stays the same).
async function tellGrokBot(db: ReturnType<typeof createClient>, rec: { task_key: string; title: string; route: string; duration_seconds: number }) {
  if (!hookUrl) return;
  const { data: existing } = await db
    .from("how_to_videos")
    .select("video_url")
    .eq("task_key", rec.task_key)
    .maybeSingle<{ video_url: string }>();
  const res = await fetch(hookUrl, {
    method: "POST",
    headers: { "content-type": "application/json", ...hookHeader },
    body: JSON.stringify({
      event: "how_to.recording_ready",
      task_key: rec.task_key,
      title: rec.title,
      page: rec.route,
      duration_seconds: rec.duration_seconds,
      current_video_url: existing?.video_url ?? null,
      get_recording_with: "get_how_to_recording",
      set_video_with: "save_how_to_video",
    }),
    signal: AbortSignal.timeout(10_000),
  });
  console.log(`Told the Grok Bot: ${res.status} ${res.ok ? "ok" : (await res.text()).slice(0, 200)}`);
  if (!res.ok) process.exitCode = 1;
}

const tellLine = `  tell  ${hookUrl ? `the Grok Bot's webhook (${new URL(hookUrl).host}${hookName && hookKey ? `, header ${hookName}` : ", NO HEADER"})` : "nobody (MEETING_READY_WEBHOOK_URL is not in .env.provisioning): ask the Grok Bot to run get_how_to_recording"}`;

if (notifyOnly) {
  if (!hookUrl) throw new Error("MEETING_READY_WEBHOOK_URL is not in .env.provisioning: nothing to tell.");
  const db = await connect();
  const { data: rec, error } = await db
    .from("how_to_recordings")
    .select("id, task_key, title, route, duration_seconds")
    .eq("task_key", key)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string; task_key: string; title: string; route: string; duration_seconds: number }>();
  if (error) throw new Error(`Reading the recording: ${error.message}`);
  if (!rec) throw new Error(`No recording of ${key} on the main instance. Publish one first.`);
  console.log(`NOTIFY only (${ref}): ${rec.title} (${key}), recording ${rec.id}`);
  console.log(tellLine);
  await tellGrokBot(db, rec);
  process.exit();
}
const dir = join(outArg ?? ".how-to-out", key);
const videoPath = join(dir, "recording.webm");
const metaPath = join(dir, "meta.json");
if (!existsSync(videoPath) || !existsSync(metaPath)) throw new Error(`Nothing recorded in ${dir}. Run npm run how-to:record -- ${key} first.`);

type Meta = {
  task_key: string;
  title: string;
  route: string;
  roles: string[];
  match_phrases: string[];
  narration: string;
  cues: Array<{ at: number; text: string }>;
  duration_seconds: number;
  recorded_from: string;
};
const meta = JSON.parse(readFileSync(metaPath, "utf8")) as Meta;
if (meta.task_key !== key) throw new Error(`${metaPath} is for ${meta.task_key}, not ${key}.`);
if (meta.duration_seconds > 60) throw new Error(`${key} runs ${meta.duration_seconds}s, over a minute. Shorten the script and record it again.`);
const video = readFileSync(videoPath);

const storagePath = `${key}/${new Date().toISOString().replace(/[:.]/g, "-")}.webm`;

console.log(`${apply ? "SENDING" : "DRY RUN"} to the main instance (${ref}):`);
console.log(`  ${meta.title} (${key}), ${meta.duration_seconds}s, ${(video.length / 1e6).toFixed(1)} MB, from ${meta.recorded_from}`);
console.log(`  file  how-to-recordings/${storagePath}`);
console.log(`  row   how_to_recordings, ${meta.cues.length} narration lines`);
console.log(tellLine);
if (!apply) {
  console.log("\nNothing sent. Add --apply to send it.");
  process.exit(0);
}

const db = await connect();

const { error: upError } = await db.storage
  .from("how-to-recordings")
  .upload(storagePath, video, { contentType: "video/webm", upsert: false });
if (upError) throw new Error(`Upload: ${upError.message}`);

const { data: row, error: rowError } = await db
  .from("how_to_recordings")
  .insert({
    task_key: meta.task_key,
    title: meta.title,
    route: meta.route,
    roles: meta.roles,
    match_phrases: meta.match_phrases,
    narration: meta.narration,
    cues: meta.cues,
    duration_seconds: meta.duration_seconds,
    storage_path: storagePath,
    recorded_from: meta.recorded_from,
  })
  .select("id")
  .single<{ id: string }>();
if (rowError) {
  // Leave nothing half-sent: a file with no row is invisible but still there.
  await db.storage.from("how-to-recordings").remove([storagePath]);
  throw new Error(`Recording row: ${rowError.message}`);
}
console.log(`\nSent. Recording ${row.id}.`);

await tellGrokBot(db, meta);
