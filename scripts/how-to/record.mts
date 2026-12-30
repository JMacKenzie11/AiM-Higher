// RECORD A HOW-TO VIDEO, SILENT (Jason, 2026-12-07).
//
//   npm run how-to:build && npm run how-to:serve   (the dev clone, every UI switch on as in production)
//   npm run how-to:dev                             (the same on next dev, for a task whose save
//                                                   needs the page to refresh: docs/e2e.md)
//   npm run how-to:record -- <task_key> [outDir]
//
// Plays one script from tasks.ts on the dev copy of Meridian
// Construction Group, signed in as one of its people (never a system
// admin, so the screen is what a customer sees), and records it at
// 1280x720 with a visible cursor. Writes, to outDir/<task_key>/:
//   recording.webm  the screen, no sound
//   meta.json       title, page, roles, match phrases, the narration,
//                   cues (the second each line starts) and the length
// publish.mts sends both to the main instance for a Grok Bot to voice.
//
// WHAT IT WRITES: on the dev clone only (it refuses production). The
// recorder's password is set to a fresh random one for the run, and
// whatever the script adds is removed when it ends, failed or not.

import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

for (const line of readFileSync(".env.local", "utf8").split("\n")) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
// PROD_SUPABASE_URL's real home, as for publish.mts and stale.mts. It
// does not override what .env.local set.
try {
  process.loadEnvFile(".env.provisioning");
} catch {
  // Missing: the production check below then refuses.
}

const { createClient } = await import("@supabase/supabase-js");
const { chromium } = await import("playwright");
const { todayInTimezone } = await import("@/lib/dates");
const { taskByKey } = await import("./tasks");

const key = process.argv[2];
if (!key) throw new Error("Usage: npm run how-to:record -- <task_key> [outDir]");
const task = taskByKey(key);
const outDir = join(process.argv[3] ?? ".how-to-out", task.key);
const BASE = process.env.HOW_TO_BASE_URL ?? "http://localhost:3200";
const COMPANY = "Meridian Construction Group";
const MAX_SECONDS = 60;
const SIZE = { width: 1280, height: 720 };

const url = process.env.LOCAL_INSTANCE_SUPABASE_URL!;
const serviceKey = process.env.LOCAL_INSTANCE_SUPABASE_SERVICE_KEY!;
if (!url || !serviceKey) throw new Error("LOCAL_INSTANCE_SUPABASE_URL and _SERVICE_KEY are needed.");
// Refuse production, compared by host so a trailing slash or a path
// cannot slip past, and refuse when production's URL is not known at
// all: this sets a real person's password.
const prodUrl = process.env.PROD_SUPABASE_URL;
if (!prodUrl) throw new Error("Refusing: PROD_SUPABASE_URL is not set, so production cannot be ruled out.");
if (new URL(url).host === new URL(prodUrl).host) throw new Error("Refusing: LOCAL_INSTANCE points at production.");
const db = createClient(url, serviceKey, { auth: { persistSession: false } });

// ---- Who records it -----------------------------------------------------

const { data: company, error: companyError } = await db
  .from("companies")
  .select("id, timezone")
  .eq("name", COMPANY)
  .single<{ id: string; timezone: string | null }>();
if (companyError || !company) throw new Error(`${COMPANY} is not on the dev clone: ${companyError?.message}`);

const { data: people, error: peopleError } = await db
  .from("profiles")
  .select("id, full_name, company_id")
  .eq("company_id", company.id)
  .eq("role", task.as)
  .eq("status", "active")
  .order("full_name");
const chosen = task.person ? people?.find((p) => p.full_name === task.person) : people?.[0];
if (task.person && !chosen) throw new Error(`${task.person} is not an active ${task.as} at ${COMPANY}.`);
if (peopleError || !people?.length) throw new Error(`No active ${task.as} at ${COMPANY}: ${peopleError?.message}`);
const me = chosen as { id: string; full_name: string; company_id: string };
const { data: authUser } = await db.auth.admin.getUserById(me.id);
const email = authUser.user?.email;
if (!email) throw new Error(`${me.full_name} has no sign-in on the dev clone.`);
const password = randomBytes(18).toString("base64url");
const { error: pwError } = await db.auth.admin.updateUserById(me.id, { password });
if (pwError) throw new Error(`Setting the recorder's password: ${pwError.message}`);

const { iso: today } = todayInTimezone(company.timezone ?? "America/Denver");
const friday = (() => {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((5 - d.getUTCDay() + 7) % 7));
  return d.toISOString().slice(0, 10);
})();
const base = { db, me, today, friday };

// ---- The cursor people can follow ---------------------------------------

const CURSOR = `
(() => {
  const add = () => {
    if (document.getElementById("__howto_cursor")) return;
    const c = document.createElement("div");
    c.id = "__howto_cursor";
    // brand-exempt: pointer dot drawn as a circle
    c.style.cssText = "position:fixed;left:-40px;top:-40px;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;" +
      "background:rgba(206,220,0,.85);border:2px solid #1f3352;box-shadow:0 2px 8px rgba(31,51,82,.35);" +
      "pointer-events:none;z-index:2147483647;transition:transform .12s ease;";
    document.documentElement.appendChild(c);
    // Next's dev badge, when recording on next dev (how-to:dev).
    const hide = document.createElement("style");
    hide.textContent = "nextjs-portal{display:none!important}";
    document.documentElement.appendChild(hide);
    addEventListener("mousemove", (e) => { c.style.left = e.clientX + "px"; c.style.top = e.clientY + "px"; }, true);
    addEventListener("mousedown", () => { c.style.transform = "scale(.7)"; }, true);
    addEventListener("mouseup", () => { c.style.transform = "scale(1)"; }, true);
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", add); else add();
})();`;

