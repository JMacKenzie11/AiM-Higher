// SEND A HOW-TO RECORDING TO THE MAIN INSTANCE (Jason, 2026-12-07).
//
//   npm run how-to:publish -- <task_key> [outDir]            dry run
//   npm run how-to:publish -- <task_key> [outDir] --apply    send it
//
// Takes what record.mts wrote (outDir/<task_key>/recording.webm and
// meta.json), uploads the recording to the main instance's private
// bucket how-to-recordings and adds a how_to_recordings row (0343).
// The Grok Bot then finds it with get_how_to_recording. When
// HOW_TO_WEBHOOK_URL is set (with HOW_TO_WEBHOOK_KEY, sent as a bearer
// token), it is also told, with event how_to.recording_ready.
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
const [key, outArg] = args.filter((a) => !a.startsWith("--"));
if (!key) throw new Error("Usage: npm run how-to:publish -- <task_key> [outDir] [--apply]");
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

const prodUrl = process.env.PROD_SUPABASE_URL!;
const ref = new URL(prodUrl).hostname.split(".")[0];
const storagePath = `${key}/${new Date().toISOString().replace(/[:.]/g, "-")}.webm`;

console.log(`${apply ? "SENDING" : "DRY RUN"} to the main instance (${ref}):`);
console.log(`  ${meta.title} (${key}), ${meta.duration_seconds}s, ${(video.length / 1e6).toFixed(1)} MB, from ${meta.recorded_from}`);
console.log(`  file  how-to-recordings/${storagePath}`);
console.log(`  row   how_to_recordings, ${meta.cues.length} narration lines`);
console.log(`  tell  ${process.env.HOW_TO_WEBHOOK_URL ? "the Grok Bot's webhook" : "nobody (HOW_TO_WEBHOOK_URL is not set): ask the Grok Bot to run get_how_to_recording"}`);
if (!apply) {
  console.log("\nNothing sent. Add --apply to send it.");
  process.exit(0);
}

const management = createManagementClient({ token: process.env.SUPABASE_MANAGEMENT_TOKEN! });
const { serviceKey } = pickApiKeys(await management.getApiKeys(ref));
if (!serviceKey) throw new Error("The Management API returned no service key for the main instance.");
const db = createClient(prodUrl, serviceKey, { auth: { persistSession: false } });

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

if (process.env.HOW_TO_WEBHOOK_URL) {
  const res = await fetch(process.env.HOW_TO_WEBHOOK_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(process.env.HOW_TO_WEBHOOK_KEY ? { authorization: `Bearer ${process.env.HOW_TO_WEBHOOK_KEY}` } : {}),
    },
    body: JSON.stringify({
      event: "how_to.recording_ready",
      task_key: meta.task_key,
      title: meta.title,
      page: meta.route,
      duration_seconds: meta.duration_seconds,
      next: "Call get_how_to_recording with this task_key, voice it in Aimee's voice, post it to Vimeo (Replace video if current_video_url is set) and call save_how_to_video.",
    }),
  });
  console.log(`Told the Grok Bot: ${res.status} ${res.ok ? "ok" : await res.text()}`);
}
