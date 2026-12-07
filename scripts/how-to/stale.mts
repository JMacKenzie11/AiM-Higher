// WHICH HOW-TO VIDEOS ARE BEHIND THE APP (Jason, 2026-12-07).
//
//   npm run how-to:stale
//
// For every task in tasks.ts: never recorded, recorded but not yet
// voiced, or behind, meaning its help page or its page's code has
// changed since the commit it was recorded from. Reads the main
// instance's how_to_recordings and how_to_videos (0343), read only.

import { execSync } from "node:child_process";
import { createManagementClient } from "../lib/provisioning/supabase-management.ts";
import { TASKS } from "./tasks.ts";

process.loadEnvFile(".env.provisioning");
const management = createManagementClient({ token: process.env.SUPABASE_MANAGEMENT_TOKEN! });
const ref = new URL(process.env.PROD_SUPABASE_URL!).hostname.split(".")[0];

type Latest = { task_key: string; recorded_from: string | null; recording_id: string; video_recording_id: string | null };
const latest = await management.runQuery<Latest>(
  ref,
  `select distinct on (r.task_key) r.task_key, r.recorded_from, r.id recording_id, v.recording_id video_recording_id
     from public.how_to_recordings r left join public.how_to_videos v on v.task_key = r.task_key
    order by r.task_key, r.created_at desc`
);
const byKey = new Map(latest.map((l) => [l.task_key, l]));

let behind = 0;
for (const t of TASKS) {
  const l = byKey.get(t.key);
  const appDir = `src/app/(app)${t.route}`;
  let state: string;
  if (!l) state = "never recorded";
  else if (!l.recorded_from) state = "recorded (commit unknown)";
  else {
    const changed = execSync(`git diff --name-only ${l.recorded_from} HEAD -- "docs/help/${t.help}.md" "${appDir}" ${t.watch.map((w) => `"${w}"`).join(" ")} scripts/how-to/tasks.ts`)
      .toString()
      .trim();
    state = changed ? `BEHIND: changed since ${l.recorded_from}: ${changed.split("\n").join(", ")}` : "current";
    if (changed) behind++;
  }
  const voiced = !l ? "" : l.video_recording_id === l.recording_id ? ", voiced" : ", waiting for the Grok Bot";
  console.log(`${t.key.padEnd(32)} ${state}${voiced}`);
}
if (behind) console.log(`\n${behind} behind. Record them again: npm run how-to:record -- <task_key>, then how-to:publish.`);