// ---- Record -------------------------------------------------------------

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
const startedAt = new Date().toISOString();
let made: Record<string, string> = {};
let failed: unknown = null;
const cues: Array<{ at: number; text: string }> = [];
let duration = 0;
let contentStartsAt = 0;
let livePage: Awaited<ReturnType<Awaited<ReturnType<typeof chromium.launch>>["newPage"]>> | null = null;

try {
  // Sign in off camera.
  const signIn = await browser.newContext({ viewport: SIZE });
  const sp = await signIn.newPage();
  sp.setDefaultTimeout(120_000);
  await sp.goto(`${BASE}/sign-in`);
  await sp.getByLabel(/^email$/i).fill(email);
  await sp.getByLabel(/^password$/i).fill(password);
  await sp.getByRole("button", { name: /sign in/i }).click();
  await sp.getByTestId("user-menu-trigger").waitFor();
  const storageState = await signIn.storageState();
  await signIn.close();

  made = task.setup ? await task.setup(base) : {};

  const ctx = await browser.newContext({ viewport: SIZE, storageState, recordVideo: { dir: outDir, size: SIZE } });
  await ctx.addInitScript(CURSOR);
  const t0 = Date.now();
  const page = await ctx.newPage();
  livePage = page;
  // Errors always; every request and navigation with HOW_TO_TRACE=1.
  const at = () => ((Date.now() - t0) / 1000).toFixed(1);
  page.on("pageerror", (e) => console.error("[page error]", at(), e.message));
  page.on("console", (m) => { if (m.type() === "error") console.error("[console]", at(), m.text().slice(0, 300)); });
  page.on("requestfailed", (r) => { if (r.method() !== "GET") console.error("[request failed]", at(), r.method(), r.url().slice(0, 120), r.failure()?.errorText); });
  if (process.env.HOW_TO_TRACE) {
    page.on("request", (r) => console.error("[req]", at(), r.method(), r.url().slice(0, 100), r.headers()["next-action"]?.slice(0, 10) ?? ""));
    page.on("requestfinished", (r) => console.error("[done]", at(), r.method(), r.url().slice(0, 100)));
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) console.error("[nav]", at(), f.url()); });
  }
  page.setDefaultTimeout(60_000);
  const now = () => (Date.now() - t0) / 1000;
  const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  await page.goto(`${BASE}${task.route}`);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.mouse.move(SIZE.width / 2, SIZE.height / 2);
  await pause(900);
  contentStartsAt = Math.round(now() * 10) / 10;

  // About 2.6 words a second, Aimee's pace in the meeting videos, and a
  // breath between lines.
  const speechMs = (line: string) => (line.split(/\s+/).length / 2.6) * 1000 + 450;
  const say = async (line: string, act?: () => Promise<void>) => {
    cues.push({ at: Math.round(now() * 10) / 10, text: line });
    await Promise.all([act ? act() : Promise.resolve(), pause(speechMs(line))]);
  };
  const click = async (target: Parameters<typeof page.locator>[0] | ReturnType<typeof page.locator>) => {
    const loc = typeof target === "string" ? page.locator(target) : target;
    await loc.waitFor({ state: "visible" });
    await loc.scrollIntoViewIfNeeded();
    const box = await loc.boundingBox();
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 24 });
    await pause(180);
    await loc.click();
    await pause(250);
  };
  const type = async (target: ReturnType<typeof page.locator>, text: string) => {
    await click(target);
    await target.pressSequentially(text, { delay: 38 });
  };

  await task.play({ ...base, page, say, click, type, pause }, made);
  await pause(1200);
  duration = Math.round(now() * 10) / 10;
  const video = page.video();
  await ctx.close();
  if (video) renameSync(await video.path(), join(outDir, "recording.webm"));
} catch (err) {
  failed = err;
  // What the page showed when a step failed, to fix the step against.
  await livePage?.screenshot({ path: join(outDir, "failed.png"), fullPage: true }).catch(() => undefined);
  const rows = await livePage
    ?.evaluate(() =>
      [...document.querySelectorAll('[data-testid="commitment-row"]')].map((el) => ({
        shown: (el as HTMLElement).offsetParent !== null,
        text: (el.textContent ?? "").replace(/\s+/g, " ").slice(0, 160),
      }))
    )
    .catch(() => null);
  if (rows) writeFileSync(join(outDir, "failed-rows.json"), JSON.stringify(rows, null, 2));
} finally {
  await task.cleanup(base, made, startedAt).catch((e) => console.error("cleanup failed:", e));
  await browser.close();
}

if (failed) throw failed;

const narration = cues.map((c) => c.text).join(" ");
const meta = {
  task_key: task.key,
  title: task.title,
  route: task.route,
  roles: task.roles,
  match_phrases: task.match,
  narration,
  cues,
  content_starts_at: contentStartsAt,
  duration_seconds: duration,
  words: narration.split(/\s+/).length,
  recorded_as: `${me.full_name} (${task.as}), ${COMPANY}, dev clone`,
  recorded_from: execSync("git rev-parse --short=12 HEAD").toString().trim(),
  recorded_at: new Date().toISOString(),
};
writeFileSync(join(outDir, "meta.json"), JSON.stringify(meta, null, 2));
console.log(JSON.stringify({ ...meta, cues: cues.length }, null, 2));
if (duration > MAX_SECONDS) {
  console.error(`\nTOO LONG: ${duration}s, over ${MAX_SECONDS}s. Shorten the script.`);
  process.exit(1);
}
console.log(`\nRecorded ${outDir}/recording.webm (${duration}s). Next: npm run how-to:publish -- ${task.key}`);
