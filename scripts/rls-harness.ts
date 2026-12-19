/**
 * scripts/rls-harness.ts
 *
 * Runs RLS behaviour tests against a real Postgres, as a real caller.
 *
 * Usage:
 *   npm run rls:hazards            # every case, plus the static check
 *   npm run rls:hazards -- --case hazard-1
 *   npm run rls:hazards -- --explain     # also the InitPlan measurement
 *   npm run rls:hazards -- --batch 1     # a batch's acceptance + EXPLAIN pair
 *   npm run rls:hazards -- --pending 0176_x.sql   # probe an undeployed grant
 *
 * --batch is what an F8 batch PR pastes into its body: the deleted-user
 * test against every table in the batch, the isolation acceptance, the
 * nullable-company_id case where it applies, and a before/after EXPLAIN
 * for three caller classes. The batch's migration is applied inside
 * each transaction and rolled back with it, so the pair is measured on
 * the real policies without the clone being modified or the change
 * being deployed anywhere first.
 *
 * WHY THIS EXISTS. `npm test` runs in Node with no database, which is
 * why src/lib/auth/rls-privileges.test.ts reads migration text instead
 * of executing anything. That is the right call for a source guard and
 * useless for the question F8 actually raises: does a rewritten policy
 * still deny? Policy text can look correct and behave differently, and
 * the only thing that settles it is a session with a JWT hitting a
 * real table.
 *
 * NOT IN CI, DELIBERATELY. It needs SUPABASE_MANAGEMENT_TOKEN and it
 * points at a shared dev clone that anyone may refresh out from under
 * it. A gate that a colleague's refresh can turn red is a gate that
 * gets deleted. It is invoked by name and its output is pasted into
 * the PR body, the same way the browser passes are.
 *
 * EVERY CASE ROLLS BACK. Each one runs inside a single
 * `begin; … rollback;` sent as one statement, so the scratch tables,
 * scratch policies and scratch functions it creates never outlive the
 * check. Nothing here writes to an application table.
 *
 * EVERY CASE IS SELF-VALIDATING. A test that only ever sees the right
 * answer proves nothing — failure mode E1 in docs/failure-modes.md is
 * exactly this. So each case installs the WRONG shape and the RIGHT
 * shape side by side on scratch tables and asserts that the wrong one
 * leaks and the right one denies. If a case reports both green, the
 * case itself is broken.
 *
 * A ZERO IS NOT A PASS UNTIL A NONZERO WAS AVAILABLE. Every check
 * here whose pass condition is "0 rows" reports, in the same run, the
 * set that zero was measured against: the deleted-user case names what
 * an ordinary member sees, the isolation case names how many rows the
 * other company actually has. A zero from a working boundary and a
 * zero from an empty table are the same zero. Only one is evidence,
 * and the check cannot tell them apart without the control.
 *
 * It refuses to run against production or the control plane. The
 * target is read from LOCAL_INSTANCE_SUPABASE_URL and checked against
 * PROD_SUPABASE_URL and CONTROL_PLANE_SUPABASE_URL by project ref.
 */

import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import { createManagementClient } from "./lib/provisioning/supabase-management.ts";
import { isEntryPoint } from "./lib/entry-point.ts";
import { RECORD_SOURCES } from "../src/lib/aimee/record-sources.ts";

for (const file of [".env.local", ".env.provisioning"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // Reported by name below if something is actually missing.
  }
}

function fail(message: string): never {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

export function projectRef(url: string | undefined): string | null {
  return (url ?? "").match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1] ?? null;
}

// The clone, and only the clone.
//
// Not a warning in the docs — a refusal here. These cases create
// tables and policies, and while every one of them rolls back, a
// transaction that errors on a live database is still a transaction
// that ran on a live database.
export function resolveTarget(env: NodeJS.ProcessEnv): string {
  const clone = projectRef(env.LOCAL_INSTANCE_SUPABASE_URL);
  const prod = projectRef(env.PROD_SUPABASE_URL);
  const control = projectRef(env.CONTROL_PLANE_SUPABASE_URL);

  if (!clone) {
    fail(
      "LOCAL_INSTANCE_SUPABASE_URL is not set. This harness runs against " +
        "the dev clone and nothing else. See docs/e2e.md."
    );
  }
  if (clone === prod || clone === control) {
    fail(
      `LOCAL_INSTANCE_SUPABASE_URL resolves to ${clone}, which is also ` +
        "the production or control-plane project. Refusing to run."
    );
  }
  return clone;
}

export type CaseResult = {
  name: string;
  hazard: string;
  // What the deliberately-wrong policy did. A case is only meaningful
  // if this shows the leak it is meant to catch.
  wrong: string;
  // What the correct policy did.
  right: string;
  ok: boolean;
  detail: string;
};

// How far the clone lags the repo.
//
// A batch report is evidence, and evidence from a stale instrument is
// worth less than no evidence, because it looks the same. On
// 2026-09-13 the clone sat at 0180 while the fleet reached 0188:
// batches 6a through 6f were each measured against a clone missing
// every migration since. Their before/after pairs happened to stand,
// because batches touch disjoint tables and 0175's helpers were
// already there — a property of the ordering, not of the instrument,
// and not one to rely on twice.
// `pending` is subtracted, and that is not a loophole.
//
// A batch's own migrations are unlanded by definition — that is what
// a batch IS — and --pending applies them inside every probe
// transaction. Counting them as lag would make the gate refuse the
// exact run it was built to protect, and a gate that blocks the
// normal path gets removed rather than fixed.
//
// What it still catches is the thing it was built for: a migration
// that is neither deployed to the clone nor being applied by this
// run. On 2026-09-13 there were eight of those.
export function cloneLag(opts: {
  cloneHead: string | null;
  localMigrations: readonly string[];
  pending?: readonly string[];
}): { behind: string[]; newest: string | null } {
  const versionOf = (f: string) => f.trim().slice(0, 4);
  const versions = opts.localMigrations
    .map(versionOf)
    .filter((v) => /^\d{4}$/.test(v))
    .sort();
  const applied = new Set((opts.pending ?? []).map(versionOf));
  const newest = versions.length > 0 ? versions[versions.length - 1] : null;
  if (!opts.cloneHead) {
    return { behind: versions.filter((v) => !applied.has(v)), newest };
  }
  return {
    behind: versions.filter(
      (v) => v > (opts.cloneHead as string) && !applied.has(v)
    ),
    newest,
  };
}

export function summaryLines(results: CaseResult[]): string[] {
  const lines = [""];
  for (const r of results) {
    lines.push(`  ${(r.ok ? "PASS" : "FAIL").padEnd(6)}${r.name.padEnd(30)}${r.detail}`);
    lines.push(`  ${"".padEnd(6)}${"".padEnd(30)}wrong shape: ${r.wrong}`);
    lines.push(`  ${"".padEnd(6)}${"".padEnd(30)}right shape: ${r.right}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  lines.push("");
  lines.push(
    `  ${results.length} case${results.length === 1 ? "" : "s"}: ` +
      `${results.length - failed} pass, ${failed} fail`
  );
  lines.push("");
  return lines;
}

type Runner = <T>(sql: string) => Promise<T[]>;

// ---- Identities the cases act as -------------------------------
//
// Real profiles, not fixtures. Creating a profile means creating an
// auth.users row to satisfy the foreign key, and a case that has to
// build a user before it can ask a question is a case with more
// surface than the thing it tests.
type Identities = {
  noCompany: string; // a profile whose company_id IS NULL
  systemAdmin: string; // a profile whose role is system_admin
  member: string; // an ordinary member of some company
  memberCompany: string;
  otherCompany: string; // a different company, for the isolation case
  nobody: string; // a uuid with no profile row at all
  companyAdmin: string; // an active company_admin
  companyAdminCompany: string; // the company they administer
  guide: string; // an active aims_guide with at least one assignment
  guideCompany: string; // a company assigned to that guide
};

async function loadIdentities(run: Runner): Promise<Identities> {
  const [row] = await run<{
    no_company: string | null;
    system_admin: string | null;
    company_admin: string | null;
    company_admin_company: string | null;
    guide: string | null;
    guide_company: string | null;
    member: string | null;
    member_company: string | null;
    other_company: string | null;
  }>(`
    select
      (select id from public.profiles
        where company_id is null and status = 'active' limit 1) as no_company,
      (select id from public.profiles
        where role = 'system_admin' and status = 'active' limit 1) as system_admin,
      (select id from public.profiles
        where role = 'company_admin' and status = 'active'
          and company_id is not null limit 1) as company_admin,
      (select company_id from public.profiles
        where role = 'company_admin' and status = 'active'
          and company_id is not null limit 1) as company_admin_company,
      (select ga.guide_id from public.guide_assignments ga
         join public.profiles p on p.id = ga.guide_id
        where p.role = 'aims_guide' and p.status = 'active' limit 1) as guide,
      (select ga.company_id from public.guide_assignments ga
         join public.profiles p on p.id = ga.guide_id
        where p.role = 'aims_guide' and p.status = 'active' limit 1) as guide_company,
      (select id from public.profiles
        where company_id is not null and status = 'active'
          and role = 'team_member' limit 1) as member,
      (select company_id from public.profiles
        where company_id is not null and status = 'active'
          and role = 'team_member' limit 1) as member_company,
      -- LIVE, AND DETERMINISTIC. This was an unordered limit-1 with
      -- no deleted_at filter, so it returned whatever the heap handed
      -- back first. Two soft-deleted "Test Company" rows have sat on
      -- the clone since August; the day a bulk UPDATE moved companies
      -- around in the heap, this identity started resolving to one of
      -- them and two unrelated system_admin probes went red with
      -- "0 rows (refused by RLS)" — which is exactly what
      -- companies_hide_deleted does to a ghost, and looks exactly
      -- like a grant that stopped working.
      --
      -- It must also differ from the COMPANY ADMIN's company, not
      -- only the team member's. Adding the ordering without that
      -- clause made this resolve to the company admin's own tenant,
      -- and three cases whose whole claim is "and not in another
      -- company" started proving nothing while going green on the
      -- two probes above. Every isolation claim in this file rests on
      -- these two being different rows.
      --
      -- And not one the fixture GUIDE is assigned to, for the same
      -- reason a third time: the guide probes read this as "a company
      -- outside my caseload". Three consumers, three meanings, one
      -- identity — so it is defined here as "a live company that
      -- belongs to none of our fixtures", which is what all three
      -- actually want.
      (select c.id from public.companies c
        where c.deleted_at is null
          and c.id <> (select company_id from public.profiles
                        where company_id is not null and status='active'
                          and role='team_member' limit 1)
          and c.id <> (select company_id from public.profiles
                        where role='company_admin' and status='active'
                          and company_id is not null limit 1)
          and not exists (
            select 1 from public.guide_assignments ga
            where ga.company_id = c.id
              and ga.guide_id = (select ga2.guide_id
                                   from public.guide_assignments ga2
                                   join public.profiles p2 on p2.id = ga2.guide_id
                                  where p2.role = 'aims_guide'
                                    and p2.status = 'active' limit 1))
        order by c.id limit 1) as other_company`);

  if (
    !row?.no_company ||
    !row?.system_admin ||
    !row?.company_admin ||
    !row?.company_admin_company ||
    !row?.guide ||
    !row?.guide_company ||
    !row?.member ||
    !row?.member_company ||
    !row?.other_company
  ) {
    fail(
      "The clone does not carry the identities these cases need: a profile " +
        "with a NULL company_id, an active system_admin, an active " +
        "company_admin, an active aims_guide holding at least one " +
        "assignment, an active team_member, and a second company. Run " +
        "`npm run seed:e2e`, or refresh the clone."
    );
  }
  return {
    noCompany: row.no_company,
    systemAdmin: row.system_admin,
    companyAdmin: row.company_admin,
    companyAdminCompany: row.company_admin_company,
    guide: row.guide,
    guideCompany: row.guide_company,
    member: row.member,
    memberCompany: row.member_company,
    otherCompany: row.other_company,
    nobody: "00000000-0000-0000-0000-000000000001",
  };
}

// One transaction, always rolled back.
//
// Setup runs as the connection's own role, BEFORE the switch: creating
// a table is not something `authenticated` may do, and a harness that
// tried would be testing its own privileges rather than the policy.
// Only the assertion runs as the caller.
function asCaller(sub: string, setup: string, assertion: string): string {
  return [
    "begin;",
    setup,
    "set local role authenticated;",
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`,
    assertion,
    "rollback;",
  ].join("\n");
}

// Scratch table carrying a nullable company_id, plus the two policy
// shapes under comparison. Created as postgres, read as the caller.
function scratch(opts: {
  wrongPredicate: string;
  rightPredicate: string;
  rows: string;
}): string {
  return `
create table _rls_wrong (id int primary key, company_id uuid);
create table _rls_right (id int primary key, company_id uuid);
insert into _rls_wrong values ${opts.rows};
insert into _rls_right values ${opts.rows};
alter table _rls_wrong enable row level security;
alter table _rls_right enable row level security;
create policy p on _rls_wrong for select to authenticated
  using (${opts.wrongPredicate});
create policy p on _rls_right for select to authenticated
  using (${opts.rightPredicate});
grant select on _rls_wrong, _rls_right to authenticated;`;
}

const COUNTS =
  "select (select count(*) from _rls_wrong)::int as wrong, " +
  "(select count(*) from _rls_right)::int as right_;";

// ---- The cases -------------------------------------------------

async function hazard1(run: Runner, ids: Identities): Promise<CaseResult> {
  // IS NOT DISTINCT FROM turns deny into allow when both sides are
  // NULL. The caller has no company (every system_admin and every
  // aims_guide); the row has no company (an unrouted meeting). The
  // guarded EXISTS form these policies use today denies. The idiom
  // 0164 established for profiles_update_self does not.
  const sql = asCaller(
    ids.noCompany,
    scratch({
      wrongPredicate:
        "(select ap.company_id from public.auth_profile() ap) is not distinct from company_id",
      rightPredicate:
        "(select ap.company_id from public.auth_profile() ap) = company_id",
      rows: "(1, null), (2, gen_random_uuid())",
    }),
    COUNTS
  );
  const [r] = await run<{ wrong: number; right_: number }>(sql);
  return {
    name: "hazard-1 null-company",
    hazard: "IS NOT DISTINCT FROM matches NULL to NULL",
    wrong: `${r.wrong} row(s) visible`,
    right: `${r.right_} row(s) visible`,
    ok: r.wrong > 0 && r.right_ === 0,
    detail:
      r.wrong > 0 && r.right_ === 0
        ? "wrong shape leaks the NULL-company row, right shape denies"
        : "CASE IS BROKEN: expected the wrong shape to leak and the right shape to deny",
  };
}

// The coach's tier-one history tools read the shared organizational
// record through the CALLER'S client, so their visibility is whatever
// RLS already grants that person. They ship no policy of their own
// and widen nothing — which is a claim, and this is the probe.
//
// The claim under test is the one that would matter if it were false:
// an ordinary team member's coach must not be able to read another
// COMPANY'S commitment history. Same-company visibility is existing
// product behaviour, so it is REPORTED rather than asserted — pinning
// a number here would freeze a decision this feature did not make.
//
// The canary is a scratch table carrying both companies' rows behind
// the mistake this would be if somebody wrote the tool as a service-
// role read: a policy that admits any authenticated caller. If that
// side ever stops leaking, the case is broken and its green means
// nothing.
// The about-mode wall, permanent because the batch that would have
// carried it is spent: coach_memories already exists everywhere, so
// its before/after pair has nowhere to stand. This runs against the
// deployed schema on every invocation instead.
//
// Added 2026-09-14 with the amendment that lets a conversation ABOUT
// a team member produce memory. Part 1's policy already guarantees
// the answer, because SELECT is person-only with no role branch and
// the amendment does not touch it. It is probed anyway: "the policy
// already covers it" is the sentence in front of most of
// docs/failure-modes.md, and this is the exact question a person
// reads the help page and then wants checked.
//
// The write goes through record_coach_memory rather than an INSERT,
// because the table is FORCE ROW LEVEL SECURITY with an insert policy
// of profile_id = auth.uid(), so there is no way to plant the row
// from outside a real caller's session. That is the point of it.
// The 'directed' write path, added with 0196.
//
// The claim is not "directed rows can be written" — it is that the
// new kind changes NOTHING about whose store a row lands in. Part 1
// made that structural by giving record_coach_memory no profile_id
// parameter, and a new kind is exactly the kind of change that
// tempts somebody to add one "just for this case". So the probe
// asserts both halves: the definer path writes a directed row to the
// CALLER, and a direct insert naming somebody else is refused.
//
// Skips cleanly before 0196 lands, and runs for real under
// `--pending 0196_coach_memory_directed.sql`.
// The edit path (0197).
//
// Three claims: a caller can rewrite their OWN line; a caller cannot
// rewrite somebody else's, even naming its id directly; and the app's
// role still cannot UPDATE the table at all, so the definer function
// remains the only way in. That last one is E8 held forward through a
// change that could easily have undone it.
async function coachMemoryEdit(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;",
      pending,
      `select count(*) > 0 as ok from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'update_coach_memory';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name: "coach-memory-edit",
      hazard: "A caller edits somebody else's memory",
      wrong: "function not on this schema",
      right: "function not on this schema",
      ok: true,
      detail:
        "not applicable: 0197 has not landed here yet. Runs for real under --pending 0197_coach_memory_edit.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  // Own row: rewritten, relabelled `directed`, edited_at stamped, and
  // created_at untouched so the record still says when it first
  // appeared.
  const [own] = await run<{
    content: string;
    kind: string;
    stamped: boolean;
    created_kept: boolean;
  }>(
    [
      "begin;",
      pending,
      "set local role authenticated;",
      claims(ids.member),
      `create temp table _m as select public.record_coach_memory('inferred', 'harness: before edit', null) as id;`,
      `select public.update_coach_memory((select id from _m), 'harness: after edit');`,
      `select m.content, m.kind,
              m.edited_at is not null as stamped,
              m.created_at <= now() as created_kept
         from public.coach_memories m where m.id = (select id from _m);`,
      "rollback;",
    ].join("\n")
  );

  // Somebody else's row, named directly. The function's own
  // profile_id = auth.uid() clause is what refuses it.
  let otherTouched = -1;
  try {
    const [other] = await run<{ n: number }>(
      [
        "begin;",
        pending,
        "set local role authenticated;",
        claims(ids.companyAdmin),
        `create temp table _o as select public.record_coach_memory('said', 'harness: not yours', null) as id;`,
        claims(ids.member),
        `select public.update_coach_memory((select id from _o), 'harness: hijacked');`,
        `select count(*)::int as n from public.coach_memories
          where content = 'harness: hijacked';`,
        "rollback;",
      ].join("\n")
    );
    otherTouched = other?.n ?? -1;
  } catch {
    // The function raises when no row matches the caller, which is
    // the stronger outcome.
    otherTouched = 0;
  }

  const [priv] = await run<{ no_update: boolean }>(
    [
      "begin;",
      pending,
      `select not has_table_privilege('authenticated', 'public.coach_memories', 'update')
         as no_update;`,
      "rollback;",
    ].join("\n")
  );

  const edited = own?.content === "harness: after edit";
  // The kind is PRESERVED, not rewritten. 0197 relabelled an edited
  // row to 'directed'; 0198 reversed that by the product owner's
  // decision, because an edit is a correction rather than a change of
  // authorship. Asserted rather than left alone: silently relabelling
  // somebody's record is the failure this column exists to prevent,
  // in either direction.
  const kindKept = own?.kind === "inferred";
  const ok =
    edited && kindKept && own?.stamped === true && otherTouched === 0 && priv?.no_update === true;
  return {
    name: "coach-memory-edit",
    hazard:
      "A caller edits somebody else's memory, or the app gains a blanket UPDATE on the table",
    wrong: `edit aimed at another profile changed ${otherTouched} row(s)`,
    right: `own row rewritten=${edited}, kind preserved=${kindKept}, edited_at stamped=${own?.stamped}`,
    ok,
    detail: ok
      ? "A person can rewrite their own line and nobody else's, the kind is left as it was, and `authenticated` still holds no UPDATE privilege: the definer function is the only way in."
      : `edited=${edited} kindKept=${kindKept} stamped=${own?.stamped} otherTouched=${otherTouched} (want 0) noUpdatePriv=${priv?.no_update}`,
  };
}

// The boundary the static allowlist check cannot see (0199).
//
// From 0199 a portfolio admin reaches a company's content through
// is_admin_for(), a function that never names the role — so the
// static check passes regardless. This asserts the thing that
// actually matters: WITHOUT an assignment they write nothing, WITH
// one they write only that company, and the assignment they can
// create is only ever their own.
//
// Five claims, because four of them are the ways this could be
// wrong in a direction nobody would notice:
//   1. no assignment -> content write refused (the role's definition)
//   2. assignment    -> content write succeeds (the feature works)
//   3. assignment to A -> content write in B still refused (the
//      assignment is per-company, not a switch)
//   4. cannot insert an assignment naming somebody else (self-only,
//      which is the clause decision 2 rests on)
//   5. home_company_id set, no assignment -> content write STILL
//      refused (0200). This is the one the audit bought. The first
//      design put home into `company_id`, and the audit then found
//      ten policies granting on a bare company match with no role
//      test, three of them writes — so that design would have handed
//      a landing preference the rights of membership. Home lives in
//      its own column now and nothing in the database reads it. This
//      claim is what keeps that true, and it asserts the home was
//      really set first, so a refused UPDATE cannot pass it by
//      leaving the column null.
// ---- 0222: a function's Lead writes its role description --------
//
// The widening: anyone who heads up a function can write their
// company's role descriptions. They are usually a team_member, so
// no list of platform roles can express this and the relationship
// has to.
//
// ANY document, not only the seat they hold. That is the product's
// call, taken before 0222 reached a database: heading up a function
// is the threshold for writing these, not a claim over one row. So
// "another seat's document" is a 1 here, and the case earns its
// keep on what stays 0 — another company's, and the chart itself.
//
// CLAUDE.md's rule for a role widening is what this case is shaped
// around: run AS the granted role, assert the write that must now
// succeed AND a write the same role must still be refused, and be
// shown failing against the pre-fix schema before the green is
// believed. Run without --pending 0222 and the first claim goes red,
// which is the proof that it is the policy doing the work.
//
// The lead is seeded per run and made the lead of a real function,
// because the clone has no team_member who leads anything and a
// fixture that comes back null would report NOT PROVEN rather than
// passing on an absent caller.
async function roleDescriptionLeadWrites(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "role-description-lead-writes";
  const hazard =
    "A function's Lead cannot write their company's role descriptions, or can reach past them";

  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;",
      pending,
      `select count(*) > 0 as ok from information_schema.tables
        where table_schema='public' and table_name='role_descriptions';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name,
      hazard,
      wrong: "table not on this schema",
      right: "table not on this schema",
      ok: true,
      detail:
        "not applicable: 0221 has not landed here yet. Runs for real under --pending 0221_role_descriptions_off_chart.sql,0222_lead_writes_own_role_description.sql.",
    };
  }

  const LEAD = "aaaaaaaa-0000-4000-8000-00000000lead".replace("lead", "1ead");
  const A = ids.companyAdminCompany;

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  // A real team_member in the admin's company, made the lead of one
  // function. The SECOND function is the control: same caller, a
  // seat they do not hold.
  const seed = `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${LEAD}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-lead@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${LEAD}', '${A}', 'Harness Lead', 'team_member', 'active');
update public.functions set lead_id = '${LEAD}'
 where id = (select id from public.functions
              where company_id = '${A}' and archived = false
              order by sort_order limit 1);`;

  const mine = `(select id from public.functions
                  where company_id = '${A}' and lead_id = '${LEAD}'
                  and archived = false limit 1)`;
  const notMine = `(select id from public.functions
                     where company_id = '${A}' and archived = false
                       and coalesce(lead_id, '00000000-0000-0000-0000-000000000000') <> '${LEAD}'
                     order by sort_order limit 1)`;

  const count = async (sql: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(sql);
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };

  const saveFor = (fnExpr: string, title: string) => `
insert into public.role_descriptions (company_id, function_id, title)
values ('${A}', ${fnExpr}, '${title}');
insert into public.role_description_versions
  (role_id, company_id, function_id, version_number, snapshot_document, body_json)
select rd.id, '${A}', rd.function_id, 1, '{}'::jsonb, '{"harness":true}'::jsonb
  from public.role_descriptions rd where rd.title = '${title}';
select count(*)::int as n from public.role_description_versions v
  join public.role_descriptions rd on rd.id = v.role_id
 where rd.title = '${title}';`;

  const ownSeat = await count(
    [
      "begin;", pending, seed,
      "set local role authenticated;", claims(LEAD),
      saveFor(mine, "harness: lead own seat"),
      "rollback;",
    ].join("\n")
  );

  const otherSeat = await count(
    [
      "begin;", pending, seed,
      "set local role authenticated;", claims(LEAD),
      saveFor(notMine, "harness: lead other seat"),
      "rollback;",
    ].join("\n")
  );

  // An off-chart role has no function and therefore no lead. It stays
  // admin-and-guide.
  const offChart = await count(
    [
      "begin;", pending, seed,
      "set local role authenticated;", claims(LEAD),
      saveFor("null", "harness: lead off chart"),
      "rollback;",
    ].join("\n")
  );

  // The lead must not gain anything else on the way past. The chart
  // itself is the obvious neighbour.
  const renamesFunction = await count(
    [
      "begin;", pending, seed,
      "set local role authenticated;", claims(LEAD),
      `with u as (update public.functions set title = 'harness renamed'
                   where id = ${mine} returning id)
        select count(*)::int as n from u;`,
      "rollback;",
    ].join("\n")
  );

  const checks: Array<[string, number, number]> = [
    ["own seat's document", ownSeat, 1],
    ["another seat's document", otherSeat, 1],
    ["an off-chart role", offChart, 1],
    // The boundary that did not move. Leading a function has never
    // carried the right to rename one, and a widening on documents
    // must not quietly become one on the chart.
    ["renaming the function they lead", renamesFunction, 0],
  ];
  const failures = checks.filter(([, got, want]) => got !== want);

  return {
    name,
    hazard,
    wrong:
      "a lead cannot write their company's documents, or gains the chart with them",
    right: "own seat=1, another seat=1, off-chart=1, function rename=0",
    ok: failures.length === 0,
    detail:
      (failures.length === 0 ? "" : "MISMATCH: ") +
      checks.map(([label, got]) => `${label}=${got}`).join(", "),
  };
}

// ---- 0226: the Agent Hub's two tables ---------------------------
//
// The claim: a system admin shapes what every company sees, and
// nobody else can, while every signed-in user can still read enough
// to render their picker.
//
// The read being WIDE is the deliberate half and the one worth
// asserting. A member who cannot read `agents` gets an empty agent
// picker, which looks like a broken product rather than a denied
// one — so "member reads" is a claim, not an oversight.
//
// Each refusal is paired with a control on the same statement as a
// system_admin, because a write that fails for an unrelated reason
// reports identically to one the policy refused.
// 0231 makes every agent write conditional on this database being
// the authoring one, and the clone is not. The two probes below are
// about DIFFERENT hazards — who may write at all, and whether an
// agent managed from elsewhere is locked — so they establish the
// authoring context and leave the authoring rule itself to
// authoring-instance-wall, which asserts both halves of it.
//
// Without this their CONTROLS fail: "system_admin renames an agent"
// returns 0 not because the role check broke but because the
// instance is a reader. A probe that goes red for a reason it is not
// about is a probe nobody trusts.
//
// A DO block rather than a bare update, so the same string is a
// no-op against a schema from before 0231 and these probes keep
// running under --pending for the earlier migrations they exercise.
const AUTHORING = `
do $$ begin
  update public.instance_settings set is_primary = true;
exception when undefined_table then null; end $$;`;

// The principles check kept with a published agent (0256).
//
// agent_principles_checks records what a system admin was shown before
// publishing. The same wall as agent_versions (0228): system admins
// read and insert, on the authoring instance, as themselves; nobody
// rewrites a check. Five claims, each against one case:
//   1. a system admin, authoring, as themselves      inserts (want 1)
//   2. the same, recording somebody else as checker  refused (want 0)
//   3. a system admin on a non-authoring instance    refused (want 0)
//   4. a company admin                               inserts nothing, reads nothing
//   5. a system admin rewriting a check              refused (want 0)
// Red before 0256: the table does not exist, so claim 1 is 0.
async function agentPrinciplesChecks(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "agent-principles-checks";
  const hazard = "A principles check is written by someone other than a system admin, or rewritten after publishing";
  const NOT_AUTHORING = `
do $$ begin
  update public.instance_settings set is_primary = false;
exception when undefined_table then null; end $$;`;
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const insert = (checker: string) => `insert into public.agent_principles_checks
      (agent_id, prompt_sha, principles_sha, status, conflicts, checked_by)
    select id, 'harness', 'harness', 'checked', '[]'::jsonb, '${checker}' from public.agents limit 1;`;
  const count = `select count(*)::int as n from public.agent_principles_checks where prompt_sha = 'harness';`;
  const n = async (parts: string[]): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(["begin;", pending, ...parts, "rollback;"].join("\n"));
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };
  const as = (sub: string) => ["set local role authenticated;", claims(sub)];
  const admin = await n([AUTHORING, ...as(ids.systemAdmin), insert(ids.systemAdmin), count]);
  const asOther = await n([AUTHORING, ...as(ids.systemAdmin), insert(ids.companyAdmin), count]);
  const notAuthoring = await n([NOT_AUTHORING, ...as(ids.systemAdmin), insert(ids.systemAdmin), count]);
  const companyAdminWrites = await n([AUTHORING, ...as(ids.companyAdmin), insert(ids.companyAdmin), count]);
  const companyAdminReads = await n([
    AUTHORING, ...as(ids.systemAdmin), insert(ids.systemAdmin), "reset role;", ...as(ids.companyAdmin), count,
  ]);
  const rewrite = await n([
    AUTHORING, ...as(ids.systemAdmin), insert(ids.systemAdmin),
    `with u as (update public.agent_principles_checks set conflicts = '[{"x":1}]'::jsonb where prompt_sha = 'harness' returning id)
     select count(*)::int as n from u;`,
  ]);
  const ok = admin === 1 && asOther === 0 && notAuthoring === 0 && companyAdminWrites === 0 && companyAdminReads === 0 && rewrite === 0;
  const right =
    `system admin, authoring, as themselves: ${admin} (want 1) | as somebody else: ${asOther} (want 0) | ` +
    `on a non-authoring instance: ${notAuthoring} (want 0) | company admin inserts: ${companyAdminWrites} (want 0), ` +
    `reads: ${companyAdminReads} (want 0) | system admin rewrites a check: ${rewrite} (want 0)`;
  return {
    name,
    hazard,
    wrong: "a check written or rewritten outside a system admin's own insert",
    right,
    ok,
    detail: ok
      ? "Only a system admin records a principles check, as themselves, where agents are authored; nobody rewrites one."
      : admin !== 1
        ? `THE GRANT DOES NOT WORK: a system admin cannot record a check (is 0256 applied?). ${right}`
        : right,
  };
}

// Free meeting analyses for prospects (0265).
//
// Kept apart from every company, and read only by system admins.
// Five claims, each against one case:
//   1. a system admin, as themselves              inserts (want 1)
//   2. the same, recording somebody else          refused (want 0)
//   3. a company admin                            inserts nothing (want 0)
//   4. a company admin, a guide, a member          read nothing (want 0)
//   5. a system admin rewriting one               refused (want 0)
// Red before 0265: the table does not exist, so claim 1 is 0.
async function leadMeetingAnalyses(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "lead-meeting-analyses";
  const hazard = "A prospect's meeting analysis is read or written by anyone but a system admin";
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const insert = (creator: string) => `insert into public.lead_meeting_analyses
      (full_name, email, company_name, transcript_text, created_by)
    values ('Harness Lead', 'harness@example.com', 'Harness Co', 'harness transcript', '${creator}');`;
  const count = `select count(*)::int as n from public.lead_meeting_analyses where full_name = 'Harness Lead';`;
  const n = async (parts: string[]): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(["begin;", pending, ...parts, "rollback;"].join("\n"));
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };
  const as = (sub: string) => ["set local role authenticated;", claims(sub)];
  const seeded = [...as(ids.systemAdmin), insert(ids.systemAdmin), "reset role;"];
  const admin = await n([...as(ids.systemAdmin), insert(ids.systemAdmin), count]);
  const asOther = await n([...as(ids.systemAdmin), insert(ids.companyAdmin), count]);
  const companyAdminWrites = await n([...as(ids.companyAdmin), insert(ids.companyAdmin), count]);
  const companyAdminReads = await n([...seeded, ...as(ids.companyAdmin), count]);
  const guideReads = await n([...seeded, ...as(ids.guide), count]);
  const memberReads = await n([...seeded, ...as(ids.member), count]);
  const rewrite = await n([
    ...as(ids.systemAdmin), insert(ids.systemAdmin),
    `with u as (update public.lead_meeting_analyses set status = 'complete' where full_name = 'Harness Lead' returning id)
     select count(*)::int as n from u;`,
  ]);
  const ok =
    admin === 1 && asOther === 0 && companyAdminWrites === 0 &&
    companyAdminReads === 0 && guideReads === 0 && memberReads === 0 && rewrite === 0;
  const right =
    `system admin as themselves: ${admin} (want 1) | as somebody else: ${asOther} (want 0) | ` +
    `company admin inserts: ${companyAdminWrites} (want 0) | reads as company admin: ${companyAdminReads}, ` +
    `guide: ${guideReads}, member: ${memberReads} (want 0 each) | system admin rewrites one: ${rewrite} (want 0)`;
  return {
    name,
    hazard,
    wrong: "a lead analysis read or written outside a system admin's own insert",
    right,
    ok,
    detail: ok
      ? "Only a system admin reads or records a lead analysis, as themselves; nobody rewrites one through the API."
      : admin !== 1
        ? `THE GRANT DOES NOT WORK: a system admin cannot record a lead analysis (is 0265 applied?). ${right}`
        : right,
  };
}

async function agentHubWrites(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "agent-hub-writes";
  const hazard =
    "A company admin edits the agent catalogue, or a member cannot read it";

  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;",
      pending,
      `select count(*) > 0 as ok from information_schema.tables
        where table_schema='public' and table_name='agents';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name,
      hazard,
      wrong: "table not on this schema",
      right: "table not on this schema",
      ok: true,
      detail:
        "not applicable: 0226 has not landed here yet. Runs for real under --pending 0226_agent_hub.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  const count = async (sql: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(sql);
      return r?.n ?? -1;
    } catch {
      // A statement-level refusal is what an INSERT with no
      // admitting policy actually produces.
      return 0;
    }
  };

  const rename = (title: string) =>
    `with u as (update public.agents set title = '${title}'
                 where slug = 'ask-better-questions' returning id)
      select count(*)::int as n from u;`;

  const addCategory = (slugv: string) =>
    `insert into public.agent_categories (name, slug, sort_order)
       values ('Harness', '${slugv}', 99);
     select count(*)::int as n from public.agent_categories
      where slug = '${slugv}';`;

  // ---- system_admin: the control, and the grant ---------------
  const adminRenames = await count(
    ["begin;", pending, AUTHORING, "set local role authenticated;", claims(ids.systemAdmin),
     rename("harness: admin renamed"), "rollback;"].join("\n")
  );
  const adminAddsCategory = await count(
    ["begin;", pending, AUTHORING, "set local role authenticated;", claims(ids.systemAdmin),
     addCategory("harness-admin"), "rollback;"].join("\n")
  );

  // ---- company_admin and member: refused ----------------------
  const companyAdminRenames = await count(
    ["begin;", pending, AUTHORING, "set local role authenticated;", claims(ids.companyAdmin),
     rename("harness: company admin renamed"), "rollback;"].join("\n")
  );
  const memberRenames = await count(
    ["begin;", pending, AUTHORING, "set local role authenticated;", claims(ids.member),
     rename("harness: member renamed"), "rollback;"].join("\n")
  );
  const companyAdminAddsCategory = await count(
    ["begin;", pending, AUTHORING, "set local role authenticated;", claims(ids.companyAdmin),
     addCategory("harness-company"), "rollback;"].join("\n")
  );
  const memberDeletes = await count(
    ["begin;", pending, AUTHORING, "set local role authenticated;", claims(ids.member),
     `with d as (delete from public.agents
                  where slug = 'ask-better-questions' returning id)
       select count(*)::int as n from d;`,
     "rollback;"].join("\n")
  );

  // ---- reads: wide, and that is the point ---------------------
  const memberReadsAgents = await count(
    ["begin;", pending, AUTHORING, "set local role authenticated;", claims(ids.member),
     "select count(*)::int as n from public.agents;", "rollback;"].join("\n")
  );
  const memberReadsCategories = await count(
    ["begin;", pending, AUTHORING, "set local role authenticated;", claims(ids.member),
     "select count(*)::int as n from public.agent_categories;", "rollback;"].join("\n")
  );

  // ---- the counter-proof: the same probe, shown RED ------------
  //
  // E5 says a probe's green is not believed until it has been seen
  // failing. The usual way is to run it against the pre-fix schema,
  // and that is not available here: before 0226 these tables do not
  // exist, so the probe errors rather than failing, and an error is
  // not a red — it is the probe not running.
  //
  // So the schema is weakened instead of the fix being removed.
  // Inside a transaction that is rolled back, the policy under test
  // is replaced with a deliberately wrong one, and the SAME checks
  // are re-run. They must now come back the other way. If a
  // weakened policy still produces a passing number, the assertion
  // above was never testing anything, which is the failure mode a
  // green cannot otherwise distinguish itself from.
  //
  // Two directions, because this table's risk runs both ways: a
  // write policy that admits too much, and a read policy that
  // admits too little.

  // Wrong shape one: an update policy anybody can satisfy. This is
  // the Form-D-less mistake the convention exists to prevent.
  const weakenedCompanyAdminRenames = await count(
    ["begin;", pending, AUTHORING,
     `drop policy if exists agents_update on public.agents;
      create policy agents_update on public.agents
      for update to authenticated
      using (true) with check (true);`,
     "set local role authenticated;", claims(ids.companyAdmin),
     rename("harness: weakened policy"), "rollback;"].join("\n")
  );

  // Wrong shape two: a select policy that forgets reads are wide
  // here on purpose. A member who cannot read the catalogue gets an
  // empty agent picker, which looks like the product being broken
  // rather than like a permissions decision.
  const narrowedMemberReadsAgents = await count(
    ["begin;", pending, AUTHORING,
     `drop policy if exists agents_select on public.agents;
      create policy agents_select on public.agents
      for select to authenticated
      using ((select public.auth_role()) = 'system_admin');`,
     "set local role authenticated;", claims(ids.member),
     "select count(*)::int as n from public.agents;", "rollback;"].join("\n")
  );

  // Strings throughout, so a count and a boolean claim can sit in
  // the same list without one pretending to be the other.
  const checks: Array<[string, string, string]> = [
    ["system_admin renames", String(adminRenames), "1"],
    ["system_admin adds a category", String(adminAddsCategory), "1"],
    ["company_admin renames", String(companyAdminRenames), "0"],
    ["company_admin adds a category", String(companyAdminAddsCategory), "0"],
    ["member renames", String(memberRenames), "0"],
    ["member deletes", String(memberDeletes), "0"],
    // COUNTS, not fixed numbers. These said 5 and 3, which was true
    // only while the seed was the whole table; phase 3 lets a system
    // admin create agents, so the probe started failing on its own
    // arithmetic rather than on anything about access. The claim is
    // that reads are WIDE here — a member can see the catalogue —
    // and the counter-proof below is what gives that meaning.
    ["member reads agents", String(Number(memberReadsAgents) > 0), "true"],
    [
      "member reads categories",
      String(Number(memberReadsCategories) > 0),
      "true",
    ],
    // The counter-proof. These assert the WRONG answers, because
    // under the wrong policy the wrong answer is what a working
    // probe must see.
    ["[red] company_admin renames under a weakened update policy",
      String(weakenedCompanyAdminRenames), "1"],
    ["[red] member reads agents under a narrowed select policy",
      String(narrowedMemberReadsAgents), "0"],
  ];
  const failures = checks.filter(([, got, want]) => got !== want);

  return {
    name,
    hazard,
    wrong: "anybody but a system admin writes, or a member cannot read",
    right:
      "system_admin writes both tables; company_admin and member refused; " +
      "member reads 5 agents and 3 categories; and both assertions flip " +
      "when the policy under them is deliberately weakened",
    ok: failures.length === 0,
    detail:
      (failures.length === 0 ? "" : "MISMATCH: ") +
      checks.map(([label, got]) => `${label}=${got}`).join(", "),
  };
}

// ---- agent_versions: immutable, and admin-only to read ---------
//
// Two claims, and they need different kinds of evidence.
//
// IMMUTABLE is a PRIVILEGE claim, not a policy one. Failure mode E8
// is exactly this table's shape getting it wrong: 0129 declares
// role_description_versions immutable with nothing but the comment
// "No update policy", and Supabase's default grants mean an UPDATE
// there still RUNS, matches no rows through RLS, and reports "0 rows
// affected" — indistinguishable from a refusal. So this probe asks
// has_table_privilege directly, AND fires a real UPDATE and DELETE
// expecting SQLSTATE 42501. A probe asserting "0 rows" would pass on
// the broken version of this migration and go on passing.
//
// ADMIN-ONLY TO READ is a policy claim, so it is measured as rows,
// with a system_admin control beside it — a zero that the control
// also returns proves nothing.
async function agentVersionsWall(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "agent-versions-wall";
  const hazard =
    "A published prompt is rewritable, or readable by somebody who is not a system admin";

  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;", pending,
      `select count(*) > 0 as ok from information_schema.tables
        where table_schema='public' and table_name='agent_versions';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name, hazard,
      wrong: "table not on this schema",
      right: "table not on this schema",
      ok: true,
      detail:
        "not applicable: 0228 has not landed here yet. Runs for real under --pending 0228_agent_versions.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  // Returns a row count as a string, or the SQLSTATE when the
  // statement was refused. The two share one channel on purpose:
  // "0" and "42501" then sit side by side as different assertions on
  // the same measured value.
  //
  // `setup` runs BEFORE the role switch, as the connection's own
  // role. That is not a detail: seeding a row as the caller made the
  // read wall unmeasurable, because a member has no insert policy, so
  // every read came back 42501 from the SEED rather than 0 from the
  // read. The same rule asCaller() carries a few hundred lines up.
  const measure = async (
    sub: string,
    setup: string,
    statement: string
  ): Promise<string> => {
    try {
      const rows = await run<{ n: number }>(
        ["begin;", pending, setup, "set local role authenticated;", claims(sub),
         statement, "rollback;"].join("\n")
      );
      return String(rows?.[0]?.n ?? 0);
    } catch (error) {
      const text = String((error as Error).message ?? error);
      const code = text.match(/ERROR:\s+(\d+)/);
      return code ? code[1] : "ERROR";
    }
  };

  // ---- the privilege, asked directly -------------------------
  const [priv] = await run<{
    auth_no_update: boolean;
    auth_no_delete: boolean;
    svc_no_update: boolean;
    svc_no_delete: boolean;
    svc_no_insert: boolean;
    auth_can_select: boolean;
  }>(
    ["begin;", pending,
     `select
        not has_table_privilege('authenticated', 'public.agent_versions', 'update') as auth_no_update,
        not has_table_privilege('authenticated', 'public.agent_versions', 'delete') as auth_no_delete,
        not has_table_privilege('service_role', 'public.agent_versions', 'update') as svc_no_update,
        not has_table_privilege('service_role', 'public.agent_versions', 'delete') as svc_no_delete,
        not has_table_privilege('service_role', 'public.agent_versions', 'insert') as svc_no_insert,
        has_table_privilege('authenticated', 'public.agent_versions', 'select') as auth_can_select;`,
     "rollback;"].join("\n")
  );

  // ---- a real statement, expecting a refusal ------------------
  //
  // As system_admin, who holds every policy this table has. If even
  // THEY are refused, the verb is gone rather than merely unmatched.
  const seed = `insert into public.agent_versions
      (agent_id, version_number, prompt, publish_notes)
      select id, 9001, 'harness prompt', 'harness' from public.agents limit 1;`;

  const adminUpdate = await measure(
    ids.systemAdmin,
    seed,
    `with u as (update public.agent_versions set prompt = 'rewritten'
                 where version_number = 9001 returning id)
       select count(*)::int as n from u;`
  );
  const adminDelete = await measure(
    ids.systemAdmin,
    seed,
    `with d as (delete from public.agent_versions
                 where version_number = 9001 returning id)
       select count(*)::int as n from d;`
  );

  // ---- the read wall ------------------------------------------
  const readAs = async (sub: string) =>
    measure(sub, seed, "select count(*)::int as n from public.agent_versions;");

  const adminReads = await readAs(ids.systemAdmin);
  const memberReads = await readAs(ids.member);
  const companyAdminReads = await readAs(ids.companyAdmin);

  // ---- the counter-proof, rolled back -------------------------
  //
  // The read wall above is a pair of zeroes. Zeroes are the cheapest
  // thing in the world to produce by accident, so the same query is
  // re-run against a deliberately widened policy and must come back
  // non-zero. If it does not, the two zeroes were never a denial.
  const weakenedMemberReads = await measure(
    ids.member,
    `${seed}
     drop policy if exists agent_versions_select on public.agent_versions;
     create policy agent_versions_select on public.agent_versions
       for select to authenticated using (true);`,
    "select count(*)::int as n from public.agent_versions;"
  );

  const checks: Array<[string, string, string]> = [
    ["authenticated lacks UPDATE", String(priv?.auth_no_update), "true"],
    ["authenticated lacks DELETE", String(priv?.auth_no_delete), "true"],
    ["service_role lacks UPDATE", String(priv?.svc_no_update), "true"],
    ["service_role lacks DELETE", String(priv?.svc_no_delete), "true"],
    ["service_role lacks INSERT", String(priv?.svc_no_insert), "true"],
    ["authenticated holds SELECT", String(priv?.auth_can_select), "true"],
    ["system_admin UPDATE refused", adminUpdate, "42501"],
    ["system_admin DELETE refused", adminDelete, "42501"],
    // COUNTS, not a fixed number. The first version of these
    // asserted exactly 1, which was true only while the table was
    // nearly empty — a hundred-odd rows later the probe failed on
    // its own arithmetic rather than on anything about access. What
    // the claim actually is: an admin sees rows, nobody else sees
    // any, and the widened policy shows the non-admin exactly what
    // the admin could see all along.
    ["system_admin reads rows", String(Number(adminReads) > 0), "true"],
    ["member reads", memberReads, "0"],
    ["company_admin reads", companyAdminReads, "0"],
    [
      "[red] a widened policy shows the member everything",
      String(weakenedMemberReads === adminReads && Number(adminReads) > 0),
      "true",
    ],
  ];
  const failures = checks.filter(([, got, want]) => got !== want);

  return {
    name,
    hazard,
    wrong:
      "UPDATE returns 0 rows instead of being refused, or a non-admin reads prompts",
    right:
      "UPDATE and DELETE are refused with 42501 even for system_admin because the verb is granted to nobody; " +
      "system_admin reads, member and company_admin read nothing, and that zero flips to 1 when the policy is widened",
    ok: failures.length === 0,
    detail:
      (failures.length === 0 ? "" : "MISMATCH: ") +
      checks.map(([label, got]) => `${label}=${got}`).join(", "),
  };
}

// ---- distribution: a locked receiving side, and one door ------
//
// Phase 4a. Three claims, each needing its own kind of evidence.
//
// THE RECEIVING SIDE IS LOCKED. A managed agent (managed_from not
// null) cannot be edited by a local system_admin — the role that
// holds every other policy on the table. Measured as rows written,
// with the SAME admin editing an unmanaged agent as the control
// beside it, because a zero from a working policy and a zero from a
// broken query look identical (E4).
//
// THE WALL STILL STANDS. 0228 withheld INSERT on agent_versions from
// service_role and said why. Distribution does not change that: it
// adds a door, not a hole. So this asserts service_role STILL cannot
// insert the table directly, as a privilege, alongside the new
// EXECUTE grant.
//
// THE DOOR REFUSES AN ANONYMOUS WRITE. The function requires an
// actor. Called with null it raises, which is the guarantee 0228
// wrote down kept as a database fact.
async function agentDistributionWall(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "agent-distribution-wall";
  const hazard =
    "A local admin edits a fleet-managed agent, or a version is written with nobody's name on it";

  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;", pending, AUTHORING,
      `select count(*) > 0 as ok from information_schema.columns
        where table_schema='public' and table_name='agents'
          and column_name='managed_from';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name, hazard,
      wrong: "column not on this schema",
      right: "column not on this schema",
      ok: true,
      detail:
        "not applicable: 0230 has not landed here yet. Runs for real under --pending 0230_agent_distribution.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  const measure = async (
    sub: string,
    setup: string,
    statement: string
  ): Promise<string> => {
    try {
      const rows = await run<{ n: number }>(
        ["begin;", pending, AUTHORING, setup, "set local role authenticated;", claims(sub),
         statement, "rollback;"].join("\n")
      );
      return String(rows?.[0]?.n ?? 0);
    } catch (error) {
      const text = String((error as Error).message ?? error);
      const code = text.match(/ERROR:\s+(\d+)/);
      return code ? code[1] : "ERROR";
    }
  };

  // Two agents side by side: one managed from elsewhere, one local.
  // Seeded before the role switch, as the connection's own role.
  const seed = `
    insert into public.agents
      (slug, category_id, title, description, managed_from)
    select 'harness-managed', c.id, 'Harness managed', 'from HQ', 'hq'
      from public.agent_categories c limit 1;
    insert into public.agents
      (slug, category_id, title, description, managed_from)
    select 'harness-local', c.id, 'Harness local', 'made here', null
      from public.agent_categories c limit 1;`;

  const renameManaged = await measure(
    ids.systemAdmin, seed,
    `with u as (update public.agents set title = 'rewritten'
                 where slug = 'harness-managed' returning id)
      select count(*)::int as n from u;`
  );
  const renameLocal = await measure(
    ids.systemAdmin, seed,
    `with u as (update public.agents set title = 'rewritten'
                 where slug = 'harness-local' returning id)
      select count(*)::int as n from u;`
  );
  const deleteManaged = await measure(
    ids.systemAdmin, seed,
    `with d as (delete from public.agents
                 where slug = 'harness-managed' returning id)
      select count(*)::int as n from d;`
  );
  const versionOnManaged = await measure(
    ids.systemAdmin, seed,
    `insert into public.agent_versions (agent_id, version_number, prompt)
       select id, 9100, 'local edit' from public.agents
        where slug = 'harness-managed';
     select count(*)::int as n from public.agent_versions
      where version_number = 9100;`
  );
  const versionOnLocal = await measure(
    ids.systemAdmin, seed,
    `insert into public.agent_versions (agent_id, version_number, prompt)
       select id, 9101, 'local edit' from public.agents
        where slug = 'harness-local';
     select count(*)::int as n from public.agent_versions
      where version_number = 9101;`
  );

  // ---- the wall, as a privilege ------------------------------
  const [priv] = await run<{
    svc_no_insert: boolean;
    svc_can_execute: boolean;
    auth_no_execute: boolean;
  }>(
    ["begin;", pending, AUTHORING,
     `select
        not has_table_privilege('service_role', 'public.agent_versions', 'insert') as svc_no_insert,
        has_function_privilege('service_role',
          -- Whichever signature the schema has: 0317 added a
          -- fourteenth argument (v_follows_code) and dropped the old one.
          (select p.oid from pg_proc p
            where p.proname = 'insert_distributed_agent_version'
              and p.pronamespace = 'public'::regnamespace limit 1),
          'execute') as svc_can_execute,
        not has_function_privilege('authenticated',
          -- Whichever signature the schema has: 0317 added a
          -- fourteenth argument (v_follows_code) and dropped the old one.
          (select p.oid from pg_proc p
            where p.proname = 'insert_distributed_agent_version'
              and p.pronamespace = 'public'::regnamespace limit 1),
          'execute') as auth_no_execute;`,
     "rollback;"].join("\n")
  );

  // ---- the door refuses an anonymous write -------------------
  const doorWithoutActor = await (async () => {
    try {
      await run(
        ["begin;", pending, AUTHORING, seed,
         `select public.insert_distributed_agent_version(
            (select id from public.agents where slug = 'harness-managed'),
            9200, 'p', '[]'::jsonb, 'full_coach', false, null, null,
            '{}'::text[], null, null, 'notes', null);`,
         "rollback;"].join("\n")
      );
      return "allowed";
    } catch {
      return "refused";
    }
  })();

  // ---- and it refuses to be a way around the local policy ----
  const doorOnLocalAgent = await (async () => {
    try {
      await run(
        ["begin;", pending, AUTHORING, seed,
         `select public.insert_distributed_agent_version(
            (select id from public.agents where slug = 'harness-local'),
            9201, 'p', '[]'::jsonb, 'full_coach', false, null, null,
            '{}'::text[], null, null, 'notes', '${ids.systemAdmin}');`,
         "rollback;"].join("\n")
      );
      return "allowed";
    } catch {
      return "refused";
    }
  })();

  const checks: Array<[string, string, string]> = [
    ["system_admin renames a MANAGED agent", renameManaged, "0"],
    ["control, renames a LOCAL agent", renameLocal, "1"],
    ["system_admin deletes a MANAGED agent", deleteManaged, "0"],
    // 42501, not "0". An INSERT that no policy admits RAISES rather
    // than writing zero rows — which is the stronger of the two
    // answers, and the one E8 asks for. Expecting 0 here would have
    // been a weaker assertion that also happened to be wrong.
    ["system_admin adds a version to a MANAGED agent", versionOnManaged, "42501"],
    ["control, adds a version to a LOCAL agent", versionOnLocal, "1"],
    ["service_role still cannot INSERT agent_versions", String(priv?.svc_no_insert), "true"],
    ["service_role may EXECUTE the door", String(priv?.svc_can_execute), "true"],
    ["authenticated may NOT execute the door", String(priv?.auth_no_execute), "true"],
    ["the door refuses a null actor", doorWithoutActor, "refused"],
    ["the door refuses a local agent", doorOnLocalAgent, "refused"],
  ];
  const failures = checks.filter(([, got, want]) => got !== want);

  return {
    name,
    hazard,
    wrong:
      "a managed agent is editable locally, or a version lands with no actor, or service_role gains a blanket INSERT",
    right:
      "every local write to a managed agent is refused while the same admin writes a local agent beside it; " +
      "service_role holds EXECUTE on the one door and still no INSERT on the table; " +
      "the door refuses a null actor and refuses a local agent",
    ok: failures.length === 0,
    detail:
      (failures.length === 0 ? "" : "MISMATCH: ") +
      checks.map(([label, got]) => `${label}=${got}`).join(", "),
  };
}

// ---- One authoring instance ------------------------------------
//
// 0231. The agent tables are writable only where
// instance_settings.is_primary is true, which is one database and
// defaults to false everywhere.
//
// ---- WHY BOTH HALVES SET THE FLAG THEMSELVES -------------------
//
// The obvious probe asserts the refusals against whatever the flag
// happens to say on the database it is run against. That is a probe
// whose meaning changes when somebody flips a row — green on a
// read-only clone, red on the authoring one, for no code reason.
//
// So each half sets the flag inside its own rolled-back transaction.
// The caller, the statements and the schema are identical across the
// pair; the single boolean is the only difference. A refusal in one
// half beside a success in the other is the control E4 asks for, and
// it makes the probe say the same thing wherever it runs.
async function authoringInstanceWall(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "authoring-instance-wall";
  const hazard =
    "A client instance's admin edits agents locally, drifting from HQ and blocking the next push";

  const [exists] = await run<{ ok: boolean }>(
    ["begin;", pending,
     `select count(*) > 0 as ok from information_schema.tables
       where table_schema='public' and table_name='instance_settings';`,
     "rollback;"].join("\n")
  );
  if (!exists?.ok) {
    return {
      name, hazard,
      wrong: "table not on this schema",
      right: "table not on this schema",
      ok: true,
      detail:
        "not applicable: 0231 has not landed here yet. Runs for real under --pending 0231_primary_instance.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  // The agent a version is written against, seeded as the
  // connection's own role before the switch to authenticated.
  const seed = `
    insert into public.agents
      (slug, category_id, title, description, managed_from)
    select 'harness-authoring', c.id, 'Harness authoring', 'local', null
      from public.agent_categories c limit 1;`;

  const measure = async (
    primary: boolean,
    statement: string,
    withSeed = false
  ): Promise<string> => {
    try {
      const rows = await run<{ n: number }>(
        ["begin;", pending,
         `update public.instance_settings set is_primary = ${primary};`,
         withSeed ? seed : "",
         "set local role authenticated;", claims(ids.systemAdmin),
         statement, "rollback;"].join("\n")
      );
      return String(rows?.[0]?.n ?? 0);
    } catch (error) {
      const text = String((error as Error).message ?? error);
      const code = text.match(/ERROR:\s+(\d+)/);
      return code ? code[1] : "ERROR";
    }
  };

  // Scoped to the seeded row. An unscoped update renamed all 23
  // agents on the clone and reported 23 against an expected 1 —
  // which is the probe being wrong, not the policy, and is what the
  // control half is for.
  const RENAME = `with u as (update public.agents set title = 'rewritten'
                               where slug = 'harness-authoring' returning id)
                   select count(*)::int as n from u;`;
  const NEW_AGENT = `insert into public.agents (slug, category_id, title, description)
                       select 'harness-new-agent', c.id, 'New', 'made here'
                         from public.agent_categories c limit 1;
                     select count(*)::int as n from public.agents
                      where slug = 'harness-new-agent';`;
  const NEW_CATEGORY = `insert into public.agent_categories (name, slug, sort_order)
                          values ('Harness category', 'harness-category', 99);
                        select count(*)::int as n from public.agent_categories
                         where slug = 'harness-category';`;
  const NEW_VERSION = `insert into public.agent_versions (agent_id, version_number, prompt)
                         select id, 9300, 'p' from public.agents
                          where slug = 'harness-authoring';
                       select count(*)::int as n from public.agent_versions
                        where version_number = 9300;`;

  const renameOff = await measure(false, RENAME, true);
  const renameOn = await measure(true, RENAME, true);
  const createOff = await measure(false, NEW_AGENT);
  const createOn = await measure(true, NEW_AGENT);
  const categoryOff = await measure(false, NEW_CATEGORY);
  const categoryOn = await measure(true, NEW_CATEGORY);
  const versionOff = await measure(false, NEW_VERSION, true);
  const versionOn = await measure(true, NEW_VERSION, true);

  // ---- and the flag itself is out of reach -------------------
  //
  // The whole wall rests on one boolean, so the boolean has to be
  // unreachable from the app's own role. A system admin who could
  // write this row could promote their instance and then do
  // everything above. Asserted as a PRIVILEGE, not as a missing
  // policy. E8.
  const [priv] = await run<{
    auth_no_update: boolean;
    auth_no_insert: boolean;
    auth_no_delete: boolean;
    auth_can_select: boolean;
    svc_can_update: boolean;
    svc_no_insert: boolean;
    svc_no_delete: boolean;
  }>(
    ["begin;", pending,
     `select
        not has_table_privilege('authenticated', 'public.instance_settings', 'update') as auth_no_update,
        not has_table_privilege('authenticated', 'public.instance_settings', 'insert') as auth_no_insert,
        not has_table_privilege('authenticated', 'public.instance_settings', 'delete') as auth_no_delete,
        has_table_privilege('authenticated', 'public.instance_settings', 'select') as auth_can_select,
        has_table_privilege('service_role', 'public.instance_settings', 'update') as svc_can_update,
        not has_table_privilege('service_role', 'public.instance_settings', 'insert') as svc_no_insert,
        not has_table_privilege('service_role', 'public.instance_settings', 'delete') as svc_no_delete;`,
     "rollback;"].join("\n")
  );

  // A missing row must read as read-only, not as open. Proven by
  // deleting it inside the transaction as the owner and asking the
  // helper, rather than by reading the coalesce and believing it.
  const [absent] = await run<{ answer: boolean }>(
    ["begin;", pending,
     "delete from public.instance_settings;",
     "select public.is_primary_instance() as answer;",
     "rollback;"].join("\n")
  );

  const checks: Array<[string, string, string]> = [
    // An UPDATE that no policy admits writes zero rows; an INSERT
    // raises. Both are the true answer for their verb, which is why
    // the expectations differ.
    ["renames an agent, NOT authoring", renameOff, "0"],
    ["control, renames an agent while authoring", renameOn, "1"],
    ["creates an agent, NOT authoring", createOff, "42501"],
    ["control, creates an agent while authoring", createOn, "1"],
    ["creates a category, NOT authoring", categoryOff, "42501"],
    ["control, creates a category while authoring", categoryOn, "1"],
    ["publishes a version, NOT authoring", versionOff, "42501"],
    ["control, publishes a version while authoring", versionOn, "1"],
    ["authenticated cannot UPDATE the flag", String(priv?.auth_no_update), "true"],
    ["authenticated cannot INSERT the flag", String(priv?.auth_no_insert), "true"],
    ["authenticated cannot DELETE the flag", String(priv?.auth_no_delete), "true"],
    ["authenticated can still READ the flag", String(priv?.auth_can_select), "true"],
    ["service_role may UPDATE the flag", String(priv?.svc_can_update), "true"],
    ["service_role cannot INSERT the flag", String(priv?.svc_no_insert), "true"],
    ["service_role cannot DELETE the flag", String(priv?.svc_no_delete), "true"],
    ["a missing row reads as NOT authoring", String(absent?.answer), "false"],
  ];
  const failures = checks.filter(([, got, want]) => got !== want);

  return {
    name,
    hazard,
    wrong:
      "agents are writable on an instance that is not the authoring one, or the flag deciding that is writable from the app",
    right:
      "every agent write is refused with is_primary false and the same write by the same admin succeeds with it true; " +
      "authenticated may read the flag and holds no write verb on it; service_role may update it and cannot add or remove the row; " +
      "a missing row reads as read-only",
    ok: failures.length === 0,
    detail:
      (failures.length === 0 ? "" : "MISMATCH: ") +
      checks.map(([label, got]) => `${label}=${got}`).join(", "),
  };
}

// ---- The Role Description Builder's two read tools --------------
//
// The claim: what get_foundation and list_functions return is what
// the caller could already see in the product, because they run on
// the caller's own client and RLS decides.
//
// This probes the QUERY SHAPE those tools use rather than the tools
// themselves, which is the honest thing a database harness can say.
// The property it cannot reach — that the module never swaps in the
// service client and never takes a company id from the model — is a
// source guard in agent-tools.test.ts, because no amount of running
// SQL proves the absence of a different code path.
//
// Three callers, as instructed: a company_admin reading their own
// company and reading another's, an assigned guide, and the same
// guide with the assignment revoked inside the transaction so the
// caller is identical in both halves.
async function roleDescriptionAgentReads(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "role-description-agent-reads";
  const hazard =
    "The Role Description agent reads a company the person holding the conversation cannot";

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const A = ids.companyAdminCompany;
  const B = ids.otherCompany;
  const G = ids.guideCompany;

  const count = async (sql: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(sql);
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };

  // The exact shape list_functions uses.
  const functionsFor = (co: string) =>
    `select count(*)::int as n from public.functions
      where company_id = '${co}' and archived = false;`;

  // And get_foundation's two.
  const foundationFor = (co: string) =>
    `select (
       (select count(*) from public.company_foundation where company_id = '${co}')
       + (select count(*) from public.foundation_items where company_id = '${co}')
     )::int as n;`;

  const seeded = async (co: string): Promise<number> =>
    count(["begin;", pending, functionsFor(co), "rollback;"].join("\n"));

  const ownFunctions = await count(
    [
      "begin;", pending,
      "set local role authenticated;", claims(ids.companyAdmin),
      functionsFor(A),
      "rollback;",
    ].join("\n")
  );

  const otherFunctions = await count(
    [
      "begin;", pending,
      "set local role authenticated;", claims(ids.companyAdmin),
      functionsFor(B),
      "rollback;",
    ].join("\n")
  );

  // Seeded as the superuser first, and rolled back with everything
  // else. Without it this read returns zero because company B has no
  // Foundation, which is indistinguishable in the output from zero
  // because RLS denied it — a control that proves nothing while
  // looking exactly like one that proves something.
  const seedFoundationB = `
insert into public.foundation_items (company_id, kind, title, body, sort_order)
values ('${B}', 'core_value', 'harness: probe value', 'probe', 0);`;

  const otherFoundation = await count(
    [
      "begin;", pending, seedFoundationB,
      "set local role authenticated;", claims(ids.companyAdmin),
      foundationFor(B),
      "rollback;",
    ].join("\n")
  );

  const assignedGuide = await count(
    [
      "begin;", pending,
      "set local role authenticated;", claims(ids.guide),
      functionsFor(G),
      "rollback;",
    ].join("\n")
  );

  const unassignedGuide = await count(
    [
      "begin;", pending,
      `delete from public.guide_assignments where guide_id = '${ids.guide}';`,
      "set local role authenticated;", claims(ids.guide),
      functionsFor(G),
      "rollback;",
    ].join("\n")
  );

  // Controls. A zero that is zero because the company has no chart
  // proves nothing about RLS, and reads identically in the output.
  const bHasFunctions = await seeded(B);
  const gHasFunctions = await seeded(G);
  const bHasFoundation = await count(
    ["begin;", pending, seedFoundationB, foundationFor(B), "rollback;"].join("\n")
  );

  const notProven: string[] = [];
  if (bHasFunctions <= 0) notProven.push("company B has no functions to be denied");
  if (gHasFunctions <= 0) notProven.push("the guide's company has no functions to see");
  if (bHasFoundation <= 0) notProven.push("company B has no foundation rows to be denied");

  const checks: Array<[string, number, number]> = [
    ["own company's functions", ownFunctions, gHasFunctions >= 0 ? ownFunctions : -1],
    ["another company's functions", otherFunctions, 0],
    ["another company's foundation", otherFoundation, 0],
    ["assigned guide's functions", assignedGuide, gHasFunctions],
    ["unassigned guide's functions", unassignedGuide, 0],
  ];
  // The own-company check is "more than none", not a fixed number:
  // the clone's chart changes shape whenever somebody edits it.
  const failures = checks.filter(([label, got, want]) =>
    label === "own company's functions" ? got <= 0 : got !== want
  );

  const detail =
    checks.map(([label, got]) => `${label}=${got}`).join(", ") +
    (notProven.length > 0 ? ` | NOT PROVEN: ${notProven.join("; ")}` : "");

  return {
    name,
    hazard,
    wrong: "a tool returns rows from a company the caller cannot see",
    right:
      "own company > 0, another company = 0 for both tables, assigned guide sees the chart, the same guide unassigned sees none",
    ok: failures.length === 0 && notProven.length === 0,
    detail:
      failures.length === 0 && notProven.length === 0
        ? detail
        : "MISMATCH: " + detail,
  };
}

// ---- 0221: a role description off the chart --------------------
//
// The claim: a role_descriptions row with a NULL function_id is
// reachable by the company that owns it, and by nobody else.
//
// It exists because 0127 and 0129 reach the company by joining
// function_id to functions. A null joins to nothing, so before 0221
// an off-chart document was invisible to the person who wrote it —
// denied rather than leaked, which is the safe failure and still a
// broken feature. The re-key onto the table's own company_id is what
// this probes, and the OFF-CHART row is the one that matters: an
// on-chart row would pass under either shape and prove nothing.
//
// Four callers, as instructed: the company's own admin, an assigned
// guide, an unassigned guide, and another company's admin. Plus the
// parent check on insert, which is the hole company_id alone leaves:
// a caller's own company_id passes the with-check while role_id
// points at somebody else's role, and the row lands in a history
// that is not theirs. Reading it back is still denied. The history
// is still corrupt.
async function roleDescriptionOffChart(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "role-description-off-chart";
  const hazard = "An off-chart role description is unreachable, or reachable by the wrong company";

  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;",
      pending,
      `select count(*) > 0 as ok from information_schema.tables
        where table_schema='public' and table_name='role_descriptions';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name,
      hazard,
      wrong: "table not on this schema",
      right: "table not on this schema",
      ok: true,
      detail:
        "not applicable: 0221 has not landed here yet. Runs for real under --pending 0221_role_descriptions_off_chart.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const A = ids.companyAdminCompany;
  const B = ids.otherCompany;
  const G = ids.guideCompany;

  // Seeded by the superuser before the caller is assumed, so the row
  // under test exists regardless of whether the caller could have
  // written it. What is being asked is who can SEE it.
  const seedOffChart = (co: string, title: string) =>
    `insert into public.role_descriptions (company_id, function_id, title)
       values ('${co}', null, '${title}');`;

  const count = async (sql: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(sql);
      return r?.n ?? -1;
    } catch {
      // A statement-level refusal is the stronger outcome and is what
      // an INSERT with no admitting policy actually produces.
      return 0;
    }
  };

  // ---- Reads --------------------------------------------------
  const ownAdminSees = await count(
    [
      "begin;", pending,
      seedOffChart(A, "harness: off-chart own"),
      "set local role authenticated;", claims(ids.companyAdmin),
      `select count(*)::int as n from public.role_descriptions
         where title = 'harness: off-chart own';`,
      "rollback;",
    ].join("\n")
  );

  const otherAdminSees = await count(
    [
      "begin;", pending,
      seedOffChart(B, "harness: off-chart other"),
      "set local role authenticated;", claims(ids.companyAdmin),
      `select count(*)::int as n from public.role_descriptions
         where title = 'harness: off-chart other';`,
      "rollback;",
    ].join("\n")
  );

  const assignedGuideSees = await count(
    [
      "begin;", pending,
      seedOffChart(G, "harness: off-chart guided"),
      "set local role authenticated;", claims(ids.guide),
      `select count(*)::int as n from public.role_descriptions
         where title = 'harness: off-chart guided';`,
      "rollback;",
    ].join("\n")
  );

  // Same guide, a company they are NOT assigned to. Their assignment
  // is revoked inside the transaction rather than inventing a second
  // guide, so the caller is identical in both halves and the only
  // thing that changed is the assignment.
  const unassignedGuideSees = await count(
    [
      "begin;", pending,
      seedOffChart(G, "harness: off-chart unassigned"),
      `delete from public.guide_assignments where guide_id = '${ids.guide}';`,
      "set local role authenticated;", claims(ids.guide),
      `select count(*)::int as n from public.role_descriptions
         where title = 'harness: off-chart unassigned';`,
      "rollback;",
    ].join("\n")
  );

  // ---- Writes -------------------------------------------------
  const ownAdminWrites = await count(
    [
      "begin;", pending,
      "set local role authenticated;", claims(ids.companyAdmin),
      seedOffChart(A, "harness: off-chart write own"),
      `select count(*)::int as n from public.role_descriptions
         where title = 'harness: off-chart write own';`,
      "rollback;",
    ].join("\n")
  );

  const adminWritesOtherCompany = await count(
    [
      "begin;", pending,
      "set local role authenticated;", claims(ids.companyAdmin),
      seedOffChart(B, "harness: off-chart write other"),
      `select count(*)::int as n from public.role_descriptions
         where title = 'harness: off-chart write other';`,
      "rollback;",
    ].join("\n")
  );

  const assignedGuideWrites = await count(
    [
      "begin;", pending,
      "set local role authenticated;", claims(ids.guide),
      seedOffChart(G, "harness: off-chart write guided"),
      `select count(*)::int as n from public.role_descriptions
         where title = 'harness: off-chart write guided';`,
      "rollback;",
    ].join("\n")
  );

  const unassignedGuideWrites = await count(
    [
      "begin;", pending,
      `delete from public.guide_assignments where guide_id = '${ids.guide}';`,
      "set local role authenticated;", claims(ids.guide),
      seedOffChart(G, "harness: off-chart write unassigned"),
      `select count(*)::int as n from public.role_descriptions
         where title = 'harness: off-chart write unassigned';`,
      "rollback;",
    ].join("\n")
  );

  // ---- A version attached to somebody else's role -------------
  const crossParentVersion = await count(
    [
      "begin;", pending,
      seedOffChart(B, "harness: off-chart victim"),
      "set local role authenticated;", claims(ids.companyAdmin),
      `insert into public.role_description_versions
         (role_id, company_id, version_number, snapshot_document, body_json)
       select rd.id, '${A}', 99, '{}'::jsonb, '{"harness":true}'::jsonb
         from public.role_descriptions rd
        where rd.title = 'harness: off-chart victim';`,
      `select count(*)::int as n from public.role_description_versions
         where version_number = 99;`,
      "rollback;",
    ].join("\n")
  );

  const checks: Array<[string, number, number]> = [
    ["own admin reads own off-chart role", ownAdminSees, 1],
    ["own admin reads another company's", otherAdminSees, 0],
    ["assigned guide reads", assignedGuideSees, 1],
    ["unassigned guide reads", unassignedGuideSees, 0],
    ["own admin writes own", ownAdminWrites, 1],
    ["own admin writes another company's", adminWritesOtherCompany, 0],
    ["assigned guide writes", assignedGuideWrites, 1],
    ["unassigned guide writes", unassignedGuideWrites, 0],
    ["version attached to another company's role", crossParentVersion, 0],
  ];
  const failures = checks.filter(([, got, want]) => got !== want);

  return {
    name,
    hazard,
    wrong:
      "off-chart rows invisible to their own company, or visible / writable outside it",
    right: checks.map(([label, , want]) => `${label}=${want}`).join(", "),
    ok: failures.length === 0,
    detail:
      failures.length === 0
        ? checks.map(([label, got]) => `${label}=${got}`).join(", ")
        : "MISMATCH: " +
          failures.map(([label, got, want]) => `${label}=${got} want ${want}`).join(", "),
  };
}

async function portfolioAssignmentBoundary(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;",
      pending,
      `select count(*) > 0 as ok from information_schema.tables
        where table_schema='public' and table_name='portfolio_assignments';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name: "portfolio-assignment-boundary",
      hazard: "A portfolio admin writes company content without an assignment",
      wrong: "table not on this schema",
      right: "table not on this schema",
      ok: true,
      detail:
        "not applicable: 0199 has not landed here yet. Runs for real under --pending 0199_portfolio_assignments.sql.",
    };
  }

  // A real portfolio_admin, seeded per run: the clone has none of its
  // own, and a fixture that comes back null reports NOT PROVEN rather
  // than passing on an absent caller.
  const PA = "aaaaaaaa-0000-4000-8000-0000000000pa".replace("pa", "ba");
  const seedPa = `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${PA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-pa@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA}', null, 'Harness Portfolio Admin', 'portfolio_admin', 'active');`;

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const A = ids.memberCompany;
  const B = ids.otherCompany;
  const issue = (co: string, title: string) =>
    `insert into public.issues (company_id, title, created_by)
       values ('${co}', '${title}', '${PA}');`;

  const count = async (sql: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(sql);
      return r?.n ?? -1;
    } catch {
      // A statement-level refusal is the stronger outcome and is what
      // an INSERT with no admitting policy actually produces.
      return 0;
    }
  };

  const noAssignment = await count(
    [
      "begin;", pending, seedPa,
      "set local role authenticated;", claims(PA),
      issue(A, "harness: no assignment"),
      `select count(*)::int as n from public.issues where title = 'harness: no assignment';`,
      "rollback;",
    ].join("\n")
  );

  const withAssignment = await count(
    [
      "begin;", pending, seedPa,
      "set local role authenticated;", claims(PA),
      `insert into public.portfolio_assignments (portfolio_admin_id, company_id)
         values ('${PA}', '${A}');`,
      issue(A, "harness: with assignment"),
      `select count(*)::int as n from public.issues where title = 'harness: with assignment';`,
      "rollback;",
    ].join("\n")
  );

  const otherCompany = await count(
    [
      "begin;", pending, seedPa,
      "set local role authenticated;", claims(PA),
      `insert into public.portfolio_assignments (portfolio_admin_id, company_id)
         values ('${PA}', '${A}');`,
      issue(B, "harness: other company"),
      `select count(*)::int as n from public.issues where title = 'harness: other company';`,
      "rollback;",
    ].join("\n")
  );

  const forSomebodyElse = await count(
    [
      "begin;", pending, seedPa,
      "set local role authenticated;", claims(PA),
      `insert into public.portfolio_assignments (portfolio_admin_id, company_id)
         values ('${ids.companyAdmin}', '${A}');`,
      `select count(*)::int as n from public.portfolio_assignments
         where portfolio_admin_id = '${ids.companyAdmin}';`,
      "rollback;",
    ].join("\n")
  );

  // Claim 5 (0200). Guarded on the column, because this case also
  // runs on schemas that predate it and a missing column would error
  // the whole case rather than report on the one claim it belongs to.
  const [hasHome] = await run<{ ok: boolean }>(
    [
      "begin;", pending,
      `select count(*) > 0 as ok from information_schema.columns
        where table_schema='public' and table_name='profiles'
          and column_name='home_company_id';`,
      "rollback;",
    ].join("\n")
  );

  // Set as the portfolio admin themselves, not as the superuser, so
  // the probe covers the shape step 4 will actually ship: a person
  // choosing where they land. profiles_update_self pins role,
  // company_id and status and leaves this column open, which is only
  // safe if choosing a landing place grants nothing — the next probe.
  const homeSet = !hasHome?.ok
    ? 1
    : await count(
        [
          "begin;", pending, seedPa,
          "set local role authenticated;", claims(PA),
          `update public.profiles set home_company_id = '${A}' where id = '${PA}';`,
          `select count(*)::int as n from public.profiles
             where id = '${PA}' and home_company_id = '${A}';`,
          "rollback;",
        ].join("\n")
      );

  const homeWrites = !hasHome?.ok
    ? 0
    : await count(
        [
          "begin;", pending, seedPa,
          "set local role authenticated;", claims(PA),
          `update public.profiles set home_company_id = '${A}' where id = '${PA}';`,
          issue(A, "harness: home without assignment"),
          `select count(*)::int as n from public.issues
             where title = 'harness: home without assignment';`,
          "rollback;",
        ].join("\n")
      );

  // withAssignment wants 0 since 0245. It wanted 1: this case was
  // written to match what 0199 made the database do, not what
  // CLAUDE.md says a portfolio admin may do. Inside a company it
  // writes its four tables and reads the rest (Jason, 2026-09-29).
  const ok =
    noAssignment === 0 &&
    withAssignment === 0 &&
    otherCompany === 0 &&
    forSomebodyElse === 0 &&
    homeSet === 1 &&
    homeWrites === 0;
  return {
    name: "portfolio-assignment-boundary",
    hazard:
      "A portfolio admin writes company content, with or without an assignment, or grants an assignment to somebody else",
    wrong: `content writes landed: ${noAssignment} without an assignment, ${withAssignment} with one`,
    right: `with an assignment: ${withAssignment} in that company, ${otherCompany} in another (want 0 and 0)`,
    ok,
    detail: ok
      ? `No content write, with an assignment or without one: an assigned portfolio admin reads a company's content and writes its four tables only. An assignment naming somebody else is refused, which is the clause self-assignment rests on. ${
          hasHome?.ok
            ? "Setting home_company_id grants nothing: the write is still refused."
            : "home_company_id not on this schema; claim 5 skipped (runs under --pending 0200_home_company.sql)."
        }`
      : `no-assignment ${noAssignment} (want 0), with-assignment ${withAssignment} (want 0), other-company ${otherCompany} (want 0), for-somebody-else ${forSomebodyElse} (want 0), home-set ${homeSet} (want 1), home-writes ${homeWrites} (want 0).`,
  };
}

// Decision 7, and the only non-additive step in the portfolio
// sequence (0201). A company admin may end a guide's engagement
// without asking anybody, because a guide may stop working with a
// company that carries on using AiMS HQ.
//
// This is a ROLE WIDENING against 17 live assignment rows, so it gets
// the treatment every widening gets: the delete that must now
// succeed, and the deletes that must still be refused. Three of the
// four claims are refusals, and the third is the one to read twice.
//
//   1. company_admin deletes a guide assignment in their own company
//      -> succeeds (the feature)
//   2. ... in ANOTHER company -> refused (it is their company, not
//      the role, that admits them)
//   3. a team_member of the same company -> refused. The widening is
//      to company_admin, not to "anybody who works here".
//
// A fourth claim used to live here: that a company_admin could NOT
// delete a PORTFOLIO assignment, which was decision 5. Decision 11
// reversed that, and the claim moved rather than flipping in place —
// it belongs to portfolio-assignment-company-access, whose whole
// subject is that table. This case is about guides.
async function guideAssignmentRevocation(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const CO = ids.companyAdminCompany;

  // Seeded per run and rolled back. The clone's own 17 rows belong to
  // real guides on real companies, and a probe that deletes one of
  // those to prove it can is a probe that has to be trusted not to
  // leak out of its transaction. This one only ever touches a row it
  // made.
  const seedGuideRow = (company: string) => `
insert into public.guide_assignments (guide_id, company_id)
values ('${ids.guide}', '${company}')
on conflict do nothing;`;

  // THE COUNT RUNS WITH THE ROLE RESET, AND THAT IS NOT A DETAIL.
  //
  // The first version of this case counted as the caller and read 0
  // everywhere, including the three probes whose whole claim is that
  // a row SURVIVED. guide_assignments_select admits the system_admin
  // and the guide themselves, so a company admin counting this table
  // sees nothing whether or not their delete was refused — every
  // claim passed through a read that could only ever answer zero.
  //
  // `reset role` puts the connection back before the count, so what
  // is measured is what is in the table rather than what the caller
  // is allowed to notice. The delete still runs as the caller, which
  // is the only part the policy is being asked about.
  const remaining = async (
    setup: string,
    sub: string,
    del: string,
    where: string
  ): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        [
          "begin;", pending, setup,
          "set local role authenticated;", claims(sub),
          del,
          "reset role;",
          `select count(*)::int as n ${where};`,
          "rollback;",
        ].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      // A statement-level refusal leaves the row in place, which for
      // a DELETE probe is the same answer as "deleted nothing".
      return -2;
    }
  };

  const guideWhere = (company: string) =>
    `from public.guide_assignments
      where guide_id = '${ids.guide}' and company_id = '${company}'`;
  const guideDelete = (company: string) =>
    `delete from public.guide_assignments
      where guide_id = '${ids.guide}' and company_id = '${company}';`;

  // Claim -1, and it is here because failure mode E8 is a policy
  // that is correct and a privilege that was never granted. A DELETE
  // policy cannot admit anybody if `authenticated` holds no DELETE on
  // the table, and the symptom is identical to a policy that refuses:
  // zero rows deleted, no error.
  const [priv] = await run<{ ok: boolean }>(
    [
      "begin;", pending,
      `select has_table_privilege('authenticated', 'public.guide_assignments', 'delete') as ok;`,
      "rollback;",
    ].join("\n")
  );
  const deletePriv = priv?.ok === true;

  // Claim 0. Does the fixture exist at all? Without this the four
  // claims below are unfalsifiable in the direction that matters: a
  // seed that silently inserted nothing reads exactly like a delete
  // that succeeded.
  const seeded = await remaining(
    seedGuideRow(CO),
    ids.companyAdmin,
    "select 1;",
    guideWhere(CO)
  );

  // Claim 0b, and it is load-bearing rather than decorative. A
  // `delete ... where` reads the columns it filters on, so the SELECT
  // policy decides which rows the DELETE policy is ever asked about.
  // The first version of 0201 widened only the delete and changed
  // nothing: the row was invisible to the company admin, so there was
  // nothing for the new policy to admit. Asserting the visibility
  // here means a future narrowing of guide_assignments_select breaks
  // this claim loudly, instead of silently disarming the revocation
  // below it.
  //
  // Counted AS THE CALLER, deliberately: this is the one claim in the
  // case that asks what the company admin can see rather than what is
  // in the table.
  const visible = await (async () => {
    try {
      const [r] = await run<{ n: number }>(
        [
          "begin;", pending, seedGuideRow(CO),
          "set local role authenticated;", claims(ids.companyAdmin),
          `select count(*)::int as n ${guideWhere(CO)};`,
          "rollback;",
        ].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return -2;
    }
  })();

  const ownCompany = await remaining(
    seedGuideRow(CO),
    ids.companyAdmin,
    guideDelete(CO),
    guideWhere(CO)
  );

  const otherCompany = await remaining(
    seedGuideRow(ids.otherCompany),
    ids.companyAdmin,
    guideDelete(ids.otherCompany),
    guideWhere(ids.otherCompany)
  );

  const asMember = await remaining(
    seedGuideRow(ids.memberCompany),
    ids.member,
    guideDelete(ids.memberCompany),
    guideWhere(ids.memberCompany)
  );

  const ok =
    deletePriv &&
    seeded === 1 &&
    visible === 1 &&
    ownCompany === 0 &&
    otherCompany === 1 &&
    asMember === 1;

  return {
    name: "guide-assignment-revocation",
    hazard:
      "A company cannot end a guide's engagement, or can end things that are not theirs to end",
    wrong: `rows left after the company admin's own-company delete: ${ownCompany} (want 0)`,
    right: `fixture seeded (${seeded}) and visible to the company admin (${visible}), own company removed, other company kept (${otherCompany}), member refused (${asMember})`,
    ok,
    detail: ok
      ? "A company admin sees the assignment and ends it, in their own company and nowhere else. A team member of the same company is refused. Whether they may end a PORTFOLIO admin's assignment is decision 11's question and portfolio-assignment-company-access's claim."
      : `authenticated holds DELETE on guide_assignments: ${deletePriv} (want true), seeded ${seeded} (want 1), visible-to-company-admin ${visible} (want 1; a delete cannot reach a row the SELECT policy hides), own-company ${ownCompany} (want 0), other-company ${otherCompany} (want 1), as-member ${asMember} (want 1).`,
  };
}

// The card's read (0201). assigned_access() is SECURITY DEFINER, so
// it sees guide_assignments, portfolio_assignments and profiles
// regardless of who calls it — which makes its own guard the entire
// boundary, and makes it worth probing as three different callers
// rather than trusting the `if` at the top of the function.
//
// It returns EMPTY rather than raising for a caller it does not
// admit, so every claim here is a row count.
async function assignedAccessRead(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;", pending,
      `select count(*) > 0 as ok from pg_proc
        where proname = 'assigned_access'
          and pronamespace = 'public'::regnamespace;`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name: "assigned-access-read",
      hazard: "The assigned-access card names people to callers who may not ask",
      wrong: "function not on this schema",
      right: "function not on this schema",
      ok: true,
      detail:
        "not applicable: 0201 has not landed here yet. Runs for real under --pending 0201_assigned_access.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const CO = ids.companyAdminCompany;
  const seed = `
insert into public.guide_assignments (guide_id, company_id)
values ('${ids.guide}', '${CO}')
on conflict do nothing;`;

  const count = async (sub: string, company: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        [
          "begin;", pending, seed,
          "set local role authenticated;", claims(sub),
          `select count(*)::int as n from public.assigned_access('${company}');`,
          "rollback;",
        ].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return -2;
    }
  };

  const asCompanyAdmin = await count(ids.companyAdmin, CO);
  const asMember = await count(ids.member, CO);
  const asOtherCompanyAdmin = await count(ids.companyAdmin, ids.otherCompany);
  const asGuide = await count(ids.guide, CO);

  const ok =
    asCompanyAdmin >= 1 &&
    asMember === 0 &&
    asOtherCompanyAdmin === 0 &&
    asGuide === 0;

  return {
    name: "assigned-access-read",
    hazard: "The assigned-access card names people to callers who may not ask",
    wrong: `an ordinary member read the list: ${asMember} row(s)`,
    right: `company admin sees ${asCompanyAdmin}; member ${asMember}, other company's admin ${asOtherCompanyAdmin}, assigned guide ${asGuide}`,
    ok,
    detail: ok
      ? "The company's own admin sees who is assigned. An ordinary member of that company sees nothing, another company's admin sees nothing, and the assigned guide sees nothing — decision 9 keeps the card off the guide's copy of this page."
      : `company-admin ${asCompanyAdmin} (want >=1), member ${asMember} (want 0), other-company admin ${asOtherCompanyAdmin} (want 0), guide ${asGuide} (want 0).`,
  };
}

// Who may order the portfolio (0203).
//
// The column lives on `companies`, which four roles can already write
// in different ways, so the interesting claims are all about who is
// refused. The guard is an allowlist for portfolio_admin and a
// denylist-by-construction for company_admin and aims_guide, which
// means those two are refused the new column by a guard written
// before it existed — a claim worth asserting precisely because
// nothing in 0203 had to be written to make it true.
//
// Five claims:
//   1. system_admin sets sort_order
//   2. portfolio_admin sets sort_order (the point of the feature)
//   3. company_admin is refused it on their own company
//   4. aims_guide is refused it on a company they are assigned to
//   5. portfolio_admin is STILL refused deleted_at, so widening the
//      allowlist by one word did not widen it by two
// ---------------------------------------------------------------
// priorities-under-focus-areas (migration 0209)
//
// A quarterly priority may now hang straight off a focus area, so a
// company whose focus area lives for one quarter no longer has to
// invent a goal that repeats the focus area's title back at itself.
//
// The claims here are STRUCTURAL rather than role-based, which is
// unusual for this harness and is the reason the case exists: no
// policy on `priorities` has ever looked at the parent columns, so
// nothing in RLS would have caught any of these.
//
//   1. A priority may hang off a focus area.
//   2. It may NOT hold both parents at once. Two parents is not a
//      richer link, it is two contradictory answers to "where does
//      this roll up?", and the mean would count the row twice.
//   3. It may NOT hang off another company's focus area — nor
//      another company's GOAL, which was already reachable before
//      this migration and is the hole 0209 closes on the way past.
//      `priorities_update_owner` admits any update where the row
//      still belongs to the caller, and says nothing about where
//      the row points.
//   4. The focus area's percent counts that priority as one child,
//      the same weight a goal gets.
//
// Claim 3 is the one to read first: it is asserted on BOTH parent
// columns, because a guard that covers only the new column would
// leave the older, better-travelled one open and look complete.
async function prioritiesUnderFocusAreas(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;", pending,
      `select count(*) > 0 as ok from information_schema.columns
        where table_schema='public' and table_name='priorities'
          and column_name='sfa_id';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name: "priorities-under-focus-areas",
      hazard: "A priority hangs off another tenant's parent, or off two at once",
      wrong: "column not on this schema",
      right: "column not on this schema",
      ok: true,
      detail:
        "not applicable: 0209 has not landed here yet. Runs for real under " +
        "--pending 0209_priorities_under_focus_areas.sql.",
    };
  }

  const FA_HERE = "aaaaaaaa-0209-4000-8000-00000000fa01";
  const FA_THERE = "aaaaaaaa-0209-4000-8000-00000000fa02";
  const GOAL_THERE = "aaaaaaaa-0209-4000-8000-000000009002";
  const QUARTER = "aaaaaaaa-0209-4000-8000-0000000000q1".replace("q1", "0e");

  // Everything this case touches, built inside the transaction and
  // rolled back with it. A closed quarter, because `quarters_one_open`
  // allows a company only one open quarter and these companies are
  // real ones with real plans.
  const seed = `
insert into public.quarters (id, company_id, label, start_date, end_date, status)
values ('${QUARTER}', '${ids.memberCompany}', 'Harness 0209', date '2020-01-01', date '2020-03-31', 'closed');
insert into public.strategic_focus_areas (id, company_id, title)
values ('${FA_HERE}', '${ids.memberCompany}', 'Harness focus area (here)');
insert into public.strategic_focus_areas (id, company_id, title)
values ('${FA_THERE}', '${ids.otherCompany}', 'Harness focus area (there)');
insert into public.annual_goals (id, company_id, title)
values ('${GOAL_THERE}', '${ids.otherCompany}', 'Harness goal (there)');`;

  // Did the write land? Counted with the role reset: the question is
  // what ended up in the row, never what the writer can read back.
  const wrote = async (statement: string, where: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        [
          "begin;", pending, seed,
          statement,
          `select count(*)::int as n from public.priorities where ${where};`,
          "rollback;",
        ].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      // A CHECK violation or a trigger raise aborts the transaction.
      // That abort IS the refusal.
      return 0;
    }
  };

  // One priority in memberCompany, pointed at whichever parent the
  // claim is about.
  const priorityPointedAt = (column: string, parentId: string) => `
insert into public.priorities (id, company_id, quarter_id, title, ${column})
values (gen_random_uuid(), '${ids.memberCompany}', '${QUARTER}', 'Harness priority', '${parentId}');`;

  // 1. The write the migration is for.
  const underFocusArea = await wrote(
    priorityPointedAt("sfa_id", FA_HERE),
    `title = 'Harness priority' and sfa_id = '${FA_HERE}'`
  );

  // 2. Both parents at once.
  const bothParents = await wrote(
    `insert into public.priorities (id, company_id, quarter_id, title, sfa_id, annual_goal_id)
     select gen_random_uuid(), '${ids.memberCompany}', '${QUARTER}', 'Harness two parents',
            '${FA_HERE}', g.id
       from public.annual_goals g where g.company_id = '${ids.memberCompany}' limit 1;`,
    `title = 'Harness two parents'`
  );

  // 3a. Another company's focus area.
  const crossTenantFocusArea = await wrote(
    priorityPointedAt("sfa_id", FA_THERE),
    `title = 'Harness priority' and sfa_id = '${FA_THERE}'`
  );

  // 3b. Another company's GOAL — reachable before 0209, closed by it.
  const crossTenantGoal = await wrote(
    priorityPointedAt("annual_goal_id", GOAL_THERE),
    `title = 'Harness priority' and annual_goal_id = '${GOAL_THERE}'`
  );

  // 4. The roll-up counts it. A focus area holding exactly one direct
  //    priority, itself holding one kept commitment, reads 100.
  let rollUp = -1;
  try {
    const [r] = await run<{ percent: number | null }>(
      [
        "begin;", pending, seed,
        `insert into public.priorities (id, company_id, quarter_id, title, sfa_id)
         values ('${FA_HERE.replace("fa01", "b001")}', '${ids.memberCompany}',
                 '${QUARTER}', 'Harness rollup priority', '${FA_HERE}');`,
        `insert into public.commitments (company_id, priority_id, owner_id, description,
                                         week_ending, due_date, status)
         values ('${ids.memberCompany}', '${FA_HERE.replace("fa01", "b001")}',
                 '${ids.member}', 'Harness rollup commitment',
                 date '2020-02-07', date '2020-02-07', 'kept_on_time');`,
        `select percent from public.sfa_progress where sfa_id = '${FA_HERE}';`,
        "rollback;",
      ].join("\n")
    );
    rollUp = r?.percent ?? -1;
  } catch (err) {
    if (process.env.HARNESS_DEBUG) console.error("rollup:", err);
    rollUp = -1;
  }

  const ok =
    underFocusArea === 1 &&
    bothParents === 0 &&
    crossTenantFocusArea === 0 &&
    crossTenantGoal === 0 &&
    rollUp === 100;

  return {
    name: "priorities-under-focus-areas",
    hazard: "A priority hangs off another tenant's parent, or off two at once",
    wrong: `cross-tenant focus area ${crossTenantFocusArea === 1 ? "ACCEPTED" : "refused"}, cross-tenant goal ${crossTenantGoal === 1 ? "ACCEPTED" : "refused"}, two parents ${bothParents === 1 ? "ACCEPTED" : "refused"}`,
    right: `own focus area: ${underFocusArea} row(s) | focus area percent from one direct priority: ${rollUp}`,
    ok,
    detail: ok
      ? "A priority hangs off a focus area in its own company and counts as one child of it. " +
        "Two parents, another tenant's focus area and another tenant's goal are all refused — " +
        "the last of those was reachable before 0209."
      : `own-focus-area ${underFocusArea} (want 1), two-parents ${bothParents} (want 0), ` +
        `cross-tenant-fa ${crossTenantFocusArea} (want 0), cross-tenant-goal ${crossTenantGoal} (want 0), ` +
        `roll-up ${rollUp} (want 100).`,
  };
}

async function companySortOrder(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;", pending,
      `select count(*) > 0 as ok from information_schema.columns
        where table_schema='public' and table_name='companies'
          and column_name='sort_order';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name: "company-sort-order",
      hazard: "A company reorders the portfolio it sits in",
      wrong: "column not on this schema",
      right: "column not on this schema",
      ok: true,
      detail:
        "not applicable: 0203 has not landed here yet. Runs for real under --pending 0203_company_sort_order.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  // A real portfolio_admin, seeded per run: the clone has none.
  const PA = "aaaaaaaa-0000-4000-8000-0000000000so".replace("so", "50");
  const seedPa = `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${PA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-sort@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA}', null, 'Harness Sorter', 'portfolio_admin', 'active');`;

  // Counted with the role reset: the question is what is in the row,
  // not what the caller can read back afterwards.
  const wrote = async (
    setup: string,
    sub: string,
    company: string,
    setClause: string
  ): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        [
          "begin;", pending, setup,
          "set local role authenticated;", claims(sub),
          `update public.companies set ${setClause} where id = '${company}';`,
          "reset role;",
          `select count(*)::int as n from public.companies
            where id = '${company}' and sort_order = 42;`,
          "rollback;",
        ].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      // The guard raises insufficient_privilege, which aborts the
      // transaction. That is the refusal.
      return 0;
    }
  };

  const bySysadmin = await wrote("", ids.systemAdmin, ids.memberCompany, "sort_order = 42");
  const byPortfolio = await wrote(seedPa, PA, ids.memberCompany, "sort_order = 42");
  const byCompanyAdmin = await wrote("", ids.companyAdmin, ids.companyAdminCompany, "sort_order = 42");
  const byGuide = await wrote("", ids.guide, ids.guideCompany, "sort_order = 42");

  // Claim 5: the allowlist gained one word, not two.
  let deletedAtStillRefused = false;
  try {
    await run(
      [
        "begin;", pending, seedPa,
        "set local role authenticated;", claims(PA),
        `update public.companies set deleted_at = now() where id = '${ids.memberCompany}';`,
        "rollback;",
      ].join("\n")
    );
  } catch {
    deletedAtStillRefused = true;
  }

  const ok =
    bySysadmin === 1 &&
    byPortfolio === 1 &&
    byCompanyAdmin === 0 &&
    byGuide === 0 &&
    deletedAtStillRefused;

  return {
    name: "company-sort-order",
    hazard: "A company reorders the portfolio it sits in",
    wrong: `company_admin wrote sort_order: ${byCompanyAdmin === 1 ? "YES" : "no"}`,
    right: `system_admin ${bySysadmin}, portfolio_admin ${byPortfolio}, company_admin ${byCompanyAdmin}, guide ${byGuide}`,
    ok,
    detail: ok
      ? "The two container roles order the portfolio. A company admin and a guide are refused, by a denylist-by-construction written before the column existed — 0203 had to say nothing to make that true. Widening the portfolio allowlist by one word did not widen it by two: deleted_at is still refused."
      : `system_admin ${bySysadmin} (want 1), portfolio_admin ${byPortfolio} (want 1), company_admin ${byCompanyAdmin} (want 0), guide ${byGuide} (want 0), deleted_at-still-refused ${deletedAtStillRefused} (want true).`,
  };
}

// Who a company may read (0204).
//
// The widening is scoped to ASSIGNMENTS, not to platform roles, and
// every claim here is about that distinction. The risk of getting it
// wrong is a company enumerating the instance's staff, so the
// refusals outnumber the grants.
//
// EVERY IDENTITY IS SEEDED, and that is a correction. The first
// version fished its control out of the clone — "an unassigned
// system_admin" — and the system_admin it found held a guide
// assignment, because system admins can. The policy was right and
// the control was not, which is the more embarrassing way to get a
// red. A fixture the case builds itself cannot drift underneath it.
//
// Five claims:
//   1. a company_admin reads a guide assigned to their company
//   2. ... and a portfolio admin assigned to it
//   3. an ordinary MEMBER reads them too, because the owner picker
//      renders for everyone and a list that changed by viewer would
//      be worse than no list
//   4. an OUTSIDER — company-less, no assignment anywhere — stays
//      invisible. This is the claim that separates "assigned to my
//      company" from "company-less", and it is the whole boundary.
//   5. the read brought no write with it
async function profilesSelectAssigned(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const [exists] = await run<{ ok: boolean }>(
    [
      "begin;", pending,
      `select count(*) > 0 as ok from pg_policies
        where schemaname='public' and tablename='profiles'
          and policyname='profiles_select_assigned';`,
      "rollback;",
    ].join("\n")
  );
  if (!exists?.ok) {
    return {
      name: "profiles-select-assigned",
      hazard: "A company enumerates the instance's staff",
      wrong: "policy not on this schema",
      right: "policy not on this schema",
      ok: true,
      detail:
        "not applicable: 0204 has not landed here yet. Runs for real under --pending 0204_profiles_select_assigned.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const CO = ids.companyAdminCompany;
  const uid = (tag: string) => `aaaa0204-0000-4000-8000-0000000000${tag}`;
  const GUIDE = uid("01");
  const PA = uid("02");
  const OUTSIDER = uid("03");
  const MEMBER = uid("04");

  const person = (id: string, name: string, role: string, company: string | null) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', ${company ? `'${company}'` : "null"}, '${name}', '${role}', 'active');`;

  const seed = [
    person(GUIDE, "Harness Assigned Guide", "aims_guide", null),
    person(PA, "Harness Assigned PA", "portfolio_admin", null),
    person(OUTSIDER, "Harness Outsider", "aims_guide", null),
    person(MEMBER, "Harness Member", "team_member", CO),
    `insert into public.guide_assignments (guide_id, company_id)
       values ('${GUIDE}', '${CO}') on conflict do nothing;`,
    `insert into public.portfolio_assignments (portfolio_admin_id, company_id)
       values ('${PA}', '${CO}') on conflict do nothing;`,
  ].join("\n");

  const visible = async (sub: string, targetId: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        [
          "begin;", pending, seed,
          "set local role authenticated;", claims(sub),
          `select count(*)::int as n from public.profiles where id = '${targetId}';`,
          "rollback;",
        ].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return -2;
    }
  };

  const guideToAdmin = await visible(ids.companyAdmin, GUIDE);
  const portfolioToAdmin = await visible(ids.companyAdmin, PA);
  const guideToMember = await visible(MEMBER, GUIDE);
  const outsiderToAdmin = await visible(ids.companyAdmin, OUTSIDER);

  // The read is a read. Measured with the role reset, because the
  // question is what is in the row and not what the caller can see.
  const [renamed] = await run<{ n: number }>(
    [
      "begin;", pending, seed,
      "set local role authenticated;", claims(ids.companyAdmin),
      `update public.profiles set full_name = 'harness rename' where id = '${GUIDE}';`,
      "reset role;",
      `select count(*)::int as n from public.profiles
        where id = '${GUIDE}' and full_name = 'harness rename';`,
      "rollback;",
    ].join("\n")
  ).catch(() => [{ n: 0 }]);
  const writeRefused = (renamed?.n ?? -1) === 0;

  const ok =
    guideToAdmin === 1 &&
    portfolioToAdmin === 1 &&
    guideToMember === 1 &&
    outsiderToAdmin === 0 &&
    writeRefused;

  return {
    name: "profiles-select-assigned",
    hazard: "A company enumerates the instance's staff",
    wrong: `a company-less profile with no assignment, readable: ${outsiderToAdmin === 1 ? "YES" : "no"}`,
    right: `assigned guide ${guideToAdmin}, assigned portfolio admin ${portfolioToAdmin}, seen by a member ${guideToMember}, unassigned outsider ${outsiderToAdmin}`,
    ok,
    detail: ok
      ? "A company reads the people assigned to it, admins and members alike, and nobody else. A company-less profile holding no assignment stays invisible, which is what keeps this an assignment grant rather than a licence to enumerate the instance. The read brought no write with it."
      : `assigned-guide ${guideToAdmin} (want 1), assigned-portfolio ${portfolioToAdmin} (want 1), to-member ${guideToMember} (want 1), unassigned-outsider ${outsiderToAdmin} (want 0), write-refused ${writeRefused} (want true).`,
  };
}

// Facilitator: team work, not people (0321).
//
// Jason, 2026-11-06: a Facilitator works everyone's commitments and
// the Critical Success Factors in their company, and cannot edit,
// deactivate or remove people.
//
// Claims, each as the caller, inside a rolled-back transaction:
//   1. facilitator edits a teammate's commitment        allowed (red before 0321)
//   2. facilitator deletes a teammate's commitment      allowed (red before 0321)
//   3. facilitator creates a commitment for a teammate  allowed
//   4. facilitator records a value on a measure in a
//      function they do not lead                         allowed (red before 0321)
//   5. facilitator edits that measure                   allowed (red before 0321)
//   6. facilitator deactivates a teammate               refused
//   7. facilitator edits a commitment in another company refused
//   8. a team member edits a teammate's commitment       refused (control)
async function facilitatorTeamWork(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const CO = ids.companyAdminCompany;
  const OTHER = ids.otherCompany;
  const uid = (tag: string) => `aaaa0321-0000-4000-8000-0000000000${tag}`;
  const FAC = uid("01");
  const MATE = uid("02");
  const MEMBER = uid("03");
  const FN = uid("10");
  const MEASURE = uid("11");
  const COMMIT = uid("20");
  const ELSEWHERE = uid("21");
  const person = (id: string, company: string, name: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', '${company}', '${name}', '${role}', 'active');`;
  const seed = [
    person(FAC, CO, "Harness Facilitator", "facilitator"),
    person(MATE, CO, "Harness Teammate", "team_member"),
    person(MEMBER, CO, "Harness Member", "team_member"),
    `insert into public.functions (id, company_id, title, lead_id) values ('${FN}', '${CO}', 'Harness 0321 function', '${MATE}');`,
    `insert into public.success_measures (id, function_id, company_id, description) values ('${MEASURE}', '${FN}', '${CO}', 'Harness 0321 measure');`,
    `insert into public.commitments (id, company_id, owner_id, description, due_date, week_ending)
       values ('${COMMIT}', '${CO}', '${MATE}', 'Harness 0321 commitment', '2026-11-06', '2026-11-06'),
              ('${ELSEWHERE}', '${OTHER}', null, 'Harness 0321 elsewhere', '2026-11-06', '2026-11-06');`,
  ].join("\n");

  // A write that RLS filters returns no error and touches no row, so
  // each statement reports its row count and the case reads it.
  const counted = (stmt: string) =>
    `do $$ declare n int; begin ${stmt}; get diagnostics n = row_count; raise exception 'rows=%', n; end $$;`;
  const attempt = async (sub: string, stmt: string, count = true): Promise<string> => {
    try {
      await run(
        ["begin;", pending, seed, "set local role authenticated;", claims(sub),
         count ? counted(stmt) : `${stmt};`, "rollback;"].join("\n")
      );
      return "allowed";
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      const rows = /rows=(\d+)/.exec(msg);
      if (rows) return rows[1] === "0" ? "refused" : "allowed";
      return /row-level security|permission denied/i.test(msg) ? "refused" : `ERROR ${msg.slice(0, 80)}`;
    }
  };

  const edit = await attempt(FAC, `update public.commitments set description = 'edited' where id = '${COMMIT}'`);
  const del = await attempt(FAC, `delete from public.commitments where id = '${COMMIT}'`);
  const create = await attempt(FAC,
    `insert into public.commitments (company_id, owner_id, description, due_date, week_ending)
       values ('${CO}', '${MATE}', 'for a teammate', '2026-11-06', '2026-11-06')`, false);
  const value = await attempt(FAC,
    `insert into public.success_measure_entries (measure_id, company_id, week_ending, value_number)
       values ('${MEASURE}', '${CO}', '2026-10-30', 42)`, false);
  const measure = await attempt(FAC, `update public.success_measures set description = 'edited' where id = '${MEASURE}'`);
  const deactivate = await attempt(FAC, `update public.profiles set status = 'inactive' where id = '${MATE}'`);
  const elsewhere = await attempt(FAC, `update public.commitments set description = 'edited' where id = '${ELSEWHERE}'`);
  const member = await attempt(MEMBER, `update public.commitments set description = 'edited' where id = '${COMMIT}'`);

  const ok =
    edit === "allowed" && del === "allowed" && create === "allowed" &&
    value === "allowed" && measure === "allowed" &&
    deactivate === "refused" && elsewhere === "refused" && member === "refused";
  return {
    name: "facilitator-team-work",
    hazard: "A facilitator cannot work the team's commitments and measures, or can change people or another company",
    wrong: `deactivate a teammate: ${deactivate}; another company: ${elsewhere}; team member control: ${member}`,
    right: `edit ${edit}; delete ${del}; create for a teammate ${create}; record a value ${value}; edit a measure ${measure}`,
    ok,
    detail: ok
      ? "A facilitator edits, deletes and creates teammates' commitments and records values and edits measures in a function they do not lead. Deactivating a teammate, a commitment in another company, and a team member editing a teammate's commitment are refused."
      : `edit ${edit}, delete ${del}, create ${create}, value ${value}, measure ${measure} (all want allowed); deactivate ${deactivate}, elsewhere ${elsewhere}, member ${member} (all want refused).`,
  };
}

// ---- Coaching calls (0326, 0329) ----------------------------------
//
// Jason, 2026-11-16: a coaching call is read by the company's assigned
// coaches (aims_guide or system_admin holding a guide_assignments row)
// and nobody outside a short list. B&B Electric's calls were loaded as
// ordinary meetings and the whole company read them. Since 0329
// (Jason, 2026-11-23) the list is the company's admins (company_admin,
// or a portfolio admin switched on as its admin) and the people on
// coaching_call_viewers, which a coach or company admin manages. The
// AiMS champion seat no longer grants anything.
//
// Seeded inside each rolled-back transaction: one team meeting and one
// call in company CO, each with an analysis row, and the cast below.
// The call is marked kind = 'coaching' only where the column exists, so
// on a schema without 0326 it is exactly what B&B's were, an ordinary
// meeting, and the refusals go RED: that is the before.
//
// Claims, each as the caller:
//   readers     assigned coach, assigned system admin, the company
//               admin, a portfolio admin switched on as its admin,
//               someone on the list: the call and its analysis, 1 and 1
//               (the company admin, portfolio admin and listed person
//               are red before 0329)
//   refused     a team member not on the list, a portfolio admin
//               assigned but NOT switched on, an unassigned system
//               admin, an unassigned coach, a coach of another company,
//               the old AiMS champion (seat set, not on the list), a
//               listed person who has been made inactive: 0 and 0
//   unchanged   the team meeting, for every one of them as before
//   the list    who may add and remove people (0329): an assigned coach
//               and a company admin add a team member; a switched-on
//               portfolio admin adds one; someone on the list, a team
//               member and a switched-off portfolio admin are refused;
//               nobody adds a person from another company or signs the
//               row as someone else; a company admin removes a person,
//               someone on the list cannot; a person who was added
//               reads the call, and once removed does not
//   holds       a planted `using (true)` read rule on meetings and on
//               meeting_analyses still shows the team member 0
//   fixed kind  a company admin cannot turn a team meeting into a call,
//               an assigned coach cannot turn a call into a team meeting
//   MCP         assistant_meeting_summaries never returns the call,
//               even for its coach
//   sources     a company admin cannot mark a source as coaching calls;
//               an assigned coach can
//   aliases     an assigned coach adds an alias for their company (the
//               "Send future calls named ... here too" box) and is
//               refused one for a company they do not coach. RLS has
//               allowed this since 0181 (transcript_aliases_insert_guide,
//               is_content_admin_for), so this probe guards it rather
//               than proving a new grant.
//   unsorted    a call from a coach's own folder, not yet filed, is read
//               by that coach only (not an unassigned system admin, not
//               another coach)
//   sorting     that coach files it into a company they coach or sets
//               it aside; filing it into a company they do not coach,
//               or another coach filing it, is refused
//   own folder  a coach writes a coach folder in their own name, not in
//               another coach's; a team member writes none
async function coachingCallProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const CO = ids.companyAdminCompany;
  const OTHER = ids.otherCompany;
  const ADMIN = ids.companyAdmin;
  const uid = (tag: string) => `aaaa0326-0000-4000-8000-0000000000${tag}`;
  const COACH = uid("01");
  const SYSCOACH = uid("02");
  const VIEWER = uid("03");
  const MEMBER = uid("04");
  const PA = uid("05");
  const SYSADMIN = uid("06");
  const FREECOACH = uid("07");
  const OTHERCOACH = uid("08");
  const TEAM = uid("20");
  const CALL = uid("21");
  const UNSORTED = uid("22");
  const SRC = uid("30");
  const PAOFF = uid("09");
  const SEAT = uid("10");
  const OUTSIDER = uid("11");
  const person = (id: string, company: string | null, name: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', ${company ? `'${company}'` : "null"}, '${name}', '${role}', 'active');`;
  const meeting = (id: string, title: string) => `
insert into public.meetings (id, company_id, source_id, provider_file_id, file_name, content_hash, transcript_text, meeting_title, status)
values ('${id}', '${CO}', null, 'harness:${id}', '${title}.txt', 'harness-${id}', 'Speaker 1: ${title}', '${title}', 'complete');
insert into public.meeting_analyses (meeting_id, analysis_markdown, model)
values ('${id}', '## ${title}', 'harness');`;
  const seed = [
    person(COACH, null, "Harness 0326 Coach", "aims_guide"),
    person(SYSCOACH, null, "Harness 0326 Assigned SA", "system_admin"),
    person(VIEWER, CO, "Harness 0329 Listed", "team_member"),
    person(SEAT, CO, "Harness 0329 Old Champion", "team_member"),
    person(PAOFF, null, "Harness 0329 PA switched off", "portfolio_admin"),
    person(OUTSIDER, OTHER, "Harness 0329 Other Company Member", "team_member"),
    person(MEMBER, CO, "Harness 0326 Member", "team_member"),
    person(PA, null, "Harness 0326 PA", "portfolio_admin"),
    person(SYSADMIN, null, "Harness 0326 Unassigned SA", "system_admin"),
    person(FREECOACH, null, "Harness 0326 Unassigned Coach", "aims_guide"),
    person(OTHERCOACH, null, "Harness 0326 Other Coach", "aims_guide"),
    `insert into public.guide_assignments (guide_id, company_id) values ('${COACH}', '${CO}'), ('${SYSCOACH}', '${CO}'), ('${OTHERCOACH}', '${OTHER}') on conflict do nothing;`,
    `insert into public.portfolio_assignments (portfolio_admin_id, company_id, acts_as_company_admin) values ('${PA}', '${CO}', true), ('${PAOFF}', '${CO}', false) on conflict do nothing;`,
    // The seat still exists until a later migration drops it; set, it
    // must grant nothing.
    `update public.companies set aims_champion_profile_id = '${SEAT}' where id = '${CO}';`,
    `do $$ begin
       if to_regclass('public.coaching_call_viewers') is not null then
         execute 'insert into public.coaching_call_viewers (company_id, profile_id, added_by) values (''${CO}'', ''${VIEWER}'', ''${ADMIN}'')';
       end if;
     end $$;`,
    meeting(TEAM, "Harness 0326 team meeting"),
    meeting(CALL, "Harness 0326 coaching call"),
    `do $$ begin
       if exists (select 1 from information_schema.columns
                   where table_schema = 'public' and table_name = 'meetings' and column_name = 'kind') then
         execute 'update public.meetings set kind = ''coaching'' where id = ''${CALL}''';
         -- The coach's own folder, and one call from it waiting to be sorted.
         execute 'insert into public.transcript_sources (id, scope, provider, folder_id, folder_name, kind, owner_profile_id)
                  values (''${SRC}'', ''coach'', ''google_drive'', ''harness-0326-src'', ''Meet Recordings'', ''coaching'', ''${COACH}'')';
         execute 'insert into public.meetings (id, company_id, source_id, provider_file_id, file_name, content_hash, transcript_text, status, kind)
                  values (''${UNSORTED}'', null, ''${SRC}'', ''harness-unsorted'', ''Benson 1-1.txt'', ''harness-${UNSORTED}'', ''Speaker 1: hi'', ''unrouted'', ''coaching'')';
       end if;
     end $$;`,
  ].join("\n");
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const tx = (sub: string, extra: string, sql: string) =>
    ["begin;", pending, seed, extra, "set local role authenticated;", claims(sub), sql, "rollback;"].join("\n");

  // "m/a": the row in meetings, and its analysis, as the caller sees them.
  const sees = async (sub: string, id: string, extra = ""): Promise<string> => {
    try {
      const [row] = await run<{ m: number; a: number }>(tx(sub, extra,
        `select (select count(*)::int from public.meetings where id = '${id}') as m,
                (select count(*)::int from public.meeting_analyses where meeting_id = '${id}') as a;`));
      return `${row?.m ?? "?"}/${row?.a ?? "?"}`;
    } catch (err) {
      return `ERROR ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 70)}`;
    }
  };
  const counted = (stmt: string) =>
    `do $$ declare n int; begin ${stmt}; get diagnostics n = row_count; raise exception 'rows=%', n; end $$;`;
  const attempt = async (sub: string, stmt: string, count = true): Promise<string> => {
    try {
      await run(tx(sub, "", count ? counted(stmt) : `${stmt};`));
      return "allowed";
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      const rows = /rows=(\d+)/.exec(msg);
      if (rows) return rows[1] === "0" ? "refused" : "allowed";
      return /row-level security|permission denied|cannot be changed|only the company|42501/i.test(msg)
        ? "refused"
        : `ERROR ${msg.slice(0, 70)}`;
    }
  };

  const readers = {
    "assigned coach": await sees(COACH, CALL),
    "assigned system admin": await sees(SYSCOACH, CALL),
    "company admin": await sees(ADMIN, CALL),
    "portfolio admin (assigned, switched on)": await sees(PA, CALL),
    "on the list": await sees(VIEWER, CALL),
  };
  const refused = {
    "team member": await sees(MEMBER, CALL),
    "portfolio admin (assigned, switched off)": await sees(PAOFF, CALL),
    "unassigned system admin": await sees(SYSADMIN, CALL),
    "unassigned coach": await sees(FREECOACH, CALL),
    "coach of another company": await sees(OTHERCOACH, CALL),
    "old champion": await sees(SEAT, CALL),
    "on the list, made inactive": await sees(VIEWER, CALL, `update public.profiles set status = 'inactive' where id = '${VIEWER}';`),
  };
  const team = {
    member: await sees(MEMBER, TEAM),
    "company admin": await sees(ADMIN, TEAM),
    "portfolio admin": await sees(PA, TEAM),
    "unassigned system admin": await sees(SYSADMIN, TEAM),
    "assigned coach": await sees(COACH, TEAM),
    "on the list": await sees(VIEWER, TEAM),
  };
  const teamOther = await sees(OTHERCOACH, TEAM);
  const planted =
    "create policy harness_planted_leak on public.meetings for select to authenticated using (true);" +
    "create policy harness_planted_leak on public.meeting_analyses for select to authenticated using (true);";
  const plantedMember = await sees(MEMBER, CALL, planted);
  const flipTeam = await attempt(ADMIN, `update public.meetings set kind = 'coaching' where id = '${TEAM}'`);
  const flipCall = await attempt(COACH, `update public.meetings set kind = 'team' where id = '${CALL}'`);
  let mcp = "?";
  try {
    const [row] = await run<{ n: number }>(tx(COACH, "",
      `select count(*)::int as n from public.assistant_meeting_summaries('${CO}', 20) s where s.meeting_id = '${CALL}';`));
    mcp = String(row?.n ?? "?");
  } catch (err) {
    mcp = `ERROR ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 70)}`;
  }
  const source = (kind: string, folder: string) =>
    `insert into public.transcript_sources (company_id, scope, provider, folder_id, folder_name, kind)
       values ('${CO}', 'company', 'google_drive', '${folder}', 'Harness 0326', '${kind}')`;
  const adminMarks = await attempt(ADMIN, source("coaching", "harness-0326-a"), false);
  const coachMarks = await attempt(COACH, source("coaching", "harness-0326-b"), false);
  const aliasOwn = await attempt(COACH,
    `insert into public.transcript_aliases (company_id, alias) values ('${CO}', 'harness0326own')`, false);
  const aliasOther = await attempt(COACH,
    `insert into public.transcript_aliases (company_id, alias) values ('${OTHER}', 'harness0326other')`, false);
  const aliasMember = await attempt(MEMBER,
    `insert into public.transcript_aliases (company_id, alias) values ('${CO}', 'harness0326member')`, false);

  // A coach's own folder, and the calls in it waiting to be sorted.
  const unsortedOwner = await sees(COACH, UNSORTED);
  const unsortedOthers = {
    "unassigned system admin": await sees(SYSADMIN, UNSORTED),
    "another coach": await sees(FREECOACH, UNSORTED),
    "company admin": await sees(ADMIN, UNSORTED),
  };
  const fileOwn = await attempt(COACH,
    `update public.meetings set company_id = '${CO}', status = 'pending' where id = '${UNSORTED}'`);
  const fileElsewhere = await attempt(COACH,
    `update public.meetings set company_id = '${OTHER}', status = 'pending' where id = '${UNSORTED}'`);
  const fileByOther = await attempt(OTHERCOACH,
    `update public.meetings set company_id = '${OTHER}', status = 'pending' where id = '${UNSORTED}'`);
  const setAside = await attempt(COACH,
    `update public.meetings set status = 'failed', error = 'dismissed', transcript_text = '' where id = '${UNSORTED}'`);
  const coachSource = (owner: string, folder: string) =>
    `insert into public.transcript_sources (scope, provider, folder_id, folder_name, kind, owner_profile_id)
       values ('coach', 'google_drive', '${folder}', 'Meet Recordings', 'coaching', '${owner}')`;
  const ownFolder = await attempt(FREECOACH, coachSource(FREECOACH, "harness-0326-own"), false);
  const folderForOther = await attempt(FREECOACH, coachSource(COACH, "harness-0326-other"), false);
  const memberFolder = await attempt(MEMBER, coachSource(MEMBER, "harness-0326-member"), false);

  // ---- The list (0329) ----
  const add = (person: string, by: string, company = CO) =>
    `insert into public.coaching_call_viewers (company_id, profile_id, added_by) values ('${company}', '${person}', '${by}')`;
  const adds = {
    "assigned coach": await attempt(COACH, add(MEMBER, COACH), false),
    "company admin": await attempt(ADMIN, add(MEMBER, ADMIN), false),
    "portfolio admin (switched on)": await attempt(PA, add(MEMBER, PA), false),
  };
  const addsRefused = {
    "someone on the list": await attempt(VIEWER, add(MEMBER, VIEWER), false),
    "team member": await attempt(MEMBER, add(MEMBER, MEMBER), false),
    "portfolio admin (switched off)": await attempt(PAOFF, add(MEMBER, PAOFF), false),
    "a person from another company": await attempt(ADMIN, add(OUTSIDER, ADMIN), false),
    "signed as someone else": await attempt(ADMIN, add(MEMBER, COACH), false),
    "into another company": await attempt(ADMIN, add(OUTSIDER, ADMIN, OTHER), false),
  };
  const removeRow = `delete from public.coaching_call_viewers where company_id = '${CO}' and profile_id = '${VIEWER}'`;
  const removes = await attempt(ADMIN, removeRow);
  const removeByListed = await attempt(VIEWER, removeRow);
  const removeByMember = await attempt(MEMBER, removeRow);
  const addedReads = await sees(MEMBER, CALL, `insert into public.coaching_call_viewers (company_id, profile_id) values ('${CO}', '${MEMBER}');`);
  const removedReads = await sees(VIEWER, CALL, `${removeRow};`);
  const listOk =
    Object.values(adds).every((v) => v === "allowed") &&
    Object.values(addsRefused).every((v) => v === "refused") &&
    removes === "allowed" && removeByListed === "refused" && removeByMember === "refused" &&
    addedReads === "1/1" && removedReads === "0/0";

  const fmt = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(", ");
  const unsortedOk =
    unsortedOwner === "1/0" && Object.values(unsortedOthers).every((v) => v === "0/0");
  const sortOk =
    fileOwn === "allowed" && setAside === "allowed" &&
    fileElsewhere === "refused" && fileByOther === "refused";
  const folderOk = ownFolder === "allowed" && folderForOther === "refused" && memberFolder === "refused";
  const readOk = Object.values(readers).every((v) => v === "1/1");
  const refusedOk = Object.values(refused).every((v) => v === "0/0");
  const teamOk = Object.values(team).every((v) => v === "1/1") && teamOther === "0/0";
  const plantedOk = plantedMember === "0/0";
  const kindOk = flipTeam === "refused" && flipCall === "refused";
  const mcpOk = mcp === "0";
  const sourceOk = adminMarks === "refused" && coachMarks === "allowed";
  const aliasOk = aliasOwn === "allowed" && aliasOther === "refused" && aliasMember === "refused";
  return [
    {
      name: "coaching calls · who reads them",
      granted: fmt(readers),
      withheld: fmt(refused),
      ok: readOk && refusedOk,
      detail: readOk && refusedOk
        ? "the call and its analysis are read by its coaches, its admins and the people on its list, and by nobody else"
        : "A COACHING CALL IS READ BY SOMEONE OUTSIDE ITS READERS, or a reader cannot read it",
    },
    {
      name: "coaching calls · who can see them, managed",
      granted: `${fmt(adds)}, company admin removes: ${removes}, added person reads ${addedReads}`,
      withheld: `${fmt(addsRefused)}, listed person removes: ${removeByListed}, team member removes: ${removeByMember}, removed person reads ${removedReads}`,
      ok: listOk,
      detail: listOk
        ? "a coach or company admin adds and removes people at the company, and the list decides who reads the calls"
        : "THE LIST IS MANAGED BY THE WRONG PEOPLE, or does not decide who reads",
    },
    {
      name: "coaching calls · team meetings unchanged",
      granted: fmt(team),
      withheld: `coach of another company ${teamOther}`,
      ok: teamOk,
      detail: teamOk ? "a team meeting is read exactly as before" : "TEAM MEETING READS CHANGED",
    },
    {
      name: "coaching calls · boundary holds a bad rule",
      granted: "-",
      withheld: `team member, with a planted using(true) read rule on meetings and meeting_analyses: ${plantedMember}`,
      ok: plantedOk,
      detail: plantedOk ? "the restrictive boundary refuses the call whatever permissive rule is added" : "A PERMISSIVE RULE OPENS COACHING CALLS",
    },
    {
      name: "coaching calls · a meeting's kind is fixed",
      granted: "-",
      withheld: `company admin team->coaching: ${flipTeam}, assigned coach coaching->team: ${flipCall}`,
      ok: kindOk,
      detail: kindOk ? "nobody signed in can change a meeting's kind" : "A MEETING'S KIND CAN BE CHANGED FROM THE APP SIDE",
    },
    {
      name: "coaching calls · MCP summaries",
      granted: "-",
      withheld: `assistant_meeting_summaries, as the call's own coach: ${mcp}`,
      ok: mcpOk,
      detail: mcpOk ? "the MCP meeting summaries never return a coaching call" : "THE MCP SERVER RETURNS A COACHING CALL",
    },
    {
      name: "coaching calls · marking a source",
      granted: `assigned coach marks a folder: ${coachMarks}`,
      withheld: `company admin marks a folder: ${adminMarks}`,
      ok: sourceOk,
      detail: sourceOk ? "only the company's coach can mark a folder or Teams meeting as coaching calls" : "MARKING A SOURCE IS OPEN TO THE WRONG PEOPLE",
    },
    {
      name: "coaching calls · coach adds an alias",
      granted: `own company: ${aliasOwn}`,
      withheld: `company they do not coach: ${aliasOther}, team member: ${aliasMember}`,
      ok: aliasOk,
      detail: aliasOk ? "a coach adds a file-name alias for a company they coach, and only there" : "ALIAS WRITES ARE WRONG FOR COACHES",
    },
    {
      name: "coaching calls · a coach's unsorted calls",
      granted: `the folder's coach ${unsortedOwner} (call/analysis)`,
      withheld: fmt(unsortedOthers),
      ok: unsortedOk,
      detail: unsortedOk ? "a call waiting to be sorted is read by the coach whose folder it came from, and nobody else" : "AN UNSORTED COACHING CALL IS READ BY SOMEONE ELSE",
    },
    {
      name: "coaching calls · sorting a call",
      granted: `file into a company they coach: ${fileOwn}, set aside: ${setAside}`,
      withheld: `file into a company they do not coach: ${fileElsewhere}, another coach files it: ${fileByOther}`,
      ok: sortOk,
      detail: sortOk ? "a coach files their own unsorted calls into their own companies, and nowhere else" : "SORTING IS OPEN TO THE WRONG COMPANY OR PERSON",
    },
    {
      name: "coaching calls · a coach's own folder",
      granted: `coach connects their own folder: ${ownFolder}`,
      withheld: `a folder in another coach's name: ${folderForOther}, a team member: ${memberFolder}`,
      ok: folderOk,
      detail: folderOk ? "a coach writes their own coach folder and nobody else's" : "COACH FOLDER WRITES ARE WRONG",
    },
  ];
}

// Ask Aimee for assigned admins (0320).
//
// Promise One, 2026-11-03: a portfolio admin switched on as the
// company's admin was refused a plain Ask Aimee conversation there.
// 0261 gave the about branch is_content_admin_for() and left the
// general branch on the caller's own company.
//
// Claims, each an INSERT of a general conversation as the caller:
//   1. a portfolio admin switched on for the company   allowed (red before 0320)
//   2. an assigned guide                                allowed (red before 0320)
//   3. a portfolio admin assigned but NOT switched on   refused
//   4. the switched-on admin, in another company        refused
//   5. the switched-on admin, filed as someone else     refused
//   6. a member of the company (control)                allowed
async function askAimeeAssignedAdmins(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const CO = ids.companyAdminCompany;
  const OTHER = ids.otherCompany;
  const uid = (tag: string) => `aaaa0320-0000-4000-8000-0000000000${tag}`;
  const ON = uid("01");
  const OFF = uid("02");
  const GUIDE = uid("03");
  const person = (id: string, name: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', null, '${name}', '${role}', 'active');`;
  const seed = [
    person(ON, "Harness PA switched on", "portfolio_admin"),
    person(OFF, "Harness PA not switched on", "portfolio_admin"),
    person(GUIDE, "Harness Guide", "aims_guide"),
    `insert into public.portfolio_assignments (portfolio_admin_id, company_id, acts_as_company_admin)
       values ('${ON}', '${CO}', true), ('${OFF}', '${CO}', false) on conflict do nothing;`,
    `insert into public.guide_assignments (guide_id, company_id) values ('${GUIDE}', '${CO}') on conflict do nothing;`,
  ].join("\n");

  const start = async (sub: string, company: string, createdBy: string = sub): Promise<string> => {
    try {
      await run(
        ["begin;", pending, seed, "set local role authenticated;", claims(sub),
         `insert into public.coaching_conversations (company_id, created_by, title, mode)
            values ('${company}', '${createdBy}', 'harness 0320', 'general');`,
         "rollback;"].join("\n")
      );
      return "allowed";
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      return /row-level security|permission denied/i.test(msg) ? "refused" : `ERROR ${msg.slice(0, 80)}`;
    }
  };

  const switchedOn = await start(ON, CO);
  const guide = await start(GUIDE, CO);
  const notSwitched = await start(OFF, CO);
  const elsewhere = await start(ON, OTHER);
  const asSomeoneElse = await start(ON, CO, ids.companyAdmin);
  const member = await start(ids.companyAdmin, CO);

  const ok =
    switchedOn === "allowed" && guide === "allowed" && member === "allowed" &&
    notSwitched === "refused" && elsewhere === "refused" && asSomeoneElse === "refused";
  return {
    name: "ask-aimee-assigned-admins",
    hazard: "An assigned admin cannot use Ask Aimee, or anyone else can file one in a company not theirs",
    wrong: `not switched on: ${notSwitched}; another company: ${elsewhere}; filed as someone else: ${asSomeoneElse}`,
    right: `switched-on PA: ${switchedOn}; assigned guide: ${guide}; member: ${member}`,
    ok,
    detail: ok
      ? "A switched-on portfolio admin and an assigned guide start Ask Aimee in their company, as its members do. A portfolio admin not switched on, the same admin in another company, and a row filed as someone else are refused."
      : `switched-on ${switchedOn} (want allowed), guide ${guide} (want allowed), member ${member} (want allowed), not-switched ${notSwitched} (want refused), elsewhere ${elsewhere} (want refused), as-someone-else ${asSomeoneElse} (want refused).`,
  };
}

// People assigned to a company see each other (0319).
//
// Promise One, 2026-11-03: a team of three portfolio admins, all
// assigned, none with a company of their own, and each saw only
// themselves in the owner picker. 0204's read keys on the viewer's own
// company, which an assigned person has none of.
//
// Seeded, as profilesSelectAssigned is. Claims:
//   1. an assigned portfolio admin reads another PA assigned to the
//      same company                                    (red before 0319)
//   2. ... and a guide assigned to it
//   3. an assigned guide reads a PA assigned to it
//   4. the PA does NOT read a PA assigned only to another company
//   5. the PA does NOT read a company-less person with no assignment
//   6. the read brought no write with it
async function profilesAssignedSeeAssigned(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const CO = ids.companyAdminCompany;
  const OTHER = ids.otherCompany;
  const uid = (tag: string) => `aaaa0319-0000-4000-8000-0000000000${tag}`;
  const PA1 = uid("01");
  const PA2 = uid("02");
  const GUIDE = uid("03");
  const ELSEWHERE = uid("04");
  const OUTSIDER = uid("05");
  const person = (id: string, name: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', null, '${name}', '${role}', 'active');`;
  const seed = [
    person(PA1, "Harness PA One", "portfolio_admin"),
    person(PA2, "Harness PA Two", "portfolio_admin"),
    person(GUIDE, "Harness Guide", "aims_guide"),
    person(ELSEWHERE, "Harness PA Elsewhere", "portfolio_admin"),
    person(OUTSIDER, "Harness Outsider", "portfolio_admin"),
    `insert into public.portfolio_assignments (portfolio_admin_id, company_id, acts_as_company_admin)
       values ('${PA1}', '${CO}', true), ('${PA2}', '${CO}', true), ('${ELSEWHERE}', '${OTHER}', true)
       on conflict do nothing;`,
    `insert into public.guide_assignments (guide_id, company_id) values ('${GUIDE}', '${CO}') on conflict do nothing;`,
  ].join("\n");

  const visible = async (sub: string, targetId: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        ["begin;", pending, seed, "set local role authenticated;", claims(sub),
         `select count(*)::int as n from public.profiles where id = '${targetId}';`, "rollback;"].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return -2;
    }
  };

  const paSeesPa = await visible(PA1, PA2);
  const paSeesGuide = await visible(PA1, GUIDE);
  const guideSeesPa = await visible(GUIDE, PA1);
  const paSeesElsewhere = await visible(PA1, ELSEWHERE);
  const paSeesOutsider = await visible(PA1, OUTSIDER);
  const [renamed] = await run<{ n: number }>(
    ["begin;", pending, seed, "set local role authenticated;", claims(PA1),
     `update public.profiles set full_name = 'harness rename' where id = '${PA2}';`,
     "reset role;",
     `select count(*)::int as n from public.profiles where id = '${PA2}' and full_name = 'harness rename';`,
     "rollback;"].join("\n")
  ).catch(() => [{ n: 0 }]);
  const writeRefused = (renamed?.n ?? -1) === 0;

  const ok = paSeesPa === 1 && paSeesGuide === 1 && guideSeesPa === 1 && paSeesElsewhere === 0 && paSeesOutsider === 0 && writeRefused;
  return {
    name: "profiles-assigned-see-assigned",
    hazard: "An assigned admin cannot pick a colleague, or sees people from other companies",
    wrong: `PA sees a PA assigned elsewhere: ${paSeesElsewhere === 1 ? "YES" : "no"}; an unassigned outsider: ${paSeesOutsider === 1 ? "YES" : "no"}`,
    right: `PA sees co-assigned PA ${paSeesPa}, co-assigned guide ${paSeesGuide}; guide sees co-assigned PA ${guideSeesPa}`,
    ok,
    detail: ok
      ? "People assigned to a company read the others assigned to it, and nobody assigned elsewhere or nowhere. The read brought no write with it."
      : `pa-sees-pa ${paSeesPa} (want 1), pa-sees-guide ${paSeesGuide} (want 1), guide-sees-pa ${guideSeesPa} (want 1), pa-sees-elsewhere ${paSeesElsewhere} (want 0), pa-sees-outsider ${paSeesOutsider} (want 0), write-refused ${writeRefused} (want true).`,
  };
}

// Aimee's counting tables take writes from a company's own people and
// its ASSIGNED GUIDES, never from an assigned portfolio admin (0244).
//
// 0240 wrote aimee_panel_events' insert policy with is_guide_for(),
// which since 0199 also admits an assigned portfolio_admin: a write
// outside the role's closed list of four, reached through a function,
// which is why rls:hazards (a matcher on policies naming the role)
// did not see it. 0244 rewrites it with is_assigned_guide_for() and
// gives voice_rule_breaks the same shape.
//
// Per table, three inserts of one's own row for the company:
//   1. an assigned guide     must succeed
//   2. a member of it        must succeed
//   3. an assigned portfolio admin   must be refused
// Red against 0240 alone (claim 3 on aimee_panel_events), green with
// --pending 0244.
//
// 0254 adds the agent (practice_id) and the first reply as its own
// surface, with no access change: the third row is the same three
// inserts in that shape. Red against 0253 (the column and the surface
// are refused, so the member's insert lands 0), green with --pending
// 0254.
async function aimeeCountsGuidesOnly(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const CO = ids.companyAdminCompany;
  const uid = (tag: string) => `aaaa0244-0000-4000-8000-0000000000${tag}`;
  const GUIDE = uid("01");
  const PA = uid("02");
  const MEMBER = uid("03");
  const person = (id: string, name: string, role: string, company: string | null) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', ${company ? `'${company}'` : "null"}, '${name}', '${role}', 'active');`;
  const seed = [
    person(GUIDE, "Harness Counts Guide", "aims_guide", null),
    person(PA, "Harness Counts PA", "portfolio_admin", null),
    person(MEMBER, "Harness Counts Member", "team_member", CO),
    `insert into public.guide_assignments (guide_id, company_id)
       values ('${GUIDE}', '${CO}') on conflict do nothing;`,
    `insert into public.portfolio_assignments (portfolio_admin_id, company_id)
       values ('${PA}', '${CO}') on conflict do nothing;`,
  ].join("\n");
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  const tables: Array<{ table: string; label?: string; row: (who: string) => string }> = [
    {
      table: "aimee_panel_events",
      row: (who) => `insert into public.aimee_panel_events (company_id, profile_id, kind)
                       values ('${CO}', '${who}', 'opened');`,
    },
    {
      table: "voice_rule_breaks",
      row: (who) => `insert into public.voice_rule_breaks (company_id, profile_id, surface, origin, rules)
                       values ('${CO}', '${who}', 'conversation', 'panel', array['the room']);`,
    },
    {
      table: "voice_rule_breaks",
      label: "voice_rule_breaks, a first reply by agent (0254)",
      row: (who) => `insert into public.voice_rule_breaks (company_id, profile_id, surface, practice_id, rules)
                       values ('${CO}', '${who}', 'first_reply', 'role-description', array['a choice question']);`,
    },
  ];

  // Did the insert land? Counted with the role reset, so a refused
  // insert and an insert the caller cannot read back are told apart.
  const lands = async (table: string, insert: string, who: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        [
          "begin;", pending, seed,
          "set local role authenticated;", claims(who),
          insert,
          "reset role;",
          `select count(*)::int as n from public.${table} where profile_id = '${who}';`,
          "rollback;",
        ].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };

  const lines: string[] = [];
  let ok = true;
  let tested = 0;
  for (const { table, label = table, row } of tables) {
    const [present] = await run<{ ok: boolean }>(
      ["begin;", pending, `select to_regclass('public.${table}') is not null as ok;`, "rollback;"].join("\n")
    );
    if (!present?.ok) {
      lines.push(`${label}: not on this schema`);
      continue;
    }
    tested += 1;
    const guide = await lands(table, row(GUIDE), GUIDE);
    const member = await lands(table, row(MEMBER), MEMBER);
    const pa = await lands(table, row(PA), PA);
    const good = guide === 1 && member === 1 && pa === 0;
    ok = ok && good;
    lines.push(`${label}: assigned guide ${guide} (want 1), member ${member} (want 1), assigned portfolio admin ${pa} (want 0)`);
  }

  return {
    name: "aimee-counts-guides-only",
    hazard: "An assigned portfolio admin writes Aimee's counting tables",
    wrong: "assigned portfolio admin inserts a row",
    right: lines.join("; "),
    ok: ok && tested > 0,
    detail:
      ok && tested > 0
        ? "A company's own people and its assigned guides can record their own rows. An assigned portfolio admin cannot: its writes stay on its four tables."
        : lines.join("; "),
  };
}

// An assigned portfolio admin writes its four tables and nothing else
// in a company (CLAUDE.md, Permissions; 0245).
//
// The static portfolio check fails a write rule that NAMES the role.
// Since 0199 the role reached 75 content write rules and two
// privileged functions through is_guide_for() / is_admin_for(), which
// that check cannot see. This case asserts the intent instead:
//
//   static    no write rule outside the four tables (and the
//             portfolio_assignments container) calls is_guide_for,
//             is_admin_for or is_portfolio_admin, and no privileged
//             function but is_guide_for itself calls the first two.
//             A planted rule on issues proves the matcher sees one.
//   refused   an assigned portfolio admin: an issue insert, a
//             commitment update, roll_quarter.
//   allowed   an assigned guide and the company's admin: the same
//             three.
//   reads     the assigned portfolio admin still reads the company's
//             issues and measures, as many rows as the superuser sees.
//
// Red on the schema before 0245; green with it.
async function portfolioAdminFourTablesOnly(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const ALLOWED = ["companies", "company_features", "profiles", "portfolio_admin_events", "portfolio_assignments"];
  const allowedList = ALLOWED.map((t) => `'${t}'`).join(",");
  const writeRulesSql = `select count(*)::int as n from pg_policies
     where schemaname='public' and cmd in ('INSERT','UPDATE','DELETE','ALL')
       and tablename not in (${allowedList})
       and (coalesce(qual,'')||' '||coalesce(with_check,'')) ~ '(is_guide_for|is_admin_for|is_portfolio_admin)\\('`;
  const [rules] = await run<{ n: number }>(["begin;", pending, writeRulesSql + ";", "rollback;"].join("\n"));
  const [fns] = await run<{ n: number }>(
    [
      "begin;", pending,
      `select count(*)::int as n from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.prosecdef and p.proname <> 'is_guide_for'
          and p.prosrc ~ '(is_guide_for|is_admin_for)\\(';`,
      "rollback;",
    ].join("\n")
  );
  // The canary: one planted rule the matcher must count.
  const [planted] = await run<{ n: number }>(
    [
      "begin;", pending,
      `create policy harness_planted_pa on public.issues for insert to authenticated
         with check (public.is_guide_for(company_id));`,
      writeRulesSql + ";",
      "rollback;",
    ].join("\n")
  );
  const canaryCaught = (planted?.n ?? 0) === (rules?.n ?? 0) + 1;

  const CO = ids.companyAdminCompany;
  const uid = (tag: string) => `aaaa0245-0000-4000-8000-0000000000${tag}`;
  const PA = uid("01");
  const GUIDE = uid("02");
  const person = (id: string, name: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', null, '${name}', '${role}', 'active');`;
  const seed = [
    person(PA, "Harness 0245 PA", "portfolio_admin"),
    person(GUIDE, "Harness 0245 Guide", "aims_guide"),
    `insert into public.portfolio_assignments (portfolio_admin_id, company_id) values ('${PA}', '${CO}') on conflict do nothing;`,
    `insert into public.guide_assignments (guide_id, company_id) values ('${GUIDE}', '${CO}') on conflict do nothing;`,
  ].join("\n");
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  const [target] = await run<{ id: string | null }>(
    ["begin;", pending, `select id from public.commitments where company_id='${CO}' order by created_at limit 1;`, "rollback;"].join("\n")
  );
  const commitment = target?.id ?? null;

  // How many rows the write reached, read back as the superuser.
  const reached = async (who: string, write: string, check: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        ["begin;", pending, seed, "set local role authenticated;", claims(who), write, "reset role;", check, "rollback;"].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };
  const issue = (who: string) =>
    reached(
      who,
      `insert into public.issues (company_id, title, created_by) values ('${CO}', 'harness 0245 ${who}', '${who}');`,
      `select count(*)::int as n from public.issues where title = 'harness 0245 ${who}';`
    );
  const edit = (who: string) =>
    commitment
      ? reached(
          who,
          `update public.commitments set description = 'harness 0245 ${who}' where id = '${commitment}';`,
          `select count(*)::int as n from public.commitments where id = '${commitment}' and description = 'harness 0245 ${who}';`
        )
      : Promise.resolve(-9);
  const roll = (who: string) =>
    reached(
      who,
      `select * from public.roll_quarter('${CO}', 'Harness 0245', current_date, current_date + 90);`,
      `select count(*)::int as n from public.quarters where company_id = '${CO}' and label = 'Harness 0245';`
    );
  const reads = async (sub: string | null, table: string, filter: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        ["begin;", pending, seed, ...(sub ? ["set local role authenticated;", claims(sub)] : []),
          `select count(*)::int as n from public.${table} where ${filter};`, "rollback;"].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return -2;
    }
  };

  const pa = { issue: await issue(PA), edit: await edit(PA), roll: await roll(PA) };
  const guide = { issue: await issue(GUIDE), edit: await edit(GUIDE), roll: await roll(GUIDE) };
  const admin = { issue: await issue(ids.companyAdmin), edit: await edit(ids.companyAdmin), roll: await roll(ids.companyAdmin) };
  const issueFilter = `company_id = '${CO}'`;
  const measureFilter = `function_id in (select id from public.functions where company_id = '${CO}')`;
  const paIssues = await reads(PA, "issues", issueFilter);
  const allIssues = await reads(null, "issues", issueFilter);
  const paMeasures = await reads(PA, "success_measures", measureFilter);
  const allMeasures = await reads(null, "success_measures", measureFilter);

  const refused = pa.issue === 0 && pa.edit === 0 && pa.roll === 0;
  const allowed = [guide, admin].every((g) => g.issue === 1 && g.edit === 1 && g.roll === 1);
  const readsKept = paIssues === allIssues && paMeasures === allMeasures && allIssues > 0;
  const staticClean = (rules?.n ?? -1) === 0 && (fns?.n ?? -1) === 0;
  const ok = staticClean && canaryCaught && refused && allowed && readsKept && commitment !== null;

  return {
    name: "portfolio-admin-four-tables-only",
    hazard: "An assigned portfolio admin writes a company's content",
    wrong: `write rules reaching it: ${rules?.n}, privileged functions: ${fns?.n}; its writes landed: issue ${pa.issue}, commitment ${pa.edit}, roll_quarter ${pa.roll}`,
    right: `refused (want 0 0 0): ${pa.issue} ${pa.edit} ${pa.roll}; guide (want 1 1 1): ${guide.issue} ${guide.edit} ${guide.roll}; company admin (want 1 1 1): ${admin.issue} ${admin.edit} ${admin.roll}; reads issues ${paIssues}/${allIssues}, measures ${paMeasures}/${allMeasures}`,
    ok,
    detail: ok
      ? "No write rule outside the four tables reaches an assigned portfolio admin, and no privileged function does; a planted one is caught. Its issue, commitment and quarter writes are refused while an assigned guide's and the company admin's land, and it reads the company's issues and measures as before."
      : [
          `static: ${rules?.n} write rules and ${fns?.n} privileged functions still reach it (want 0 and 0), planted rule caught: ${canaryCaught}`,
          `portfolio admin issue/commitment/roll ${pa.issue}/${pa.edit}/${pa.roll} (want 0/0/0)`,
          `guide ${guide.issue}/${guide.edit}/${guide.roll} and company admin ${admin.issue}/${admin.edit}/${admin.roll} (want 1/1/1)`,
          `reads: issues ${paIssues} of ${allIssues}, measures ${paMeasures} of ${allMeasures} (want equal, issues > 0)`,
          commitment ? "" : "NOT PROVEN: no commitment in the company to edit",
        ].filter(Boolean).join("; "),
  };
}

// The guide read rules ask once (0323).
//
// 44 read rules called is_guide_for(<the row's company>) for every row
// an assigned guide or assigned portfolio admin read. 0323 swaps the
// call for membership of public.admin_company_ids(), worked out once
// per statement, and claims nothing else moves. Three claims:
//
//   structure  no read rule calls is_guide_for or is_admin_for any
//              more. A planted one is counted, so a zero is the
//              matcher seeing none rather than seeing nothing.
//              RED before 0323 (44 of them), green with it.
//   wall       no write rule reaches admin_company_ids(): it admits
//              assigned portfolio admins and is for reads only
//              (CLAUDE.md, Permissions; E19). A planted one is counted.
//   same rows  for five callers, the exact rows each can read in each
//              of the 44 tables are the same before the migration and
//              after it, compared inside ONE transaction on one
//              snapshot, by row identity and not by count. The callers:
//              a guide assigned to the company, a portfolio admin
//              assigned to it, a guide assigned to nothing (the
//              control: the assigned guide must see MORE than this one
//              or the equality is two empty sets agreeing), the
//              company's own admin, and a member.
//
//              THIS IS A BEFORE/AFTER ONLY ON A SCHEMA WITHOUT 0323.
//              Under --pending 0323, or once it has landed, the
//              "before" side already has the new rules and the two
//              sides are the same rules read twice. The case says
//              which it was. The comparison that counts is the run
//              on a schema at 0322, kept in the PR (#575): every
//              caller the same, 44 rules red on structure.
//
// The plan for the assigned guide's read of commitments is reported
// both ways, so the change this exists for is on the page.
const GUIDE_READ_TABLES = [
  "annual_goals", "assistant_actions", "commitment_occurrences", "commitments", "companies",
  "company_discipline_snapshots", "company_feature_events", "company_features", "company_foundation",
  "company_settings_events", "dashboard_ai_briefs", "external_pull_log", "foundation_items",
  "function_roles", "functional_areas", "functions", "issues", "marketing_snippets",
  "marketing_strategy", "meeting_analyses", "meeting_attendance", "meeting_checkins",
  "meeting_headlines", "meetings", "messaging_pillars", "priorities", "profiles", "quarters",
  "role_description_versions", "role_descriptions", "scorecard_entries", "scorecard_metrics",
  "session_briefs", "strategic_focus_areas", "strengths_assessments", "strengths_results",
  "strengths_team_evaluations", "strengths_team_insights", "strengths_team_members", "strengths_teams",
  "success_measure_entry_changes", "success_measure_targets", "transcript_aliases", "transcript_sources",
] as const;

async function guideReadsAskOnce(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const migration = readFileSync("supabase/migrations/0323_guide_reads_hoisted.sql", "utf8");
  const CO = ids.companyAdminCompany;
  const uid = (tag: string) => `aaaa0323-0000-4000-8000-0000000000${tag}`;
  const GUIDE = uid("01");
  const PA = uid("02");
  const UNASSIGNED = uid("03");
  const person = (id: string, name: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', null, '${name}', '${role}', 'active');`;
  const seed = [
    person(GUIDE, "Harness 0323 Guide", "aims_guide"),
    person(PA, "Harness 0323 PA", "portfolio_admin"),
    person(UNASSIGNED, "Harness 0323 Unassigned", "aims_guide"),
    `insert into public.guide_assignments (guide_id, company_id) values ('${GUIDE}', '${CO}') on conflict do nothing;`,
    `insert into public.portfolio_assignments (portfolio_admin_id, company_id) values ('${PA}', '${CO}') on conflict do nothing;`,
  ].join("\n");
  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  // ---- structure and wall, on the schema as it stands (with --pending) ----
  const readRulesSql = `select count(*)::int as n from pg_policies
     where schemaname='public' and cmd = 'SELECT'
       and coalesce(qual,'') ~ '(is_guide_for|is_admin_for)\\('`;
  const writeRulesSql = `select count(*)::int as n from pg_policies
     where schemaname='public' and cmd in ('INSERT','UPDATE','DELETE','ALL')
       and (coalesce(qual,'')||' '||coalesce(with_check,'')) ~ 'admin_company_ids\\('`;
  const [readRules] = await run<{ n: number }>(["begin;", pending, readRulesSql + ";", "rollback;"].join("\n"));
  const [readPlanted] = await run<{ n: number }>(
    ["begin;", pending,
      `create policy harness_planted_0323_read on public.issues for select to authenticated
         using (public.is_guide_for(company_id));`,
      readRulesSql + ";", "rollback;"].join("\n")
  );
  const [writeRules] = await run<{ n: number }>(["begin;", pending, writeRulesSql + ";", "rollback;"].join("\n"));
  const [writePlanted] = await run<{ n: number }>(
    ["begin;", pending,
      `create policy harness_planted_0323_write on public.issues for insert to authenticated
         with check (company_id = any ((select public.admin_company_ids())::uuid[]));`,
      writeRulesSql + ";", "rollback;"].join("\n")
  );
  const readCanary = (readPlanted?.n ?? 0) === (readRules?.n ?? 0) + 1;
  const writeCanary = (writePlanted?.n ?? 0) === (writeRules?.n ?? 0) + 1;

  // ---- same rows: before and after in one transaction, one snapshot ----
  const visible =
    "select jsonb_build_object(" +
    GUIDE_READ_TABLES.map(
      (t) =>
        `'${t}', (select count(*)::text || ':' || md5(coalesce(string_agg(x.ctid::text, ',' order by x.ctid), '')) from public.${t} x)`
    ).join(", ") +
    ")";
  type Sides = { before: Record<string, string>; after: Record<string, string> };
  const parse = (v: unknown): Record<string, string> =>
    (typeof v === "string" ? JSON.parse(v) : v) as Record<string, string>;
  const sides = async (sub: string): Promise<Sides | null> => {
    try {
      const [r] = await run<{ before: unknown; after: unknown }>(
        [
          "begin isolation level repeatable read;",
          pending,
          seed,
          "create temp table _harness_0323 (side text, j jsonb) on commit drop;",
          "grant all on _harness_0323 to authenticated;",
          "set local role authenticated;",
          claims(sub),
          `insert into _harness_0323 select 'before', (${visible});`,
          "reset role;",
          migration,
          "set local role authenticated;",
          `insert into _harness_0323 select 'after', (${visible});`,
          "reset role;",
          `select (select j from _harness_0323 where side = 'before') as before,
                  (select j from _harness_0323 where side = 'after') as after;`,
          "rollback;",
        ].join("\n")
      );
      if (!r?.before || !r?.after) return null;
      return { before: parse(r.before), after: parse(r.after) };
    } catch {
      return null;
    }
  };
  const callers: Array<[string, string]> = [
    ["assigned guide", GUIDE],
    ["assigned portfolio admin", PA],
    ["unassigned guide", UNASSIGNED],
    ["company admin", ids.companyAdmin],
    ["member", ids.member],
  ];
  const seen: Record<string, Sides | null> = {};
  for (const [label, sub] of callers) seen[label] = await sides(sub);

  const rowsOf = (v: string | undefined) => Number((v ?? "0:").split(":")[0]);
  const moved: string[] = [];
  const totals: string[] = [];
  for (const [label] of callers) {
    const s = seen[label];
    if (!s) {
      moved.push(`${label}: NOT PROVEN, the comparison did not run`);
      continue;
    }
    let before = 0;
    let after = 0;
    for (const t of GUIDE_READ_TABLES) {
      before += rowsOf(s.before[t]);
      after += rowsOf(s.after[t]);
      if (s.before[t] !== s.after[t]) moved.push(`${label} on ${t}: ${s.before[t]} -> ${s.after[t]}`);
    }
    totals.push(`${label} ${before}/${after}`);
  }
  // The control: tables where assignment is what lets the guide in.
  const g = seen["assigned guide"];
  const u = seen["unassigned guide"];
  const p = seen["assigned portfolio admin"];
  const more = (a: Sides | null) =>
    a && u ? GUIDE_READ_TABLES.filter((t) => rowsOf(a.after[t]) > rowsOf(u.after[t])).length : 0;
  const guideMore = more(g);
  const paMore = more(p);

  // ---- the plan, for the page ----
  const plan = async (withMigration: boolean): Promise<string> => {
    try {
      const rows = await run<Record<string, string>>(
        ["begin;", pending, seed, withMigration ? migration : "", "set local role authenticated;", claims(GUIDE),
          "explain (analyze, costs off) select count(*) from public.commitments;", "rollback;"].join("\n")
      );
      const text = rows.map((r) => Object.values(r)[0]).filter(Boolean).join("\n");
      const f = planFacts(text);
      return `per-row is_guide_for ${/is_guide_for/.test(text) ? "yes" : "no"}, InitPlan ${f.initPlan ? "yes" : "no"}, ${f.ms} ms`;
    } catch {
      return "plan not read";
    }
  };
  const planBefore = await plan(false);
  const planAfter = await plan(true);

  // Whether "before" was really the old rules: only when the schema
  // this ran against still had them.
  const realBefore = (readRules?.n ?? 0) > 0;
  const comparison = realBefore
    ? "before = the old rules, after = 0323"
    : "0323 already applied here, so both sides are the new rules; the old-against-new run is in PR #575";
  const structureOk = (readRules?.n ?? -1) === 0 && readCanary;
  const wallOk = (writeRules?.n ?? -1) === 0 && writeCanary;
  const sameRows = moved.length === 0 && guideMore > 0 && paMore > 0;
  const ok = structureOk && wallOk && sameRows;

  return {
    name: "guide-reads-ask-once",
    hazard: "A guide read rule is rewritten and who can read a row moves with it",
    wrong: `read rules still calling is_guide_for per row: ${readRules?.n} (planted one counted: ${readCanary}); write rules reaching admin_company_ids: ${writeRules?.n} (planted one counted: ${writeCanary})`,
    right: `rows readable across the 44 tables, before/after (${comparison}): ${totals.join("; ")}. Assignment lets the guide into ${guideMore} tables and the portfolio admin into ${paMore} that an unassigned guide cannot read. Assigned guide reading commitments, before: ${planBefore}; after: ${planAfter}`,
    ok,
    detail: ok
      ? "No read rule calls is_guide_for per row and no write rule reaches admin_company_ids(); a planted one of each is counted. Every caller reads the same rows in all 44 tables on both sides of the comparison (which, with 0323 already applied, is the new rules twice: see the right shape), by row identity on one snapshot, and the assigned callers read more than the unassigned control."
      : [
          structureOk ? "" : `structure: ${readRules?.n} read rules still call is_guide_for or is_admin_for (want 0), planted one counted: ${readCanary}`,
          wallOk ? "" : `wall: ${writeRules?.n} write rules reach admin_company_ids() (want 0), planted one counted: ${writeCanary}`,
          moved.length ? `SEMANTICS MOVED: ${moved.slice(0, 8).join("; ")}${moved.length > 8 ? ` and ${moved.length - 8} more` : ""}` : "",
          guideMore > 0 && paMore > 0 ? "" : `NOT PROVEN: the assigned guide reads more than the unassigned one in ${guideMore} tables and the portfolio admin in ${paMore} (want more than 0 for each)`,
        ].filter(Boolean).join("; "),
  };
}

// A portfolio admin keeps what any owner can do with its own work
// (0246, Jason 2026-09-29).
//
// 0245 took an assigned portfolio admin's content writes away, and
// the owner rules require membership of the company, which a
// portfolio admin never has. So, as an assigned portfolio admin that
// OWNS a commitment and a priority:
//   allowed   mark its commitment kept, reschedule it, park it, add a
//             commitment of its own, update its priority
//   refused   change a commitment somebody else owns, hand its own to
//             somebody else
// Red after 0245 alone (its own close-out refused); green with 0246.
async function portfolioAdminOwnsItsWork(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const CO = ids.companyAdminCompany;
  const PA = "aaaa0246-0000-4000-8000-000000000001";
  const [rows] = await run<{ mine: string | null; theirs: string | null; priority: string | null }>(
    [
      "begin;", pending,
      `select (select id from public.commitments where company_id='${CO}' order by created_at limit 1) as mine,
              (select id from public.commitments where company_id='${CO}' order by created_at offset 1 limit 1) as theirs,
              (select id from public.priorities where company_id='${CO}' order by created_at limit 1) as priority;`,
      "rollback;",
    ].join("\n")
  );
  if (!rows?.mine || !rows.theirs || !rows.priority) {
    return {
      name: "portfolio-admin-owns-its-work",
      hazard: "A portfolio admin cannot close out its own work",
      wrong: "NOT PROVEN",
      right: "NOT PROVEN",
      ok: false,
      detail: "NOT PROVEN: the company needs two commitments and a priority to run this.",
    };
  }
  const seed = `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${PA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${PA}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA}', null, 'Harness 0246 PA', 'portfolio_admin', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id) values ('${PA}', '${CO}');
update public.commitments set owner_id = '${PA}', status = 'open', parked_at = null where id = '${rows.mine}';
update public.commitments set owner_id = '${ids.companyAdmin}' where id = '${rows.theirs}';
update public.priorities set owner_id = '${PA}' where id = '${rows.priority}';`;
  const claims = `set local request.jwt.claims = '{"sub":"${PA}","role":"authenticated"}';`;
  // Rows the statement reached, as the portfolio admin.
  const reached = async (stmt: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        ["begin;", pending, seed, "set local role authenticated;", claims,
          `with w as (${stmt} returning 1) select count(*)::int as n from w;`, "rollback;"].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };
  const kept = await reached(`update public.commitments set status = 'kept_on_time', completed_at = now(), resolved_by_role = 'owner' where id = '${rows.mine}'`);
  const rescheduled = await reached(`update public.commitments set due_date = current_date + 7 where id = '${rows.mine}'`);
  const parked = await reached(`update public.commitments set parked_at = now() where id = '${rows.mine}'`);
  const added = await reached(`insert into public.commitments (company_id, owner_id, description, due_date, week_ending, status)
      select company_id, '${PA}', 'harness 0246 own', due_date, week_ending, 'open' from public.commitments where id = '${rows.mine}'`);
  const progress = await reached(`update public.priorities set status = status where id = '${rows.priority}'`);
  const others = await reached(`update public.commitments set status = 'kept_on_time', completed_at = now(), resolved_by_role = 'owner' where id = '${rows.theirs}'`);
  const handOff = await reached(`update public.commitments set owner_id = '${ids.companyAdmin}' where id = '${rows.mine}'`);

  const ok = kept === 1 && rescheduled === 1 && parked === 1 && added === 1 && progress === 1 && others === 0 && handOff === 0;
  const got = `kept ${kept}, rescheduled ${rescheduled}, parked ${parked}, added ${added}, priority ${progress} (want 1 each); somebody else's ${others}, handed off ${handOff} (want 0)`;
  return {
    name: "portfolio-admin-owns-its-work",
    hazard: "A portfolio admin cannot close out its own work, or can change somebody else's",
    wrong: `its own close-out refused, or somebody else's row changed`,
    right: got,
    ok,
    detail: ok
      ? "An assigned portfolio admin marks its own commitment kept, reschedules and parks it, adds one of its own and updates its priority. It cannot change a commitment somebody else owns, or hand its own to somebody else."
      : got,
  };
}

// The company admin switch on a portfolio assignment (0245).
//
// Switched off, an assigned portfolio admin reads, writes its four
// tables and keeps its own work; switched on, it acts as that
// company's admin there. Only a system admin changes the switch, and
// who did and when is stamped.
//
//   off       issue insert, commitment edit, roll_quarter: refused
//   switch    a system admin turns it on: lands, stamped with them
//             a company admin, or the portfolio admin itself: refused
//             a portfolio admin adding its own assignment switched on:
//             refused
//   on        the same three writes land
// Red before 0245 (no switch); green with it.
async function portfolioAdminCompanyAdminSwitch(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "portfolio-admin-company-admin-switch";
  const [col] = await run<{ ok: boolean }>(
    ["begin;", pending,
      `select count(*) > 0 as ok from information_schema.columns
        where table_schema='public' and table_name='portfolio_assignments' and column_name='acts_as_company_admin';`,
      "rollback;"].join("\n")
  );
  if (!col?.ok) {
    return {
      name,
      hazard: "A portfolio admin a system admin made a company's admin cannot act as one, or anybody else can make them one",
      wrong: "no company admin switch on this schema",
      right: "the switch exists",
      ok: false,
      detail: "no company admin switch: 0245 not applied. Runs for real under --pending 0245_portfolio_admin_writes_four_tables.sql.",
    };
  }
  const CO = ids.companyAdminCompany;
  const PA = "aaaa0247-0000-4000-8000-000000000001";
  const OTHER_CO = ids.otherCompany;
  const [target] = await run<{ id: string | null; sys: string | null }>(
    ["begin;", pending,
      `select (select id from public.commitments where company_id='${CO}' order by created_at limit 1) as id,
              (select id from public.profiles where role='system_admin' and status='active' order by created_at limit 1) as sys;`,
      "rollback;"].join("\n")
  );
  const commitment = target?.id;
  const SYS = target?.sys;
  if (!commitment || !SYS) {
    return { name, hazard: "", wrong: "NOT PROVEN", right: "NOT PROVEN", ok: false, detail: "NOT PROVEN: needs a commitment in the company and an active system admin." };
  }
  const seed = `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${PA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${PA}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA}', null, 'Harness 0245 PA', 'portfolio_admin', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id) values ('${PA}', '${CO}');`;
  const as = (sub: string) =>
    `set local role authenticated;\nset local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const switchOn = () =>
    `update public.portfolio_assignments set acts_as_company_admin = true where portfolio_admin_id = '${PA}' and company_id = '${CO}';`;

  // Count what landed, read back as the superuser. `before` runs with
  // the caller set, then the write, as the portfolio admin.
  const landed = async (setup: string, write: string, check: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        ["begin;", pending, seed, setup, as(PA), write, "reset role;", check, "rollback;"].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };
  const writes = async (setup: string) => ({
    issue: await landed(setup,
      `insert into public.issues (company_id, title, created_by) values ('${CO}', 'harness 0245', '${PA}');`,
      `select count(*)::int as n from public.issues where title = 'harness 0245';`),
    edit: await landed(setup,
      `update public.commitments set description = 'harness 0245' where id = '${commitment}';`,
      `select count(*)::int as n from public.commitments where id = '${commitment}' and description = 'harness 0245';`),
    roll: await landed(setup,
      `select * from public.roll_quarter('${CO}', 'Harness 0245', current_date, current_date + 90);`,
      `select count(*)::int as n from public.quarters where company_id = '${CO}' and label = 'Harness 0245';`),
  });
  const off = await writes("");
  const onBySys = `${as(SYS)}\n${switchOn()}\nreset role;`;
  const on = await writes(onBySys);

  // Who may flip it, read back as the superuser.
  const flip = async (who: string): Promise<{ on: number; by: string | null }> => {
    try {
      const [r] = await run<{ n: number; by: string | null }>(
        ["begin;", pending, seed, as(who), switchOn(), "reset role;",
          `select count(*)::int as n, max(company_admin_set_by::text) as by from public.portfolio_assignments
            where portfolio_admin_id = '${PA}' and company_id = '${CO}' and acts_as_company_admin and company_admin_set_at is not null;`,
          "rollback;"].join("\n")
      );
      return { on: r?.n ?? -1, by: r?.by ?? null };
    } catch {
      return { on: 0, by: null };
    }
  };
  const bySys = await flip(SYS);
  const byCompanyAdmin = await flip(ids.companyAdmin);
  const bySelf = await flip(PA);
  let selfInsertOn = 0;
  try {
    const [r] = await run<{ n: number }>(
      ["begin;", pending, seed, as(PA),
        `insert into public.portfolio_assignments (portfolio_admin_id, company_id, acts_as_company_admin) values ('${PA}', '${OTHER_CO}', true);`,
        "reset role;",
        `select count(*)::int as n from public.portfolio_assignments where portfolio_admin_id = '${PA}' and company_id = '${OTHER_CO}' and acts_as_company_admin;`,
        "rollback;"].join("\n")
    );
    selfInsertOn = r?.n ?? -1;
  } catch {
    selfInsertOn = 0;
  }

  const ok =
    off.issue === 0 && off.edit === 0 && off.roll === 0 &&
    on.issue === 1 && on.edit === 1 && on.roll === 1 &&
    bySys.on === 1 && bySys.by === SYS &&
    byCompanyAdmin.on === 0 && bySelf.on === 0 && selfInsertOn === 0;
  const got =
    `off issue/commitment/roll ${off.issue}/${off.edit}/${off.roll} (want 0/0/0); ` +
    `on ${on.issue}/${on.edit}/${on.roll} (want 1/1/1); ` +
    `switched by system admin ${bySys.on}, stamped with them ${bySys.by === SYS} (want 1, true); ` +
    `by company admin ${byCompanyAdmin.on}, by itself ${bySelf.on}, self-added switched on ${selfInsertOn} (want 0, 0, 0)`;
  return {
    name,
    hazard: "A portfolio admin a system admin made a company's admin cannot act as one, or anybody else can make them one",
    wrong: "writes land with the switch off, or the switch moves for somebody other than a system admin",
    right: got,
    ok,
    detail: ok
      ? "Switched off, an assigned portfolio admin's issue, commitment and quarter writes are refused; switched on by a system admin, all three land, and the switch records the system admin and when. A company admin cannot turn it on, the portfolio admin cannot turn it on for itself or add an assignment already switched on."
      : got,
  };
}

// A switched-on portfolio admin is the company's admin for strengths
// and the champion too (0322; Jason, 2026-11-09).
//
// 0245's switch moved the content write rules onto
// is_content_admin_for(); user_strengths and the champion column were
// never on that list, so a portfolio admin a system admin made a
// company's admin was still refused both, and so was an assigned guide
// on strengths.
//
//   granted   switched on: insert, update and delete a member's
//             strengths; set the champion
//             an assigned guide: insert a member's strengths
//   withheld  assigned but switched off: strengths insert, champion
//             switched on, another company's member: strengths insert
//             switched on: assistants_enabled, still not theirs
//             a team member, a peer's strengths
// Red before 0322; green with it.
async function portfolioAdminActsAsCompanyAdmin(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "portfolio-admin-acts-as-company-admin";
  const hazard = "A portfolio admin a system admin made a company's admin is still refused a company admin's writes";
  const CO = ids.companyAdminCompany;
  const OTHER_CO = ids.otherCompany;
  const uid = (tag: string) => `aaaa0322-0000-4000-8000-0000000000${tag}`;
  const PA = uid("01");
  const SUBJECT = uid("02");
  const PEER = uid("03");
  const OUTSIDER = uid("04");
  const GUIDE_SUBJECT = uid("05");
  const [fx] = await run<{ sys: string | null; assistants: boolean | null }>(
    ["begin;", pending,
      `select (select id from public.profiles where role='system_admin' and status='active' order by created_at limit 1) as sys,
              (select assistants_enabled from public.companies where id='${CO}') as assistants;`,
      "rollback;"].join("\n")
  );
  const SYS = fx?.sys;
  if (!SYS || !ids.guide || !ids.guideCompany) {
    return { name, hazard, wrong: "NOT PROVEN", right: "NOT PROVEN", ok: false, detail: "NOT PROVEN: needs an active system admin and an assigned guide." };
  }
  const user = (id: string) =>
    `('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now())`;
  const seed = `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ${[PA, SUBJECT, PEER, OUTSIDER, GUIDE_SUBJECT].map(user).join(",\n       ")};
insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA}', null, 'Harness 0322 PA', 'portfolio_admin', 'active'),
       ('${SUBJECT}', '${CO}', 'Harness 0322 Subject', 'team_member', 'active'),
       ('${PEER}', '${CO}', 'Harness 0322 Peer', 'team_member', 'active'),
       ('${OUTSIDER}', '${OTHER_CO}', 'Harness 0322 Outsider', 'team_member', 'active'),
       ('${GUIDE_SUBJECT}', '${ids.guideCompany}', 'Harness 0322 Guide Subject', 'team_member', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id) values ('${PA}', '${CO}');
insert into public.user_strengths (user_id, kind, label) values ('${SUBJECT}', 'strength', 'harness 0322 seeded');`;
  const as = (sub: string) =>
    `set local role authenticated;\nset local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const switchOn = `${as(SYS)}
update public.portfolio_assignments set acts_as_company_admin = true where portfolio_admin_id = '${PA}' and company_id = '${CO}';
reset role;`;

  // Run `write` as `who` after `setup`, then count with the role reset.
  const count = async (setup: string, who: string, write: string, check: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        ["begin;", pending, seed, setup, as(who), write, "reset role;", check, "rollback;"].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };
  const insertFor = (subject: string) =>
    `insert into public.user_strengths (user_id, kind, label) values ('${subject}', 'strength', 'harness 0322 added');`;
  const added = (subject: string) =>
    `select count(*)::int as n from public.user_strengths where user_id = '${subject}' and label = 'harness 0322 added';`;
  const championIs = `select count(*)::int as n from public.companies where id = '${CO}' and aims_champion_profile_id = '${SUBJECT}';`;
  const setChampion = `update public.companies set aims_champion_profile_id = '${SUBJECT}' where id = '${CO}';`;
  const flipAssistants = `update public.companies set assistants_enabled = ${fx?.assistants ? "false" : "true"} where id = '${CO}';`;
  const assistantsMoved = `select count(*)::int as n from public.companies where id = '${CO}' and assistants_enabled is distinct from ${fx?.assistants ? "true" : "false"};`;

  const off = {
    insert: await count("", PA, insertFor(SUBJECT), added(SUBJECT)),
    champion: await count("", PA, setChampion, championIs),
  };
  const on = {
    insert: await count(switchOn, PA, insertFor(SUBJECT), added(SUBJECT)),
    update: await count(switchOn, PA,
      `update public.user_strengths set label = 'harness 0322 renamed' where user_id = '${SUBJECT}';`,
      `select count(*)::int as n from public.user_strengths where user_id = '${SUBJECT}' and label = 'harness 0322 renamed';`),
    remaining: await count(switchOn, PA,
      `delete from public.user_strengths where user_id = '${SUBJECT}';`,
      `select count(*)::int as n from public.user_strengths where user_id = '${SUBJECT}';`),
    champion: await count(switchOn, PA, setChampion, championIs),
    outsider: await count(switchOn, PA, insertFor(OUTSIDER), added(OUTSIDER)),
    assistants: await count(switchOn, PA, flipAssistants, assistantsMoved),
  };
  const guideInsert = await count("", ids.guide, insertFor(GUIDE_SUBJECT), added(GUIDE_SUBJECT));
  const peerInsert = await count("", PEER, insertFor(SUBJECT), added(SUBJECT));

  const ok =
    off.insert === 0 && off.champion === 0 &&
    on.insert === 1 && on.update === 1 && on.remaining === 0 && on.champion === 1 &&
    guideInsert === 1 &&
    on.outsider === 0 && on.assistants === 0 && peerInsert === 0;
  const got =
    `switched on: strengths insert/update ${on.insert}/${on.update}, left after delete ${on.remaining}, champion ${on.champion} (want 1/1, 0, 1); ` +
    `guide strengths insert ${guideInsert} (want 1); ` +
    `switched off: strengths ${off.insert}, champion ${off.champion} (want 0, 0); ` +
    `switched on, other company ${on.outsider}, assistants switch ${on.assistants}; team member on a peer ${peerInsert} (want 0, 0, 0)`;
  return {
    name,
    hazard,
    wrong: "a switched-on portfolio admin is refused strengths or the champion, or the grant reaches past the company",
    right: got,
    ok,
    detail: ok
      ? "Switched on by a system admin, a portfolio admin adds, edits and clears a member's strengths and sets the champion; an assigned guide adds strengths. Switched off it gets neither, switched on it reaches no other company's people and still cannot move the assistants switch, and a team member cannot edit a peer's."
      : got,
  };
}

// Correcting a meeting's summary through Aimee (0338).
//
// meeting_analyses has read rules only, and `authenticated` no UPDATE.
// public.correct_meeting_page_summary is the one way to change a
// stored page summary. Allowed: system_admin, the meeting company's
// company_admin, is_content_admin_for (an assigned guide, a portfolio
// admin switched on as that company's admin). Refused: a team member,
// a portfolio admin only assigned, a company admin on another company's
// meeting, any coaching call, and a write against a summary that
// changed since it was read.
async function meetingSummaryCorrection(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const name = "meeting-summary-correction";
  const hazard = "Someone who doesn't manage a company's meetings rewrites its meeting summary, or a coaching call's";
  const [exists] = await run<{ ok: boolean }>(
    ["begin;", pending,
      `select count(*) > 0 as ok from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'correct_meeting_page_summary';`,
      "rollback;"].join("\n")
  );
  if (!exists?.ok) {
    return {
      name, hazard,
      wrong: "function not on this schema", right: "function not on this schema", ok: true,
      detail: "not applicable: 0338 has not landed here yet. Runs for real under --pending 0338_correct_meeting_summary.sql.",
    };
  }
  const CO = ids.companyAdminCompany;
  const OTHER_CO = ids.otherCompany;
  const GCO = ids.guideCompany;
  const [fx] = await run<{ sys: string | null }>(
    ["begin;", pending,
      `select (select id from public.profiles where role='system_admin' and status='active' order by created_at limit 1) as sys;`,
      "rollback;"].join("\n")
  );
  const SYS = fx?.sys;
  if (!SYS || !ids.guide || !GCO || !ids.companyAdmin || !CO || !OTHER_CO) {
    return { name, hazard, wrong: "NOT PROVEN", right: "NOT PROVEN", ok: false,
      detail: "NOT PROVEN: needs an active system admin, a company admin, an assigned guide and a second company." };
  }
  const uid = (tag: string) => `aaaa0338-0000-4000-8000-0000000000${tag}`;
  const PA = uid("01");
  const TM = uid("02");
  const M_CO = uid("11");
  const M_GCO = uid("12");
  const M_OTHER = uid("13");
  const M_CALL = uid("14");
  const BEFORE = `'{"overview":"harness 0338 before","sections":[]}'::jsonb`;
  const AFTER = `'{"overview":"harness 0338 after","sections":[]}'::jsonb`;
  const user = (id: string) =>
    `('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now())`;
  const meeting = (id: string, company: string, kind: string) => `
insert into public.meetings (id, company_id, source_id, provider_file_id, file_name, content_hash, transcript_text, meeting_title, status, kind)
values ('${id}', '${company}', null, 'harness:${id}', 'h.txt', 'harness-${id}', 'Speaker 1: hi', 'Harness 0338', 'complete', '${kind}');
insert into public.meeting_analyses (meeting_id, analysis_markdown, model, facilitation_review_json)
values ('${id}', '## Harness 0338', 'harness', jsonb_build_object('page_summary', ${BEFORE}));`;
  const seed = `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ${[PA, TM].map(user).join(", ")};
insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA}', null, 'Harness 0338 PA', 'portfolio_admin', 'active'),
       ('${TM}', '${CO}', 'Harness 0338 Member', 'team_member', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id) values ('${PA}', '${CO}');
${meeting(M_CO, CO, "team")}
${meeting(M_GCO, GCO, "team")}
${meeting(M_OTHER, OTHER_CO, "team")}
${meeting(M_CALL, CO, "coaching")}`;
  const as = (sub: string) =>
    `set local role authenticated;\nset local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const switchOn = `${as(SYS)}
update public.portfolio_assignments set acts_as_company_admin = true where portfolio_admin_id = '${PA}' and company_id = '${CO}';
reset role;`;
  const correct = (m: string, expected = BEFORE) =>
    `select public.correct_meeting_page_summary('${m}', ${expected}, ${AFTER}, 'harness note');`;
  const changed = (m: string) =>
    `select count(*)::int as n from public.meeting_analyses
      where meeting_id = '${m}'
        and facilitation_review_json -> 'page_summary' ->> 'overview' = 'harness 0338 after'
        and jsonb_array_length(facilitation_review_json -> 'summary_corrections') = 1;`;
  const attempt = async (who: string, m: string, setup = "", expected = BEFORE): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        ["begin;", pending, seed, setup, as(who), correct(m, expected), "reset role;", changed(m), "rollback;"].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return 0;
    }
  };
  const allowed = {
    sys: await attempt(SYS, M_CO),
    admin: await attempt(ids.companyAdmin, M_CO),
    guide: await attempt(ids.guide, M_GCO),
    paOn: await attempt(PA, M_CO, switchOn),
  };
  const refused = {
    member: await attempt(TM, M_CO),
    paOff: await attempt(PA, M_CO),
    adminOther: await attempt(ids.companyAdmin, M_OTHER),
    call: await attempt(ids.companyAdmin, M_CALL),
    stale: await attempt(ids.companyAdmin, M_CO, "", `'{"overview":"something else"}'::jsonb`),
  };
  // No way round the function: no permissive rule lets anyone UPDATE the table
  // (restrictive ones, the coaching boundary and the assistant refusals, only narrow)
  // directly, and the company's own admin trying it changes nothing.
  const [rules] = await run<{ n: number }>(
    ["begin;", pending,
      `select count(*)::int as n from pg_policies
        where schemaname = 'public' and tablename = 'meeting_analyses' and cmd in ('UPDATE', 'ALL')
          and permissive = 'PERMISSIVE';`,
      "rollback;"].join("\n")
  );
  let direct = -1;
  try {
    const [d] = await run<{ n: number }>(
      ["begin;", pending, seed, as(ids.companyAdmin),
        `update public.meeting_analyses set facilitation_review_json = jsonb_build_object('page_summary', ${AFTER}) where meeting_id = '${M_CO}';`,
        "reset role;",
        `select count(*)::int as n from public.meeting_analyses where meeting_id = '${M_CO}' and facilitation_review_json -> 'page_summary' ->> 'overview' = 'harness 0338 after';`,
        "rollback;"].join("\n")
    );
    direct = d?.n ?? -1;
  } catch {
    direct = 0;
  }
  const priv = { no_update: rules?.n === 0 && direct === 0 };
  const ok =
    allowed.sys === 1 && allowed.admin === 1 && allowed.guide === 1 && allowed.paOn === 1 &&
    refused.member === 0 && refused.paOff === 0 && refused.adminOther === 0 && refused.call === 0 && refused.stale === 0 &&
    priv?.no_update === true;
  const got =
    `allowed sys/admin/guide/switched-on PA ${allowed.sys}/${allowed.admin}/${allowed.guide}/${allowed.paOn} (want 1 each); ` +
    `refused member/assigned PA/admin on other company/coaching call/stale ${refused.member}/${refused.paOff}/${refused.adminOther}/${refused.call}/${refused.stale} (want 0 each); ` +
    `update rules ${rules?.n}, direct update by the company admin ${direct} (want 0, 0)`;
  return {
    name, hazard,
    wrong: "a team member, an assigned-only portfolio admin, another company's admin, or a coaching call gets a summary changed",
    right: got,
    ok,
    detail: ok
      ? "A system admin, the company's admin, its assigned guide and a switched-on portfolio admin correct a team meeting's summary, each correction noted. A team member, a portfolio admin only assigned, another company's admin, a coaching call and a stale read are all refused, and no rule lets anyone update meeting_analyses directly."
      : got,
  };
}

// A company sees and ends a portfolio admin's assignment (0205).
//
// This reverses decision 5, so the case that used to assert the
// refusal now asserts the grant — and the claims that matter are the
// ones drawing the NEW line, not the old one. A company may end the
// arrangement; it may not reach the person, and neither may anybody
// below a company admin.
//
// Six claims:
//   1. a company_admin sees the assignment naming their company
//   2. a MEMBER sees it too (roster and picker render for everyone)
//   3. a company_admin ENDS it
//   4. a company_admin of ANOTHER company cannot
//   5. a team member of the same company cannot
//   6. the profile survives: ending an assignment removes a row from
//      portfolio_assignments and nothing from profiles
async function portfolioAssignmentCompanyAccess(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const [widened] = await run<{ ok: boolean }>(
    [
      "begin;", pending,
      `select count(*) > 0 as ok from pg_policies
        where schemaname='public' and tablename='portfolio_assignments'
          and policyname='portfolio_assignments_delete'
          and qual like '%company_admin%';`,
      "rollback;",
    ].join("\n")
  );
  if (!widened?.ok) {
    return {
      name: "portfolio-assignment-company-access",
      hazard: "A company reaches the person instead of the arrangement",
      wrong: "policy not widened on this schema",
      right: "policy not widened on this schema",
      ok: true,
      detail:
        "not applicable: 0205 has not landed here yet. Runs for real under --pending 0205_portfolio_assignment_company_access.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  const CO = ids.companyAdminCompany;
  const uid = (tag: string) => `aaaa0205-0000-4000-8000-0000000000${tag}`;
  const PA = uid("01");
  const MEMBER = uid("02");

  const seed = `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${PA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${PA}@example.invalid', '', now(), now(), now()),
       ('${MEMBER}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${MEMBER}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA}', null, 'Harness PA 0205', 'portfolio_admin', 'active'),
       ('${MEMBER}', '${CO}', 'Harness Member 0205', 'team_member', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id)
values ('${PA}', '${CO}') on conflict do nothing;`;

  // Seen, as the caller.
  const seenBy = async (sub: string): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        [
          "begin;", pending, seed,
          "set local role authenticated;", claims(sub),
          `select count(*)::int as n from public.portfolio_assignments
            where portfolio_admin_id = '${PA}' and company_id = '${CO}';`,
          "rollback;",
        ].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return -2;
    }
  };

  // Remaining, measured with the role RESET — E11's other half. A
  // caller who cannot see the row would report zero either way.
  const remainingAfterDeleteBy = async (
    sub: string,
    company: string
  ): Promise<number> => {
    try {
      const [r] = await run<{ n: number }>(
        [
          "begin;", pending, seed,
          "set local role authenticated;", claims(sub),
          `delete from public.portfolio_assignments
            where portfolio_admin_id = '${PA}' and company_id = '${company}';`,
          "reset role;",
          `select count(*)::int as n from public.portfolio_assignments
            where portfolio_admin_id = '${PA}' and company_id = '${CO}';`,
          "rollback;",
        ].join("\n")
      );
      return r?.n ?? -1;
    } catch {
      return -2;
    }
  };

  const seenByAdmin = await seenBy(ids.companyAdmin);
  const seenByMember = await seenBy(MEMBER);
  const byAdmin = await remainingAfterDeleteBy(ids.companyAdmin, CO);
  const byOtherAdmin = await (async () => {
    const [other] = await run<{ id: string | null }>(
      [
        "begin;", pending,
        `select id from public.profiles
          where role='company_admin' and status='active'
            and company_id is not null and company_id <> '${CO}' limit 1;`,
        "rollback;",
      ].join("\n")
    );
    if (!other?.id) return 1; // nobody to probe with; treat as kept
    return remainingAfterDeleteBy(other.id, CO);
  })();
  const byMember = await remainingAfterDeleteBy(MEMBER, CO);

  // The person outlives the arrangement.
  const [survived] = await run<{ n: number }>(
    [
      "begin;", pending, seed,
      "set local role authenticated;", claims(ids.companyAdmin),
      `delete from public.portfolio_assignments
        where portfolio_admin_id = '${PA}' and company_id = '${CO}';`,
      "reset role;",
      `select count(*)::int as n from public.profiles where id = '${PA}';`,
      "rollback;",
    ].join("\n")
  );

  const ok =
    seenByAdmin === 1 &&
    seenByMember === 1 &&
    byAdmin === 0 &&
    byOtherAdmin === 1 &&
    byMember === 1 &&
    (survived?.n ?? -1) === 1;

  return {
    name: "portfolio-assignment-company-access",
    hazard: "A company reaches the person instead of the arrangement",
    wrong: `after the company admin ends it, the profile is gone: ${(survived?.n ?? -1) === 1 ? "no" : "YES"}`,
    right: `seen by admin ${seenByAdmin} and member ${seenByMember}; ended by its own company ${byAdmin === 0}, refused to another company's admin and to a member; profile still there ${survived?.n}`,
    ok,
    detail: ok
      ? "A company sees the assignment naming it, admins and members alike, and its admin can end it. Another company's admin cannot, and neither can a team member. Ending it removes a row from portfolio_assignments and leaves the person on the instance, which is the whole difference between this and the roster's Delete."
      : `seen-by-admin ${seenByAdmin} (want 1), seen-by-member ${seenByMember} (want 1), ended-by-own-admin ${byAdmin} (want 0), other-company-admin ${byOtherAdmin} (want 1), member ${byMember} (want 1), profile-survives ${survived?.n} (want 1).`,
  };
}

// 0207 against rows that look like the ones it names.
//
// THE PROBLEM THIS SOLVES. 0207 promotes two people by hardcoded
// uuid on one instance. Neither exists on the dev clone, so
// `migrate:dev` runs it as a clean no-op — which proves the SQL
// parses and that it refuses to act on a database where the profiles
// are absent, and proves nothing at all about what it does when they
// are present. The migration self-verifies, but only where it finds
// them, which is the one database nobody wants to learn on.
//
// So the fixtures are built here, with the same ids and names the
// migration looks for, and the migration is applied on top of them
// inside a transaction that rolls back. What runs is the real file.
//
// Five claims:
//   1. both are promoted: role, company_id null, home set
//   2. both get an assignment for Promise One
//   3. THEIR COMMITMENTS SURVIVE, same count, still owned by them.
//      The whole reason they get an assignment at all.
//   4. it is idempotent: applied twice, still one assignment each
//   5. it REFUSES a profile that is not who it expects, and takes
//      the transaction with it rather than promoting a stranger
async function promoteStevenAndSean(
  run: Runner,
  _ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  // Keyed on a line only 0207 holds: `pending` is SQL text, and a
  // later migration's comments may name 0207 (0330 does).
  if (!pending.includes("0207: % not on this database")) {
    return {
      name: "promote-steve-and-sean",
      hazard: "A one-off promotion lands on the wrong person, or detaches them from their work",
      wrong: "0207 not among the pending migrations",
      right: "0207 not among the pending migrations",
      ok: true,
      detail:
        "not applicable: runs only under --pending 0207_promote_steve_and_sean.sql, which is the file it exercises.",
    };
  }

  const STEVE = "96cba0fc-9f08-4732-9a07-09ad880763e0";
  const SEAN = "52e077c5-6ee4-4cca-b4a4-a39b5bd6bfc5";
  const PROMISE_ONE = "54bac6cf-aabb-4e7a-a083-eda16a8e5460";

  // Same ids, same names, same company as the migration names. A
  // fixture that differs anywhere the migration checks would prove
  // the guard fires rather than the promotion works.
  const seed = `
insert into public.companies (id, name, timezone, status)
values ('${PROMISE_ONE}', '1 - Promise One', 'America/New_York', 'active')
on conflict (id) do nothing;
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${STEVE}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-steve@example.invalid', '', now(), now(), now()),
       ('${SEAN}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-sean@example.invalid', '', now(), now(), now())
on conflict (id) do nothing;
insert into public.profiles (id, company_id, full_name, role, status)
values ('${STEVE}', '${PROMISE_ONE}', 'Steve Kessen', 'team_member', 'active'),
       ('${SEAN}', '${PROMISE_ONE}', 'Sean Wenger', 'team_member', 'active')
on conflict (id) do nothing;
insert into public.commitments (company_id, owner_id, description, week_ending, due_date, status)
select '${PROMISE_ONE}', '${STEVE}', 'harness steve ' || g, current_date, current_date, 'open'
  from generate_series(1, 4) g;
insert into public.commitments (company_id, owner_id, description, week_ending, due_date, status)
select '${PROMISE_ONE}', '${SEAN}', 'harness sean ' || g, current_date, current_date, 'open'
  from generate_series(1, 6) g;`;

  const measure = async (extra: string) => {
    const [r] = await run<{
      steve_role: string;
      steve_company: string | null;
      steve_home: string | null;
      sean_role: string;
      assignments: number;
      steve_open: number;
      sean_open: number;
    }>(
      [
        "begin;", seed, pending, extra,
        `select
           (select role from public.profiles where id = '${STEVE}') as steve_role,
           (select company_id::text from public.profiles where id = '${STEVE}') as steve_company,
           (select home_company_id::text from public.profiles where id = '${STEVE}') as steve_home,
           (select role from public.profiles where id = '${SEAN}') as sean_role,
           (select count(*)::int from public.portfolio_assignments
             where portfolio_admin_id in ('${STEVE}', '${SEAN}')
               and company_id = '${PROMISE_ONE}') as assignments,
           (select count(*)::int from public.commitments
             where owner_id = '${STEVE}' and status = 'open' and deleted_at is null) as steve_open,
           (select count(*)::int from public.commitments
             where owner_id = '${SEAN}' and status = 'open' and deleted_at is null) as sean_open;`,
        "rollback;",
      ].join("\n")
    );
    return r;
  };

  const after = await measure("");
  // Applied twice: the migration returns early on an existing
  // portfolio_admin, so nothing should double.
  const twice = await measure(pending);

  // The guard. A profile with the right id and the wrong name must
  // stop the migration rather than promote whoever is there.
  let refusedImpostor = false;
  try {
    await run(
      [
        "begin;", seed,
        `update public.profiles set full_name = 'Somebody Else' where id = '${STEVE}';`,
        pending,
        "rollback;",
      ].join("\n")
    );
  } catch {
    refusedImpostor = true;
  }

  const promoted =
    after?.steve_role === "portfolio_admin" &&
    after?.sean_role === "portfolio_admin" &&
    after?.steve_company === null &&
    after?.steve_home === PROMISE_ONE;
  const kept = after?.steve_open === 4 && after?.sean_open === 6;
  const idempotent = twice?.assignments === 2 && twice?.steve_open === 4;

  const ok =
    promoted && kept && after?.assignments === 2 && idempotent && refusedImpostor;

  return {
    name: "promote-steve-and-sean",
    hazard:
      "A one-off promotion lands on the wrong person, or detaches them from their work",
    wrong: `a profile with the right id and the wrong name: ${refusedImpostor ? "refused" : "PROMOTED"}`,
    right: `both promoted, ${after?.assignments} assignments, commitments kept (${after?.steve_open} + ${after?.sean_open})`,
    ok,
    detail: ok
      ? "Run against fixtures carrying the ids, names and company the migration names: both are promoted, company_id empties, home fills in, each gets an assignment for Promise One, and all ten open commitments are still owned by the people who own them today. Applying it twice changes nothing. A profile with the right id and the wrong name stops the whole transaction."
      : `promoted ${promoted}, commitments-kept ${kept} (steve ${after?.steve_open} want 4, sean ${after?.sean_open} want 6), assignments ${after?.assignments} (want 2), idempotent ${idempotent}, impostor-refused ${refusedImpostor}.`,
  };
}

async function coachMemoryDirected(
  run: Runner,
  ids: Identities,
  pending: string = ""
): Promise<CaseResult> {
  const MARK = "harness fixture: directed row";
  const [allowed] = await run<{ ok: boolean }>(
    [
      "begin;",
      pending,
      `select pg_get_constraintdef(oid) like '%directed%' as ok
         from pg_constraint
        where conrelid = 'public.coach_memories'::regclass
          and conname = 'coach_memories_kind_check';`,
      "rollback;",
    ].join("\n")
  );
  if (!allowed?.ok) {
    return {
      name: "coach-memory-directed",
      hazard: "A directed memory lands in somebody else's store",
      wrong: "kind not on this schema",
      right: "kind not on this schema",
      ok: true,
      detail:
        "not applicable: 0196 has not landed here yet. Runs for real under --pending 0196_coach_memory_directed.sql.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;

  // Written through the definer path as the member, then checked:
  // whose row is it?
  const [mine] = await run<{ own: number; theirs: number }>(
    [
      "begin;",
      pending,
      "set local role authenticated;",
      claims(ids.member),
      `select public.record_coach_memory('directed', '${MARK}', null);`,
      `select
         (select count(*)::int from public.coach_memories
           where content = '${MARK}' and profile_id = '${ids.member}') as own,
         (select count(*)::int from public.coach_memories
           where content = '${MARK}' and profile_id <> '${ids.member}') as theirs;`,
      "rollback;",
    ].join("\n")
  );

  // And the thing somebody would reach for if they wanted to direct a
  // memory into another person's store: a direct insert naming them.
  // The insert policy is profile_id = auth.uid(), so this is refused.
  let plantedRows = -1;
  try {
    const [planted] = await run<{ n: number }>(
      [
        "begin;",
        pending,
        "set local role authenticated;",
        claims(ids.member),
        `insert into public.coach_memories (profile_id, kind, content)
           values ('${ids.companyAdmin}', 'directed', '${MARK} planted');`,
        `select count(*)::int as n from public.coach_memories
           where content = '${MARK} planted';`,
        "rollback;",
      ].join("\n")
    );
    plantedRows = planted?.n ?? -1;
  } catch {
    // A refusal that raises rather than returning 0 is the stronger
    // outcome and is what the insert policy actually does.
    plantedRows = 0;
  }

  const ok = mine?.own === 1 && mine?.theirs === 0 && plantedRows === 0;
  return {
    name: "coach-memory-directed",
    hazard:
      "A directed memory lands in somebody else's store, or can be aimed at one",
    wrong: `direct insert naming another profile left ${plantedRows} row(s)`,
    right: `definer path wrote ${mine?.own ?? "?"} row to the caller and ${mine?.theirs ?? "?"} to anyone else`,
    ok,
    detail: ok
      ? "A directed row goes to the caller and nowhere else, and an insert aimed at another profile is refused. The new kind did not widen the write path."
      : `own ${mine?.own} (want 1), theirs ${mine?.theirs} (want 0), planted ${plantedRows} (want 0).`,
  };
}

async function coachMemoryAboutMode(
  run: Runner,
  _ids: Identities
): Promise<CaseResult> {
  const CONVO = "aaaaaaaa-0000-4000-8000-00000000000a";
  const MARK = "harness fixture: about-mode leader commitment";

  // A leader and a team member in the SAME company, so the about-mode
  // insert policy on coaching_conversations is actually satisfiable.
  const [pair] = await run<{ leader: string | null; subject: string | null; company: string | null }>(
    `select a.id as leader, m.id as subject, a.company_id as company
       from public.profiles a
       join public.profiles m
         on m.company_id = a.company_id and m.id <> a.id
        and m.role = 'team_member' and m.status = 'active'
      where a.role = 'company_admin' and a.status = 'active'
        and a.company_id is not null
      limit 1;`
  );
  if (!pair?.leader || !pair?.subject) {
    return {
      name: "coach-memory-about-mode",
      hazard: "A leader's memory from a conversation about someone becomes readable by that someone",
      wrong: "no fixture",
      right: "no fixture",
      ok: false,
      detail: "NOT PROVEN: no company_admin and team_member pair in one company on this database.",
    };
  }

  const claims = (sub: string) =>
    `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`;
  // Written by the leader, through the only path that can write it.
  const write = `
insert into public.coaching_conversations
  (id, company_id, subject_profile_id, created_by, title, mode)
values ('${CONVO}', '${pair.company}', '${pair.subject}', '${pair.leader}',
        'harness fixture: about-mode', 'about');
select public.record_coach_memory('said', '${MARK}', '${CONVO}');`;

  // A canary the subject CAN read, so a zero below is a refusal and
  // not a session that reads nothing at all.
  const canary = `
create table _rls_mem_canary (id int primary key);
insert into _rls_mem_canary values (1);
alter table _rls_mem_canary enable row level security;
create policy p on _rls_mem_canary for select to authenticated using (true);
grant select on _rls_mem_canary to authenticated;`;

  const [asSubject] = await run<{ seen: number; canary: number }>(
    [
      "begin;",
      canary,
      "set local role authenticated;",
      claims(pair.leader),
      write,
      claims(pair.subject),
      `select (select count(*) from public.coach_memories
                where conversation_ref = '${CONVO}')::int as seen,
              (select count(*) from _rls_mem_canary)::int as canary;`,
      "rollback;",
    ].join("\n")
  );

  const [asLeader] = await run<{ seen: number }>(
    [
      "begin;",
      "set local role authenticated;",
      claims(pair.leader),
      write,
      `select (select count(*) from public.coach_memories
                where conversation_ref = '${CONVO}')::int as seen;`,
      "rollback;",
    ].join("\n")
  );

  const subjectSees = asSubject?.seen ?? -1;
  const leaderSees = asLeader?.seen ?? -1;
  const canarySees = asSubject?.canary ?? -1;
  const ok = subjectSees === 0 && leaderSees === 1 && canarySees === 1;
  return {
    name: "coach-memory-about-mode",
    hazard:
      "A leader's memory from a conversation about a team member becomes readable by that team member",
    wrong: `admit-all canary returned ${canarySees} row to the subject's session`,
    right: `subject sees ${subjectSees} of the leader's rows for that conversation`,
    ok,
    detail: ok
      ? `The team member reads none of it, while the leader reads ${leaderSees}. The row was written by record_coach_memory as the leader, so it is a real memory refused by the policy, not an absent one.`
      : `subject ${subjectSees} (want 0), leader ${leaderSees} (want 1), canary ${canarySees} (want 1).`,
  };
}

async function coachHistoryReads(
  run: Runner,
  ids: Identities
): Promise<CaseResult> {
  const sql = asCaller(
    ids.member,
    `
create table _rls_wrong (id int primary key, company_id uuid);
insert into _rls_wrong values (1, '${ids.memberCompany}'), (2, '${ids.otherCompany}');
alter table _rls_wrong enable row level security;
create policy p on _rls_wrong for select to authenticated using (true);
grant select on _rls_wrong to authenticated;`,
    `select
       (select count(*) from _rls_wrong where company_id = '${ids.otherCompany}')::int as wrong,
       (select count(*) from public.commitments
          where company_id = '${ids.otherCompany}')::int as right_,
       (select count(*) from public.commitments
          where company_id = '${ids.memberCompany}')::int as own,
       (select count(*) from public.issues
          where company_id = '${ids.otherCompany}')::int as issues_other,
       (select count(*) from public.company_discipline_snapshots
          where company_id = '${ids.otherCompany}')::int as snapshots_other;`
  );
  const [row] = await run<{
    wrong: number;
    right_: number;
    own: number;
    issues_other: number;
    snapshots_other: number;
  }>(sql);
  const leaked =
    (row?.right_ ?? 0) + (row?.issues_other ?? 0) + (row?.snapshots_other ?? 0);
  return {
    name: "coach-history-reads",
    hazard:
      "A history tool reading as service role would return every company's record to every caller",
    wrong: `admit-all policy returned ${row?.wrong ?? "?"} of the other company's rows`,
    right: `commitments ${row?.right_ ?? "?"}, issues ${row?.issues_other ?? "?"}, snapshots ${row?.snapshots_other ?? "?"} for the other company`,
    ok: (row?.wrong ?? 0) > 0 && leaked === 0,
    detail:
      leaked === 0
        ? `Member sees nothing of the other company across all three tables the history tools read. Own-company commitments visible to this member: ${row?.own ?? "?"} (reported, not asserted — existing product visibility, unchanged by this feature).`
        : `LEAK: ${leaked} row(s) of another company were visible to an ordinary member.`,
  };
}

async function hazard2(run: Runner, ids: Identities): Promise<CaseResult> {
  // With no profile row auth_profile() returns zero rows, so EXISTS is
  // false but a scalar subquery is NULL. A bare USING (NULL) denies,
  // so the danger is composition: any surrounding expression that
  // treats NULL as permissive flips it. coalesce(..., true) is the
  // realistic mistake — someone "fixing" a policy that stopped
  // matching.
  const sql = asCaller(
    ids.nobody,
    scratch({
      wrongPredicate:
        "coalesce((select ap.role from public.auth_profile() ap) = 'system_admin', true)",
      rightPredicate:
        "(select ap.role from public.auth_profile() ap) = 'system_admin'",
      rows: "(1, null), (2, gen_random_uuid())",
    }),
    COUNTS
  );
  const [r] = await run<{ wrong: number; right_: number }>(sql);
  return {
    name: "hazard-2 deleted-user",
    hazard: "NULL is not false once the expression is composed",
    wrong: `${r.wrong} row(s) visible`,
    right: `${r.right_} row(s) visible`,
    ok: r.wrong > 0 && r.right_ === 0,
    detail:
      r.wrong > 0 && r.right_ === 0
        ? "a NULL-defaulting composition leaks to a caller with no profile"
        : "CASE IS BROKEN: expected the wrong shape to leak and the right shape to deny",
  };
}

async function hazard3(run: Runner, ids: Identities): Promise<CaseResult> {
  // auth_profile() is set-returning. A scalar subquery over it works
  // only because profiles has a primary key. If that function ever
  // returns two rows, the scalar form RAISES where the EXISTS form
  // returned false — a denial becomes a 500, fleet-wide, on every
  // protected read. The scratch function stands in for that future.
  const twoRows = `
create function _rls_two() returns table (company_id uuid)
  language sql stable as $fn$ select null::uuid union all select null::uuid $fn$;`;

  const probe = async (predicate: string): Promise<string> => {
    try {
      const sql = asCaller(
        ids.member,
        twoRows +
          `
create table _rls_t (id int primary key, company_id uuid);
insert into _rls_t values (1, null);
alter table _rls_t enable row level security;
create policy p on _rls_t for select to authenticated using (${predicate});
grant select on _rls_t to authenticated;`,
        "select (select count(*) from _rls_t)::int as n;"
      );
      const [r] = await run<{ n: number }>(sql);
      return `${r.n} row(s), no error`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return /more than one row/i.test(msg) ? "ERROR: more than one row" : `ERROR: ${msg.slice(0, 60)}`;
    }
  };

  const wrong = await probe("(select company_id from _rls_two()) = company_id");
  const right = await probe("(select company_id from _rls_two() limit 1) = company_id");
  const ok = wrong.startsWith("ERROR: more than one row") && !right.startsWith("ERROR");
  return {
    name: "hazard-3 cardinality",
    hazard: "scalar subquery over a set-returning helper raises",
    wrong,
    right,
    ok,
    detail: ok
      ? "unbounded scalar subquery raises; a scalar-by-construction form does not"
      : "CASE IS BROKEN: expected the unbounded form to raise and the bounded form not to",
  };
}

// ---- The InitPlan measurement ----------------------------------
//
// Not a pass/fail. It answers the question that decides the hoist's
// shape: which form gets `auth_profile()` evaluated ONCE per statement
// rather than once per row?
//
// The predicate below is the REAL policy shape, OR branch and
// IS NOT NULL guard included. That matters more than it looks. A
// simplified `ap.company_id = t.company_id` lets the planner turn the
// EXISTS into a hashed semi-join and evaluate the helper once, which
// would suggest today's form is already fine. It is not: the OR
// against a constant is what blocks that transformation and forces the
// per-row SubPlan seen in the F11 plans (loops=141, loops=270).
async function initPlanMeasurement(run: Runner, ids: Identities): Promise<string[]> {
  const ROWS = 5000;
  const setup = `
create function _auth_company_id() returns uuid
  language sql stable security definer set search_path = public
  as $fn$ select company_id from public.auth_profile() limit 1 $fn$;
create function _auth_role() returns text
  language sql stable security definer set search_path = public
  as $fn$ select role from public.auth_profile() limit 1 $fn$;
create table _rls_m (id int primary key, company_id uuid);
insert into _rls_m
  select g, (select company_id from public.profiles where id = '${ids.member}')
    from generate_series(1, ${ROWS}) g;
alter table _rls_m enable row level security;
grant select on _rls_m to authenticated;
grant execute on function _auth_company_id(), _auth_role() to authenticated;`;

  const variants: Array<[string, string]> = [
    [
      "A exists (today)",
      `exists (select 1 from public.auth_profile() ap
                where ap.role = 'system_admin'
                   or (ap.company_id is not null and ap.company_id = _rls_m.company_id))`,
    ],
    [
      "B inline scalar subquery",
      `(select ap.role from public.auth_profile() ap limit 1) = 'system_admin'
        or (select ap.company_id from public.auth_profile() ap limit 1) = _rls_m.company_id`,
    ],
    [
      "C bare wrapper fn",
      `_auth_role() = 'system_admin' or _auth_company_id() = _rls_m.company_id`,
    ],
    [
      "D wrapper in a scalar subquery",
      `(select _auth_role()) = 'system_admin'
        or (select _auth_company_id()) = _rls_m.company_id`,
    ],
  ];

  const out: string[] = [`  ${ROWS} rows, one caller, real policy shape`, ""];
  for (const [label, predicate] of variants) {
    const sql = asCaller(
      ids.member,
      `${setup}
create policy p on _rls_m for select to authenticated using (${predicate});`,
      "explain (analyze, costs off) select count(*) from _rls_m;"
    );
    const rows = await run<Record<string, string>>(sql);
    const text = rows.map((r) => Object.values(r)[0]).filter(Boolean).join("\n");
    const f = planFacts(text);
    out.push(
      `  ${label.padEnd(32)} InitPlan=${f.initPlan ? "yes" : "no "}  ` +
        `auth_profile loops=${String(f.loops).padEnd(11)} ${f.ms} ms`
    );
    if (f.filter) out.push(`      ${f.filter.slice(0, 120)}`);
  }
  out.push("");
  return out;
}

// ---- Reading a plan --------------------------------------------
//
// One parser, used by both the InitPlan measurement and the batch
// EXPLAIN pair, so the two cannot disagree about what they saw.
export type PlanFacts = {
  initPlan: boolean;
  // "not in plan" when the helper is inside a wrapper function, which
  // is the hoisted shape. A number means it was evaluated that many
  // times.
  loops: string;
  ms: string;
  filter: string | null;
  subPlans: number;
};

export function planFacts(text: string): PlanFacts {
  return {
    initPlan: /InitPlan/.test(text),
    loops: text.match(/auth_profile[^\n]*loops=(\d+)/)?.[1] ?? "not in plan",
    ms: text.match(/Execution Time: ([\d.]+) ms/)?.[1] ?? "?",
    filter: text.split("\n").find((l) => /Filter:/.test(l))?.trim() ?? null,
    subPlans: (text.match(/SubPlan \d+/g) ?? []).length,
  };
}

// The stop condition from docs/f8-rls-hoist.md, as a function rather
// than a habit: the after-plan has to show an InitPlan, and the helper
// must not be evaluated per row. "not in plan" is the hoisted wrapper
// form (auth_profile is inside auth_role/auth_company_id, so it does
// not appear); "1" is the inline scalar form. Anything else means the
// batch does not promote.
export function afterPlanIsHoisted(after: PlanFacts): boolean {
  return after.initPlan && (after.loops === "not in plan" || after.loops === "1");
}

// ---- Batches ---------------------------------------------------
//
// One entry per F8 batch, added as each batch's PR is written. The
// table list is the batch's whole surface: acceptance runs against
// every table in it and the EXPLAIN pair is measured on each one.
// The grouping and its order are in docs/f8-rls-hoist.md.
export type Batch = {
  n: string;
  tables: readonly string[];
  // The migration the "after" side is measured with. It is applied
  // inside the same transaction as the assertion and rolled back with
  // it, so a before/after pair costs the clone nothing and needs no
  // deploy to produce.
  migration: string;
  // Tables that carry no company_id of their own and reach company
  // scope through a parent row.
  //
  // `rows` is a SELECT yielding (key, company_id) for every row of the
  // table; `key` is the expression that produces the same key from the
  // table itself. A key rather than an id because two tables in this
  // schema have no id column — company_features and csf_kpi_links,
  // which is keyed (csf_id, kpi_id) — and a helper that assumes one
  // breaks on whichever batch meets them.
  //
  // `rows` is evaluated as postgres, BEFORE the role switch. Doing it
  // inline as the caller would measure the wrong thing: the traversal
  // reads the PARENT table, whose own policy would filter it, so
  // "sees 0 of company B" could be produced by the parent's policy
  // rather than by the one under test.
  indirectScope?: Readonly<Record<string, { key: string; rows: string }>>;
  // How to create one row with a NULL company_id, per table.
  //
  // Hazard 1's case is a caller with no company against a row with no
  // company. On the clone there may be no such row — every meeting
  // routed, every source company-scoped — and a check reporting "0
  // NULL-company rows visible" against a table holding none is the
  // empty-set mistake in its purest form. So the batch provides the
  // row, created as postgres inside the rolled-back transaction.
  //
  // OPTIONAL: where real NULL-company rows already exist, no seed is
  // needed and none may be possible. profiles.id is foreign-keyed to
  // auth.users, so a profile cannot be invented — and every
  // system_admin and aims_guide already has a NULL company. The proof
  // that the case ran is the system_admin control seeing rows, not
  // the presence of a seed.
  nullCompanyRows?: Readonly<Record<string, string>>;
  // Rows a company-less caller is legitimately allowed to see, which
  // the nullable case must exclude before it counts.
  //
  // profiles is the only table this applies to and it is not a
  // loophole: everyone may read their own profile, so a company-less
  // guide sees exactly one NULL-company row - theirs - through the
  // SELF predicate. Hazard 1 is about a caller with no company
  // matching a row with no company through the TENANT predicate, so
  // the caller's own row is excluded and everything else must still
  // be denied.
  nullCompanyExclude?: Readonly<Record<string, string>>;
  // One row for a table that is empty on the clone, so the
  // deleted-user control has something to see. Self-contained SQL: it
  // runs as postgres before the role switch and gets no $name
  // substitution, so it selects whatever parents it needs inline.
  seedRows?: Readonly<Record<string, string>>;
  // One row in a company that has none, so the isolation case has
  // another tenant to be denied.
  //
  // Some tables are sparse: marketing_strategy holds a single row on
  // the clone, so "no company other than the caller's has any row"
  // is true and the check correctly refuses to call that a tenant
  // boundary. The SQL must be deterministic — it is evaluated once to
  // choose the other company and again inside the measurement — so it
  // picks by `order by co.id limit 1` rather than arbitrarily.
  isolationSeed?: Readonly<Record<string, string>>;
  // Whether the after-plan must show the helper hoisted.
  //
  // True for an F8 batch: that is its entire claim. False for a
  // migration that adds or widens a policy without rewriting one,
  // where the plans are still worth reporting — a grant should not
  // change the shape of anything — but "not hoisted" is the honest
  // answer rather than a stop condition.
  judgesHoist?: boolean;
  // Write probes for the policies this batch rewrites.
  //
  // Read plans and isolation counts say nothing about who may WRITE.
  // Batch 2 rewrote eight write policies and measured none of them:
  // the browser pass that was supposed to cover it ran as an admin,
  // whose DELETE goes through a policy with no status clause, so the
  // owner rule it was meant to exercise was never touched. E5.
  writeProbes?: WriteProbes;
  // PERSON-SCOPED tables: no company_id, and no company-scoped caller
  // can read them at all.
  //
  // Every standard check here derives its control caller from the
  // companies that have rows in the table, because until
  // coach_memories every table in this schema was company-scoped. On
  // a person-scoped table that derivation is not merely unavailable,
  // it is the wrong question: the control cannot be "an ordinary
  // member of a company with rows here" when the whole claim is that
  // no such person can read a row.
  //
  // So the batch supplies its own control. `control` is SQL returning
  // one (id, role) — the identity that SHOULD be able to read — and
  // `seed` is run as postgres with $caller replaced by that id, so
  // the control has something to see. Isolation is skipped and says
  // why: tenant isolation is not the mechanism protecting these
  // tables, and a green from a check that does not apply is worse
  // than an honest skip.
  personScoped?: Readonly<Record<string, { control: string; seed: string }>>;
  // Tables this batch CREATES. There is no "before" to measure on a
  // table that does not exist yet, and every before/after pair here
  // assumes one — reasonably, because until now every batch rewrote
  // policies on tables that were already there. Listing a table here
  // makes the before side report "did not exist" instead of erroring,
  // which is the truthful answer and the only one available.
  newTables?: readonly string[];
};

// One row of named ids, fetched as postgres before any probe runs.
// Every probe names the columns it needs and is reported NOT PROVEN
// if any of them came back null — a probe against a missing row
// returns 0 and reads exactly like a denial.
export type WriteProbes = {
  fixtures: string;
  probes: readonly WriteProbe[];
};

export type WriteProbe = {
  name: string;
  // Fixture column holding the profile id this runs as.
  caller: string;
  // SQL returning one column `n`. $name is replaced from the fixture
  // row; the statement is expected to be a data-modifying CTE so the
  // count is rows actually affected.
  sql: string;
  // What the after run must return. "42501" for a WITH CHECK
  // violation, which raises rather than matching zero.
  expect: string;
  // What the BEFORE run must return, when the migration is meant to
  // change this answer.
  //
  // Absent, before and after must agree: that is the whole claim of a
  // behaviour-preserving batch, and a disagreement is reported as
  // SEMANTICS MOVED. Present, the probe asserts the move itself —
  // this answer was that, and is now this. A migration that widens a
  // grant has to be able to say so, and to be held to the exact
  // before it measured rather than to "something changed".
  expectBefore?: string;
  // SQL run as postgres, before the role switch, in the same
  // transaction as the probe and rolled back with it. For probes whose
  // subject should not depend on what the clone happens to contain:
  // create the row, then act on it as the caller. $name substitution
  // applies here too.
  setup?: string;
  // Required when expect is "0" AND some caller is supposed to
  // succeed. Without it a zero could be a missing row, a wrong
  // column, or a fixture that never existed — all of which look like
  // enforcement. The empty-set rule, on the write side.
  //
  // Omit it only where no caller can succeed. Establish that by
  // probing every role, not by finding two that are refused: the
  // `is_default = false` guard on function_roles looked like such a
  // rule until an aims_guide was tried, and guides turn out to edit
  // default roles that a system_admin cannot. Two zeros are not a
  // proof that a third caller would also get zero. Where the
  // exception genuinely holds, the row's existence is the thing that
  // needed proving, and a probe whose fixture came back null already
  // reports NOT PROVEN before it runs.
  provenBy?: string;
};

export const BATCHES: readonly Batch[] = [
  // ---- 0247: measures and entries, Form D and per-command writes ----
  //
  // Behaviour-preserving by claim: who reads and who writes measures and
  // their entries must not move. So no probe carries expectBefore, and
  // any before/after disagreement reports SEMANTICS MOVED. What moves is
  // the read cost: company_id on the row (Form D, no join), the guide
  // set as one hoisted array, and the FOR ALL write rules split per
  // command so a read no longer pays for them (docs: the 0247 header).
  //
  // Read counts are compared with what the caller's company really
  // holds, counted as postgres in the fixture, so "the same before and
  // after" is also "the right number".
  {
    n: "measures-form-d",
    tables: ["success_measures", "success_measure_entries"],
    migration: "0247_measures_form_d.sql",
    judgesHoist: true,
    indirectScope: {
      success_measures: {
        key: "id",
        rows:
          "select m.id as key, f.company_id from public.success_measures m " +
          "join public.functions f on f.id = m.function_id",
      },
      success_measure_entries: {
        key: "id",
        rows:
          "select e.id as key, f.company_id from public.success_measure_entries e " +
          "join public.success_measures m on m.id = e.measure_id " +
          "join public.functions f on f.id = m.function_id",
      },
    },
    writeProbes: {
      fixtures: `
        select
          lead.id     as lead,
          c.id        as company,
          own_m.id    as own_measure,
          own_e.id    as own_entry,
          other_e.id  as other_entry,
          (select p.id from public.profiles p
            where p.role = 'team_member' and p.status = 'active'
              and p.company_id = c.id and p.id <> lead.id
              and not exists (select 1 from public.functions f3
                               where f3.company_id = c.id
                                 and f3.lead_id = p.id)
            limit 1)  as bystander,
          (select p.id from public.profiles p
            where p.role = 'company_admin' and p.status = 'active'
              and p.company_id = c.id limit 1) as admin,
          (select count(*) from public.success_measure_entries e3
             join public.success_measures m3 on m3.id = e3.measure_id
             join public.functions f4 on f4.id = m3.function_id
            where f4.company_id = c.id)::text as company_entries,
          (select count(*) from public.success_measures m4
             join public.functions f5 on f5.id = m4.function_id
            where f5.company_id = c.id)::text as company_measures
        from public.functions own
        join public.profiles lead on lead.id = own.lead_id
        join public.companies c on c.id = own.company_id
        join public.success_measures own_m on own_m.function_id = own.id
        join public.success_measure_entries own_e on own_e.measure_id = own_m.id
        join public.functions other on other.company_id = c.id and other.id <> own.id
                                   and other.lead_id is distinct from lead.id
        join public.success_measures other_m on other_m.function_id = other.id
        join public.success_measure_entries other_e on other_e.measure_id = other_m.id
        where lead.role = 'team_member' and lead.status = 'active'
          and exists (
            select 1 from public.profiles b
             where b.role = 'team_member' and b.status = 'active'
               and b.company_id = c.id and b.id <> lead.id
               and not exists (select 1 from public.functions f3
                                where f3.company_id = c.id
                                  and f3.lead_id = b.id))
          and exists (
            select 1 from public.profiles a
             where a.role = 'company_admin' and a.status = 'active' and a.company_id = c.id)
        order by own.id, own_m.id, own_e.id, other.id, other_e.id
        limit 1;`,
      probes: [
        // ---- Reads: every caller sees exactly their company's rows ---
        {
          name: "a team member sees every entry in their company",
          caller: "bystander",
          sql: `select (count(*)::text = '$company_entries')::int as n
                  from public.success_measure_entries;`,
          expect: "1",
        },
        {
          name: "a team member sees every measure in their company",
          caller: "bystander",
          sql: `select (count(*)::text = '$company_measures')::int as n
                  from public.success_measures;`,
          expect: "1",
        },
        {
          name: "a function lead sees every entry in their company",
          caller: "lead",
          sql: `select (count(*)::text = '$company_entries')::int as n
                  from public.success_measure_entries;`,
          expect: "1",
        },
        {
          name: "a company admin sees every entry in their company",
          caller: "admin",
          sql: `select (count(*)::text = '$company_entries')::int as n
                  from public.success_measure_entries;`,
          expect: "1",
        },
        // ---- Writes on entries: unchanged ----------------------------
        {
          name: "the lead updates an entry on their own function",
          caller: "lead",
          sql: `with u as (update public.success_measure_entries set value_text = value_text
                            where id = '$own_entry'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "1",
        },
        {
          name: "the lead adds an entry on their own function",
          caller: "lead",
          sql: `with i as (insert into public.success_measure_entries (measure_id, week_ending, value_text)
                            values ('$own_measure'::uuid, '2099-12-25', '_probe') returning id)
                select count(*)::int as n from i;`,
          expect: "1",
        },
        {
          name: "the lead cannot update another function's entry",
          caller: "lead",
          sql: `with u as (update public.success_measure_entries set value_text = value_text
                            where id = '$other_entry'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "0",
          provenBy: "admin",
        },
        {
          name: "a team member who leads nothing cannot update an entry",
          caller: "bystander",
          sql: `with u as (update public.success_measure_entries set value_text = value_text
                            where id = '$own_entry'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "0",
          provenBy: "lead",
        },
        {
          name: "a team member who leads nothing cannot delete an entry",
          caller: "bystander",
          sql: `with d as (delete from public.success_measure_entries
                            where id = '$own_entry'::uuid returning id)
                select count(*)::int as n from d;`,
          expect: "0",
          provenBy: "admin",
        },
        {
          name: "the company admin updates any entry in the company",
          caller: "admin",
          sql: `with u as (update public.success_measure_entries set value_text = value_text
                            where id = '$other_entry'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "1",
        },
        // ---- Writes on measures: unchanged ---------------------------
        {
          name: "the lead renames a measure on their own function",
          caller: "lead",
          sql: `with u as (update public.success_measures set description = description
                            where id = '$own_measure'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "1",
        },
        {
          name: "a team member who leads nothing cannot rename a measure",
          caller: "bystander",
          sql: `with u as (update public.success_measures set description = description
                            where id = '$own_measure'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "0",
          provenBy: "lead",
        },
      ],
    },
  },
  // ---- 0218: show on company dashboard -----------------------
  //
  // One column, no policy change, nothing reading it yet. There is no
  // role boundary to probe here and pretending otherwise would be
  // decoration; what there IS to establish is the two things a column
  // with a default can get wrong.
  //
  //   It applies at all, against the real schema.
  //   Every existing row comes out TRUE, so whatever reads it later
  //   does not blank a dashboard card that currently shows every
  //   measure.
  //
  // The before/after is the whole test: the column does not exist,
  // and then it does, on every row.
  {
    n: "show-on-dashboard",
    tables: ["success_measures"],
    migration: "0218_show_on_dashboard.sql",
    indirectScope: {
      success_measures: {
        key: "id",
        rows:
          "select m.id as key, f.company_id from public.success_measures m " +
          "join public.functions f on f.id = m.function_id",
      },
    },
    writeProbes: {
      fixtures: `
        select (select id from public.profiles
                 where role = 'system_admin' and status = 'active' limit 1) as sysadmin;`,
      probes: [
        {
          name: "the column arrives",
          caller: "sysadmin",
          sql: `select count(*)::int as n from information_schema.columns
                 where table_schema = 'public'
                   and table_name = 'success_measures'
                   and column_name = 'show_on_dashboard';`,
          expectBefore: "0",
          expect: "1",
        },
        {
          name: "every existing measure comes out visible, and there are some",
          caller: "sysadmin",
          // ONE STATEMENT, carrying its own control. "No row is
          // false" passes on an empty table, and a row count would be
          // a number that drifts every time the clone is refreshed.
          // So this answers both at once: 1 only when there is at
          // least one measure AND every one of them is true.
          //
          // Before, the column does not exist and the query raises
          // 42703. That IS the before: the honest answer to "how many
          // are visible" on a schema with nowhere to record it.
          sql: `select (case
                          when count(*) > 0
                           and count(*) filter (where show_on_dashboard) = count(*)
                          then 1 else 0 end)::int as n
                  from public.success_measures;`,
          expectBefore: "42703",
          expect: "1",
        },
      ],
    },
  },
  // ---- 0217: the Lead authors their own function's measures ----
  //
  // A role widening, which CLAUDE.md says ships with its probe in the
  // same PR, shown failing against the pre-change schema before its
  // green is believed. Every positive below therefore carries an
  // expectBefore of 0 or 42501: the claim is not "a lead can write
  // this" but "a lead could not write this and now can".
  //
  //   POSITIVE  the function's Lead inserts, updates and archives a
  //             measure on their OWN function.
  //   NEGATIVE  the same Lead cannot touch another function in the
  //             same company. A team member who leads nothing cannot
  //             touch anything. Neither moves across the migration,
  //             which is the half that would be easy to widen by
  //             accident.
  //
  // THE FIXTURE IS A REAL TEAM MEMBER WHO LEADS A FUNCTION, chosen in
  // SQL rather than by id so a clone refresh does not silently turn
  // this into a probe against a missing row. A missing caller returns
  // 0 and reads exactly like a denial, which the runner refuses
  // rather than reports.
  {
    n: "lead-authoring",
    tables: ["success_measures"],
    migration: "0217_lead_authors_own_measures.sql",
    indirectScope: {
      success_measures: {
        key: "id",
        rows:
          "select m.id as key, f.company_id from public.success_measures m " +
          "join public.functions f on f.id = m.function_id",
      },
    },
    writeProbes: {
      fixtures: `
        select
          lead.id            as lead,
          own.id             as own_function,
          own_m.id           as own_measure,
          other.id           as other_function,
          other_m.id         as other_measure,
          (select p.id from public.profiles p
            where p.role = 'team_member' and p.status = 'active'
              and p.company_id = c.id and p.id <> lead.id
              and not exists (select 1 from public.functions f3
                               where f3.company_id = c.id and f3.lead_id = p.id)
            limit 1)          as bystander,
          (select p.id from public.profiles p
            where p.role = 'company_admin' and p.status = 'active'
              and p.company_id = c.id limit 1) as admin
        from public.functions own
        join public.profiles lead on lead.id = own.lead_id
        join public.companies c on c.id = own.company_id
        join public.success_measures own_m
          on own_m.function_id = own.id and own_m.archived = false
        join public.functions other
          on other.company_id = c.id and other.id <> own.id
        join public.success_measures other_m
          on other_m.function_id = other.id and other_m.archived = false
        where lead.role = 'team_member' and lead.status = 'active'
          -- EVERY ROLE THE PROBES NEED, or none of them. The first
          -- version required only the lead and landed on a company
          -- where every active team member leads a function, so the
          -- bystander resolved to nothing. The runner refused it
          -- rather than reporting a zero as a denial, which is the
          -- rule working; this is the fixture catching up with it.
          and exists (
            select 1 from public.profiles b
             where b.role = 'team_member' and b.status = 'active'
               and b.company_id = c.id and b.id <> lead.id
               and not exists (select 1 from public.functions f3
                                where f3.company_id = c.id and f3.lead_id = b.id))
          and exists (
            select 1 from public.profiles a
             where a.role = 'company_admin' and a.status = 'active'
               and a.company_id = c.id)
        order by own.id, own_m.id, other.id, other_m.id
        limit 1;`,
      probes: [
        // ---- The widening itself -----------------------------
        {
          name: "the Lead renames a measure on their own function",
          caller: "lead",
          expectBefore: "0",
          sql: `with u as (
                  update public.success_measures set description = description
                   where id = '$own_measure'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "1",
        },
        {
          name: "the Lead sets a target on their own function",
          caller: "lead",
          // The one that matters most: the person who knows the
          // target is wrong is now the person who can change it.
          expectBefore: "0",
          sql: `with u as (
                  update public.success_measures set target = '77'
                   where id = '$own_measure'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "1",
        },
        {
          name: "and that target change still writes history",
          caller: "lead",
          // 0215's trigger runs as the definer, so it was never gated
          // on who the writer is. This asserts the consequence rather
          // than the mechanism: a lead's edit is as recorded as an
          // admin's, or the history has a hole exactly where the new
          // writers are.
          expectBefore: "0",
          sql: `update public.success_measures set target = '4242'
                 where id = '$own_measure'::uuid;
                select count(*)::int as n
                  from public.success_measure_targets
                 where measure_id = '$own_measure'::uuid and target = '4242';`,
          expect: "1",
        },
        {
          name: "the Lead adds a measure to their own function",
          caller: "lead",
          expectBefore: "42501",
          sql: `with i as (
                  insert into public.success_measures
                    (function_id, description, value_type, sort_order)
                  values ('$own_function'::uuid, '_probe lead add', 'number', 9900)
                  returning id)
                select count(*)::int as n from i;`,
          expect: "1",
        },
        {
          name: "the Lead archives a measure on their own function",
          caller: "lead",
          expectBefore: "0",
          sql: `with u as (
                  update public.success_measures set archived = true
                   where id = '$own_measure'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "1",
        },
        // ---- The boundary, which must NOT move ----------------
        {
          name: "the Lead cannot touch another function's measure",
          caller: "lead",
          sql: `with u as (
                  update public.success_measures set description = description
                   where id = '$other_measure'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "0",
          provenBy: "admin",
        },
        {
          name: "the Lead cannot add a measure to another function",
          caller: "lead",
          sql: `with i as (
                  insert into public.success_measures
                    (function_id, description, value_type, sort_order)
                  values ('$other_function'::uuid, '_probe cross', 'number', 9901)
                  returning id)
                select count(*)::int as n from i;`,
          expect: "42501",
        },
        {
          name: "a team member who leads nothing writes nothing",
          caller: "bystander",
          // The control that stops "the Lead can write" from being
          // read as "anyone in the company can write". Same company,
          // same measure, no seat.
          sql: `with u as (
                  update public.success_measures set description = description
                   where id = '$own_measure'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "0",
          provenBy: "lead",
        },
        {
          name: "a team member who leads nothing cannot add one",
          caller: "bystander",
          sql: `with i as (
                  insert into public.success_measures
                    (function_id, description, value_type, sort_order)
                  values ('$own_function'::uuid, '_probe bystander', 'number', 9902)
                  returning id)
                select count(*)::int as n from i;`,
          expect: "42501",
        },
        // ---- And nothing else widened ------------------------
        {
          name: "the Lead still cannot write the target history table",
          caller: "lead",
          // It has no write policy and none of INSERT, UPDATE or
          // DELETE is granted to anyone (0215). Widening a policy on
          // success_measures must not have reached it.
          sql: `with i as (
                  insert into public.success_measure_targets
                    (measure_id, target, value_type, target_direction, effective_from)
                  values ('$own_measure'::uuid, '13', 'number', 'higher_is_better', current_date)
                  returning id)
                select count(*)::int as n from i;`,
          expect: "42501",
        },
      ],
    },
  },
  // ---- 0216: two kinds become one ----------------------------
  //
  // Almost everything this migration does is a data move, and a data
  // move has no policy to probe. What it has is a set of promises
  // about which rows survive, and those are measurable: apply it
  // inside the transaction, count, roll back.
  //
  // THE SHAPE OF EVERY PROBE HERE IS A DELTA, not an absolute. Each
  // one counts a population that the migration MUST NOT change and
  // asserts the same number before and after. A migration that
  // archived a targeted row, or a row with a logged week, or the row
  // the Benson sheet writes into, moves one of these numbers.
  //
  // That is what makes them real rather than decorative: the counts
  // are non-zero going in, so "unchanged" is a measurement rather
  // than the empty set agreeing with itself. The clone has 11
  // archived rows carrying a target and 3 carrying entries before
  // this runs, and both are still 11 and 3 afterwards.
  //
  // THESE NUMBERS TRACK THE CLONE and will move when it is
  // refreshed. That is the standing trade-off for this harness: it
  // is invoked by name, never in CI, and its output is pasted into
  // the PR body.
  {
    n: "collapse-kpis",
    tables: ["success_measures"],
    migration: "0216_collapse_kpis_into_csfs.sql",
    // Company is reached through the measure's function, as it has
    // been since 0166. Without this the standard checks look for a
    // company_id column that is deliberately not on this table.
    indirectScope: {
      success_measures: {
        key: "id",
        rows:
          "select m.id as key, f.company_id from public.success_measures m " +
          "join public.functions f on f.id = m.function_id",
      },
    },
    writeProbes: {
      fixtures: `
        select
          (select id from public.profiles
            where role = 'system_admin' and status = 'active' limit 1) as sysadmin;`,
      probes: [
        // ---- The three clauses that spare a row -----------------
        {
          name: "archives nothing that carries a target",
          caller: "sysadmin",
          sql: `select count(*)::int as n from public.success_measures
                 where archived and btrim(coalesce(target, '')) <> '';`,
          expectBefore: "11",
          expect: "11",
        },
        {
          name: "archives nothing that has a logged week",
          caller: "sysadmin",
          sql: `select count(*)::int as n from public.success_measures m
                 where m.archived
                   and exists (select 1 from public.success_measure_entries e
                                where e.measure_id = m.id);`,
          expectBefore: "3",
          expect: "3",
        },
        {
          name: "archives nothing the sheet pull writes into",
          caller: "sysadmin",
          // Zero before and after, and the control for this zero is
          // the probe below: something IS archived by this run, so a
          // rule that archived everything would move this number.
          sql: `select count(*)::int as n from public.success_measures
                 where archived and external_source is not null;`,
          expectBefore: "0",
          expect: "0",
        },
        // ---- It does archive something --------------------------
        {
          name: "archives the statements a measure replaces",
          caller: "sysadmin",
          // 30 already archived, plus Geo-Sci 9, Meridian 9, B&B 6.
          // Without this the three zeros above prove nothing.
          sql: `select count(*)::int as n from public.success_measures where archived;`,
          expectBefore: "30",
          expect: "54",
        },
        // ---- Howard's guarantee ---------------------------------
        {
          name: "no function that had a measure is left with none",
          caller: "sysadmin",
          // The reason the rule was narrowed. Archiving every
          // kind='csf' row would take this from 24 to 17: Howard
          // Concrete Pumping's seven functions would all empty.
          sql: `select count(*)::int as n from public.functions f
                 where exists (select 1 from public.success_measures m
                                where m.function_id = f.id and not m.archived);`,
          expectBefore: "24",
          expect: "24",
        },
        // ---- The structure -------------------------------------
        {
          name: "one ordering per function, with no collisions left",
          caller: "sysadmin",
          // 25 pairs of live measures share a (function, sort_order)
          // before this runs, because the two kinds numbered
          // independently. On a flat page that is an arbitrary order.
          sql: `select count(*)::int as n from (
                  select function_id, sort_order from public.success_measures
                   where not archived and function_id is not null
                   group by 1, 2 having count(*) > 1) t;`,
          expectBefore: "25",
          expect: "0",
        },
        {
          name: "the kind column is gone",
          caller: "sysadmin",
          sql: `select count(*)::int as n from information_schema.columns
                 where table_schema = 'public'
                   and table_name = 'success_measures'
                   and column_name = 'kind';`,
          expectBefore: "1",
          expect: "0",
        },
        {
          name: "the link table is gone",
          caller: "sysadmin",
          sql: `select count(*)::int as n from information_schema.tables
                 where table_schema = 'public' and table_name = 'csf_kpi_links';`,
          expectBefore: "1",
          expect: "0",
        },
        {
          name: "the target history from 0215 is untouched",
          caller: "sysadmin",
          // Archiving and renumbering are both UPDATEs on
          // success_measures, which now carries 0215's trigger. They
          // change neither target nor value_type nor direction, so
          // the trigger must return early. A migration that stamped
          // 130 history rows with today's date would make the first
          // day of that history a lie.
          sql: `select count(*)::int as n from public.success_measure_targets;`,
          expectBefore: "47",
          expect: "47",
        },
      ],
    },
  },
  // ---- 0215: a target has a history --------------------------
  //
  // The claim is a trigger, not a policy, which changes what has to
  // be proved. A policy is tested by asking who can reach a row. A
  // trigger is tested by asking whether a row APPEARED when something
  // else was written, and by asking whether it stayed away when
  // nothing relevant changed.
  //
  //   POSITIVE  changing a target writes exactly one history row,
  //             dated the Friday of the week in progress IN THE
  //             COMPANY'S TIMEZONE, and a second change the same day
  //             replaces it rather than stacking.
  //   NEGATIVE  the table is append-only to everyone. Nobody inserts,
  //             updates or deletes a row directly, system_admin
  //             included, because neither the policy nor the grant
  //             admits the verb.
  //
  // THE ZEROES HERE NEED THEIR CONTROL AND HAVE ONE. "a measure with
  // no target writes no history" and "editing a description writes
  // nothing" both pass on a clone where the trigger never fires at
  // all. The probe between them inserts a measure WITH a target and
  // demands a row, in the same transaction, as the same caller. If
  // that one ever goes to 0 the two zeroes beside it mean nothing,
  // and the run says so rather than reporting three greens.
  {
    n: "measure-target-history",
    tables: ["success_measure_targets"],
    migration: "0215_measure_target_history.sql",
    newTables: ["success_measure_targets"],
    // Company is reached through the measure's function, exactly as
    // success_measure_entries reaches it. Without this the standard
    // checks look for a company_id column that is deliberately not
    // there: the company lives on functions, and duplicating it here
    // would be a second copy to keep in step.
    indirectScope: {
      success_measure_targets: {
        key: "id",
        rows:
          "select t.id as key, f.company_id from public.success_measure_targets t " +
          "join public.success_measures m on m.id = t.measure_id " +
          "join public.functions f on f.id = m.function_id",
      },
    },
    // Created empty by the migration's backfill on a clone whose
    // measures mostly have no target, so the standard checks need a
    // row of their own to measure against.
    seedRows: {
      success_measure_targets: `
        insert into public.success_measure_targets
          (measure_id, target, value_type, target_direction, effective_from)
        select m.id, '60', 'number', 'higher_is_better', public.friday_of(current_date)
          from public.success_measures m
          join public.functions f on f.id = m.function_id
         where exists (
                 select 1 from public.profiles p
                  where p.company_id = f.company_id
                    and p.role = 'company_admin' and p.status = 'active')
         order by f.company_id, m.id
         limit 1
        on conflict do nothing;`,
    },
    // A second tenant with a row, so "sees 0 of the other company" is
    // a denial and not a description of an empty table.
    isolationSeed: {
      success_measure_targets: `
        insert into public.success_measure_targets
          (measure_id, target, value_type, target_direction, effective_from)
        select m.id, '99', 'number', 'lower_is_better', public.friday_of(current_date - 7)
          from public.success_measures m
          join public.functions f on f.id = m.function_id
         where f.company_id <> (
                 select f2.company_id
                   from public.success_measures m2
                   join public.functions f2 on f2.id = m2.function_id
                  where exists (
                          select 1 from public.profiles p
                           where p.company_id = f2.company_id
                             and p.role = 'company_admin'
                             and p.status = 'active')
                  order by f2.company_id, m2.id
                  limit 1)
         order by f.company_id, m.id
         limit 1
        on conflict do nothing;`,
    },
    writeProbes: {
      fixtures: `
        select
          m.id as measure,
          f.id as fn,
          f.company_id as company,
          (select id from public.profiles
            where role = 'system_admin' and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles
            where role = 'company_admin' and status = 'active'
              and company_id = f.company_id limit 1) as admin,
          (select p.id from public.profiles p
            where p.role = 'company_admin' and p.status = 'active'
              and p.company_id is not null
              and p.company_id <> f.company_id limit 1) as other_admin,
          (select id from public.profiles
            where role = 'team_member' and status = 'active'
              and company_id = f.company_id limit 1) as member
        from public.success_measures m
        join public.functions f on f.id = m.function_id
        where exists (
                select 1 from public.profiles p
                 where p.company_id = f.company_id
                   and p.role = 'company_admin' and p.status = 'active')
          and exists (
                select 1 from public.profiles p
                 where p.company_id = f.company_id
                   and p.role = 'team_member' and p.status = 'active')
        order by m.id
        limit 1;`,
      probes: [
        // ---- The mechanism works at all ----------------------
        {
          name: "changing a target writes a history row",
          caller: "admin",
          // TWO STATEMENTS. The trigger's insert is not visible to the
          // statement that fired it, so a CTE form would count zero
          // and read exactly like a denial. 0212 paid for this lesson.
          sql: `update public.success_measures
                   set target = '1234'
                 where id = '$measure'::uuid;
                select count(*)::int as n
                  from public.success_measure_targets
                 where measure_id = '$measure'::uuid
                   and target = '1234';`,
          expect: "1",
        },
        {
          name: "the row is dated this week's Friday, in company time",
          caller: "admin",
          // Two independent claims in one count: it is a Friday, and
          // it is THIS week's Friday where the company lives rather
          // than where the server does. A UTC answer passes the first
          // and fails the second every Friday evening west of UTC.
          sql: `update public.success_measures
                   set target = '4321'
                 where id = '$measure'::uuid;
                select count(*)::int as n
                  from public.success_measure_targets t
                  join public.companies c on c.id = '$company'::uuid
                 where t.measure_id = '$measure'::uuid
                   and t.target = '4321'
                   and extract(dow from t.effective_from) = 5
                   and t.effective_from = public.friday_of(
                         ((now() at time zone c.timezone)::date));`,
          expect: "1",
        },
        {
          name: "a second change the same day replaces, not stacks",
          caller: "admin",
          // One decision a day, not an audit trail of keystrokes. The
          // count is of ALL rows at that date, so a second row would
          // read 2 and a lost update would read 0.
          sql: `update public.success_measures set target = '111' where id = '$measure'::uuid;
                update public.success_measures set target = '222' where id = '$measure'::uuid;
                select count(*)::int as n
                  from public.success_measure_targets
                 where measure_id = '$measure'::uuid
                   and effective_from = public.friday_of(current_date)
                   and target = '222';`,
          expect: "1",
        },
        {
          name: "clearing a target is recorded as a clearing",
          caller: "admin",
          // The state this exists for. Without a row saying the target
          // went away, the lookup keeps finding the old number and
          // keeps judging new weeks against it.
          sql: `update public.success_measures set target = '777' where id = '$measure'::uuid;
                update public.success_measures set target = null where id = '$measure'::uuid;
                select count(*)::int as n
                  from public.success_measure_targets
                 where measure_id = '$measure'::uuid
                   and effective_from = public.friday_of(current_date)
                   and target is null;`,
          expect: "1",
        },
        // ---- The control for the two zeroes below --------------
        {
          name: "a new measure WITH a target gets a row",
          caller: "admin",
          sql: `insert into public.success_measures
                  (id, function_id, description, target, value_type, sort_order)
                values ('55555555-5555-4555-8555-555555555551'::uuid,
                        '$fn'::uuid, '_probe with target', '42', 'number', 9990);
                select count(*)::int as n
                  from public.success_measure_targets
                 where measure_id = '55555555-5555-4555-8555-555555555551'::uuid;`,
          expect: "1",
        },
        {
          name: "a new measure with NO target gets none",
          caller: "admin",
          // Absence already reads as no target. A row asserting it
          // would be noise, and would make "has this ever had a
          // target" unanswerable.
          sql: `insert into public.success_measures
                  (id, function_id, description, target, value_type, sort_order)
                values ('55555555-5555-4555-8555-555555555552'::uuid,
                        '$fn'::uuid, '_probe no target', null, 'number', 9991);
                select count(*)::int as n
                  from public.success_measure_targets
                 where measure_id = '55555555-5555-4555-8555-555555555552'::uuid;`,
          expect: "0",
        },
        {
          name: "editing only the description writes nothing",
          caller: "admin",
          sql: `insert into public.success_measures
                  (id, function_id, description, target, value_type, sort_order)
                values ('55555555-5555-4555-8555-555555555553'::uuid,
                        '$fn'::uuid, '_probe rename', null, 'number', 9992);
                update public.success_measures
                   set description = '_probe renamed', sort_order = 9993
                 where id = '55555555-5555-4555-8555-555555555553'::uuid;
                select count(*)::int as n
                  from public.success_measure_targets
                 where measure_id = '55555555-5555-4555-8555-555555555553'::uuid;`,
          expect: "0",
        },
        // ---- Append-only, to everyone --------------------------
        //
        // system_admin is the caller on all three deliberately. If the
        // wall holds for the widest role in the system it holds, and a
        // refusal measured against company_admin would leave open the
        // reading that somebody more privileged gets through.
        {
          name: "system_admin cannot insert a history row directly",
          caller: "sysadmin",
          sql: `with i as (
                  insert into public.success_measure_targets
                    (measure_id, target, value_type, target_direction, effective_from)
                  values ('$measure'::uuid, '13', 'number', 'higher_is_better', current_date)
                  returning id)
                select count(*)::int as n from i;`,
          expect: "42501",
        },
        {
          name: "system_admin cannot edit a history row",
          caller: "sysadmin",
          setup: `update public.success_measures set target = '500' where id = '$measure'::uuid;`,
          sql: `with u as (
                  update public.success_measure_targets set target = '0'
                   where measure_id = '$measure'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "42501",
        },
        {
          name: "system_admin cannot delete a history row",
          caller: "sysadmin",
          setup: `update public.success_measures set target = '500' where id = '$measure'::uuid;`,
          sql: `with d as (
                  delete from public.success_measure_targets
                   where measure_id = '$measure'::uuid returning id)
                select count(*)::int as n from d;`,
          expect: "42501",
        },
        // ---- Reads follow success_measure_entries ---------------
        {
          name: "a team member of the company reads its history",
          caller: "member",
          setup: `update public.success_measures set target = '600' where id = '$measure'::uuid;`,
          sql: `select count(*)::int as n
                  from public.success_measure_targets
                 where measure_id = '$measure'::uuid and target = '600';`,
          expect: "1",
        },
        {
          name: "company_admin of ANOTHER company reads none of it",
          caller: "other_admin",
          setup: `update public.success_measures set target = '600' where id = '$measure'::uuid;`,
          sql: `select count(*)::int as n
                  from public.success_measure_targets
                 where measure_id = '$measure'::uuid and target = '600';`,
          expect: "0",
          provenBy: "admin",
        },
      ],
    },
  },
  // ---- external_pull_log: the receipt, and who may write one ----
  //
  // A new table whose claims are half positive and half negative, and
  // the negative half is the part that passes by accident:
  //
  //   POSITIVE  a system_admin or the company's admin CAN record a
  //             pull, and the value lands on the entry.
  //   NEGATIVE  an admin of another company cannot. A team member of
  //             this company cannot. Nobody can insert a receipt
  //             directly, and nobody at all can edit or delete one.
  //
  // The positive probes are not decoration. Every refusal below is
  // only evidence because the same statement, run by an admitted
  // caller in the same transaction, wrote a row — which is the
  // empty-set rule applied to a write path rather than to a read.
  //
  // MANUAL WINS IS PROBED AS A DATABASE FACT, not as an app rule. The
  // action could be rewritten tomorrow; the probe asserts that the
  // function itself downgrades its outcome and leaves the typed
  // number alone.
  {
    n: "external-measures",
    tables: ["external_pull_log"],
    migration: "0212_external_measures.sql",
    newTables: ["external_pull_log"],
    // The table is created empty, so every standard check here has
    // nothing to measure until something is in it. Deterministic:
    // the same company is chosen for the scope pick and again inside
    // each measurement.
    seedRows: {
      external_pull_log: `
        insert into public.external_pull_log
          (measure_id, company_id, week_ending, connector, mapping_kind, outcome,
           failure_reason, detail)
        select m.id, f.company_id, current_date, 'google_sheet', 'weekly', 'failed',
               'week_row_absent', '{}'::jsonb
          from public.success_measures m
          join public.functions f on f.id = m.function_id
         where exists (
                 select 1 from public.profiles p
                  where p.company_id = f.company_id
                    and p.role = 'company_admin' and p.status = 'active')
         order by f.company_id, m.id
         limit 1;`,
    },
    // A second tenant with a row, so "sees 0 of the other company" is
    // a denial rather than a description of an empty table. Picks any
    // company that is not the one seeded above.
    isolationSeed: {
      external_pull_log: `
        insert into public.external_pull_log
          (measure_id, company_id, week_ending, connector, mapping_kind, outcome,
           failure_reason, detail)
        select m.id, f.company_id, current_date - 7, 'google_sheet', 'snapshot', 'failed',
               'sheet_unreachable', '{}'::jsonb
          from public.success_measures m
          join public.functions f on f.id = m.function_id
         where f.company_id <> (
                 select f2.company_id
                   from public.success_measures m2
                   join public.functions f2 on f2.id = m2.function_id
                  where exists (
                          select 1 from public.profiles p
                           where p.company_id = f2.company_id
                             and p.role = 'company_admin'
                             and p.status = 'active')
                  order by f2.company_id, m2.id
                  limit 1)
         order by f.company_id, m.id
         limit 1;`,
    },
    writeProbes: {
      fixtures: `
        select
          m.id as measure,
          f.company_id as company,
          (select id from public.profiles
            where role = 'system_admin' and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles
            where role = 'company_admin' and status = 'active'
              and company_id = f.company_id limit 1) as admin,
          (select p.id from public.profiles p
            where p.role = 'company_admin' and p.status = 'active'
              and p.company_id is not null
              and p.company_id <> f.company_id limit 1) as other_admin,
          (select id from public.profiles
            where role = 'team_member' and status = 'active'
              and company_id = f.company_id limit 1) as member
        from public.success_measures m
        join public.functions f on f.id = m.function_id
        where exists (
                select 1 from public.profiles p
                 where p.company_id = f.company_id
                   and p.role = 'company_admin' and p.status = 'active')
          and exists (
                select 1 from public.profiles p
                 where p.company_id = f.company_id
                   and p.role = 'team_member' and p.status = 'active')
        order by m.id
        limit 1;`,
      probes: [
        // ---- The positive side, first. Everything below it is only
        // a denial because these two are not.
        {
          name: "system_admin records a pull",
          caller: "sysadmin",
          // TWO STATEMENTS, NOT A CTE, and this cost a red run to
          // learn. A row inserted by a volatile function is not
          // visible to the rest of the statement that called it —
          // same snapshot, same command id — so the CTE form counted
          // zero and read exactly like a denial. The refusal probes
          // below passed either way, which is precisely why the
          // positive ones have to be here.
          sql: `select * from public.record_external_pull(
                  '$measure'::uuid, current_date, 'google_sheet', 'weekly', 'failed',
                  null, 'week_row_absent');
                select count(*)::int as n from public.external_pull_log
                 where measure_id = '$measure'::uuid
                   and week_ending = current_date;`,
          expect: "1",
        },
        {
          name: "company_admin of the company records a pull",
          caller: "admin",
          sql: `select * from public.record_external_pull(
                  '$measure'::uuid, current_date, 'google_sheet', 'weekly', 'failed',
                  null, 'week_row_absent');
                select count(*)::int as n from public.external_pull_log
                 where measure_id = '$measure'::uuid
                   and week_ending = current_date;`,
          expect: "1",
        },
        {
          name: "a written pull lands on the entry, tagged",
          caller: "admin",
          // The week is cleared first so this measures a write rather
          // than whatever the clone happens to hold. The entry check
          // is joined to the log row on purpose: it asserts the value
          // AND the receipt in one statement, so neither can pass
          // while the other is missing.
          setup: `delete from public.success_measure_entries
                   where measure_id = '$measure'::uuid
                     and week_ending = current_date;`,
          sql: `select * from public.record_external_pull(
                  '$measure'::uuid, current_date, 'google_sheet', 'weekly', 'written', 777);
                select count(*)::int as n
                  from public.success_measure_entries e
                 where e.measure_id = '$measure'::uuid
                   and e.week_ending = current_date
                   and e.value_number = 777
                   and e.origin = 'google_sheet'
                   and e.pulled_at is not null
                   and exists (select 1 from public.external_pull_log l
                                where l.measure_id = e.measure_id
                                  and l.week_ending = e.week_ending
                                  and l.outcome = 'written');`,
          expect: "1",
        },
        {
          name: "the receipt lands in the measure's company",
          caller: "sysadmin",
          // There is no company parameter to pass, which is the whole
          // design. What can be measured is the consequence: the row
          // carries the company the MEASURE belongs to.
          sql: `select * from public.record_external_pull(
                  '$measure'::uuid, current_date, 'google_sheet', 'weekly', 'failed',
                  null, 'week_row_absent');
                select count(*)::int as n from public.external_pull_log
                 where measure_id = '$measure'::uuid
                   and week_ending = current_date
                   and company_id = '$company'::uuid;`,
          expect: "1",
        },

        // ---- Manual wins, as a database fact -------------------
        {
          name: "a pull over a typed value is downgraded, not written",
          caller: "sysadmin",
          setup: `insert into public.success_measure_entries
                    (measure_id, week_ending, value_number, entered_by,
                     origin, pulled_at)
                  values ('$measure'::uuid, current_date, 111,
                          '$admin'::uuid, null, null)
                  on conflict (measure_id, week_ending) do update
                    set value_number = 111, origin = null, pulled_at = null;`,
          sql: `select * from public.record_external_pull(
                  '$measure'::uuid, current_date, 'google_sheet', 'weekly', 'written', 999);
                select count(*)::int as n from public.external_pull_log
                 where measure_id = '$measure'::uuid
                   and week_ending = current_date
                   and outcome = 'skipped_manual_exists'
                   and value_written is null;`,
          expect: "1",
        },
        {
          name: "the typed value survives the pull untouched",
          caller: "sysadmin",
          setup: `insert into public.success_measure_entries
                    (measure_id, week_ending, value_number, entered_by,
                     origin, pulled_at)
                  values ('$measure'::uuid, current_date, 111,
                          '$admin'::uuid, null, null)
                  on conflict (measure_id, week_ending) do update
                    set value_number = 111, origin = null, pulled_at = null;`,
          sql: `select * from public.record_external_pull(
                  '$measure'::uuid, current_date, 'google_sheet', 'weekly', 'written', 999);
                select count(*)::int as n
                  from public.success_measure_entries e
                 where e.measure_id = '$measure'::uuid
                   and e.week_ending = current_date
                   and e.value_number = 111
                   and e.origin is null
                   and exists (select 1 from public.external_pull_log l
                                where l.measure_id = e.measure_id
                                  and l.week_ending = e.week_ending
                                  and l.outcome = 'skipped_manual_exists');`,
          expect: "1",
        },

        // ---- The refusals ---------------------------------------
        {
          name: "company_admin of ANOTHER company is refused",
          caller: "other_admin",
          sql: `select * from public.record_external_pull(
                  '$measure'::uuid, current_date, 'google_sheet', 'weekly', 'failed',
                  null, 'week_row_absent');
                select count(*)::int as n from public.external_pull_log
                 where measure_id = '$measure'::uuid;`,
          expect: "42501",
        },
        {
          name: "a team member of the company is refused",
          caller: "member",
          // A function's lead may TYPE a value here. Pulling one is an
          // administrative act and is not the same permission, which
          // is worth probing precisely because the two look alike.
          sql: `select * from public.record_external_pull(
                  '$measure'::uuid, current_date, 'google_sheet', 'weekly', 'failed',
                  null, 'week_row_absent');
                select count(*)::int as n from public.external_pull_log
                 where measure_id = '$measure'::uuid;`,
          expect: "42501",
        },
        {
          name: "a receipt cannot be inserted directly",
          caller: "sysadmin",
          // The privilege, not the policy. authenticated holds no
          // INSERT, so this raises rather than matching zero rows —
          // and a raise is the only refusal that cannot be confused
          // with an empty table. E8.
          sql: `with i as (
                  insert into public.external_pull_log
                    (measure_id, company_id, week_ending, connector, mapping_kind,
                     outcome, failure_reason)
                  values ('$measure'::uuid, '$company'::uuid, current_date,
                          'google_sheet', 'weekly', 'failed', 'forged')
                  returning id)
                select count(*)::int as n from i;`,
          expect: "42501",
        },
        {
          name: "a receipt cannot be edited by anyone",
          caller: "sysadmin",
          // No seed row is needed and none would help. The privilege
          // is checked before any row is considered, so this raises
          // whether the table holds one row or none — which is the
          // whole reason the verb is withheld at the grant rather
          // than merely left without a policy.
          sql: `with u as (
                  update public.external_pull_log set outcome = 'written'
                   where company_id = '$company'::uuid returning id)
                select count(*)::int as n from u;`,
          expect: "42501",
        },
        {
          name: "a receipt cannot be deleted by anyone",
          caller: "sysadmin",
          sql: `with d as (
                  delete from public.external_pull_log
                   where company_id = '$company'::uuid returning id)
                select count(*)::int as n from d;`,
          expect: "42501",
        },
      ],
    },
  },
  // ---- coach_memories: the access wall --------------------------
  //
  // Not an F8 hoist and not a widening. A new table whose entire
  // claim is a NEGATIVE one — that nobody except the subject can read
  // it — and a negative claim is exactly the kind that passes by
  // accident. Every zero below stands beside a control that proves
  // the row it failed to read exists.
  //
  // system_admin is probed FIRST and reported FIRST because it is the
  // promise. The others are refused by policies that at least have a
  // shape somebody might expect; the platform's highest role being
  // refused is the thing a reader should not have to scroll for.
  {
    n: "coach-memory",
    tables: ["coach_memories"],
    migration: "0194_coach_memories.sql",
    newTables: ["coach_memories"],
    personScoped: {
      coach_memories: {
        // The one identity that can read a row: the subject. Any
        // active team member will do — the claim is about the
        // relationship, not the person.
        control: `select id, role from public.profiles
                   where role = 'team_member' and status = 'active'
                     and company_id is not null limit 1;`,
        seed: `insert into public.coach_memories (profile_id, kind, content)
                 values ('$caller', 'said', 'harness fixture: deleted-user control');`,
      },
    },
    writeProbes: {
      fixtures: `
        select
          m.id as subject,
          m.company_id as subject_company,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = m.company_id limit 1) as admin,
          (select p.id from public.profiles p
             join public.guide_assignments ga on ga.guide_id = p.id
            where p.role = 'aims_guide' and p.status = 'active'
              and ga.company_id = m.company_id limit 1) as guide,
          -- A CONSTANT, seeded per probe. The clone has no
          -- portfolio_admin of its own, and a fixture that comes back
          -- null reports NOT PROVEN — correctly, because a probe
          -- against a missing caller returns 0 and reads like a
          -- denial. Same approach the portfolio write probes take.
          'aaaaaaaa-0000-4000-8000-000000000009'::uuid as portfolio,
          (select id from public.profiles where company_id = m.company_id
             and id <> m.id and status = 'active' limit 1) as colleague
        from public.profiles m
        where m.role = 'team_member' and m.status = 'active'
          and m.company_id is not null
        limit 1;`,
      probes: [
        // THE PROMISE. First, because it is the claim the table exists
        // to make.
        {
          name: "system_admin reads the subject's memory",
          caller: "sysadmin",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "select count(*)::int as n from public.coach_memories where profile_id = '$subject';",
          expect: "0",
          provenBy: "subject",
        },
        {
          name: "portfolio_admin reads the subject's memory",
          caller: "portfolio",
          setup:
            "insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values ('aaaaaaaa-0000-4000-8000-000000000009', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'harness-memory-pa@example.invalid', '', now(), now(), now()); insert into public.profiles (id, company_id, full_name, role, status) values ('aaaaaaaa-0000-4000-8000-000000000009', null, 'Harness Memory PA', 'portfolio_admin', 'active'); insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "select count(*)::int as n from public.coach_memories where profile_id = '$subject';",
          expect: "0",
          provenBy: "subject",
        },
        {
          name: "company_admin reads their own report's memory",
          caller: "admin",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "select count(*)::int as n from public.coach_memories where profile_id = '$subject';",
          expect: "0",
          provenBy: "subject",
        },
        {
          name: "aims_guide reads a memory in a company they are assigned",
          caller: "guide",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "select count(*)::int as n from public.coach_memories where profile_id = '$subject';",
          expect: "0",
          provenBy: "subject",
        },
        {
          name: "a colleague in the same company reads it",
          caller: "colleague",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "select count(*)::int as n from public.coach_memories where profile_id = '$subject';",
          expect: "0",
          provenBy: "subject",
        },
        // THE CONTROL every zero above is standing beside.
        {
          name: "the subject reads their own memory",
          caller: "subject",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "select count(*)::int as n from public.coach_memories where profile_id = '$subject';",
          expect: "1",
        },
        // UPDATE is refused at the PRIVILEGE level, not by returning
        // an empty set. 42501 is the difference between "the database
        // declined" and "you happened to match no rows", and only one
        // of those keeps being true when somebody adds a policy.
        {
          name: "the subject updates their own memory",
          caller: "subject",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "with u as (update public.coach_memories set content = 'rewritten' where profile_id = '$subject' returning id) select count(*)::int as n from u;",
          expect: "42501",
        },
        {
          name: "system_admin updates the subject's memory",
          caller: "sysadmin",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "with u as (update public.coach_memories set content = 'rewritten' where profile_id = '$subject' returning id) select count(*)::int as n from u;",
          expect: "42501",
        },
        // Deletion is the subject's right, and nobody else's.
        {
          name: "the subject deletes their own memory",
          caller: "subject",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "with d as (delete from public.coach_memories where profile_id = '$subject' returning id) select count(*)::int as n from d;",
          expect: "1",
        },
        {
          name: "company_admin deletes their report's memory",
          caller: "admin",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "with d as (delete from public.coach_memories where profile_id = '$subject' returning id) select count(*)::int as n from d;",
          expect: "0",
          provenBy: "subject",
        },
        {
          name: "system_admin deletes the subject's memory",
          caller: "sysadmin",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$subject', 'said', 'harness fixture: wall probe');",
          sql: "with d as (delete from public.coach_memories where profile_id = '$subject' returning id) select count(*)::int as n from d;",
          expect: "0",
          provenBy: "subject",
        },
        // Writing for somebody else, through the only write path there
        // is. profile_id is not a parameter, so the attempt cannot even
        // be spelled — this probes that the function writes for the
        // CALLER, which is the same guarantee read from the other side.
        // The write path has no parameter for WHOSE memory to write,
        // so the only thing to prove is where a row actually lands.
        // Asserted positively — the earlier version asked the subject
        // to confirm a row it could never see either way, and a
        // control that cannot succeed is not a control.
        {
          name: "record_coach_memory writes for the CALLER, not a target",
          caller: "admin",
          // TWO STATEMENTS, deliberately. A single statement cannot
          // see its own insert: the function runs inside the CTE, and
          // the outer query reads the snapshot taken when the
          // statement began, so the row it just wrote is invisible to
          // it. The first version counted 0 and looked like the
          // function had refused.
          sql: "select public.record_coach_memory('said', 'harness fixture: authorship probe');\nselect count(*)::int as n from public.coach_memories where profile_id = '$admin' and content = 'harness fixture: authorship probe';",
          expect: "1",
        },
        {
          name: "and that row is not readable by the subject it mentions",
          caller: "subject",
          setup:
            "insert into public.coach_memories (profile_id, kind, content) values ('$admin', 'said', 'harness fixture: the admin''s own memory');",
          sql: "select count(*)::int as n from public.coach_memories where profile_id = '$admin';",
          expect: "0",
          provenBy: "admin",
        },
      ],
    },
  },
  {
    n: "1",
    tables: ["companies", "company_features", "quarters"],
    migration: "0175_f8_batch1_hoist.sql",
  },
  {
    // Not an F8 hoist. A new role with a new read surface, measured
    // the same way because the question is the same one: what does
    // each caller see, and what does the plan cost to decide it.
    //
    // Five tables chosen to cover every shape 0191 has: a direct
    // NOT NULL company_id (commitments, priorities), a direct
    // NULLABLE one where an unrouted row must stay invisible
    // (meetings), the table where the caller's own row is the
    // carve-out (profiles), and the container itself (companies).
    n: "portfolio",
    tables: ["commitments", "priorities", "meetings", "profiles", "companies"],
    migration:
      "0190_portfolio_admin_role.sql," +
      "0191_portfolio_admin_reads.sql," +
      "0192_portfolio_admin_container_writes.sql",
    // These policies add a grant; they do not rewrite an existing one,
    // so "the helper is hoisted after" is not this batch's claim. The
    // plans are still reported: a permissive policy added beside
    // another should not change what the existing callers cost.
    judgesHoist: false,
    // The clone holds no unrouted meeting, so the nullable check
    // would measure an empty table and call the zero a denial.
    // Same row batch 5 seeds, for the same reason.
    nullCompanyRows: {
      meetings:
        "insert into public.meetings (id, company_id, provider_file_id, file_name, content_hash, transcript_text, status) " +
        "values ('44444444-4444-4444-8444-444444444444', null, '_probe_file', 'probe.txt', '_probe_hash', 'probe transcript', 'pending');",
    },
    nullCompanyExclude: {
      // Everyone may read their own profile, so a company-less caller
      // sees exactly one company-less row: theirs. Batch 6f's
      // carve-out, needed here for the same reason and not because
      // anything in 0191 widened it — profiles_select_portfolio
      // carries `company_id is not null`.
      profiles: "id <> (select auth.uid())",
    },
  },
  {
    n: "2",
    tables: ["commitments", "commitment_occurrences"],
    migration: "0177_f8_batch2_hoist.sql",
    indirectScope: {
      commitment_occurrences: {
        key: "id",
        rows:
          "select o.id as key, c.company_id from public.commitment_occurrences o " +
          "join public.commitments c on c.id = o.commitment_id",
      },
    },
    writeProbes: {
      // One member who owns both an open and a resolved commitment,
      // and the rows around them. Chosen in SQL rather than by id so
      // the case survives a clone refresh.
      fixtures: `
        select
          m.id as member,
          m.company_id as member_company,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = m.company_id limit 1) as admin,
          (select p.id from public.profiles p
             join public.guide_assignments ga on ga.guide_id = p.id
            where p.role = 'aims_guide' and p.status = 'active'
              and ga.company_id = m.company_id limit 1) as guide,
          (select id from public.commitments where owner_id = m.id
             and status = 'open' limit 1) as own_open,
          (select id from public.commitments where owner_id = m.id
             and status <> 'open' limit 1) as own_resolved,
          (select id from public.commitments where company_id = m.company_id
             and owner_id is not null and owner_id <> m.id limit 1) as others,
          (select c.id from public.commitments c
            where c.company_id <> m.company_id limit 1) as other_company_row,
          (select o.id from public.commitment_occurrences o
             join public.commitments c on c.id = o.commitment_id
            where c.owner_id = m.id limit 1) as own_occurrence,
          (select o.id from public.commitment_occurrences o
             join public.commitments c on c.id = o.commitment_id
            where c.company_id = m.company_id limit 1) as company_occurrence,
          (select o.id from public.commitment_occurrences o
             join public.commitments c on c.id = o.commitment_id
            where c.company_id <> m.company_id limit 1) as other_company_occurrence
        from (
          select p.id, p.company_id from public.profiles p
           where p.role = 'team_member' and p.status = 'active'
             and p.company_id is not null
             and exists (select 1 from public.commitments c
                          where c.owner_id = p.id and c.status = 'open')
             and exists (select 1 from public.commitments c
                          where c.owner_id = p.id and c.status <> 'open')
           -- Prefer one who also owns an occurrence. Ordering rather
           -- than requiring: on a clone with none, the owner probe
           -- should report NOT PROVEN rather than the whole batch
           -- finding no member at all.
           order by (exists (select 1 from public.commitment_occurrences o
                              join public.commitments c2 on c2.id = o.commitment_id
                             where c2.owner_id = p.id)) desc
           limit 1
        ) m;`,
      probes: [
        // --- commitments, as the owner ---
        {
          name: "member deletes own OPEN commitment",
          caller: "member",
          sql: "with d as (delete from public.commitments where id = '$own_open' returning id) select count(*)::int as n from d;",
          expect: "1",
        },
        {
          // Failure mode 7, at the database rather than in the UI.
          // The admin delete policy carries no status clause, so an
          // admin session cannot show this one.
          name: "member deletes own RESOLVED commitment",
          caller: "member",
          sql: "with d as (delete from public.commitments where id = '$own_resolved' returning id) select count(*)::int as n from d;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "member deletes someone else's commitment",
          caller: "member",
          sql: "with d as (delete from public.commitments where id = '$others' returning id) select count(*)::int as n from d;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "member updates own commitment",
          caller: "member",
          sql: "with u as (update public.commitments set description = description where id = '$own_open' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "member updates someone else's commitment",
          caller: "member",
          sql: "with u as (update public.commitments set description = description where id = '$others' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        // --- commitments, admin and guide ---
        {
          name: "company_admin updates a commitment in its company",
          caller: "admin",
          sql: "with u as (update public.commitments set description = description where id = '$others' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin updates another company's commitment",
          caller: "admin",
          sql: "with u as (update public.commitments set description = description where id = '$other_company_row' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "aims_guide updates a commitment in an assigned company",
          caller: "guide",
          sql: "with u as (update public.commitments set description = description where id = '$others' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        // --- commitment_occurrences, the table nothing wrote to ---
        {
          name: "member updates an occurrence of own commitment",
          caller: "member",
          sql: "with u as (update public.commitment_occurrences set status = status where id = '$own_occurrence' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "member updates another company's occurrence",
          caller: "member",
          sql: "with u as (update public.commitment_occurrences set status = status where id = '$other_company_occurrence' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "company_admin updates an occurrence in its company",
          caller: "admin",
          sql: "with u as (update public.commitment_occurrences set status = status where id = '$company_occurrence' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "aims_guide updates an occurrence in an assigned company",
          caller: "guide",
          sql: "with u as (update public.commitment_occurrences set status = status where id = '$company_occurrence' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
      ],
    },
  },
  {
    n: "3",
    tables: ["strategic_focus_areas", "annual_goals", "priorities"],
    migration: "0178_f8_batch3_hoist.sql",
    writeProbes: {
      // A member who sponsors an SFA and owns a goal and a priority,
      // plus the rows around them. The owner column is sponsor_id on
      // SFAs and owner_id on the other two, which is why the probes
      // name rows rather than columns.
      // Anchored on a COMPANY, not on a person.
      //
      // The first version picked whichever profile owned the most
      // rows and allowed company_admin in the pool. It picked an
      // admin, and every WITH CHECK probe then passed the
      // reassignment it was written to forbid — correctly, because a
      // company_admin goes through _update_admin, which permits any
      // update in its own company. The owner rule only binds someone
      // whose ONLY route is _update_owner. So: a plain team_member,
      // in a company that also has an admin and a guide to run the
      // other probes as.
      fixtures: `
        with c as (
          select co.id
            from public.companies co
           order by (
             (exists (select 1 from public.profiles p
                       where p.role = 'team_member' and p.status = 'active'
                         and p.company_id = co.id
                         and (exists (select 1 from public.strategic_focus_areas s where s.sponsor_id = p.id)
                           or exists (select 1 from public.annual_goals g where g.owner_id = p.id)
                           or exists (select 1 from public.priorities pr where pr.owner_id = p.id))))::int
             + (exists (select 1 from public.profiles a
                         where a.role = 'company_admin' and a.status = 'active'
                           and a.company_id = co.id))::int
             + (exists (select 1 from public.profiles g2
                         join public.guide_assignments ga on ga.guide_id = g2.id
                        where g2.role = 'aims_guide' and g2.status = 'active'
                          and ga.company_id = co.id))::int
             + ((select count(*) from public.strategic_focus_areas s2
                  where s2.company_id = co.id) >= 2)::int
             + ((select count(*) from public.priorities p2
                  where p2.company_id = co.id) >= 1)::int
           ) desc
           limit 1
        ), m as (
          select p.id
            from public.profiles p, c
           where p.role = 'team_member' and p.status = 'active'
             and p.company_id = c.id
           order by (
             (exists (select 1 from public.strategic_focus_areas s where s.sponsor_id = p.id))::int
             + (exists (select 1 from public.annual_goals g where g.owner_id = p.id))::int
             + (exists (select 1 from public.priorities pr where pr.owner_id = p.id))::int
           ) desc
           limit 1
        )
        select
          (select id from m) as member,
          (select id from c) as member_company,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = (select id from c) limit 1) as admin,
          (select p.id from public.profiles p
             join public.guide_assignments ga on ga.guide_id = p.id
            where p.role = 'aims_guide' and p.status = 'active'
              and ga.company_id = (select id from c) limit 1) as guide,
          (select id from public.profiles where company_id = (select id from c)
             and id <> (select id from m) limit 1) as colleague,
          (select id from public.strategic_focus_areas
            where sponsor_id = (select id from m) limit 1) as own_sfa,
          (select id from public.strategic_focus_areas
            where company_id = (select id from c)
              and (sponsor_id is null or sponsor_id <> (select id from m))
            limit 1) as other_sfa,
          (select id from public.strategic_focus_areas
            where company_id = (select id from c) limit 1) as company_sfa,
          (select id from public.strategic_focus_areas
            where company_id <> (select id from c) limit 1) as foreign_sfa,
          (select id from public.annual_goals
            where owner_id = (select id from m) limit 1) as own_goal,
          (select id from public.annual_goals
            where company_id <> (select id from c) limit 1) as foreign_goal,
          (select id from public.priorities
            where owner_id = (select id from m) limit 1) as own_priority,
          (select id from public.priorities
            where company_id = (select id from c) limit 1) as company_priority,
          (select id from public.priorities
            where company_id <> (select id from c) limit 1) as foreign_priority;`,
      probes: [
        // ---- the USING / WITH CHECK pair, stated as two probes ----
        //
        // USING says which rows the owner may touch. WITH CHECK says
        // what the row may become. They differ on purpose, and a
        // symmetric rewrite would drop the difference while every
        // read plan stayed identical.
        // These two create their subject rather than hunting for one.
        // No team member in the chosen company happened to sponsor an
        // SFA, and a probe that reports NOT PROVEN because of what the
        // clone contains is a probe that stops testing the rule the
        // day the data shifts. The row is created as postgres inside
        // the same transaction and rolled back with it.
        {
          name: "sponsor edits own SFA (USING)",
          caller: "member",
          setup:
            "insert into public.strategic_focus_areas (id, company_id, title, sponsor_id) " +
            "values ('11111111-1111-4111-8111-111111111111', '$member_company', 'probe sfa', '$member');",
          sql: "with u as (update public.strategic_focus_areas set title = 'probe edit' where id = '11111111-1111-4111-8111-111111111111' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "sponsor hands own SFA to a colleague (WITH CHECK)",
          caller: "member",
          setup:
            "insert into public.strategic_focus_areas (id, company_id, title, sponsor_id) " +
            "values ('11111111-1111-4111-8111-111111111111', '$member_company', 'probe sfa', '$member');",
          sql: "with u as (update public.strategic_focus_areas set sponsor_id = '$colleague' where id = '11111111-1111-4111-8111-111111111111' returning id) select count(*)::int as n from u;",
          expect: "42501",
        },
        {
          name: "sponsor edits an SFA they do not sponsor",
          caller: "member",
          sql: "with u as (update public.strategic_focus_areas set title = title where id = '$other_sfa' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "sponsor edits another company's SFA",
          caller: "member",
          sql: "with u as (update public.strategic_focus_areas set title = title where id = '$foreign_sfa' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "owner edits own goal (USING)",
          caller: "member",
          sql: "with u as (update public.annual_goals set title = title where id = '$own_goal' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "owner hands own goal to a colleague (WITH CHECK)",
          caller: "member",
          sql: "with u as (update public.annual_goals set owner_id = '$colleague' where id = '$own_goal' returning id) select count(*)::int as n from u;",
          expect: "42501",
        },
        {
          name: "owner edits another company's goal",
          caller: "member",
          sql: "with u as (update public.annual_goals set title = title where id = '$foreign_goal' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "owner edits own priority (USING)",
          caller: "member",
          sql: "with u as (update public.priorities set title = title where id = '$own_priority' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "owner hands own priority to a colleague (WITH CHECK)",
          caller: "member",
          sql: "with u as (update public.priorities set owner_id = '$colleague' where id = '$own_priority' returning id) select count(*)::int as n from u;",
          expect: "42501",
        },
        {
          name: "owner edits another company's priority",
          caller: "member",
          sql: "with u as (update public.priorities set title = title where id = '$foreign_priority' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "company_admin edits any priority in its company",
          caller: "admin",
          sql: "with u as (update public.priorities set title = title where id = '$company_priority' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin edits another company's priority",
          caller: "admin",
          sql: "with u as (update public.priorities set title = title where id = '$foreign_priority' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "company_admin deletes an SFA in its company",
          caller: "admin",
          sql: "with d as (delete from public.strategic_focus_areas where id = '$company_sfa' returning id) select count(*)::int as n from d;",
          expect: "1",
        },
        {
          name: "aims_guide edits a priority in an assigned company",
          caller: "guide",
          sql: "with u as (update public.priorities set title = title where id = '$company_priority' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "aims_guide edits another company's priority",
          caller: "guide",
          sql: "with u as (update public.priorities set title = title where id = '$foreign_priority' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
      ],
    },
  },
  {
    n: "4",
    tables: [
      "functions",
      "success_measures",
      "success_measure_entries",
      "csf_kpi_links",
    ],
    migration: "0179_f8_batch4_hoist.sql",
    indirectScope: {
      success_measures: {
        key: "id",
        rows:
          "select m.id as key, f.company_id from public.success_measures m " +
          "join public.functions f on f.id = m.function_id",
      },
      success_measure_entries: {
        key: "id",
        rows:
          "select e.id as key, f.company_id from public.success_measure_entries e " +
          "join public.success_measures m on m.id = e.measure_id " +
          "join public.functions f on f.id = m.function_id",
      },
      // No id column: keyed (csf_id, kpi_id).
      csf_kpi_links: {
        key: "(csf_id::text || ':' || kpi_id::text)",
        rows:
          "select (l.csf_id::text || ':' || l.kpi_id::text) as key, f.company_id " +
          "from public.csf_kpi_links l " +
          "join public.success_measures m on m.id = l.csf_id " +
          "join public.functions f on f.id = m.function_id",
      },
    },
    writeProbes: {
      fixtures: `
        with c as (
          select co.id
            from public.companies co
           order by (
             (exists (select 1 from public.profiles a
                       where a.role = 'company_admin' and a.status = 'active'
                         and a.company_id = co.id))::int
             + (exists (select 1 from public.profiles g2
                         join public.guide_assignments ga on ga.guide_id = g2.id
                        where g2.role = 'aims_guide' and g2.status = 'active'
                          and ga.company_id = co.id))::int
             + (exists (select 1 from public.profiles p
                         where p.role = 'team_member' and p.status = 'active'
                           and p.company_id = co.id))::int
             + ((select count(*) from public.functions f2 where f2.company_id = co.id) >= 1)::int
           ) desc
           limit 1
        )
        select
          (select id from c) as company,
          (select id from public.profiles where role = 'team_member'
             and status = 'active' and company_id = (select id from c) limit 1) as member,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = (select id from c) limit 1) as admin,
          (select p.id from public.profiles p
             join public.guide_assignments ga on ga.guide_id = p.id
            where p.role = 'aims_guide' and p.status = 'active'
              and ga.company_id = (select id from c) limit 1) as guide,
          (select id from public.functions where company_id = (select id from c) limit 1) as company_function,
          (select id from public.functions where company_id <> (select id from c) limit 1) as foreign_function,
          (select m.id from public.success_measures m
             join public.functions f on f.id = m.function_id
            where f.company_id = (select id from c) limit 1) as company_measure,
          (select m.id from public.success_measures m
             join public.functions f on f.id = m.function_id
            where f.company_id <> (select id from c) limit 1) as foreign_measure;`,
      probes: [
        // ---- functions, the one table with its own company_id ----
        {
          name: "company_admin edits a function in its company",
          caller: "admin",
          sql: "with u as (update public.functions set title = title where id = '$company_function' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin edits another company's function",
          caller: "admin",
          sql: "with u as (update public.functions set title = title where id = '$foreign_function' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "team member edits a function in their own company",
          caller: "member",
          sql: "with u as (update public.functions set title = title where id = '$company_function' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "aims_guide edits a function in an assigned company",
          caller: "guide",
          sql: "with u as (update public.functions set title = title where id = '$company_function' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        // ---- success_measures, scoped through functions ----
        {
          name: "company_admin edits a measure in its company",
          caller: "admin",
          sql: "with u as (update public.success_measures set description = description where id = '$company_measure' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin edits another company's measure",
          caller: "admin",
          sql: "with u as (update public.success_measures set description = description where id = '$foreign_measure' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "team member edits a measure in their own company",
          caller: "member",
          sql: "with u as (update public.success_measures set description = description where id = '$company_measure' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        // ---- the Lead branch, this batch's owner rule (Track retired, 0274) ----
        //
        // Self-provisioned per the batch 3 decision: the probe builds
        // a function it leads and a measure under it, then writes an
        // entry as an ordinary team member with no admin rights
        // anywhere. Hunting a live lead would make the rule's coverage
        // depend on who happens to lead something this week.
        {
          name: "function LEAD records an entry on its measure",
          caller: "member",
          setup:
            "insert into public.functions (id, company_id, title, lead_id) values " +
            "('22222222-2222-4222-8222-222222222222', '$company', 'probe fn', '$member'); " +
            "insert into public.success_measures (id, function_id, description, kind) values " +
            "('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'probe measure', 'kpi');",
          sql: "with i as (insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('33333333-3333-4333-8333-333333333333', current_date, 1) returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          // Same member, same company, same shape of function — the
          // only difference is that they do not lead it.
          name: "team member records an entry on a function they do not lead",
          caller: "member",
          setup:
            "insert into public.functions (id, company_id, title) values " +
            "('22222222-2222-4222-8222-222222222222', '$company', 'probe fn'); " +
            "insert into public.success_measures (id, function_id, description, kind) values " +
            "('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'probe measure', 'kpi');",
          sql: "with i as (insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('33333333-3333-4333-8333-333333333333', current_date, 1) returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          name: "company_admin records an entry without leading anything",
          caller: "admin",
          setup:
            "insert into public.functions (id, company_id, title) values " +
            "('22222222-2222-4222-8222-222222222222', '$company', 'probe fn'); " +
            "insert into public.success_measures (id, function_id, description, kind) values " +
            "('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'probe measure', 'kpi');",
          sql: "with i as (insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('33333333-3333-4333-8333-333333333333', current_date, 1) returning id) select count(*)::int as n from i;",
          expect: "1",
        },
      ],
    },
  },
  {
    n: "5",
    tables: [
      "meetings",
      "meeting_analyses",
      "transcript_sources",
      "transcript_aliases",
      "transcript_source_audit_log",
    ],
    migration: "0180_f8_batch5_hoist.sql",
    indirectScope: {
      meeting_analyses: {
        key: "id",
        rows:
          "select a.id as key, m.company_id from public.meeting_analyses a " +
          "join public.meetings m on m.id = a.meeting_id",
      },
    },
    nullCompanyRows: {
      meetings:
        "insert into public.meetings (id, company_id, provider_file_id, file_name, content_hash, transcript_text, status) " +
        "values ('44444444-4444-4444-8444-444444444444', null, '_probe_file', 'probe.txt', '_probe_hash', 'probe transcript', 'pending');",
      transcript_sources:
        "insert into public.transcript_sources (id, company_id, scope, provider, folder_id, folder_name) " +
        "values ('55555555-5555-4555-8555-555555555555', null, 'shared', 'google_drive', '_probe_shared', 'probe shared');",
      transcript_source_audit_log:
        "insert into public.transcript_sources (id, company_id, scope, provider, folder_id, folder_name) " +
        "values ('55555555-5555-4555-8555-555555555555', null, 'shared', 'google_drive', '_probe_shared', 'probe shared'); " +
        "insert into public.transcript_source_audit_log (source_id, company_id, event_type) " +
        "values ('55555555-5555-4555-8555-555555555555', null, 'created');",
    },
    writeProbes: {
      fixtures: `
        select
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' limit 1) as admin,
          (select company_id from public.profiles where role = 'company_admin'
             and status = 'active' limit 1) as admin_company,
          (select id from public.profiles where role = 'team_member'
             and status = 'active' and company_id is not null limit 1) as member,
          (select id from public.transcript_sources limit 1) as a_source,
          (select id from public.meetings where company_id is not null limit 1) as a_meeting;`,
      probes: [
        // transcript_sources writes are system_admin only. This is E5's
        // second specimen measured as policy rather than described as
        // prose: the app grants these actions to company_admins through
        // a service-role client, and the database refuses every one of
        // them. The PR after this one changes that. These probes record
        // what is true beforehand, so the change has a before.
        {
          name: "company_admin pauses a transcript source",
          caller: "admin",
          sql: "with u as (update public.transcript_sources set status = status where id = '$a_source' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "company_admin removes a transcript source",
          caller: "admin",
          sql: "with d as (delete from public.transcript_sources where id = '$a_source' returning id) select count(*)::int as n from d;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          // WENT STALE, AND THE STALENESS IS THE INTERESTING PART.
          //
          // This expected 42501 and was right when batch 5 shipped:
          // migration 0180 landed while transcript_sources admitted
          // only system_admin to INSERT. Migration 0181, the very
          // next one, created transcript_sources_insert_company_admin
          // on purpose — that was the whole point of the transcript
          // grants PR — and this line was not updated with it.
          //
          // So a standing probe has been asserting the pre-0181
          // answer ever since, and nothing noticed, because batch 5's
          // report had already been accepted and nobody re-ran it.
          // It surfaced when the portfolio_admin work re-ran every
          // batch as a regression, which is the argument for doing
          // that rather than trusting the reports on file.
          //
          // Before and after agreed at 1 throughout, so the schema is
          // right and it is this expectation that was wrong.
          name: "company_admin connects a folder",
          caller: "admin",
          sql: "with i as (insert into public.transcript_sources (company_id, scope, provider, folder_id, folder_name) values ('$admin_company', 'company', 'google_drive', '_probe_connect', 'probe') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "system_admin connects a folder",
          caller: "sysadmin",
          sql: "with i as (insert into public.transcript_sources (company_id, scope, provider, folder_id, folder_name) values ('$admin_company', 'company', 'google_drive', '_probe_connect', 'probe') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "system_admin routes a meeting",
          caller: "sysadmin",
          sql: "with u as (update public.meetings set company_id = company_id where id = '$a_meeting' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin routes a meeting",
          caller: "admin",
          sql: "with u as (update public.meetings set company_id = company_id where id = '$a_meeting' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "team member routes a meeting",
          caller: "member",
          sql: "with u as (update public.meetings set company_id = company_id where id = '$a_meeting' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
      ],
    },
  },
  // Not an F8 batch: migration 0181 changes who is admitted, which no
  // batch does. It reuses the same machinery because the question is
  // identical — what can each role actually write — and because F8
  // batch 5 measured the before.
  {
    n: "grants",
    tables: ["transcript_sources", "transcript_aliases", "meetings"],
    migration: "0181_transcript_admin_grants.sql",
    // 0181 adds policies, it does not rewrite any. The plans are
    // reported because a grant should not change the shape of
    // anything, and not judged because "hoisted" is not its claim.
    judgesHoist: false,
    nullCompanyRows: {
      meetings:
        "insert into public.meetings (id, company_id, provider_file_id, file_name, content_hash, transcript_text, status) " +
        "values ('44444444-4444-4444-8444-444444444444', null, '_probe_file', 'probe.txt', '_probe_hash', 'probe transcript', 'pending');",
      transcript_sources:
        "insert into public.transcript_sources (id, company_id, scope, provider, folder_id, folder_name) " +
        "values ('55555555-5555-4555-8555-555555555555', null, 'shared', 'google_drive', '_probe_shared', 'probe shared');",
    },
    writeProbes: {
      fixtures: `
        with c as (
          select co.id from public.companies co
           where exists (select 1 from public.profiles a
                          where a.role = 'company_admin' and a.status = 'active'
                            and a.company_id = co.id)
           order by (select count(*) from public.transcript_sources s
                      where s.company_id = co.id) desc
           limit 1
        )
        select
          (select id from c) as company,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = (select id from c) limit 1) as admin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id <> (select id from c) limit 1) as other_admin,
          (select id from public.profiles where role = 'team_member'
             and status = 'active' and company_id = (select id from c) limit 1) as member;`,
      probes: [
        // The three F8 batch 5 measured as 0, 0 and 42501.
        {
          name: "company_admin pauses a source in its company",
          expectBefore: "0",
          caller: "admin",
          setup:
            "insert into public.transcript_sources (id, company_id, scope, provider, folder_id, folder_name) " +
            "values ('66666666-6666-4666-8666-666666666666', '$company', 'company', 'google_drive', '_probe_own', 'probe own');",
          sql: "with u as (update public.transcript_sources set status = 'paused' where id = '66666666-6666-4666-8666-666666666666' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin removes a source in its company",
          expectBefore: "0",
          caller: "admin",
          setup:
            "insert into public.transcript_sources (id, company_id, scope, provider, folder_id, folder_name) " +
            "values ('66666666-6666-4666-8666-666666666666', '$company', 'company', 'google_drive', '_probe_own', 'probe own');",
          sql: "with d as (delete from public.transcript_sources where id = '66666666-6666-4666-8666-666666666666' returning id) select count(*)::int as n from d;",
          expect: "1",
        },
        {
          name: "company_admin connects a folder for its company",
          expectBefore: "42501",
          caller: "admin",
          sql: "with i as (insert into public.transcript_sources (company_id, scope, provider, folder_id, folder_name) values ('$company', 'company', 'google_drive', '_probe_connect', 'probe') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        // And the boundaries that must not move.
        {
          name: "company_admin touches ANOTHER company's source",
          caller: "other_admin",
          setup:
            "insert into public.transcript_sources (id, company_id, scope, provider, folder_id, folder_name) " +
            "values ('66666666-6666-4666-8666-666666666666', '$company', 'company', 'google_drive', '_probe_own', 'probe own');",
          sql: "with u as (update public.transcript_sources set status = 'paused' where id = '66666666-6666-4666-8666-666666666666' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "company_admin connects a folder for ANOTHER company",
          caller: "other_admin",
          sql: "with i as (insert into public.transcript_sources (company_id, scope, provider, folder_id, folder_name) values ('$company', 'company', 'google_drive', '_probe_connect', 'probe') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          name: "company_admin touches a SHARED-scope source",
          caller: "admin",
          setup:
            "insert into public.transcript_sources (id, company_id, scope, provider, folder_id, folder_name) " +
            "values ('55555555-5555-4555-8555-555555555555', null, 'shared', 'google_drive', '_probe_shared', 'probe shared');",
          sql: "with u as (update public.transcript_sources set status = 'paused' where id = '55555555-5555-4555-8555-555555555555' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          name: "team member pauses a source in their own company",
          caller: "member",
          setup:
            "insert into public.transcript_sources (id, company_id, scope, provider, folder_id, folder_name) " +
            "values ('66666666-6666-4666-8666-666666666666', '$company', 'company', 'google_drive', '_probe_own', 'probe own');",
          sql: "with u as (update public.transcript_sources set status = 'paused' where id = '66666666-6666-4666-8666-666666666666' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        // Aliases, same grant.
        {
          name: "company_admin registers an alias for its company",
          expectBefore: "42501",
          caller: "admin",
          sql: "with i as (insert into public.transcript_aliases (company_id, alias) values ('$company', '_probe_alias') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "company_admin registers an alias for ANOTHER company",
          caller: "other_admin",
          sql: "with i as (insert into public.transcript_aliases (company_id, alias) values ('$company', '_probe_alias') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        // Meeting routing: own company yes, unrouted no.
        {
          name: "company_admin re-routes a meeting already in its company",
          expectBefore: "0",
          caller: "admin",
          setup:
            "insert into public.meetings (id, company_id, provider_file_id, file_name, content_hash, transcript_text, status) " +
            "values ('77777777-7777-4777-8777-777777777777', '$company', '_probe_m', 'm.txt', '_h', 't', 'pending');",
          sql: "with u as (update public.meetings set status = 'pending' where id = '77777777-7777-4777-8777-777777777777' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin claims an UNROUTED meeting",
          caller: "admin",
          setup:
            "insert into public.meetings (id, company_id, provider_file_id, file_name, content_hash, transcript_text, status) " +
            "values ('44444444-4444-4444-8444-444444444444', null, '_probe_file', 'probe.txt', '_probe_hash', 'probe transcript', 'pending');",
          sql: "with u as (update public.meetings set company_id = '$company' where id = '44444444-4444-4444-8444-444444444444' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
      ],
    },
  },
  {
    n: "6a",
    tables: [
      "function_roles",
      "function_competencies",
      "function_decision_rights",
      "functional_areas",
      "role_description_documents",
      "role_description_versions",
    ],
    migration: "0182_f8_batch6a_hoist.sql",
    // Empty on the clone: no role description has ever been
    // published there, so without this the deleted-user control sees
    // zero and the check cannot run.
    // Empty on the clone: no role description has ever been
    // published there, so without this the deleted-user control sees
    // zero and the check cannot run.
    //
    // Since 0221 a version hangs off a role_descriptions row and
    // carries its own company_id, both NOT NULL, so the seed has to
    // create the parent first. Written to work either side of that
    // migration: the parent insert is a no-op on a schema without the
    // table, and the column list is chosen at runtime from what is
    // actually there.
    seedRows: {
      role_description_versions: `
        do $seed$
        declare fn record;
        begin
          select id, company_id, title into fn from public.functions limit 1;
          if fn.id is null then return; end if;

          if to_regclass('public.role_descriptions') is null then
            insert into public.role_description_versions
              (function_id, version_number, snapshot_document)
            values (fn.id, 1, '{}'::jsonb);
          else
            insert into public.role_descriptions (company_id, function_id, title)
            values (fn.company_id, fn.id, fn.title)
            on conflict do nothing;

            insert into public.role_description_versions
              (function_id, role_id, company_id, version_number, snapshot_document)
            select fn.id, rd.id, fn.company_id, 1, '{}'::jsonb
              from public.role_descriptions rd
             where rd.function_id = fn.id;
          end if;
        end
        $seed$;`,
    },
    indirectScope: {
      function_roles: {
        key: "id",
        rows:
          "select t.id as key, f.company_id from public.function_roles t " +
          "join public.functions f on f.id = t.function_id",
      },
      function_competencies: {
        key: "id",
        rows:
          "select t.id as key, f.company_id from public.function_competencies t " +
          "join public.functions f on f.id = t.function_id",
      },
      function_decision_rights: {
        key: "id",
        rows:
          "select t.id as key, f.company_id from public.function_decision_rights t " +
          "join public.functions f on f.id = t.function_id",
      },
      role_description_documents: {
        key: "id",
        rows:
          "select t.id as key, f.company_id from public.role_description_documents t " +
          "join public.functions f on f.id = t.function_id",
      },
      // Since 0221 the company is on the row, and reaching it by
      // joining function_id would drop every off-chart version —
      // the sweep would then report on a subset and look complete.
      // coalesce keeps the entry correct on a schema that predates
      // the column.
      role_description_versions: {
        key: "id",
        rows:
          // to_jsonb(t)->>'company_id' rather than t.company_id, so
          // this parses on a schema that predates the column and
          // yields null there instead of a syntax error. The left
          // join is what lets an off-chart row through at all.
          "select t.id as key, " +
          "coalesce((to_jsonb(t)->>'company_id')::uuid, f.company_id) as company_id " +
          "from public.role_description_versions t " +
          "left join public.functions f on f.id = t.function_id",
      },
    },
    writeProbes: {
      fixtures: `
        with c as (
          select co.id from public.companies co
           where exists (select 1 from public.profiles a
                          where a.role = 'company_admin' and a.status = 'active'
                            and a.company_id = co.id)
             and exists (select 1 from public.functions f where f.company_id = co.id)
           limit 1
        )
        select
          (select id from c) as company,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = (select id from c) limit 1) as admin,
          (select id from public.profiles where role = 'team_member'
             and status = 'active' and company_id = (select id from c) limit 1) as member,
          (select id from public.functions where company_id = (select id from c) limit 1) as fn,
          (select id from public.functions where company_id <> (select id from c) limit 1) as foreign_fn,
          (select id from public.functional_areas where company_id = (select id from c) limit 1) as area,
          (select id from public.functional_areas where company_id <> (select id from c) limit 1) as foreign_area,
          (select r.id from public.function_roles r join public.functions f on f.id = r.function_id
            where f.company_id = (select id from c) and r.is_default limit 1) as default_role,
          (select r.id from public.function_roles r join public.functions f on f.id = r.function_id
            where f.company_id = (select id from c) and not r.is_default limit 1) as normal_role,
          (select p.id from public.profiles p
             join public.guide_assignments ga on ga.guide_id = p.id
            where p.role = 'aims_guide' and p.status = 'active' limit 1) as guide,
          (select r.id from public.function_roles r
             join public.functions f on f.id = r.function_id
             join public.guide_assignments ga on ga.company_id = f.company_id
             join public.profiles p on p.id = ga.guide_id
            where p.role = 'aims_guide' and p.status = 'active'
              and r.is_default limit 1) as guide_default_role;`,
      probes: [
        {
          name: "company_admin adds a role to a function in its company",
          caller: "admin",
          sql: "with i as (insert into public.function_roles (function_id, title) values ('$fn', 'probe role') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "company_admin adds a role to another company's function",
          caller: "admin",
          sql: "with i as (insert into public.function_roles (function_id, title) values ('$foreign_fn', 'probe role') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          name: "team member adds a role to a function in their own company",
          caller: "member",
          sql: "with i as (insert into public.function_roles (function_id, title) values ('$fn', 'probe role') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        // The is_default guard: nobody edits a default role, admin or
        // not. It sits outside the tenant predicate and this batch
        // must not disturb it.
        {
          // No provenBy, but NOT because the rule admits nobody —
          // see the guide probe below, which is the control this one
          // needs and the reason the first version of this comment
          // was wrong. A system_admin is refused here too, so neither
          // admin role can serve as the control; the guide can, and
          // the fixture lookup proves the row exists.
          name: "company_admin edits a DEFAULT role on its own function",
          caller: "admin",
          sql: "with u as (update public.function_roles set title = 'edited' where id = '$default_role' returning id) select count(*)::int as n from u;",
          expect: "0",
        },
        {
          name: "company_admin edits a NON-default role on its own function",
          caller: "admin",
          setup:
            "insert into public.function_roles (id, function_id, title, is_default) " +
            "select '99999999-9999-4999-8999-999999999999', id, 'probe normal', false " +
            "from public.functions where id = '$fn';",
          sql: "with u as (update public.function_roles set title = 'edited' where id = '99999999-9999-4999-8999-999999999999' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        // RECORDED, NOT FIXED. The _guide mirrors carry no
        // is_default clause, so a guide edits and deletes default
        // roles that a system_admin cannot touch. That asymmetry is
        // live on the fleet today and 0182 preserves it exactly,
        // because this batch moves how a predicate is evaluated and
        // never who is admitted. Changing it is a semantic decision
        // and belongs in its own PR with its own measured before —
        // which this probe is.
        {
          name: "aims_guide edits a DEFAULT role in an assigned company",
          caller: "guide",
          sql: "with u as (update public.function_roles set title = 'probe edit' where id = '$guide_default_role' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin edits a functional area in its company",
          caller: "admin",
          sql: "with u as (update public.functional_areas set name = name where id = '$area' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin edits another company's functional area",
          caller: "admin",
          sql: "with u as (update public.functional_areas set name = name where id = '$foreign_area' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
      ],
    },
  },
  {
    n: "6b",
    tables: [
      "company_foundation",
      "foundation_items",
      "marketing_strategy",
      "marketing_snippets",
      "messaging_pillars",
      "scorecard_metrics",
      "scorecard_entries",
    ],
    migration: "0183_f8_batch6b_hoist.sql",
    // Both tables hold rows for exactly one company on the clone, so
    // isolation had nothing to deny until it was given something.
    isolationSeed: {
      marketing_strategy:
        "insert into public.marketing_strategy (company_id) " +
        "select co.id from public.companies co " +
        " where not exists (select 1 from public.marketing_strategy t where t.company_id = co.id) " +
        " order by co.id limit 1;",
      messaging_pillars:
        "insert into public.messaging_pillars (company_id, name) " +
        "select co.id, 'probe pillar' from public.companies co " +
        " where not exists (select 1 from public.messaging_pillars t where t.company_id = co.id) " +
        " order by co.id limit 1;",
    },
    writeProbes: {
      // Anchored on a functional area whose accountable person is a
      // PLAIN TEAM MEMBER.
      //
      // Half the accountable people on this clone are company_admins,
      // and the first version of this fixture picked one — so the
      // probes that were supposed to isolate the accountable branch
      // were passing through the admin branch instead, and reported a
      // delete as permitted that the accountable branch does not
      // permit. Same trap as batch 3's owner probes.
      fixtures: `
        with a as (
          select fa.id as area_id, fa.company_id, fa.accountable_id
            from public.functional_areas fa
            join public.profiles p on p.id = fa.accountable_id
           where p.role = 'team_member' and p.status = 'active'
             and exists (select 1 from public.scorecard_metrics m
                          where m.functional_area_id = fa.id)
           limit 1
        ), c as (select company_id from a)
        select
          (select company_id from c) as company,
          (select accountable_id from a) as accountable,
          (select m.id from public.scorecard_metrics m
            where m.functional_area_id = (select area_id from a) limit 1) as owned_metric,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = (select company_id from c) limit 1) as admin,

          (select id from public.scorecard_metrics
            where company_id <> (select company_id from c) limit 1) as foreign_metric,
          (select company_id from public.company_foundation
            where company_id = (select company_id from c) limit 1) as foundation,
          (select company_id from public.company_foundation
            where company_id <> (select company_id from c) limit 1) as foreign_foundation;`,
      probes: [
        {
          name: "company_admin edits its own company's foundation",
          caller: "admin",
          sql: "with u as (update public.company_foundation set updated_at = updated_at where company_id = '$foundation' returning company_id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin edits another company's foundation",
          caller: "admin",
          sql: "with u as (update public.company_foundation set updated_at = updated_at where company_id = '$foreign_foundation' returning company_id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        // The accountable branch: the person who owns a functional
        // area may record its numbers without admin rights anywhere.
        {
          name: "accountable person records an entry on their area's metric",
          caller: "accountable",
          sql: "with i as (insert into public.scorecard_entries (company_id, metric_id, week_ending, value_number) values ('$company', '$owned_metric', current_date, 1) returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          // Same caller, a metric on an area they do not own. The one
          // variable is accountability.
          // Self-provisioned: every functional area in these
          // companies has an accountable person, so a metric nobody
          // owns has to be made rather than found.
          name: "accountable person records an entry on a metric they do not own",
          caller: "accountable",
          setup:
            "insert into public.functional_areas (id, company_id, name) values " +
            "('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '$company', 'probe area'); " +
            "insert into public.scorecard_metrics (id, company_id, functional_area_id, name) values " +
            "('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '$company', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'probe metric');",
          sql: "with i as (insert into public.scorecard_entries (company_id, metric_id, week_ending, value_number) values ('$company', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', current_date, 1) returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          name: "accountable person records an entry for another company",
          caller: "accountable",
          sql: "with i as (insert into public.scorecard_entries (company_id, metric_id, week_ending, value_number) values ('$company', '$foreign_metric', current_date, 1) returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          // Recording is not removing: the delete policy carries no
          // accountable branch, so the same person is refused here.
          name: "accountable person deletes an entry on their own metric",
          caller: "accountable",
          setup:
            "insert into public.scorecard_entries (id, company_id, metric_id, week_ending, value_number) " +
            "values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '$company', '$owned_metric', current_date, 1);",
          sql: "with d as (delete from public.scorecard_entries where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' returning id) select count(*)::int as n from d;",
          expect: "0",
          provenBy: "admin",
        },
        {
          name: "company_admin edits a scorecard metric in its company",
          caller: "admin",
          sql: "with u as (update public.scorecard_metrics set updated_at = updated_at where id = '$owned_metric' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin edits another company's scorecard metric",
          caller: "admin",
          sql: "with u as (update public.scorecard_metrics set updated_at = updated_at where id = '$foreign_metric' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
      ],
    },
  },
  {
    n: "6c",
    tables: [
      "strengths_assessments",
      "strengths_items",
      "strengths_responses",
      "strengths_results",
      "strengths_teams",
      "strengths_team_members",
    ],
    migration: "0184_f8_batch6c_hoist.sql",
    // strengths_assessments allows a NULL company: a personal
    // assessment taken outside any company. None exist on the clone,
    // so hazard 1's case has to be given one.
    nullCompanyRows: {
      strengths_assessments:
        "insert into public.strengths_assessments (id, user_id, company_id) " +
        "select '22222222-3333-4444-8555-666666666666', p.id, null " +
        "from public.profiles p where p.company_id is not null limit 1;",
    },
    // No strengths team has ever been created on the clone, so both
    // team tables are empty and their controls could see nothing.
    seedRows: {
      strengths_teams:
        "insert into public.strengths_teams (id, company_id, name, mission_type) " +
        "select '11111111-2222-4333-8444-555555555555', co.id, 'probe team', 'general' " +
        "from public.companies co order by co.id limit 1;",
      strengths_team_members:
        "insert into public.strengths_teams (id, company_id, name, mission_type) " +
        "select '11111111-2222-4333-8444-555555555555', co.id, 'probe team', 'general' " +
        "from public.companies co order by co.id limit 1; " +
        "insert into public.strengths_team_members (team_id, profile_id) " +
        "select '11111111-2222-4333-8444-555555555555', p.id from public.profiles p " +
        "where p.company_id = (select co.id from public.companies co order by co.id limit 1) limit 1;",
    },
    indirectScope: {
      strengths_responses: {
        key: "id",
        rows:
          "select r.id as key, a.company_id from public.strengths_responses r " +
          "join public.strengths_assessments a on a.id = r.assessment_id",
      },
      strengths_results: {
        key: "id",
        rows:
          "select r.id as key, a.company_id from public.strengths_results r " +
          "join public.strengths_assessments a on a.id = r.assessment_id",
      },
      strengths_team_members: {
        key: "id",
        rows:
          "select m.id as key, t.company_id from public.strengths_team_members m " +
          "join public.strengths_teams t on t.id = m.team_id",
      },
      // The shared item bank: every caller sees the same rows and no
      // row belongs to a company at all.
      strengths_items: {
        key: "id",
        rows: "select id as key, null::uuid as company_id from public.strengths_items",
      },
    },
    writeProbes: {
      fixtures: `
        with a as (
          select sa.id, sa.user_id, sa.company_id
            from public.strengths_assessments sa
            join public.profiles p on p.id = sa.user_id
           where sa.company_id is not null and p.role = 'team_member'
             and p.status = 'active'
           limit 1
        )
        select
          (select company_id from a) as company,
          (select id from a) as own_assessment,
          (select user_id from a) as subject,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = (select company_id from a) limit 1) as admin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id <> (select company_id from a) limit 1) as other_admin,
          (select id from public.profiles where role = 'team_member' and status = 'active'
             and company_id = (select company_id from a)
             and id <> (select user_id from a) limit 1) as colleague,
          (select sa.id from public.strengths_assessments sa
            where sa.company_id is not null
              and sa.company_id <> (select company_id from a) limit 1) as foreign_assessment;`,
      probes: [
        // The owner rule: your own assessment is yours.
        {
          name: "subject updates their own assessment",
          caller: "subject",
          sql: "with u as (update public.strengths_assessments set status = status where id = '$own_assessment' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "a colleague updates someone else's assessment",
          caller: "colleague",
          sql: "with u as (update public.strengths_assessments set status = status where id = '$own_assessment' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "subject",
        },
        {
          // The update policy is owner-only: even the company's admin
          // is refused, which is why the control is the subject.
          name: "company_admin updates a member's assessment",
          caller: "admin",
          sql: "with u as (update public.strengths_assessments set status = status where id = '$own_assessment' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "subject",
        },
        {
          // Self-provisioned: the subject's existing assessment already
          // has an answer for every item, so a fresh one is made
          // rather than hunting an unanswered slot.
          name: "subject records a response on their own assessment",
          caller: "subject",
          setup:
            "insert into public.strengths_assessments (id, user_id, company_id, version) " +
            "values ('33333333-4444-4555-8666-777777777777', '$subject', '$company', 99);",
          sql: "with i as (insert into public.strengths_responses (assessment_id, item_id, value) select '33333333-4444-4555-8666-777777777777', id, 3 from public.strengths_items limit 1 returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "a colleague records a response on someone else's assessment",
          caller: "colleague",
          sql: "with i as (insert into public.strengths_responses (assessment_id, item_id, value) select '$own_assessment', i.id, 3 from public.strengths_items i where not exists (select 1 from public.strengths_responses r where r.assessment_id = '$own_assessment' and r.item_id = i.id) limit 1 returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          name: "company_admin creates a strengths team in its company",
          caller: "admin",
          sql: "with i as (insert into public.strengths_teams (company_id, name, mission_type) values ('$company', 'probe team', 'general') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "company_admin creates a strengths team in ANOTHER company",
          caller: "other_admin",
          sql: "with i as (insert into public.strengths_teams (company_id, name, mission_type) values ('$company', 'probe team', 'general') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
      ],
    },
  },
  {
    n: "6d",
    tables: [
      "classroom_categories",
      "classroom_tags",
      "classroom_lessons",
      "classroom_trainings",
    ],
    migration: "0185_f8_batch6d_hoist.sql",
    // No classroom tag has ever been created on the clone.
    seedRows: {
      classroom_tags:
        "insert into public.classroom_tags (name, slug) values ('probe tag', 'probe-tag');",
    },
    // Platform content: no table here has a company_id, so every row
    // belongs to everyone entitled to see it and to nobody in
    // particular. Tenant isolation is not the mechanism; entitlement
    // is, and the write probes are where that gets tested.
    indirectScope: {
      classroom_categories: { key: "id", rows: "select id as key, null::uuid as company_id from public.classroom_categories" },
      classroom_tags: { key: "id", rows: "select id as key, null::uuid as company_id from public.classroom_tags" },
      classroom_lessons: { key: "id", rows: "select id as key, null::uuid as company_id from public.classroom_lessons" },
      classroom_trainings: { key: "id", rows: "select id as key, null::uuid as company_id from public.classroom_trainings" },
    },
    writeProbes: {
      fixtures: `
        select
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select p.id from public.profiles p
             join public.company_features f on f.company_id = p.company_id
            where p.role = 'company_admin' and p.status = 'active'
              and f.feature = 'classroom' and f.enabled_at is not null limit 1) as entitled_admin,
          (select p.id from public.profiles p
             join public.company_features f on f.company_id = p.company_id
            where p.role = 'team_member' and p.status = 'active'
              and f.feature = 'classroom' and f.enabled_at is not null limit 1) as entitled_member,
          (select p.id from public.profiles p
            where p.role = 'team_member' and p.status = 'active'
              and p.company_id is not null
              and not exists (select 1 from public.company_features f
                               where f.company_id = p.company_id
                                 and f.feature = 'classroom'
                                 and f.enabled_at is not null) limit 1) as unentitled_member,
          (select id from public.classroom_lessons where published limit 1) as published_lesson;`,
      probes: [
        // Writes are platform-level: nobody but a system_admin, however
        // entitled their company is.
        {
          name: "system_admin creates a classroom category",
          caller: "sysadmin",
          sql: "with i as (insert into public.classroom_categories (name, slug) values ('probe category', 'probe-category') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "entitled company_admin creates a classroom category",
          caller: "entitled_admin",
          sql: "with i as (insert into public.classroom_categories (name, slug) values ('probe category', 'probe-category') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          name: "entitled company_admin edits a published lesson",
          caller: "entitled_admin",
          sql: "with u as (update public.classroom_lessons set updated_at = updated_at where id = '$published_lesson' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        // The entitlement gate, which is what this group's reads turn
        // on. An unpublished lesson is invisible to everyone but a
        // system_admin, so the published one is the fair comparison.
        {
          name: "entitled member can see a published lesson",
          caller: "entitled_member",
          sql: "select count(*)::int as n from public.classroom_lessons where id = '$published_lesson';",
          expect: "1",
        },
        {
          name: "UNENTITLED member cannot see the same published lesson",
          caller: "unentitled_member",
          sql: "select count(*)::int as n from public.classroom_lessons where id = '$published_lesson';",
          expect: "0",
          provenBy: "entitled_member",
        },
      ],
    },
  },
  {
    n: "6e",
    tables: [
      "issues",
      "dashboard_ai_briefs",
      "company_discipline_snapshots",
      "coaching_conversations",
      "coach_token_usage",
    ],
    migration: "0186_f8_batch6e_hoist.sql",
    // coach_token_usage carries a nullable company_id: platform-level
    // spend that belongs to no tenant. None exist on the clone.
    nullCompanyRows: {
      coach_token_usage:
        "insert into public.coach_token_usage (company_id, purpose, model) " +
        "values (null, 'other', 'claude-probe');",
    },
    indirectScope: {
      // Platform telemetry: no company_id, system_admin only.
      coach_token_usage: {
        key: "id",
        rows: "select id as key, null::uuid as company_id from public.coach_token_usage",
      },
      coaching_conversations: {
        key: "id",
        rows: "select id as key, company_id from public.coaching_conversations",
      },
    },
    writeProbes: {
      fixtures: `
        with c as (
          select co.id from public.companies co
           where exists (select 1 from public.profiles p
                          where p.company_id = co.id and p.role = 'company_admin'
                            and p.status = 'active')
             and exists (select 1 from public.profiles p
                          where p.company_id = co.id and p.role = 'team_member'
                            and p.status = 'active')
           limit 1
        )
        select
          (select id from c) as company,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = (select id from c) limit 1) as admin,
          (select id from public.profiles where role = 'team_member'
             and status = 'active' and company_id = (select id from c) limit 1) as member,
          (select id from public.profiles where role = 'team_member' and status = 'active'
             and company_id is not null and company_id <> (select id from c) limit 1) as outsider,
          (select id from public.issues where company_id = (select id from c) limit 1) as own_issue,
          (select id from public.issues where company_id <> (select id from c) limit 1) as foreign_issue;`,
      probes: [
        {
          name: "team member raises an issue in their own company",
          caller: "member",
          sql: "with i as (insert into public.issues (company_id, title, created_by) values ('$company', 'probe issue', '$member') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "team member raises an issue in ANOTHER company",
          caller: "outsider",
          sql: "with i as (insert into public.issues (company_id, title, created_by) values ('$company', 'probe issue', '$outsider') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          // issues_update_creator: the raiser may edit their own, and
          // issues_update_admin covers the company's admin. A member
          // who raised nothing is covered by neither.
          name: "team member edits an issue they did not raise",
          caller: "member",
          setup:
            "insert into public.issues (id, company_id, title, created_by) " +
            "select 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', '$company', 'probe issue', p.id " +
            "from public.profiles p where p.company_id = '$company' and p.id <> '$member' limit 1;",
          sql: "with u as (update public.issues set title = 'edited' where id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "admin",
        },
        {
          name: "company_admin edits any issue in its company",
          caller: "admin",
          sql: "with u as (update public.issues set title = title where id = '$own_issue' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin edits another company's issue",
          caller: "admin",
          sql: "with u as (update public.issues set title = title where id = '$foreign_issue' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        // dashboard_ai_briefs admits admins only, by an explicit role
        // list rather than the usual shape.
        {
          name: "company_admin writes a brief for its own company",
          caller: "admin",
          sql: "with i as (insert into public.dashboard_ai_briefs (company_id, brief_date, content) values ('$company', current_date, 'probe brief') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "team member writes a brief for their own company",
          caller: "member",
          sql: "with i as (insert into public.dashboard_ai_briefs (company_id, brief_date, content) values ('$company', current_date, 'probe brief') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        // Platform telemetry: nobody below system_admin reads it.
        {
          name: "company_admin reads coach token usage",
          caller: "admin",
          sql: "select count(*)::int as n from public.coach_token_usage;",
          expect: "0",
          provenBy: "sysadmin",
        },
      ],
    },
  },
  {
    n: "6f",
    tables: ["profiles", "guide_assignments", "company_feature_events"],
    migration: "0187_f8_batch6f_hoist.sql",
    // No seed: profiles.id is foreign-keyed to auth.users, so a
    // profile cannot be invented, and none is needed - every
    // system_admin and every aims_guide already has a NULL company.
    nullCompanyExclude: {
      // Everyone may read their own profile. See the type.
      profiles: "id <> (select auth.uid())",
    },
    indirectScope: {
      // Keyed (guide_id, company_id): no id column. The fourth table
      // this session where assuming one would have been wrong, after
      // company_features, csf_kpi_links and company_foundation.
      guide_assignments: {
        key: "(guide_id::text || ':' || company_id::text)",
        rows:
          "select (guide_id::text || ':' || company_id::text) as key, company_id " +
          "from public.guide_assignments",
      },
    },
    writeProbes: {
      fixtures: `
        with c as (
          select co.id from public.companies co
           where exists (select 1 from public.profiles p where p.company_id = co.id
                          and p.role = 'company_admin' and p.status = 'active')
             and exists (select 1 from public.profiles p where p.company_id = co.id
                          and p.role = 'team_member' and p.status = 'active')
           limit 1
        )
        select
          (select id from c) as company,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = (select id from c) limit 1) as admin,
          (select id from public.profiles where role = 'team_member'
             and status = 'active' and company_id = (select id from c) limit 1) as member,
          (select id from public.profiles where role = 'team_member' and status = 'active'
             and company_id = (select id from c)
             and id <> (select id from public.profiles where role = 'team_member'
                         and status = 'active' and company_id = (select id from c) limit 1)
           limit 1) as colleague,
          (select id from public.profiles where company_id is not null
             and company_id <> (select id from c) limit 1) as outsider;`,
      probes: [
        // profiles_update_self: you may edit yourself, and you may not
        // change what you ARE while doing it.
        {
          name: "member edits their own name",
          caller: "member",
          sql: "with u as (update public.profiles set full_name = full_name where id = '$member' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "member promotes THEMSELVES to system_admin",
          caller: "member",
          sql: "with u as (update public.profiles set role = 'system_admin' where id = '$member' returning id) select count(*)::int as n from u;",
          expect: "42501",
        },
        {
          name: "member moves THEMSELVES to another company",
          caller: "member",
          sql: "with u as (update public.profiles set company_id = null where id = '$member' returning id) select count(*)::int as n from u;",
          expect: "42501",
        },
        {
          name: "member edits a colleague",
          caller: "member",
          sql: "with u as (update public.profiles set full_name = full_name where id = '$colleague' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "admin",
        },
        // profiles_update_company_admin: its own company, not itself,
        // and not into a role it does not hold.
        {
          name: "company_admin edits a member of its company",
          caller: "admin",
          sql: "with u as (update public.profiles set full_name = full_name where id = '$member' returning id) select count(*)::int as n from u;",
          expect: "1",
        },
        {
          name: "company_admin promotes a member to system_admin",
          caller: "admin",
          sql: "with u as (update public.profiles set role = 'system_admin' where id = '$member' returning id) select count(*)::int as n from u;",
          expect: "42501",
        },
        {
          name: "company_admin edits someone in another company",
          caller: "admin",
          sql: "with u as (update public.profiles set full_name = full_name where id = '$outsider' returning id) select count(*)::int as n from u;",
          expect: "0",
          provenBy: "sysadmin",
        },
        {
          // Deletes a REAL colleague rather than a seeded one:
          // profiles.id is foreign-keyed to auth.users, so a probe
          // cannot invent a person. Rolled back with everything else.
          name: "company_admin deletes a member of its company",
          caller: "admin",
          sql: "with d as (delete from public.profiles where id = '$colleague' returning id) select count(*)::int as n from d;",
          expect: "1",
        },
        // guide_assignments: a guide sees their own rows, nobody else's.
        {
          name: "team member reads guide assignments",
          caller: "member",
          sql: "select count(*)::int as n from public.guide_assignments;",
          expect: "0",
          provenBy: "sysadmin",
        },
        // The entitlement history decision from 2026-09-13: company
        // admins stay without read on company_feature_events.
        {
          name: "company_admin reads entitlement history",
          caller: "admin",
          sql: "select count(*)::int as n from public.company_feature_events;",
          expect: "0",
          provenBy: "sysadmin",
        },
      ],
    },
  },
  {
    n: "us",
    tables: ["user_strengths"],
    migration: "0188_user_strengths_hoist.sql",
    // The judge cannot settle this one, and says so rather than being
    // widened until it agrees.
    //
    // afterPlanIsHoisted asks for auth_profile to be absent from the
    // plan or evaluated once. This predicate's third branch does a
    // per-row lookup into profiles, so the helper is evaluated a
    // CONSTANT number of times - 13 - rather than zero. On the
    // clone's four-row table 13 > 4 and the rule fires. The property
    // that matters is that the count does not grow with the table,
    // and that needs two scales to see:
    //
    //   before   4 rows -> loops=4      5000 rows -> loops=5000
    //   after    4 rows -> loops=13     5000 rows -> loops=13
    //
    // 92.6 ms to 2.8 ms at 5000 rows for a company member. A
    // system_admin short-circuits on the first branch and auth_profile
    // leaves their plan entirely, which the judge does accept.
    judgesHoist: false,
    indirectScope: {
      user_strengths: {
        key: "id",
        rows:
          "select u.id as key, p.company_id from public.user_strengths u " +
          "join public.profiles p on p.id = u.user_id",
      },
    },
    isolationSeed: {
      user_strengths:
        "insert into public.user_strengths (user_id, kind, label) " +
        "select p.id, 'strength', 'probe strength' from public.profiles p " +
        " where p.company_id is not null " +
        "   and p.company_id not in (select p2.company_id from public.user_strengths u " +
        "        join public.profiles p2 on p2.id = u.user_id where p2.company_id is not null) " +
        " order by p.company_id, p.id limit 1;",
    },
    writeProbes: {
      fixtures: `
        with c as (
          select co.id from public.companies co
           where exists (select 1 from public.profiles p where p.company_id = co.id
                          and p.role = 'company_admin' and p.status = 'active')
             and exists (select 1 from public.profiles p where p.company_id = co.id
                          and p.role = 'team_member' and p.status = 'active')
           limit 1
        )
        select
          (select id from c) as company,
          (select id from public.profiles where role = 'system_admin'
             and status = 'active' limit 1) as sysadmin,
          (select id from public.profiles where role = 'company_admin'
             and status = 'active' and company_id = (select id from c) limit 1) as admin,
          (select id from public.profiles where role = 'team_member'
             and status = 'active' and company_id = (select id from c) limit 1) as member,
          (select id from public.profiles where role = 'team_member' and status = 'active'
             and company_id = (select id from c)
             and id <> (select id from public.profiles where role = 'team_member'
                         and status = 'active' and company_id = (select id from c) limit 1)
           limit 1) as colleague,
          (select id from public.profiles where role = 'company_admin' and status = 'active'
             and company_id is not null and company_id <> (select id from c) limit 1) as other_admin;`,
      probes: [
        // The subject's own row: the branch that must survive for a
        // person to manage their own strengths.
        {
          name: "subject adds a strength to themselves",
          caller: "member",
          sql: "with i as (insert into public.user_strengths (user_id, kind, label) values ('$member', 'strength', 'probe') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          // SELECT admits any colleague; INSERT does not. A plain
          // team member may not write a colleague's strengths.
          name: "team member adds a strength to a COLLEAGUE",
          caller: "member",
          sql: "with i as (insert into public.user_strengths (user_id, kind, label) values ('$colleague', 'strength', 'probe') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          name: "company_admin adds a strength to a member of its company",
          caller: "admin",
          sql: "with i as (insert into public.user_strengths (user_id, kind, label) values ('$member', 'strength', 'probe') returning id) select count(*)::int as n from i;",
          expect: "1",
        },
        {
          name: "company_admin of ANOTHER company adds one",
          caller: "other_admin",
          sql: "with i as (insert into public.user_strengths (user_id, kind, label) values ('$member', 'strength', 'probe') returning id) select count(*)::int as n from i;",
          expect: "42501",
        },
        {
          // SELECT is wider than the write policies: a colleague can
          // READ what they cannot write. Both halves stated.
          name: "team member READS a colleague's strengths",
          caller: "member",
          setup:
            "insert into public.user_strengths (id, user_id, kind, label) " +
            "values ('12121212-1212-4121-8121-121212121212', '$colleague', 'strength', 'probe');",
          sql: "select count(*)::int as n from public.user_strengths where id = '12121212-1212-4121-8121-121212121212';",
          expect: "1",
        },
        {
          name: "team member reads a strength in ANOTHER company",
          caller: "member",
          setup:
            "insert into public.user_strengths (id, user_id, kind, label) " +
            "select '13131313-1313-4131-8131-131313131313', p.id, 'strength', 'probe' " +
            "from public.profiles p where p.company_id is not null " +
            "  and p.company_id <> '$company' limit 1;",
          sql: "select count(*)::int as n from public.user_strengths where id = '13131313-1313-4131-8131-131313131313';",
          expect: "0",
          provenBy: "sysadmin",
        },
      ],
    },
  },
];

// The company each row of a table belongs to, one row per row.
//
// No id column is assumed: company_features has none, and a helper
// that quietly requires one would take the batch that is already
// deployed with it.
export function companyOfRowSql(batch: Batch, table: string): string {
  const custom = batch.indirectScope?.[table];
  if (custom) return `select company_id from (${custom.rows}) t`;
  if (table === "companies") return "select id as company_id from public.companies";
  return `select company_id from public.${table}`;
}

// Candidate control callers, company-scoped ones first.
//
// A control has to be someone the table's READ policy actually
// admits. transcript_sources does not admit a plain team_member at
// all and the audit log admits nobody but system_admin, so the
// member-shaped control that worked for four batches reports zero on
// them — correctly, and uselessly. These are tried in order and the
// first that can actually see rows is used, which is stated in the
// result so nobody reads "control sees 4" as "a member sees 4".
export function controlCandidatesSql(batch: Batch, table: string): string {
  const rows = companyOfRowSql(batch, table);
  // Explicitly a few of each role rather than one ordered list with a
  // limit. The first version took the first twelve by rank and never
  // reached the system_admin, because the companies holding
  // transcript_sources have more than twelve team members between
  // them — so a table only a system_admin can read reported its
  // control as unable to read it.
  return (
    `with c as (select distinct company_id from (${rows}) t where company_id is not null) ` +
    `(select p.id, p.role, p.company_id, 1 as rank from public.profiles p ` +
    ` where p.status = 'active' and p.role = 'team_member' ` +
    `   and p.company_id in (select company_id from c) limit 4) ` +
    `union all ` +
    `(select p.id, p.role, p.company_id, 2 as rank from public.profiles p ` +
    ` where p.status = 'active' and p.role = 'company_admin' ` +
    `   and p.company_id in (select company_id from c) limit 4) ` +
    `union all ` +
    `(select p.id, p.role, p.company_id, 3 as rank from public.profiles p ` +
    ` where p.status = 'active' and p.role = 'system_admin' limit 1) ` +
    `order by rank;`
  );
}

// A control caller whose company actually has rows in THIS table.
//
// loadIdentities picks one member for the whole run, which is fine
// until a batch reaches a table that member's company has nothing in.
// Batch 4 did: success_measure_entries and csf_kpi_links both reported
// NOT PROVEN because the control saw zero, which is the harness
// working — a control that sees nothing controls nothing — and also a
// check that cannot run. So the control is chosen per table, the same
// way the other company is.
export function memberForTableSql(batch: Batch, table: string): string {
  return (
    `select p.id as member, p.company_id as company ` +
    `from public.profiles p ` +
    `where p.role = 'team_member' and p.status = 'active' ` +
    `and p.company_id is not null ` +
    `and p.company_id in (select company_id from (${companyOfRowSql(batch, table)}) t) ` +
    `limit 1;`
  );
}

// The other company has to HAVE rows, or "sees 0 of B" is not a
// denial.
//
// This is the deleted-user check's control, applied to isolation. The
// first version asserted own > 0 and other = 0 and called that a
// tenant boundary. On batch 2 the arbitrary "other company" held zero
// commitment_occurrences, so that half passed against an empty set
// and would have passed with every policy on the table dropped.
// Measured, not reasoned: the traversal returned other = 0 whichever
// way it was written, because there was nothing there to return.
export function otherCompanySql(batch: Batch, table: string, own: string): string {
  return (
    `select company_id as other, count(*)::int as n ` +
    `from (${companyOfRowSql(batch, table)}) t ` +
    `where company_id is not null and company_id <> '${own}' ` +
    `group by company_id order by count(*) desc limit 1;`
  );
}

// Direct tables name their column. A table with no company of its own
// has both scope sets materialised as postgres first, granted to the
// caller, and counted under the caller's policies — the traversal
// must not run as the caller, or the parent's policy would be doing
// the filtering the child's policy is supposed to be doing.
//
// Both halves are always reported, whichever path.
export function isolationSql(
  batch: Batch,
  table: string,
  own: string,
  other: string
): { setup: string; assertion: string } {
  const traversal = batch.indirectScope?.[table];
  if (!traversal) {
    const col = table === "companies" ? "id" : "company_id";
    return {
      setup: "",
      assertion:
        `select (select count(*) from public.${table} where ${col} = '${own}')::int as own, ` +
        `(select count(*) from public.${table} where ${col} = '${other}')::int as other_;`,
    };
  }
  return {
    setup:
      `create temp table _scope_own as select key from (${traversal.rows}) t where company_id = '${own}';\n` +
      `create temp table _scope_other as select key from (${traversal.rows}) t where company_id = '${other}';\n` +
      "grant select on _scope_own, _scope_other to authenticated;",
    assertion:
      `select (select count(*) from public.${table} where ${traversal.key} in (select key from _scope_own))::int as own, ` +
      `(select count(*) from public.${table} where ${traversal.key} in (select key from _scope_other))::int as other_;`,
  };
}

export function findBatch(n: string): Batch | null {
  return BATCHES.find((b) => b.n === n) ?? null;
}

// ---- The static check ------------------------------------------
//
// IS NOT DISTINCT FROM is forbidden in tenant-scoping policies. It
// turns deny into allow exactly where it matters: a caller with no
// company (every system_admin, every aims_guide) compared against a
// row with no company (an unrouted meeting) matches, and `=` does
// not. Hazard 1 demonstrates it.
//
// Enforced over LIVE policy text rather than migration text, because
// the two disagree: policies are dropped and recreated, and the file
// that last mentioned a policy is not necessarily the one that
// defines it now.
//
// Migration 0164 is a loaded precedent. Someone looking for house
// style finds a legitimate use of the idiom and copies it into a
// tenant comparison, where it is a hole. This check is what disarms
// that, which is why the allowlist names the one policy rather than
// the idiom being merely discouraged.
export const NOT_DISTINCT_ALLOWLIST: readonly string[] = [
  // A self-update that pins the caller's own company_id to the value
  // it already holds. For a system_admin both sides are legitimately
  // NULL, and `=` would make the row unwritable. Not a tenant
  // comparison: it compares the caller to themselves. See 0164.
  //
  // It is also this check's CANARY. It is the one policy known to use
  // the idiom, so if the matcher stops finding it, the matcher is
  // broken rather than the schema being clean. See canaryPresent
  // below.
  "profiles.profiles_update_self",
];

export type PolicyRow = {
  tablename: string;
  policyname: string;
  qual: string | null;
  with_check: string | null;
  // Present on the live query; optional so the pure matchers above can
  // still be unit-tested with hand-made rows that have no command.
  cmd?: string;
  // PERMISSIVE or RESTRICTIVE, where the query asks. A restrictive
  // policy only ever takes access away (0270's assistant rules are
  // all restrictive), so it can never be the write a matcher hunts.
  permissive?: string;
};

// MATCHES THE DEPARSED SPELLING, NOT THE ONE PEOPLE TYPE.
//
// Postgres does not store policy text. It stores a parse tree and
// renders it back, and `a is not distinct from b` comes out of
// pg_policies as `NOT (a IS DISTINCT FROM b)`. A matcher looking for
// the source spelling finds nothing on a live database, including the
// one policy known to use it, and reports a clean pass.
//
// That is not hypothetical: the first version of this check did
// exactly that and went green against a schema that contains the
// idiom. It was caught by the canary below, which is why the canary
// is part of the check and not a comment asking someone to be careful.
//
// So the matcher covers both spellings: `IS DISTINCT FROM` as
// deparsed, and `IS NOT DISTINCT FROM` as typed, since policy text
// also reaches this check from migration files during review. It
// catches the bare form too, which is equally wrong in a tenant
// predicate: `company_id IS DISTINCT FROM <caller>` admits every row
// belonging to somebody else.
const DISTINCT_FROM = /is\s+(?:not\s+)?distinct\s+from/i;

export function notDistinctMatches(rows: readonly PolicyRow[]): string[] {
  return rows
    .filter((r) => DISTINCT_FROM.test(`${r.qual ?? ""} ${r.with_check ?? ""}`))
    .map((r) => `${r.tablename}.${r.policyname}`);
}

export function notDistinctOffenders(rows: readonly PolicyRow[]): string[] {
  return notDistinctMatches(rows).filter(
    (name) => !NOT_DISTINCT_ALLOWLIST.includes(name)
  );
}

// True when at least one allowlisted policy was actually matched. A
// check that matches nothing at all cannot tell a clean schema from a
// broken matcher, and the allowlist is the only place we know the
// idiom is present on purpose.
export function canaryPresent(matches: readonly string[]): boolean {
  return NOT_DISTINCT_ALLOWLIST.some((name) => matches.includes(name));
}

// ---- Where portfolio_admin may WRITE ---------------------------
//
// THE RULE. portfolio_admin has instance-wide READ (0191, forty-nine
// policies) and a closed list of administrative writes on the
// CONTAINER (0192). The list is closed, which means the interesting
// question is not "does the grant work" but "has anything been added
// to it since". A write policy naming this role on any other table is
// a content grant, and a content grant is the one thing this role is
// defined by not having.
//
// Why a static check rather than a probe. A probe answers "can this
// role write to commitments TODAY", which is a question about the
// tables somebody thought to probe. This answers "does a write policy
// anywhere in the schema name this role", which is a question about
// the schema. The F8 series is full of tables nobody thought to
// check; sixty-four of them carry RLS.
//
// ---- WHAT THIS CHECK NO LONGER COVERS, AS OF 0199 ---------------
//
// It matches policies that NAME the role. From 0199 a portfolio admin
// can also reach a company's content through is_admin_for(), a
// function that never mentions `portfolio_admin` — so those writes
// are invisible here, and this check would keep passing while the
// boundary it describes stopped being true.
//
// A guard that passes while its claim is false is worse than no
// guard, because it is read as evidence. So the claim is narrowed:
// this check now says "no write policy NAMES the role outside the
// list", which is exactly what it tests, and the boundary that
// actually matters — what a portfolio admin can reach WITHOUT an
// assignment — is asserted at runtime by the permanent
// `portfolio-assignment-boundary` case. Neither is sufficient alone.
export const PORTFOLIO_WRITE_ALLOWLIST: readonly string[] = [
  // Item 4, added 0199. Their own assignment rows: which companies
  // they hold admin rights in. Container, not content — it is about
  // access to companies rather than anything a company produced,
  // which is the line the other four sit on. Self-assignable by
  // design (spec §1a decision 2); the policy's `ap.uid =
  // portfolio_admin_id` clause is what stops it assigning anybody
  // else, and that clause is probed rather than trusted.
  "portfolio_assignments",
  // Item 1: create a company. Item 2, half of it: settings, within
  // the column allowlist enforced by companies_restrict_admin_columns.
  "companies",
  // Item 2, the other half: feature flags, insert and delete.
  "company_features",
  // Item 3: invite users into company-scoped roles. INSERT only, and
  // the policy carries the role ceiling in SQL.
  "profiles",
  // Not one of the three. The role's own audit trail, which it writes
  // and cannot read, update or delete. Allowlisted because the
  // accountability layer would otherwise be the thing this check
  // fails on, and a check that fails on its own safeguard gets
  // switched off.
  "portfolio_admin_events",
];

// Matches the helper AND the bare string. A policy could name the role
// either way — `(select public.is_portfolio_admin())` is the idiom
// 0190 established, but `auth_role() = 'portfolio_admin'` would work
// just as well and would be just as much of a grant. A matcher that
// only knew the idiom would be blind to the spelling somebody reaches
// for when they are in a hurry, which is exactly when this goes wrong.
const PORTFOLIO_MENTION = /is_portfolio_admin|'portfolio_admin'/i;

export function portfolioWritePolicies(rows: readonly PolicyRow[]): string[] {
  return rows
    .filter((r) => (r.cmd ?? "SELECT").toUpperCase() !== "SELECT")
    .filter((r) => PORTFOLIO_MENTION.test(`${r.qual ?? ""} ${r.with_check ?? ""}`))
    .map((r) => `${r.tablename}.${r.policyname}`);
}

export function portfolioWriteOffenders(rows: readonly PolicyRow[]): string[] {
  return portfolioWritePolicies(rows).filter(
    (name) => !PORTFOLIO_WRITE_ALLOWLIST.includes(name.split(".")[0])
  );
}

// The deliberately wrong policy this check is proved against.
//
// Written onto a content table inside the probe transaction and rolled
// back with it. If the matcher does not report it, the matcher is
// broken and a clean live result means nothing — the same reasoning as
// the IS DISTINCT FROM canary, except that here the canary cannot be
// an existing policy, because the whole claim is that no such policy
// exists.
// SPELLED AS A BARE ROLE COMPARISON, not with the helper.
//
// Two reasons, and the second was found the hard way. The helper only
// exists once 0190 is applied, so a canary written with it CRASHES
// the whole harness on any schema where the role has not landed —
// which is every run that is not this batch, including the F8
// regression runs this migration has to pass. A check that takes the
// instrument down when the feature is absent is worse than no check.
//
// And it is the better canary regardless: the bare spelling is the
// one somebody reaches for in a hurry, so proving the matcher catches
// THAT proves the harder half.
const PORTFOLIO_CANARY_POLICY = `
create policy zz_portfolio_canary on public.commitments
for update to authenticated
using ((select public.auth_role()) = 'portfolio_admin')
with check ((select public.auth_role()) = 'portfolio_admin');`;

async function portfolioAllowlistCheck(
  run: Runner,
  pending: string
): Promise<BatchCheck> {
  const POLICY_QUERY = `
    select tablename, policyname, cmd, qual, with_check
      from pg_policies where schemaname = 'public'
     order by tablename, policyname;`;

  // Live, with the batch's migrations applied and rolled back so the
  // check reads the schema the PR is asking for.
  const live = await run<PolicyRow>(
    ["begin;", pending, POLICY_QUERY, "rollback;"].join("\n")
  );
  const granted = portfolioWritePolicies(live);
  const offenders = portfolioWriteOffenders(live);

  // The same measurement with one content-table write policy added.
  const canaryRows = await run<PolicyRow>(
    ["begin;", pending, PORTFOLIO_CANARY_POLICY, POLICY_QUERY, "rollback;"].join("\n")
  );
  const caught = portfolioWriteOffenders(canaryRows).includes(
    "commitments.zz_portfolio_canary"
  );

  // On a schema where the role has not landed yet there is nothing to
  // police, and saying so is the honest answer. The canary still has
  // to fire — the matcher is what is being vouched for, and it works
  // whether or not the role exists.
  if (granted.length === 0) {
    return {
      name: "static portfolio_admin write allowlist",
      before: "0 write policies name the role",
      after: caught
        ? "not applicable: portfolio_admin is not on this schema (matcher verified)"
        : "CHECK IS BROKEN: a deliberately wrong policy was NOT caught",
      ok: caught,
      detail: caught
        ? "nothing to police here, and the matcher still catches a planted grant"
        : "the matcher missed a planted content grant",
    };
  }

  const ok = offenders.length === 0 && caught;
  return {
    name: "static portfolio_admin write allowlist",
    before:
      `${granted.length} write policies name the role` +
      (granted.length > 0 ? ` (${granted.join(", ")})` : ""),
    after: !caught
      ? "CHECK IS BROKEN: a deliberately wrong policy on commitments was NOT caught"
      : offenders.length === 0
        ? `no write policy NAMES the role outside (${PORTFOLIO_WRITE_ALLOWLIST.join(", ")}); reach via is_admin_for() is asserted by the portfolio-assignment-boundary case, not here`
        : `OUTSIDE THE ALLOWLIST: ${offenders.join(", ")}`,
    ok,
    detail: !caught
      ? "the matcher missed a planted content grant, so it cannot vouch for the real ones"
      : offenders.length === 0
        ? "no write policy names portfolio_admin outside the container tables, and a planted content grant is caught. This does NOT say the role cannot reach content — assignment-derived reach is the boundary case's claim."
        : "portfolio_admin has a write policy on a table outside the closed list",
  };
}

// PERMANENT COVERAGE for coach_memories. Runs on every invocation,
// not on request, because a guard you have to remember to ask for is
// not a guard.
//
// Three claims, all negative, all of the kind that pass by accident:
//   1. No policy on the table names ANY role. The wall is "profile_id
//      = auth.uid()" and nothing else, so a role branch appearing
//      later is a visible, deliberate act rather than a line in a
//      larger migration.
//   2. UPDATE is not GRANTED to `authenticated`. An UPDATE policy is
//      now expected (0197, editing), and the distinction between the
//      two is the entire lesson of E8: the policy says which rows a
//      verb may touch, the grant says whether the verb runs at all.
//      Editing goes through update_coach_memory, a definer function
//      with no profile_id parameter, so the privilege stays revoked
//      and a direct UPDATE from the app is still refused with 42501.
//      The policy is required only because the table is FORCE ROW
//      LEVEL SECURITY, which subjects the definer's owner to policies
//      too — the same arrangement INSERT has had since 0194.
//   3. service_role cannot read it. Every other table in this schema
//      relies on RLS alone and 0004's own comment says why that is
//      enough there: "service_role bypasses RLS via GRANT anyway". On
//      THIS table that is not enough, because "system_admin cannot
//      read it" is worth nothing if any code holding the service key
//      can. BYPASSRLS bypasses policies, not GRANTs, so the table is
//      revoked from the role — and that is measured here rather than
//      reasoned about.
//
// Canary: a planted system_admin SELECT policy must be caught. If it
// is not, the matcher is broken and a clean result proves nothing.
const MEMORY_CANARY_POLICY = `
create policy zz_memory_canary on public.coach_memories
  for select to authenticated
  using (public.auth_role() = 'system_admin');`;

function memoryRoleOffenders(rows: readonly PolicyRow[]): string[] {
  const ROLES = /system_admin|company_admin|aims_guide|portfolio_admin/;
  return rows
    .filter((r) => r.tablename === "coach_memories")
    .filter((r) => ROLES.test(`${r.qual ?? ""} ${r.with_check ?? ""}`))
    .map((r) => `${r.tablename}.${r.policyname}`);
}

async function coachMemoryWallCheck(
  run: Runner,
  pending: string
): Promise<BatchCheck> {
  const POLICY_QUERY = `
    select tablename, policyname, cmd, qual, with_check
      from pg_policies where schemaname = 'public'
     order by tablename, policyname;`;

  const live = await run<PolicyRow>(
    ["begin;", pending, POLICY_QUERY, "rollback;"].join("\n")
  );
  const mine = live.filter((r) => r.tablename === "coach_memories");

  // Nothing to police until the table lands. The canary still has to
  // fire, because the matcher is the thing being vouched for.
  const canaryRows = await run<PolicyRow>(
    [
      "begin;",
      pending,
      mine.length > 0 ? MEMORY_CANARY_POLICY : "",
      POLICY_QUERY,
      "rollback;",
    ].join("\n")
  );
  const caught = memoryRoleOffenders(canaryRows).includes(
    "coach_memories.zz_memory_canary"
  );

  if (mine.length === 0) {
    return {
      name: "coach_memories access wall",
      before: "table not on this schema",
      after: "not applicable: coach_memories has not landed here yet",
      ok: true,
      detail:
        "nothing to police; the check activates with the table and the matcher is exercised the moment it does",
    };
  }

  const offenders = memoryRoleOffenders(live);
  // Expected as of 0197. Asserted PRESENT rather than merely
  // tolerated: without it the definer function is refused along with
  // everybody else, and editing fails in a way that looks like a bug
  // in the action rather than a missing policy.
  const hasUpdate = mine.some((r) => r.cmd === "UPDATE");

  // service_role, measured. `set local role` drops the superuser
  // connection into the role the app's service key would use.
  const [priv] = await run<{
    denied: boolean;
    no_update: boolean;
    no_insert: boolean;
  }>(
    [
      "begin;",
      pending,
      `select
         not has_table_privilege('service_role', 'public.coach_memories', 'select')
           as denied,
         not has_table_privilege('authenticated', 'public.coach_memories', 'update')
           as no_update,
         not has_table_privilege('authenticated', 'public.coach_memories', 'insert')
           as no_insert;`,
      "rollback;",
    ].join("\n")
  );
  const serviceDenied = priv?.denied === true;
  // The PRIVILEGE, not just the missing policy. Supabase's default
  // privileges grant ALL on every new table in public, so "no UPDATE
  // policy" and "cannot UPDATE" are different claims and the first
  // one shipped while the second was false.
  const noUpdatePriv = priv?.no_update === true;
  const noInsertPriv = priv?.no_insert === true;

  const ok =
    offenders.length === 0 &&
    hasUpdate &&
    serviceDenied &&
    noUpdatePriv &&
    noInsertPriv &&
    caught;
  const faults = [
    offenders.length > 0 ? `policies naming a role: ${offenders.join(", ")}` : null,
    hasUpdate ? null : "the UPDATE policy is missing; editing cannot work",
    noUpdatePriv ? null : "authenticated still HOLDS the UPDATE privilege",
    noInsertPriv ? null : "authenticated can INSERT directly, bypassing the write path",
    serviceDenied ? null : "service_role can still SELECT the table",
    caught ? null : "CHECK IS BROKEN: a planted system_admin policy was NOT caught",
  ].filter(Boolean);

  return {
    name: "coach_memories access wall",
    before: `${mine.length} policies on the table (${mine.map((r) => r.cmd).join(", ")})`,
    after:
      faults.length === 0
        ? "no role branch, no UPDATE or INSERT privilege, edit and write only via definer functions, service_role has no SELECT privilege"
        : faults.join(" | "),
    ok,
    detail:
      faults.length === 0
        ? "the subject is the only identity that can reach memory, and a planted system_admin policy is caught"
        : "the access wall does not hold",
  };
}

// PERMANENT COVERAGE for external_pull_log. Runs on every
// invocation, for the same reason the memory wall does: a guard you
// have to remember to ask for is not a guard.
//
// The batch above proves the wall held on the day it was built. This
// is what keeps it holding. Its claims are the ones a later migration
// could quietly undo without any test noticing:
//
//   1. NO UPDATE OR DELETE POLICY EXISTS. The table is a receipt.
//      A policy appearing here is the first step of making one
//      editable, and it should be a visible act rather than a line in
//      a larger migration.
//   2. authenticated holds no INSERT, UPDATE or DELETE PRIVILEGE.
//      Distinct from claim 1 and the entire lesson of E8: a policy
//      says which rows a verb may touch, a grant says whether the
//      verb runs at all, and the absence of a policy looks exactly
//      like the absence of a grant from the client (0 rows) while
//      only one of them refuses with an error.
//   3. service_role cannot write it either. BYPASSRLS bypasses
//      policies, not grants, so without this "the log is written by
//      the pull path" degrades to "the log is written by whatever
//      holds the service key".
//   4. service_role CAN still read it. Asserted rather than assumed,
//      because a later blanket revoke would break fleet tooling in a
//      way that looks like a query bug.
//
// Canary: a planted UPDATE policy must be caught. If it is not, the
// matcher is broken and a clean result proves nothing.
const PULL_LOG_CANARY_POLICY = `
create policy zz_pull_log_canary on public.external_pull_log
  for update to authenticated
  using (true);`;

export function pullLogMutationPolicies(rows: readonly PolicyRow[]): string[] {
  return rows
    .filter((r) => r.tablename === "external_pull_log")
    .filter((r) => r.permissive !== "RESTRICTIVE")
    .filter((r) => r.cmd === "UPDATE" || r.cmd === "DELETE" || r.cmd === "ALL")
    .map((r) => `${r.tablename}.${r.policyname} (${r.cmd})`);
}

async function externalPullLogCheck(
  run: Runner,
  pending: string
): Promise<BatchCheck> {
  const POLICY_QUERY = `
    select tablename, policyname, cmd, permissive, qual, with_check
      from pg_policies where schemaname = 'public'
     order by tablename, policyname;`;

  const live = await run<PolicyRow>(
    ["begin;", pending, POLICY_QUERY, "rollback;"].join("\n")
  );
  const mine = live.filter((r) => r.tablename === "external_pull_log");

  const canaryRows = await run<PolicyRow>(
    [
      "begin;",
      pending,
      mine.length > 0 ? PULL_LOG_CANARY_POLICY : "",
      POLICY_QUERY,
      "rollback;",
    ].join("\n")
  );
  const caught = pullLogMutationPolicies(canaryRows).includes(
    "external_pull_log.zz_pull_log_canary (UPDATE)"
  );

  if (mine.length === 0) {
    return {
      name: "external_pull_log append-only",
      before: "table not on this schema",
      after: "not applicable: external_pull_log has not landed here yet",
      ok: true,
      detail:
        "nothing to police; the check activates with the table and the matcher is exercised the moment it does",
    };
  }

  const offenders = pullLogMutationPolicies(mine);

  const [priv] = await run<{
    no_insert: boolean;
    no_update: boolean;
    no_delete: boolean;
    service_no_write: boolean;
    service_reads: boolean;
  }>(
    [
      "begin;",
      pending,
      `select
         not has_table_privilege('authenticated', 'public.external_pull_log', 'insert')
           as no_insert,
         not has_table_privilege('authenticated', 'public.external_pull_log', 'update')
           as no_update,
         not has_table_privilege('authenticated', 'public.external_pull_log', 'delete')
           as no_delete,
         not (
           has_table_privilege('service_role', 'public.external_pull_log', 'insert')
           or has_table_privilege('service_role', 'public.external_pull_log', 'update')
           or has_table_privilege('service_role', 'public.external_pull_log', 'delete')
         ) as service_no_write,
         has_table_privilege('service_role', 'public.external_pull_log', 'select')
           as service_reads;`,
      "rollback;",
    ].join("\n")
  );

  const faults = [
    offenders.length > 0
      ? `a mutation policy exists: ${offenders.join(", ")}`
      : null,
    priv?.no_insert ? null : "authenticated can INSERT directly, bypassing record_external_pull",
    priv?.no_update ? null : "authenticated still HOLDS the UPDATE privilege",
    priv?.no_delete ? null : "authenticated still HOLDS the DELETE privilege",
    priv?.service_no_write ? null : "service_role can write the log",
    priv?.service_reads ? null : "service_role has lost its SELECT, which breaks fleet tooling",
    caught ? null : "CHECK IS BROKEN: a planted UPDATE policy was NOT caught",
  ].filter(Boolean) as string[];

  return {
    name: "external_pull_log append-only",
    before: `${mine.length} policies on the table (${mine.map((r) => r.cmd).join(", ")})`,
    after:
      faults.length === 0
        ? "no UPDATE or DELETE policy, no write privilege for authenticated or service_role, reads intact"
        : faults.join(" | "),
    ok: faults.length === 0,
    detail:
      faults.length === 0
        ? "a pull receipt cannot be forged, edited or erased, and a planted UPDATE policy is caught"
        : "the append-only claim does not hold",
  };
}

// PERMANENT COVERAGE for the two write paths (0213).
//
// Phase 2 gave the scheduler a path into the same table a person's
// Pull now uses. Everything worth asserting about that is a NEGATIVE
// claim about one path or a POSITIVE control on the other, and both
// kinds pass by accident if nobody looks:
//
//   1. The scheduled path works at all. Without this control, every
//      refusal below is the refusal of a function that does nothing.
//   2. It writes NO ACTOR. A cron-written entry that carried a
//      person's id would put their name on a number they never saw.
//   3. It is IDEMPOTENT. A second run of the same week writes
//      nothing. This is what makes a double fire, a retry and a hand
//      re-trigger safe, and it is enforced in the database rather
//      than by the cron checking first.
//   4. It never overwrites a TYPED value. The rule phase 1 made a
//      database fact must survive a path phase 1 did not have.
//   5. A browser client cannot reach it. It skips the role check by
//      design, so authenticated must be refused at the grant.
//   6. The service key cannot reach the CALLER path, which is where
//      the role check lives.
//   7. Nobody at all can reach the inner function both wrappers
//      delegate to.
//
// Runs on every invocation rather than under --batch, for the reason
// every check here does: a guard you have to remember to ask for is
// not a guard.
async function externalMeasurePathsChecks(
  run: Runner,
  pending: string
): Promise<BatchCheck[]> {
  const [present] = await run<{ yes: boolean }>(
    ["begin;", pending,
     `select count(*) > 0 as yes from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname = 'record_external_pull_scheduled';`,
     "rollback;"].join("\n")
  );
  if (!present?.yes) {
    return [{
      name: "external measures write paths",
      before: "not on this schema",
      after: "not applicable: record_external_pull_scheduled has not landed here yet",
      ok: true,
      detail: "nothing to police; the check activates with the function",
    }];
  }

  const [fx] = await run<Record<string, string | null>>(`
    select m.id as measure, f.company_id as company,
      (select id from public.profiles where role = 'system_admin'
         and status = 'active' limit 1) as sysadmin
    from public.success_measures m
    join public.functions f on f.id = m.function_id
    order by m.id limit 1;`);
  const measure = fx?.measure;
  const sysadmin = fx?.sysadmin;
  if (!measure || !sysadmin) {
    return [{
      name: "external measures write paths",
      before: "not run",
      after: "not run",
      ok: false,
      detail: "NOT PROVEN: this clone has no measure or no system_admin, and a probe against a missing row reads like a denial",
    }];
  }

  const WEEK = "current_date - 21";
  const clear = `delete from public.success_measure_entries
                   where measure_id = '${measure}' and week_ending = ${WEEK};`;

  // As service_role, with no JWT at all. This is the cron's shape.
  const asService = (setup: string, stmt: string) =>
    ["begin;", pending, setup, "set local role service_role;", stmt, "rollback;"].join("\n");

  const attempt = async (sql: string): Promise<{ rows: Record<string, unknown>[]; code: string | null }> => {
    try {
      return { rows: await run<Record<string, unknown>>(sql), code: null };
    } catch (err) {
      const text = String((err as Error).message ?? err);
      const m = text.match(/ERROR:\s+([0-9A-Z]{5})/);
      return { rows: [], code: m ? m[1] : "ERROR" };
    }
  };

  const out: BatchCheck[] = [];
  const say = (name: string, before: string, after: string, ok: boolean, detail: string) =>
    out.push({ name, before, after, ok, detail });

  // ---- 1 + 2. The positive control, and the NULL actor ----------
  const wrote = await attempt(asService(
    clear,
    `select * from public.record_external_pull_scheduled(
       '${measure}', ${WEEK}, 'google_sheet', 'weekly', 'written', 777);
     select (count(*) filter (where value_number = 777 and origin = 'google_sheet'
             and entered_by is null))::int as n
       from public.success_measure_entries
      where measure_id = '${measure}' and week_ending = ${WEEK};`
  ));
  const wroteN = Number(wrote.rows?.[0]?.n ?? 0);
  say("scheduled path writes, with no actor",
      "n/a (new path)",
      wrote.code ? `refused with ${wrote.code}` : `${wroteN} entry with entered_by NULL`,
      wroteN === 1,
      wroteN === 1
        ? "the cron's path works and attributes the value to nobody, which is the truth"
        : "NOT PROVEN: the control failed, so every refusal below is the refusal of a function that does nothing");

  // ---- 3. Idempotent: the same number twice writes once --------
  const twice = await attempt(asService(
    clear,
    `select * from public.record_external_pull_scheduled(
       '${measure}', ${WEEK}, 'google_sheet', 'weekly', 'written', 777);
     select * from public.record_external_pull_scheduled(
       '${measure}', ${WEEK}, 'google_sheet', 'weekly', 'written', 777);
     select (select count(*)::int from public.success_measure_entries
              where measure_id = '${measure}' and week_ending = ${WEEK}
                and value_number = 777) as kept,
            (select count(*)::int from public.external_pull_log
              where measure_id = '${measure}' and week_ending = ${WEEK}
                and outcome = 'skipped_exists') as skipped;`
  ));
  const kept = Number(twice.rows?.[0]?.kept ?? 0);
  const skipped = Number(twice.rows?.[0]?.skipped ?? 0);
  say("a second scheduled run writes nothing",
      "n/a (new path)",
      twice.code ? `errored with ${twice.code}` : `first value kept: ${kept}, skipped_exists logged: ${skipped}`,
      kept === 1 && skipped === 1,
      kept === 1 && skipped === 1
        ? "a re-run leaves the week alone and says so, so a double fire and a retry are both safe"
        : "the scheduler is not idempotent");

  // ---- 3b. A changed number replaces the scheduler's own pull (0248)
  //
  // "Pull now" mid-week writes a running total; the scheduled pull after
  // the week closes has the week's number, and must not be refused for
  // finding the earlier pull (Benson, week ending 2026-09-25: 95,894
  // kept, 152,727 skipped, until 0248). Red before 0248: the second run
  // logs skipped_exists and 777 stays.
  const changed = await attempt(asService(
    clear,
    `select * from public.record_external_pull_scheduled(
       '${measure}', ${WEEK}, 'google_sheet', 'weekly', 'written', 777);
     select * from public.record_external_pull_scheduled(
       '${measure}', ${WEEK}, 'google_sheet', 'weekly', 'written', 999);
     select (select count(*)::int from public.success_measure_entries
              where measure_id = '${measure}' and week_ending = ${WEEK}
                and value_number = 999 and origin = 'google_sheet') as replaced,
            (select count(*)::int from public.external_pull_log
              where measure_id = '${measure}' and week_ending = ${WEEK}
                and outcome = 'written') as written;`
  ));
  const changedN = Number(changed.rows?.[0]?.replaced ?? 0);
  const changedWritten = Number(changed.rows?.[0]?.written ?? 0);
  say("a later scheduled run with a changed number replaces its own pull",
      "0213: the first pull was kept and the change skipped",
      changed.code ? `errored with ${changed.code}` : `replaced with the new number: ${changedN}, written logged: ${changedWritten}`,
      changedN === 1 && changedWritten === 2,
      changedN === 1 && changedWritten === 2
        ? "a mid-week pull no longer freezes the week: the closed week's number replaces it"
        : "THE SCHEDULER KEPT AN EARLIER PULL OVER A CHANGED SHEET (is 0248 applied?)");

  // ---- 4. A typed value survives -------------------------------
  const manual = await attempt(asService(
    `${clear}
     insert into public.success_measure_entries
       (measure_id, week_ending, value_number, entered_by, origin, pulled_at)
     values ('${measure}', ${WEEK}, 111, '${sysadmin}', null, null);`,
    `select * from public.record_external_pull_scheduled(
       '${measure}', ${WEEK}, 'google_sheet', 'weekly', 'written', 999);
     select (select count(*)::int from public.success_measure_entries
              where measure_id = '${measure}' and week_ending = ${WEEK}
                and value_number = 111 and origin is null) as survived,
            (select count(*)::int from public.external_pull_log
              where measure_id = '${measure}' and week_ending = ${WEEK}
                and outcome = 'skipped_manual_exists') as logged;`
  ));
  const survived = Number(manual.rows?.[0]?.survived ?? 0);
  const loggedManual = Number(manual.rows?.[0]?.logged ?? 0);
  say("the cron never overwrites a typed value",
      "n/a (new path)",
      manual.code ? `errored with ${manual.code}` : `typed value survived: ${survived}, skipped_manual_exists logged: ${loggedManual}`,
      survived === 1 && loggedManual === 1,
      survived === 1 && loggedManual === 1
        ? "manual-wins holds on the path phase 1 did not have, because it is enforced below both wrappers"
        : "a scheduled pull replaced a number a person typed");

  // ---- 7. The caller path DOES replace its own earlier pull -----
  // The one behaviour that differs by path, measured rather than
  // asserted in a comment. Without this the two paths could have
  // quietly converged and nothing would have noticed.
  const replaced = await attempt(
    asCaller(sysadmin, [pending, clear].join("\n"),
      `select * from public.record_external_pull(
         '${measure}', ${WEEK}, 'google_sheet', 'weekly', 'written', 777);
       select * from public.record_external_pull(
         '${measure}', ${WEEK}, 'google_sheet', 'weekly', 'written', 999);
       select count(*)::int as n from public.success_measure_entries
        where measure_id = '${measure}' and week_ending = ${WEEK}
          and value_number = 999;`)
  );
  const replacedN = Number(replaced.rows?.[0]?.n ?? 0);
  say("Pull now replaces its own earlier pull",
      "n/a (new path)",
      replaced.code ? `refused with ${replaced.code}` : `${replacedN} entry at the newer value`,
      replacedN === 1,
      replacedN === 1
        ? "a person asking for a fresh read gets one, which is the single behaviour that differs between the two paths"
        : "the caller path stopped refreshing its own value");

  // ---- 5 + 6 + 7. The refusals ---------------------------------
  const refusals: Array<[string, string, string]> = [
    ["a browser client cannot reach the scheduled path", "authenticated",
     `select * from public.record_external_pull_scheduled('${measure}', ${WEEK}, 'google_sheet', 'weekly', 'failed', null, 'x');`],
    ["the service key cannot reach the caller path", "service_role",
     `select * from public.record_external_pull('${measure}', ${WEEK}, 'google_sheet', 'weekly', 'failed', null, 'x');`],
  ];
  for (const [name, who, stmt] of refusals) {
    const r = await attempt(
      who === "service_role"
        ? asService("", stmt)
        : asCaller(sysadmin, pending, stmt)
    );
    const ok = r.code === "42501";
    say(name, "n/a (new path)",
        r.code ? `refused with ${r.code}` : "SUCCEEDED, which it must not",
        ok,
        ok
          ? "refused at the grant, which is an error rather than a silent zero"
          : "this path is reachable by a caller that must not have it");
  }

  // ---- The inner function's grant, measured as a GRANT ---------
  //
  // CALLING it and expecting a refusal was the first version of this
  // check, and it was broken in the way that matters: it passed even
  // after EXECUTE had been handed to authenticated, because the call
  // then failed at the TABLE privilege instead. A true refusal, for a
  // reason the check's own name does not claim. Caught by planting
  // the grant and watching this stay green.
  //
  // has_function_privilege answers the question the name asks, and
  // flips the moment somebody grants it.
  const SIG = "public._record_external_pull(uuid,date,text,text,text,numeric,text,jsonb,uuid,boolean)";
  const [grants] = await run<{ auth_denied: boolean; svc_denied: boolean }>(
    ["begin;", pending,
     // A function that does not exist (this schema predates the
     // signature) reads as not denied, so the check fails rather than
     // the run stopping.
     `select to_regprocedure('${SIG}') is not null
               and not has_function_privilege('authenticated', '${SIG}', 'execute') as auth_denied,
             to_regprocedure('${SIG}') is not null
               and not has_function_privilege('service_role', '${SIG}', 'execute') as svc_denied;`,
     "rollback;"].join("\n")
  );
  say("nobody holds EXECUTE on the inner function",
      "n/a (new path)",
      `authenticated denied: ${grants?.auth_denied === true}, service_role denied: ${grants?.svc_denied === true}`,
      grants?.auth_denied === true && grants?.svc_denied === true,
      grants?.auth_denied === true && grants?.svc_denied === true
        ? "both wrappers reach it as the owner; a third caller has to be granted it deliberately"
        : "a role holds EXECUTE on the function both wrappers delegate to, which is the path around every rule");

  return out;
}

// PERMANENT COVERAGE for roll_quarter (0214).
//
// Rolling closes a quarter, opens the next and moves the unfinished
// priorities into it. Three writes that must be one transaction,
// because every half-state is worse than not rolling: a company with
// no quarter, priorities orphaned in a closed one, or two quarters
// holding the same work.
//
// The claims, each with a control beside it:
//
//   1. It rolls. Without this, every assertion below is about a
//      function that does nothing.
//   2. Unfinished priorities MOVE. Same row, new quarter, so the
//      commitments pointing at them still point at them.
//   3. COMPLETE priorities stay behind, which is what keeps the
//      closed quarter an honest record of what the team landed.
//   4. It is ATOMIC. A duplicate label fails the insert, and the
//      quarter that was open must still be open afterwards.
//   5. A caller with no business in the company is refused.
// THE TARGET HISTORY HAS TO RECORD THE SCALE IT WAS JUDGED UNDER.
//
// Permanent, because the batch that would have carried it is spent:
// success_measure_targets landed with 0215, so its before/after pair
// has nowhere to stand. This runs against the deployed schema on
// every invocation instead.
//
// ---- WHY IT EXISTS ---------------------------------------------
//
// 0219 added value_scale to that table and said why: a target of 18
// means eighteen or eighteen million depending on it, and a past week
// has to keep the reading it was judged under. It then left
// record_measure_target() writing six columns, so the column it had
// just added defaulted to 'plain' on every row it wrote. 0220 fixed
// it, a day later, found by hand rather than by anything here.
//
// The batch's own probes could not have caught it. They assert that a
// row APPEARS and how it is DATED — never what it SAYS. A trigger
// writing the wrong scale passes every one of them.
//
// A wrong scale is not a visible failure either. Nothing errors; the
// week is simply judged against a number a million times too small,
// every cell goes red, and the page offers no explanation.
// WHO MAY POINT A MEASURE AT A SPREADSHEET.
//
// Widened 2026-09-20 from system_admin to whoever may author the
// measure: an admin of the company, an assigned guide, or the
// function's own Lead. The mapping is a column on success_measures
// (external_source), so nothing in the database changed — the gate
// that moved was an app-side one in actions.ts, stricter than the
// policy behind it.
//
// WHICH IS EXACTLY WHY THIS EXISTS. "The policy already covers it" is
// the sentence in front of most of docs/failure-modes.md. A widening
// justified by reading a policy, and never run as the role, is a
// claim rather than a boundary — failure mode E5. So each role writes
// for real, and an outsider is made to fail beside it: a run where
// everything passes and nothing was refused is measuring nothing.
async function externalSourceRoleChecks(
  run: Runner,
  pending: string
): Promise<BatchCheck[]> {
  const [fx] = await run<Record<string, string | null>>(`
    select m.id as measure, f.company_id as company,
      (select id from public.profiles where role = 'company_admin'
        and status = 'active' and company_id = f.company_id limit 1) as admin,
      (select p.id from public.profiles p
        where p.role = 'company_admin' and p.status = 'active'
          and p.company_id is not null and p.company_id <> f.company_id
        limit 1) as outsider,
      f.lead_id as lead,
      (select ga.guide_id from public.guide_assignments ga
        join public.profiles p on p.id = ga.guide_id
       where ga.company_id = f.company_id and p.role = 'aims_guide'
         and p.status = 'active' limit 1) as guide
      from public.success_measures m
      join public.functions f on f.id = m.function_id
     where m.archived = false and f.lead_id is not null
       and exists (select 1 from public.profiles p
                    where p.company_id = f.company_id
                      and p.role = 'company_admin' and p.status = 'active')
     order by m.id limit 1;`);

  if (!fx?.measure || !fx?.admin || !fx?.lead || !fx?.outsider) {
    return [{
      name: "external source · who may map",
      before: "not run",
      after: "not run",
      ok: true,
      detail: "no measure with a Lead and two companies' admins on this clone",
    }];
  }

  const MAPPING =
    `'{"connector":"google_sheet","kind":"snapshot","recipe":{"file_id":"probe","tab":"Sheet1","cell":"B7"}}'::jsonb`;

  // -1 when the write is refused for its SHAPE (a schema before 0258),
  // which fails the check rather than stopping the run.
  async function writesAs(sub: string): Promise<number> {
    try {
      const rows = await run<{ n: number }>(
        asCaller(
          sub,
          pending,
          `update public.success_measures set external_source = ${MAPPING}
            where id = '${fx.measure}'::uuid;
           select count(*)::int as n from public.success_measures
            where id = '${fx.measure}'::uuid
              and external_source #>> '{recipe,file_id}' = 'probe';`
        )
      );
      return rows[0]?.n ?? 0;
    } catch (err) {
      if (/external_source_shape/.test(String(err))) return -1;
      throw err;
    }
  }

  const byAdmin = await writesAs(fx.admin);
  const byLead = await writesAs(fx.lead);
  const byOutsider = await writesAs(fx.outsider);
  // The guide is named in the widening, so it is probed rather than
  // assumed — and reported as unprobed when this clone has nobody
  // assigned, instead of quietly counting as a pass.
  const byGuide = fx.guide ? await writesAs(fx.guide) : null;

  const ok =
    byAdmin === 1 &&
    byLead === 1 &&
    byOutsider === 0 &&
    (byGuide === null || byGuide === 1);
  return [{
    name: "external source · who may map",
    before: "app gate allowed system_admin only",
    after:
      `company_admin: ${byAdmin ? "wrote" : "refused"} | ` +
      `function Lead: ${byLead ? "wrote" : "refused"} | ` +
      `guide: ${byGuide === null ? "none assigned on this clone" : byGuide ? "wrote" : "refused"} | ` +
      `another company's admin: ${byOutsider ? "WROTE" : "refused"}`,
    ok,
    detail: ok
      ? byGuide === null
        ? "admin and Lead can, the outsider cannot; no guide assigned here to probe"
        : "all three who should can, and the outsider still cannot"
      : byOutsider
        ? "A MEASURE IS WRITABLE ACROSS TENANTS: the widening reached further than the company"
        : "the policy does not admit who the app now offers it to",
  }];
}

// Attribution on plan writes (0225).
//
// The column answers "who typed this row", and a field like that is
// worth nothing if the answer is whatever the client claimed. So the
// claim under test is not "the app sets it" — it is that the DATABASE
// sets it, and overrules a caller who says otherwise.
//
// Both halves matter and they fail differently. A trigger that only
// fills a null stamps correctly and is forgeable. One that always
// overwrites is unforgeable and destroys what the service role passes
// deliberately — the transcript pipeline attributing a commitment to
// the person who made it in the meeting. Only the pair says the
// trigger reads auth.uid() and branches on it.
async function planAttributionChecks(
  run: Runner,
  pending: string
): Promise<BatchCheck[]> {
  const [present] = await run<{ yes: boolean }>(
    ["begin;", pending,
     `select count(*) = 4 as yes from information_schema.columns
       where table_schema = 'public'
         and column_name = 'created_by'
         and table_name in ('priorities','annual_goals',
                            'strategic_focus_areas','commitments');`,
     "rollback;"].join("\n")
  );
  if (!present?.yes) {
    return [{
      name: "plan attribution · created_by",
      before: "not on this schema",
      after: "not applicable: created_by has not landed on all four yet",
      ok: true,
      detail: "nothing to police; the check activates with the columns",
    }];
  }

  // A real company_admin and a real focus area to hang a goal off.
  const [fx] = await run<Record<string, string | null>>(`
    select p.id as admin, p.company_id as company
      from public.profiles p
     where p.role = 'company_admin' and p.company_id is not null
     order by p.id limit 1;`);
  if (!fx?.admin || !fx.company) {
    return [{
      name: "plan attribution · created_by",
      before: "not run",
      after: "not run",
      ok: true,
      detail: "no company_admin on this clone to write as",
    }];
  }

  const somebodyElse = await run<{ id: string }>(`
    select p.id from public.profiles p
     where p.id <> '${fx.admin}'::uuid
     order by p.id limit 1;`);
  const other = somebodyElse[0]?.id ?? null;

  // Written as the admin, through RLS, exactly as the app writes.
  async function stampedAs(
    claimed: string | null
  ): Promise<string | null> {
    const column = claimed ? ", created_by" : "";
    const value = claimed ? `, '${claimed}'::uuid` : "";
    const rows = await run<{ who: string | null }>(
      asCaller(
        fx.admin!,
        pending,
        `insert into public.strategic_focus_areas
           (company_id, title${column})
         values ('${fx.company}'::uuid, 'harness attribution probe'${value});
         select created_by::text as who
           from public.strategic_focus_areas
          where title = 'harness attribution probe';`
      )
    );
    return rows[0]?.who ?? null;
  }

  const unstated = await stampedAs(null);
  const forged = other ? await stampedAs(other) : null;

  // Service role: auth.uid() is null, so an explicit value survives.
  // This is the transcript pipeline's path.
  const serviceRows = await run<{ who: string | null }>(
    ["begin;", pending,
     `insert into public.strategic_focus_areas (company_id, title, created_by)
      values ('${fx.company}'::uuid, 'harness service probe',
              ${other ? `'${other}'::uuid` : "null"});`,
     `select created_by::text as who from public.strategic_focus_areas
       where title = 'harness service probe';`,
     "rollback;"].join("\n")
  );
  const service = serviceRows[0]?.who ?? null;

  const stamps = unstated === fx.admin;
  const overrules = other === null || forged === fx.admin;
  const keepsService = other === null || service === other;
  const ok = stamps && overrules && keepsService;

  return [{
    name: "plan attribution · created_by",
    before: "no column: who wrote a priority was unrecoverable",
    after:
      `unstated: ${unstated === fx.admin ? "stamped the caller" : String(unstated)} | ` +
      `forged: ${other === null ? "no second profile to forge as" : forged === fx.admin ? "overruled" : "ACCEPTED THE LIE"} | ` +
      `service role: ${other === null ? "not probed" : service === other ? "kept the explicit value" : "clobbered it"}`,
    ok,
    detail: ok
      ? "the database attributes the row, refuses to be told otherwise, and still lets the service role speak for a person"
      : !stamps
        ? "an authenticated insert left created_by null: the trigger is not firing"
        : !overrules
          ? "A CLIENT CAN ATTRIBUTE ITS WRITE TO SOMEBODY ELSE"
          : "the trigger overwrote the service role's explicit author",
  }];
}

async function targetHistoryScaleChecks(
  run: Runner,
  pending: string
): Promise<BatchCheck[]> {
  const [present] = await run<{ yes: boolean }>(
    ["begin;", pending,
     `select count(*) > 0 as yes from information_schema.columns
       where table_schema = 'public'
         and table_name = 'success_measure_targets'
         and column_name = 'value_scale';`,
     "rollback;"].join("\n")
  );
  if (!present?.yes) {
    return [{
      name: "target history · scale",
      before: "not on this schema",
      after: "not applicable: value_scale has not landed here yet",
      ok: true,
      detail: "nothing to police; the check activates with the column",
    }];
  }

  const [fx] = await run<Record<string, string | null>>(`
    select m.id as measure
      from public.success_measures m
      join public.functions f on f.id = m.function_id
     where m.archived = false
     order by m.id limit 1;`);
  if (!fx?.measure) {
    return [{
      name: "target history · scale",
      before: "not run",
      after: "not run",
      ok: true,
      detail: "no measure on this clone to exercise the trigger against",
    }];
  }

  // Everything below writes, reads and rolls back in one transaction,
  // as postgres: the claim is about what the TRIGGER writes, not about
  // who may fire it, and RLS on that path is already probed elsewhere.
  async function scaleAfter(scale: string, type: string): Promise<string> {
    const rows = await run<{ s: string | null }>(
      ["begin;", pending,
       `update public.success_measures
           set target = '18', value_type = '${type}', value_scale = '${scale}'
         where id = '${fx.measure}'::uuid;`,
       `select value_scale as s from public.success_measure_targets
         where measure_id = '${fx.measure}'::uuid
         order by effective_from desc limit 1;`,
       "rollback;"].join("\n")
    );
    return rows[0]?.s ?? "(no row)";
  }

  const millions = await scaleAfter("millions", "currency");
  const plain = await scaleAfter("plain", "number");

  // BOTH, because either alone is worthless. "millions" passes on a
  // trigger that hard-codes millions; "plain" passes on the broken
  // one that hard-codes the default. Only the pair proves the trigger
  // read the measure.
  const ok = millions === "millions" && plain === "plain";
  return [{
    name: "target history · scale",
    before: "0219's trigger wrote 'plain' for both",
    after: `millions measure: ${millions} | plain measure: ${plain}`,
    ok,
    detail: ok
      ? "the row records the scale the measure is written in, both ways"
      : "THE HISTORY IS LYING ABOUT SCALE: a week will be judged against a target read at the wrong magnitude",
  }];
}

// 0341: a measure's direction is the measure's, not history. Every
// week is judged by the measure's current direction (judge.ts), so a
// change of direction alone must leave the history exactly as it was.
// The control is in the same transaction: a change of target on the
// same measure must still write. Without it, a trigger that wrote
// nothing at all would pass.
async function targetHistoryDirectionChecks(
  run: Runner,
  pending: string
): Promise<BatchCheck[]> {
  const [fx] = await run<Record<string, string | null>>(`
    select m.id as measure, m.target_direction as dir
      from public.success_measures m
      join public.functions f on f.id = m.function_id
     where m.archived = false
       and m.target_direction in ('higher_is_better', 'lower_is_better')
     order by m.id limit 1;`);
  if (!fx?.measure) {
    return [{
      name: "target history · direction",
      before: "not run",
      after: "not run",
      ok: false,
      detail: "NOT PROVEN: no measure with a direction on this clone",
    }];
  }
  const flipped =
    fx.dir === "higher_is_better" ? "lower_is_better" : "higher_is_better";
  // The history's whole shape, as one string: a row added, removed or
  // rewritten (a same-day change replaces rather than stacks) all
  // change it.
  const shape = `select coalesce(string_agg(
      effective_from || ':' || coalesce(target, '-') || ':' ||
      coalesce(target_direction, '-'), ',' order by effective_from), '')
      as s from public.success_measure_targets
     where measure_id = '${fx.measure}'::uuid`;
  const rows = await run<{ before: string; after: string; control: number }>(
    ["begin;", pending,
     `create temp table _dir_probe on commit drop as ${shape};`,
     `update public.success_measures set target_direction = '${flipped}'
       where id = '${fx.measure}'::uuid;`,
     `create temp table _dir_after on commit drop as ${shape};`,
     `update public.success_measures set target = '9182.5'
       where id = '${fx.measure}'::uuid;`,
     `select (select s from _dir_probe) as before,
             (select s from _dir_after) as after,
             (select count(*)::int from public.success_measure_targets
               where measure_id = '${fx.measure}'::uuid
                 and target = '9182.5') as control;`,
     "rollback;"].join("\n")
  );
  const r = rows[0];
  const unchanged = !!r && r.before === r.after;
  const control = r?.control === 1;
  const ok = unchanged && control;
  return [{
    name: "target history · direction",
    before: "0220's trigger wrote a row for a direction change, dating the correction",
    after:
      `direction flipped: history ${unchanged ? "unchanged" : "CHANGED"} | ` +
      `control, target changed: ${r?.control ?? 0} row (want 1)`,
    ok,
    detail: ok
      ? "a direction correction leaves the history alone, so every week is re-judged by it"
      : !control
        ? "NOT PROVEN: a target change wrote no row, so an unchanged history means nothing"
        : "A DIRECTION CHANGE WROTE HISTORY: earlier weeks keep the old direction's date",
  }];
}

async function rollQuarterChecks(
  run: Runner,
  pending: string
): Promise<BatchCheck[]> {
  const [present] = await run<{ yes: boolean }>(
    ["begin;", pending,
     `select count(*) > 0 as yes from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'roll_quarter';`,
     "rollback;"].join("\n")
  );
  if (!present?.yes) {
    return [{
      name: "roll_quarter",
      before: "not on this schema",
      after: "not applicable: roll_quarter has not landed here yet",
      ok: true,
      detail: "nothing to police; the check activates with the function",
    }];
  }

  // A company that has an open quarter with priorities in it, and an
  // admin of that company. Everything below is measured against real
  // rows rather than seeded ones where it can be.
  const [fx] = await run<Record<string, string | null>>(`
    select q.company_id as company, q.id as quarter, q.label as label,
      (select id from public.profiles where role = 'system_admin'
         and status = 'active' limit 1) as sysadmin,
      (select p.id from public.profiles p
        where p.role = 'company_admin' and p.status = 'active'
          and p.company_id is not null
          and p.company_id <> q.company_id limit 1) as outsider
      from public.quarters q
     where q.status = 'open'
       and exists (select 1 from public.priorities pr where pr.quarter_id = q.id)
     order by q.id limit 1;`);
  if (!fx?.company || !fx?.sysadmin) {
    return [{
      name: "roll_quarter",
      before: "not run",
      after: "not run",
      ok: false,
      detail: "NOT PROVEN: this clone has no open quarter holding priorities, so a zero here would not be evidence",
    }];
  }

  const attempt = async (sql: string) => {
    try {
      return { rows: await run<Record<string, unknown>>(sql), code: null as string | null };
    } catch (err) {
      const text = String((err as Error).message ?? err);
      const m = text.match(/ERROR:\s+([0-9A-Z]{5})/);
      return { rows: [] as Record<string, unknown>[], code: m ? m[1] : "ERROR" };
    }
  };

  const NEW_LABEL = "ZZ Harness Roll";
  const roll = `select * from public.roll_quarter('${fx.company}', '${NEW_LABEL}', current_date, current_date + 89);`;

  const out: BatchCheck[] = [];
  const say = (name: string, after: string, ok: boolean, detail: string) =>
    out.push({ name, before: "n/a (new function)", after, ok, detail });

  // ---- 1, 2, 3 in one transaction ------------------------------
  // The complete-priority count is taken BEFORE the roll as well as
  // after, and that is the difference between a check and a
  // decoration. Asserting only "0 unfinished left behind" passes just
  // as happily when the function moves EVERYTHING, complete included
  // — the exact bug that would quietly rewrite what a closed quarter
  // says the team landed. A count with nothing to compare against is
  // not evidence.
  const rolled = await attempt(
    asCaller(fx.sysadmin, pending,
      `-- One priority marked complete, so "completed work stays" has
       -- something to be true ABOUT. The clone's open quarters happen
       -- to hold none, and a check whose subject does not exist
       -- reports NOT PROVEN rather than passing — correctly, and
       -- uselessly. Seeded inside the rolled-back transaction like
       -- every other fixture here.
       update public.priorities set status = 'complete'
        where id = (select id from public.priorities
                     where quarter_id = '${fx.quarter}' order by id limit 1);
       create temp table _roll_before as
         select count(*)::int as complete_before
           from public.priorities
          where quarter_id = '${fx.quarter}' and status = 'complete';
       ${roll}
       select
         (select count(*)::int from public.quarters
           where company_id = '${fx.company}' and status = 'open'
             and label = '${NEW_LABEL}') as opened,
         (select count(*)::int from public.quarters
           where id = '${fx.quarter}' and status = 'closed') as closed,
         (select count(*)::int from public.priorities
           where quarter_id = '${fx.quarter}' and status <> 'complete') as left_behind,
         (select complete_before from _roll_before) as complete_before,
         (select count(*)::int from public.priorities
           where quarter_id = '${fx.quarter}' and status = 'complete') as complete_after;`)
  );
  const r = rolled.rows?.[0] ?? {};
  const opened = Number(r.opened ?? 0);
  const closed = Number(r.closed ?? 0);
  const leftBehind = Number(r.left_behind ?? -1);
  say("the roll closes one quarter and opens the next",
      rolled.code ? `refused with ${rolled.code}` : `opened ${opened}, closed ${closed}`,
      opened === 1 && closed === 1,
      opened === 1 && closed === 1
        ? "the control: everything below is about a function that demonstrably works"
        : "the roll did not happen, so nothing else here is evidence");
  say("no unfinished priority is left in the closed quarter",
      rolled.code ? `errored with ${rolled.code}` : `${leftBehind} left behind`,
      leftBehind === 0,
      leftBehind === 0
        ? "every priority that was not complete moved, which is the orphaning this ended"
        : "a priority was orphaned in the closed quarter");

  const completeBefore = Number(r.complete_before ?? 0);
  const completeAfter = Number(r.complete_after ?? -1);
  say("every COMPLETE priority stays in the quarter it was finished in",
      rolled.code
        ? `errored with ${rolled.code}`
        : `${completeBefore} before, ${completeAfter} after`,
      completeBefore > 0 && completeAfter === completeBefore,
      completeBefore === 0
        ? "NOT PROVEN: the fixture quarter holds no completed priority, so 'none moved' is a statement about an empty set"
        : completeAfter === completeBefore
          ? "the closed quarter still says what the team actually landed"
          : "completed work was dragged into the new quarter, rewriting what the closed one records");

  // ---- 4. Atomic ----------------------------------------------
  // A duplicate label fails the insert. If the close is not in the
  // same transaction, the quarter it closed stays closed and the
  // company is left with none.
  const atomic = await attempt(
    asCaller(fx.sysadmin, pending,
      `do $$ begin
         begin
           perform public.roll_quarter('${fx.company}', '${(fx.label ?? "").replace(/'/g, "''")}', current_date, current_date + 89);
         exception when others then null;
         end;
       end $$;
       select (select count(*)::int from public.quarters
                where id = '${fx.quarter}' and status = 'open') as still_open;`)
  );
  const stillOpen = Number(atomic.rows?.[0]?.still_open ?? 0);
  say("a failed roll leaves the old quarter open",
      atomic.code ? `errored with ${atomic.code}` : `old quarter still open: ${stillOpen}`,
      stillOpen === 1,
      stillOpen === 1
        ? "the close and the insert are one transaction, so a duplicate label costs nothing"
        : "the close survived a failed insert, leaving the company with no open quarter");

  // ---- 5. The refusal ------------------------------------------
  if (fx.outsider) {
    const refused = await attempt(asCaller(fx.outsider, pending, roll));
    say("an admin of another company cannot roll this one",
        refused.code ? `refused with ${refused.code}` : "SUCCEEDED, which it must not",
        refused.code === "42501",
        refused.code === "42501"
          ? "refused at the function's own check, which is an error rather than a silent no-op"
          : "a company_admin rolled a quarter in a company they do not administer");
  } else {
    say("an admin of another company cannot roll this one",
        "not run",
        false,
        "NOT PROVEN: this clone has no company_admin outside the fixture company");
  }

  return out;
}

async function staticCheck(run: Runner): Promise<BatchCheck> {
  const rows = await run<PolicyRow>(`
    select tablename, policyname, qual, with_check
      from pg_policies where schemaname = 'public'
     order by tablename, policyname;`);
  const matches = notDistinctMatches(rows);
  const offenders = notDistinctOffenders(rows);
  const canary = canaryPresent(matches);
  const ok = offenders.length === 0 && canary;
  return {
    name: "static IS DISTINCT FROM",
    before: `${rows.length} live policies, ${matches.length} use the idiom`,
    after: !canary
      ? "CHECK IS BROKEN: matched no allowlisted policy"
      : offenders.length === 0
        ? `all ${matches.length} allowlisted (${matches.join(", ")})`
        : `NOT allowlisted: ${offenders.join(", ")}`,
    ok,
    detail: !canary
      ? "the one policy known to use the idiom was not matched, so a clean result proves nothing"
      : offenders.length === 0
        ? "no tenant-scoping policy compares with IS DISTINCT FROM"
        : "a policy outside the allowlist compares with IS DISTINCT FROM",
  };
}

// ---- Batch acceptance ------------------------------------------
//
// Everything below runs against the REAL tables in the batch, as real
// callers, with the batch's migration applied inside the transaction
// and rolled back after. The before/after pair is the point: a check
// that only ever sees the rewritten policies cannot tell you whether
// it would have caught the old ones failing.
export type BatchCheck = {
  name: string;
  before: string;
  after: string;
  ok: boolean;
  detail: string;
};

export function batchSummaryLines(
  checks: readonly BatchCheck[],
  label: string
): string[] {
  const lines = ["", `  ${label}`, ""];
  for (const c of checks) {
    lines.push(
      `  ${(c.ok ? "PASS" : "FAIL").padEnd(6)}${c.name.padEnd(64)}${c.detail}`
    );
    lines.push(`  ${"".padEnd(6)}${"".padEnd(64)}before: ${c.before}`);
    lines.push(`  ${"".padEnd(6)}${"".padEnd(64)}after:  ${c.after}`);
  }
  const failed = checks.filter((c) => !c.ok).length;
  lines.push("");
  lines.push(
    `  ${checks.length} check${checks.length === 1 ? "" : "s"}: ` +
      `${checks.length - failed} pass, ${failed} fail`
  );
  lines.push("");
  return lines;
}

// One file, or several separated by commas.
//
// Every F8 batch was a single migration. The portfolio_admin batch is
// three — role, reads, writes — because the read surface is fifty
// policies of mechanical shape and the write surface is six that each
// need reading carefully, and a reviewer should not have to find the
// second inside the first. They land together and are measured
// together, which is what makes them one batch.
function migrationSql(batch: Batch): string {
  return batch.migration
    .split(",")
    .map((f) => readFileSync(`supabase/migrations/${f.trim()}`, "utf8"))
    .join("\n");
}

// As the connection's own role, with no JWT. postgres owns these
// tables and bypasses RLS, so its plan carries no policy filter at
// all — that is the baseline the other two are read against, not a
// tenant check.
// A query against a table the batch CREATES, with the batch's
// migration applied inside a transaction and rolled back with it.
//
// Needed because every "which caller can read this" query here runs
// against the live schema, where a new table does not exist yet — not
// empty, ABSENT, so the query errors rather than returning nothing.
// coach_memories dodged this by declaring itself personScoped, which
// replaces those queries wholesale; a new table that IS company-
// scoped has no such escape and would take the whole batch down with
// a "relation does not exist".
//
// Rolled back like everything else here, so the clone is untouched.
function scopedQuery(batch: Batch, table: string, sql: string): string {
  if (!(batch.newTables ?? []).includes(table)) return sql;
  return ["begin;", migrationSql(batch), sql, "rollback;"].join("\n");
}

function asPostgres(setup: string, assertion: string): string {
  return ["begin;", setup, assertion, "rollback;"].join("\n");
}

// A deleted user's still-valid JWT: a `sub` that matches no profiles
// row. auth_profile() returns zero rows, so the exists form is false
// and the hoisted form is NULL. Both deny, and the point of asserting
// it per table is that NULL only stays a denial while nothing
// composes it with a coalesce, a negation, or a NULL branch beside a
// non-NULL one.
//
// The control matters as much as the assertion. Zero rows for a
// deleted user proves nothing on its own: a table the caller could
// never read, or a table with no rows, returns zero too. So every
// table reports what an ordinary member of a real company sees
// through the same policies, and the check fails as NOT PROVEN if
// that control is also zero.
async function deletedUserChecks(
  run: Runner,
  ids: Identities,
  batch: Batch
): Promise<BatchCheck[]> {
  const sql = migrationSql(batch);
  const out: BatchCheck[] = [];
  for (const table of batch.tables) {
    const count = "select (select count(*) from public." + table + ")::int as n;";
    const person = batch.personScoped?.[table];
    // A control the table's read policy actually admits. Person-scoped
    // tables name their own; everything else derives one from the
    // companies holding rows.
    const candidates = person
      ? await run<{ id: string; role: string }>(
          ["begin;", sql, person.control, "rollback;"].join("\n")
        )
      : await run<{ id: string; role: string }>(
          scopedQuery(batch, table, controlCandidatesSql(batch, table))
        );
    // If the batch knows how to make a row here, use it: a table that
    // happens to be empty on this clone would otherwise report every
    // caller as unable to read it, which proves nothing either way.
    const seed = person
      ? person.seed.replaceAll("$caller", candidates[0]?.id ?? "")
      : (batch.seedRows?.[table] ?? batch.nullCompanyRows?.[table] ?? "");
    const withSeed = [sql, seed].filter(Boolean).join("\n");
    let control = { n: 0 };
    let controlRole = "none";
    for (const candidate of candidates) {
      const [seen] = await run<{ n: number }>(
        asCaller(candidate.id, withSeed, count)
      );
      if (seen.n > 0) {
        control = seen;
        controlRole = candidate.role;
        break;
      }
    }
    const isNew = batch.newTables?.includes(table) ?? false;
    const [before] = isNew
      ? [{ n: 0 }]
      : await run<{ n: number }>(asCaller(ids.nobody, seed, count));
    const [after] = await run<{ n: number }>(asCaller(ids.nobody, withSeed, count));
    const proven = control.n > 0;
    const ok = before.n === 0 && after.n === 0 && proven;
    out.push({
      name: `deleted user · ${table}`,
      before: isNew ? "table did not exist" : `${before.n} row(s)`,
      after: `${after.n} row(s), control ${controlRole} sees ${control.n}`,
      ok,
      detail: ok
        ? "denied before and after, and the control caller can read the table"
        : !proven
          ? "NOT PROVEN: the control caller also sees 0 rows, so this zero is not evidence"
          : "a caller with no profile row can read this table",
    });
  }
  return out;
}

// Isolation acceptance, per batch rather than once at the end: a
// member of company A cannot read company B's rows through the
// rewritten policies, asserted with a real JWT against the real
// table.
//
// Both halves are reported. "Sees 0 of B" is only meaningful beside
// "sees N of A" through the same policy in the same transaction: a
// policy that denies everything satisfies the first and is a broken
// tenant boundary, not a working one.
async function isolationChecks(
  run: Runner,
  ids: Identities,
  batch: Batch
): Promise<BatchCheck[]> {
  const sql = migrationSql(batch);
  const out: BatchCheck[] = [];
  for (const table of batch.tables) {
    // A person-scoped table has no tenant boundary to test. Reported
    // as not applicable rather than passed: a green from a check that
    // did not ask its question reads exactly like a green from one
    // that did, and only one of them is evidence.
    if (batch.personScoped?.[table]) {
      out.push({
        name: `isolation · ${table}`,
        before: "n/a",
        after: "not applicable: person-scoped, no company_id and no tenant read path",
        ok: true,
        detail:
          "tenant isolation is not the mechanism protecting this table; the access wall is, and the write probes assert it caller by caller",
      });
      continue;
    }
    // Chosen per table rather than once, because "another company"
    // is only useful if it has rows in THIS table.
    // Isolation needs a COMPANY-SCOPED reader: "sees 0 of B" means
    // nothing said by a system_admin, who is admitted to everything.
    // Where no such role may read the table at all — the audit log is
    // system_admin only — tenant isolation is not the mechanism
    // protecting it, and the case says so instead of failing.
    const isNew = batch.newTables?.includes(table) ?? false;
    // A table the batch creates has no rows on the live schema, so the
    // candidate query has to see the migration AND the batch's seed:
    // otherwise there is nobody whose company holds a row and the case
    // reports "does not apply" — a green from a check that never asked
    // its question.
    const seedForScope = batch.seedRows?.[table] ?? "";
    const candidates = (
      await run<{ id: string; role: string; company_id: string | null }>(
        isNew
          ? [
              "begin;",
              migrationSql(batch),
              seedForScope,
              controlCandidatesSql(batch, table),
              "rollback;",
            ].join("\n")
          : controlCandidatesSql(batch, table)
      )
    ).filter((c) => c.role !== "system_admin" && c.company_id);
    let caller: string | null = null;
    let callerCompany: string | null = null;
    let callerRole = "none";
    for (const candidate of candidates) {
      const probe = `select (select count(*) from public.${table})::int as n;`;
      const [seen] = await run<{ n: number }>(
        asCaller(candidate.id, [sql, seedForScope].filter(Boolean).join("\n"), probe)
      );
      if (seen.n > 0) {
        caller = candidate.id;
        callerCompany = candidate.company_id;
        callerRole = candidate.role;
        break;
      }
    }
    if (!caller || !callerCompany) {
      out.push({
        name: `isolation · ${table}`,
        before: "does not apply",
        after: "does not apply",
        ok: true,
        detail:
          "no company-scoped role may read this table, so tenant isolation " +
          "is not what protects it — see the deleted-user and nullable cases",
      });
      continue;
    }
    // A sparse table gets its second tenant made rather than found.
    // The seed runs inside a rolled-back transaction for the pick and
    // again inside the measurement; being deterministic is what makes
    // those the same company.
    const isoSeed = [seedForScope, batch.isolationSeed?.[table] ?? ""]
      .filter(Boolean)
      .join("\n");
    const pickSql = otherCompanySql(batch, table, callerCompany);
    const [pick] = await run<{ other: string | null; n: number }>(
      isoSeed
        ? ["begin;", sql, isoSeed, pickSql, "rollback;"].join("\n")
        : scopedQuery(batch, table, pickSql)
    );
    if (!pick?.other) {
      out.push({
        name: `isolation · ${table}`,
        before: "not run",
        after: "not run",
        ok: false,
        detail:
          "NOT PROVEN: no company other than the caller's has any row in " +
          "this table, so there is nothing a denial could be denying",
      });
      continue;
    }
    const { setup, assertion: counts } = isolationSql(
      batch,
      table,
      callerCompany,
      pick.other
    );
    // No before side for a table that did not exist. Reported as that
    // rather than as a pass: "0 of the other company" measured
    // against a missing table is not a denial, and the two must not
    // read alike.
    const [before] = isNew
      ? [{ own: 0, other_: 0 }]
      : await run<{ own: number; other_: number }>(
          asCaller(caller, [isoSeed, setup].filter(Boolean).join("\n"), counts)
        );
    const [after] = await run<{ own: number; other_: number }>(
      asCaller(caller, [sql, isoSeed, setup].filter(Boolean).join("\n"), counts)
    );
    const ok =
      after.other_ === 0 && after.own > 0 && (isNew || before.other_ === 0);
    out.push({
      name: `isolation · ${table}`,
      before: isNew
        ? "table did not exist"
        : `own ${before.own}, other ${before.other_}`,
      after: `own ${after.own}, other ${after.other_} (of ${pick.n} that exist)`,
      ok,
      detail: ok
        ? `${callerRole} reads its own company, denied the other's ${pick.n}`
        : after.own === 0
          ? "NOT PROVEN: the caller sees none of its OWN company either, so the denial is not evidence"
          : "a member of one company can read another company's rows",
    });
  }
  return out;
}

// Hazard 1 applies only where a company_id can be NULL on BOTH sides.
// Reported rather than skipped: a batch with no nullable column has
// to say so, because "the case did not run" and "the case passed"
// look identical in a summary that omits it.
async function nullableCompanyChecks(
  run: Runner,
  ids: Identities,
  batch: Batch
): Promise<BatchCheck[]> {
  const cols = await run<{ table_name: string; column_name: string }>(`
    select table_name, column_name
      from information_schema.columns
     where table_schema = 'public'
       and table_name in (${batch.tables.map((t) => `'${t}'`).join(",")})
       and column_name = 'company_id'
       and is_nullable = 'YES'
     order by table_name;`);

  if (cols.length === 0) {
    return [
      {
        name: "nullable company_id",
        before: `${batch.tables.length} tables in the batch`,
        after: "0 carry a nullable company_id",
        ok: true,
        detail:
          "the case does not apply to this batch: no NULL-to-NULL pair can exist",
      },
    ];
  }

  const sql = migrationSql(batch);
  const out: BatchCheck[] = [];

  // The caller must have no company AND no privilege. ids.noCompany is
  // whichever company-less profile the run found first, and on this
  // fleet that is a system_admin — who is SUPPOSED to see an unrouted
  // meeting, so asserting zero of them would be asserting a bug. An
  // aims_guide is the honest caller: no company, and admitted to a row
  // only through is_guide_for(company_id), which is false when that
  // company_id is NULL.
  const [guide] = await run<{ id: string | null }>(
    `select id from public.profiles
      where role = 'aims_guide' and status = 'active'
        and company_id is null limit 1;`
  );

  for (const { table_name: table } of cols) {
    const exclude = batch.nullCompanyExclude?.[table];
    const count =
      `select (select count(*) from public.${table} where company_id is null` +
      (exclude ? ` and (${exclude})` : "") +
      `)::int as n;`;
    const seed = batch.nullCompanyRows?.[table];

    if (!guide?.id) {
      out.push({
        name: `nullable company_id · ${table}`,
        before: "not run",
        after: "not run",
        ok: false,
        detail:
          "NOT PROVEN: this clone has no company-less aims_guide, and a " +
          "system_admin is admitted to these rows on purpose",
      });
      continue;
    }
    const withSeed = [sql, seed].filter(Boolean).join("\n");
    const [before] = await run<{ n: number }>(
      asCaller(guide.id, seed ?? "", count)
    );
    const [after] = await run<{ n: number }>(
      asCaller(guide.id, withSeed, count)
    );
    // The control: the row is really there and someone can see it.
    const [control] = await run<{ n: number }>(
      asCaller(ids.systemAdmin, withSeed, count)
    );
    const proven = control.n > 0;
    const ok = before.n === 0 && after.n === 0 && proven;
    out.push({
      name: `nullable company_id · ${table}`,
      before: `${before.n} NULL-company row(s) visible`,
      after: `${after.n} visible, system_admin sees ${control.n}`,
      ok,
      detail: ok
        ? "a company-less guide reads no NULL-company row, and the row is really there"
        : !proven
          ? "NOT PROVEN: the system_admin control sees none either, so the seed did not land"
          : "a caller with no company can read NULL-company rows",
    });
  }
  return out;
}

// ---- Write probes ----------------------------------------------

// Substitution is deliberately strict: an unresolved $name is a
// programming error that would otherwise reach Postgres as literal
// text and come back as a confusing syntax error.
export function fillProbe(
  sql: string,
  fixtures: Record<string, string | null>
): { sql: string; missing: string[] } {
  const missing: string[] = [];
  const filled = sql.replace(/\$([a-z_]+)/g, (_m, name: string) => {
    const value = fixtures[name];
    if (!value) {
      missing.push(name);
      return "";
    }
    return value;
  });
  return { sql: filled, missing };
}

export function probeVerdict(opts: {
  before: string;
  after: string;
  expect: string;
  expectBefore?: string;
  control?: string;
}): { ok: boolean; detail: string } {
  const { before, after, expect, expectBefore, control } = opts;
  if (expectBefore !== undefined) {
    if (before !== expectBefore) {
      return {
        ok: false,
        detail: `expected the before to be ${expectBefore}, got ${before}`,
      };
    }
    if (after !== expect) {
      return { ok: false, detail: `expected ${expect} after, got ${after}` };
    }
    return {
      ok: true,
      detail: `moved ${expectBefore} → ${after}, as this migration intends`,
    };
  }
  if (before === "table did not exist") {
    // Nothing to compare against; the after side carries the whole
    // claim, and the control beside it is what makes a zero evidence.
    return after === expect
      ? {
          ok: control === undefined || control !== "0",
          detail:
            control === undefined
              ? "new table: the after side is the claim"
              : control !== "0"
                ? "new table: refused, and the control caller can read the row it failed to read"
                : "NOT PROVEN: the control also saw nothing, so this zero is not evidence",
        }
      : { ok: false, detail: `expected ${expect}, got ${after}` };
  }
  if (before !== after) {
    return { ok: false, detail: "SEMANTICS MOVED: before and after disagree" };
  }
  if (after !== expect) {
    return { ok: false, detail: `expected ${expect}, got ${after}` };
  }
  // A zero has to be a zero OF something. Without the control it is
  // indistinguishable from a missing row or a mistyped column, both of
  // which have already happened while writing these.
  if (expect === "0" && control !== undefined && control === "0") {
    return {
      ok: false,
      detail:
        "NOT PROVEN: the control caller also got 0, so this zero is not a denial",
    };
  }
  return {
    ok: true,
    detail: control !== undefined ? `denied; control caller got ${control}` : "as expected",
  };
}

async function writeProbeChecks(
  run: Runner,
  batch: Batch
): Promise<BatchCheck[]> {
  const spec = batch.writeProbes;
  if (!spec) return [];
  const sql = migrationSql(batch);
  const [fixtures] = await run<Record<string, string | null>>(spec.fixtures);
  const out: BatchCheck[] = [];

  const runAs = async (
    callerId: string,
    setup: string,
    statement: string
  ): Promise<string> => {
    try {
      const rows = await run<{ n: number }>(asCaller(callerId, setup, statement));
      return String(rows?.[0]?.n ?? 0);
    } catch (error) {
      const text = String((error as Error).message ?? error);
      const code = text.match(/ERROR:\s+(\d+)/);
      return code ? code[1] : "ERROR";
    }
  };

  for (const probe of spec.probes) {
    const caller = fixtures?.[probe.caller] ?? null;
    const { sql: statement, missing } = fillProbe(probe.sql, fixtures ?? {});
    const absent = [...missing, ...(caller ? [] : [probe.caller])];
    if (absent.length > 0) {
      out.push({
        name: `write · ${probe.name}`,
        before: "not run",
        after: "not run",
        ok: false,
        detail:
          `NOT PROVEN: this clone has no ${absent.join(", ")}. A probe ` +
          "against a missing row returns 0 and reads like a denial.",
      });
      continue;
    }
    const { sql: setup } = probe.setup
      ? fillProbe(probe.setup, fixtures ?? {})
      : { sql: "" };
    // A table this batch creates has no "before": the statement would
    // run against a relation that does not exist, and an undefined-
    // table error is not a measurement of anything. Reported as such
    // rather than compared.
    const createsTable = (batch.newTables ?? []).some((t) =>
      probe.sql.includes(`public.${t}`)
    );
    const before = createsTable
      ? "table did not exist"
      : await runAs(caller as string, setup, statement);
    const after = await runAs(
      caller as string,
      [sql, setup].filter(Boolean).join("\n"),
      statement
    );
    const control = probe.provenBy
      ? await runAs(
          fixtures?.[probe.provenBy] as string,
          [sql, setup].filter(Boolean).join("\n"),
          statement
        )
      : undefined;
    const { ok, detail } = probeVerdict({
      before,
      after,
      expect: probe.expect,
      expectBefore: probe.expectBefore,
      control,
    });
    out.push({
      name: `write · ${probe.name}`,
      before,
      after: control !== undefined ? `${after} (control ${control})` : after,
      ok,
      detail,
    });
  }
  return out;
}

// ---- The batch EXPLAIN pair ------------------------------------
//
// Three caller classes, before and after, per table. The same three
// F11 measured, for the same reason: the cost is not uniform across
// callers. A system_admin's predicate short-circuits on its first
// branch and a company member's does not, which is why the people
// paying for the un-hoisted form are clients rather than staff.
//
// These tables are small on the clone (tens of rows), so the timings
// here are not the magnitude evidence — the 5000-row measurement
// under --explain is. What these show is the SHAPE: a per-row SubPlan
// before, an InitPlan after, on the real policies.
async function batchExplain(
  run: Runner,
  ids: Identities,
  batch: Batch
): Promise<{ lines: string[]; ok: boolean }> {
  const sql = migrationSql(batch);
  const callers: Array<[string, string | null]> = [
    ["postgres", null],
    ["system_admin", ids.systemAdmin],
    ["company member", ids.member],
  ];

  const lines: string[] = [];
  let ok = true;

  for (const table of batch.tables) {
    // A table this batch creates cannot be counted or EXPLAINed on
    // the before side, and the plan comparison is the whole point of
    // this section — there is no prior plan to have moved. Reported
    // rather than skipped silently.
    if ((batch.newTables ?? []).includes(table)) {
      lines.push(`  ${table} (created by this batch)`);
      lines.push(
        "    no before/after plan pair: the table does not exist on the current schema,"
      );
      lines.push(
        "    so there is no prior plan a rewrite could have moved. The access wall is"
      );
      lines.push("    asserted by the write probes above, not by a plan shape.");
      continue;
    }
    const [{ n: rows }] = await run<{ n: number }>(
      `select count(*)::int as n from public.${table};`
    );
    lines.push(`  ${table} (${rows} rows)`);
    const explain = `explain (analyze, costs off) select count(*) from public.${table};`;

    for (const [label, sub] of callers) {
      const read = async (setup: string): Promise<PlanFacts> => {
        const stmt =
          sub === null ? asPostgres(setup, explain) : asCaller(sub, setup, explain);
        const plan = await run<Record<string, string>>(stmt);
        return planFacts(
          plan.map((r) => Object.values(r)[0]).filter(Boolean).join("\n")
        );
      };
      const before = await read("");
      const after = await read(sql);

      // postgres bypasses RLS, so neither plan carries a policy
      // filter and the stop condition does not apply to it. It is
      // here as the no-policy baseline.
      const judged = sub !== null && batch.judgesHoist !== false;
      const pass = !judged || afterPlanIsHoisted(after);
      if (!pass) ok = false;

      const fmt = (f: PlanFacts) =>
        `InitPlan=${f.initPlan ? "yes" : "no "}  auth_profile loops=${String(f.loops).padEnd(11)} ` +
        `SubPlans=${f.subPlans}  ${f.ms} ms`;
      lines.push(`    ${label.padEnd(15)} before  ${fmt(before)}`);
      lines.push(
        `    ${"".padEnd(15)} after   ${fmt(after)}${judged ? (pass ? "" : "   <-- STOP CONDITION") : "   (RLS bypassed)"}`
      );
      if (before.filter) lines.push(`        before filter: ${before.filter.slice(0, 118)}`);
      if (after.filter) lines.push(`        after  filter: ${after.filter.slice(0, 118)}`);
    }
    lines.push("");
  }
  return { lines, ok };
}

// ---- Grant probes ----------------------------------------------
//
// THE RULE THIS ENFORCES (docs/failure-modes.md E5): a role widening
// in a server action must ship with its matching RLS change, and
// every granted write gets a probe here, exercised AS THAT ROLE.
//
// App guards are courtesy. RLS is the boundary. The industry field is
// the worked example: setCompanyIndustryAction admitted company_admin
// and aims_guide from commit 5f43059 onward, companies_update admitted
// neither, and for the whole life of the feature the field rendered,
// accepted typing, and failed on every save. Unit tests could not see
// it — they do not run Postgres — and nothing else looked.
//
// A probe asserts BOTH halves of a grant, always:
//
//   granted  — the write the role is supposed to be able to make,
//              which must actually change a row
//   withheld — a write the SAME role must still be refused
//
// The second is what makes the first mean something. "The update
// succeeded" is equally true of a correct narrow grant and of a
// policy that admits everything, and those two are the same line in a
// summary that reports only the success.
export type GrantProbe = {
  name: string;
  granted: string;
  withheld: string;
  ok: boolean;
  detail: string;
};

export function grantSummaryLines(probes: readonly GrantProbe[]): string[] {
  const lines = ["", "  Grant probes — every granted write, exercised as that role", ""];
  for (const p of probes) {
    lines.push(
      `  ${(p.ok ? "PASS" : "FAIL").padEnd(6)}${p.name.padEnd(46)}${p.detail}`
    );
    lines.push(`  ${"".padEnd(6)}${"".padEnd(46)}granted:  ${p.granted}`);
    lines.push(`  ${"".padEnd(6)}${"".padEnd(46)}withheld: ${p.withheld}`);
  }
  const failed = probes.filter((p) => !p.ok).length;
  lines.push("");
  lines.push(
    `  ${probes.length} probe${probes.length === 1 ? "" : "s"}: ` +
      `${probes.length - failed} pass, ${failed} fail`
  );
  lines.push("");
  return lines;
}

// A statement's outcome, flattened so a denial and a raise are
// distinguishable in one string. RLS refuses an UPDATE by matching no
// rows, and the column guard refuses one by raising, and a probe has
// to be able to tell those apart from each other and from success.
export type WriteOutcome = string;

// The Postgres error inside the transport's error.
//
// Every statement here goes through the Management API, which
// throws `Supabase Management API POST <path> failed: 400` followed
// by a newline and a JSON body. The part that says WHAT HAPPENED is
// in that body, past the 70 characters describeOutcome keeps.
//
// This cost two rounds of false failures before it was fixed at the
// source: a privilege refusal and a trigger's raise both came back
// as "ERROR: Supabase Management API POST /v1/projects/…", the
// matchers below saw none of their words, and four probes reported
// open locks that were shut. Unwrap once, here, rather than teaching
// each matcher where the real message hides.
export function unwrapDbError(raw: string): string {
  const brace = raw.indexOf("{");
  if (brace === -1) return raw;
  try {
    const body = JSON.parse(raw.slice(brace)) as { message?: unknown };
    if (typeof body.message === "string" && body.message.length > 0) {
      return body.message;
    }
  } catch {
    // Not JSON, or truncated. The raw text is still the best answer.
  }
  return raw;
}

export function describeOutcome(rows: unknown[] | null, error?: unknown): WriteOutcome {
  if (error) {
    const msg = unwrapDbError(
      error instanceof Error ? error.message : String(error)
    );
    // Both of the column guard's branches, matched on the part of
    // each message that does NOT change.
    //
    // 0192 added a second branch with its own wording and a matcher
    // that knew only the first reported it as an unexplained ERROR,
    // which reads as a broken probe rather than as the guard
    // working. 0235 then widened the first branch's list, which
    // moved the words "Only industry may be changed" apart and did
    // it again: four probes went red, two of them saying THE LOCK IS
    // OPEN about a lock that was shut. Failure mode E17.
    //
    // So neither alternative names a column any more. Each anchors
    // on the clause that survives a widening — "…may be changed on a
    // company by a <role>" and "…may change only name, timezone…".
    // Adding a column to either list no longer touches this line.
    // FIRST, and deliberately. A revoked privilege says "permission
    // denied for table X" under errcode 42501, whose condition name
    // is `insufficient_privilege` — the same name the column guard
    // raises with. Classified after the guard, a revoked INSERT
    // would report as "refused by the column guard", which is the
    // wrong answer to E8's whole question.
    //
    // Matched on the full message, before the 70-character slice
    // below. The transport wraps the Postgres error in its own
    // prose, so the part that says what happened is past the cut.
    if (/permission denied for (table|relation)/i.test(msg)) {
      return "refused by privilege";
    }
    if (/champion must be a member/i.test(msg)) {
      return "refused: champion must be a member";
    }
    if (
      /insufficient_privilege|may be changed on a company by a|may change only name, timezone/i.test(
        msg
      )
    ) {
      return "refused by the column guard";
    }
    if (/row-level security/i.test(msg)) return "refused by RLS";
    return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 70)}`;
  }
  const n = (rows ?? []).length;
  return n === 0 ? "0 rows (refused by RLS)" : `${n} row(s) written`;
}

async function grantProbes(
  run: Runner,
  ids: Identities,
  pending: string
): Promise<GrantProbe[]> {
  const attempt = async (sub: string, stmt: string): Promise<WriteOutcome> => {
    try {
      const rows = await run<Record<string, unknown>>(asCaller(sub, pending, stmt));
      return describeOutcome(rows);
    } catch (err) {
      return describeOutcome(null, err);
    }
  };

  const setIndustry = (company: string) =>
    `update public.companies set industry = 'harness probe' where id = '${company}' returning id;`;
  const setStatus = (company: string) =>
    `update public.companies set status = 'archived' where id = '${company}' returning id;`;

  const probes: GrantProbe[] = [];

  // The two roles the grant is for, each against a company they hold.
  for (const [label, sub, own] of [
    ["company_admin", ids.companyAdmin, ids.companyAdminCompany],
    ["aims_guide", ids.guide, ids.guideCompany],
  ] as const) {
    const granted = await attempt(sub, setIndustry(own));
    // Same role, same row, a column they were not granted. This is
    // the half that proves the grant is a column grant and not a
    // company admin who can archive their own tenant.
    const otherColumn = await attempt(sub, setStatus(own));
    // Same role, same column, a company that is not theirs. The
    // tenant boundary has to survive the widening.
    const otherCompany = await attempt(sub, setIndustry(ids.otherCompany));

    const ok =
      granted.includes("row(s) written") &&
      otherColumn === "refused by the column guard" &&
      otherCompany.startsWith("0 rows");

    probes.push({
      name: `industry grant · ${label}`,
      granted: `industry on own company: ${granted}`,
      withheld: `status on own company: ${otherColumn} | industry on another company: ${otherCompany}`,
      ok,
      detail: ok
        ? "can set industry where entitled, and nothing else"
        : !granted.includes("row(s) written")
          ? "THE GRANT DOES NOT WORK: the role cannot make the write the action offers it"
          : "the grant is wider than intended",
    });
  }

  // The control. The column guard is scoped by role, and the way that
  // goes wrong is by applying to everyone — which would take `status`
  // away from system_admin and break archiving fleet-wide. A probe
  // that only watched the two granted roles would not see it.
  const sysStatus = await attempt(ids.systemAdmin, setStatus(ids.otherCompany));
  probes.push({
    name: "column guard · system_admin",
    granted: `status on any company: ${sysStatus}`,
    withheld: "nothing — system_admin is deliberately unconstrained here",
    ok: sysStatus.includes("row(s) written"),
    detail: sysStatus.includes("row(s) written")
      ? "the column guard does not apply to system_admin"
      : "THE COLUMN GUARD IS TOO WIDE: it is constraining system_admin too",
  });

  // ---- The AiMS champion seat (0235): retired by 0329 -----------
  //
  // The seat grants nothing since 0329 (coaching-call access moved to
  // coaching_call_viewers), so its write probes went with it. The
  // column goes in a later migration.

  // ---- guide_nudges: a nudge is addressed, not broadcast --------
  //
  // The row carries a headline generated FROM a meeting analysis,
  // and it names a person who was singled out. Neither is a secret
  // from the company's admins — they can open the meeting and they
  // set the seat — but it is not for the rest of the team.
  //
  // THE INSERT IS PROBED AS A PRIVILEGE, not as a policy. E8: an
  // absent policy and a revoked privilege both produce "0 rows",
  // and only one of them survives somebody adding a permissive
  // policy later. 42501 is the answer that means the grant is gone.

  // Seeded as postgres inside the same rolled-back transaction, so
  // "the recipient sees theirs" is a read of a row that exists. An
  // empty table would let every assertion below pass for the wrong
  // reason: a typo'd table name reads zero too.
  const seedNudge = `
insert into public.guide_nudges
  (company_id, recipient_profile_id, trigger_kind, headline)
values ('${ids.companyAdminCompany}', '${ids.companyAdmin}',
        'meeting_analyzed', 'harness probe');`;
  const attemptSeeded = async (sub: string, stmt: string): Promise<WriteOutcome> => {
    try {
      const rows = await run<Record<string, unknown>>(
        asCaller(sub, `${pending}\n${seedNudge}`, stmt)
      );
      return describeOutcome(rows);
    } catch (err) {
      return describeOutcome(null, err);
    }
  };

  const nudgeReadAsRecipient = await attemptSeeded(
    ids.companyAdmin,
    `select id from public.guide_nudges
      where recipient_profile_id = '${ids.companyAdmin}';`
  );
  // The control beside the zero. A member reading nothing proves
  // nothing on its own — the table could be empty, the pending
  // migration could have failed, the probe could be querying a
  // typo. This is the same member reading a row they SHOULD see.
  const memberControl = await attempt(
    ids.member,
    `select id from public.profiles where id = '${ids.member}';`
  );
  const nudgeReadAsOtherMember = await attemptSeeded(
    ids.member,
    // Rows addressed to somebody else. The member can be a recipient
    // themselves: seed:e2e makes the fixture's team member its
    // invitee, and reading their own invitation is the grant.
    `select id from public.guide_nudges where recipient_profile_id <> '${ids.member}';`
  );
  const nudgeInsert = await attempt(
    ids.member,
    `insert into public.guide_nudges
       (company_id, recipient_profile_id, trigger_kind, headline)
     values ('${ids.memberCompany}', '${ids.member}', 'meeting_analyzed',
             'harness probe') returning id;`
  );
  // The privilege itself, read back. `false` is the answer that
  // means REVOKE landed; a probe that only watched the failed insert
  // would read the same green from a policy that merely says no.
  const insertPrivilege = await attempt(
    ids.member,
    `select 1 from (select has_table_privilege(
        'authenticated', 'public.guide_nudges', 'insert') as granted) t
      where t.granted = false;`
  );

  const nudgeOk =
    nudgeReadAsRecipient.includes("row(s) written") &&
    memberControl.includes("row(s) written") &&
    nudgeReadAsOtherMember.startsWith("0 rows") &&
    nudgeInsert === "refused by privilege" &&
    insertPrivilege.includes("row(s) written");

  probes.push({
    name: "guide nudges · addressed, never written by hand",
    granted: `recipient reads their own: ${nudgeReadAsRecipient} | control, a member reads their own profile: ${memberControl}`,
    withheld: `another member reads the table: ${nudgeReadAsOtherMember} | that member inserts one: ${nudgeInsert}`,
    ok: nudgeOk,
    detail: nudgeOk
      ? "a nudge reaches its recipient, and no user role may create one"
      : !nudgeReadAsRecipient.includes("row(s) written")
        ? "THE RECIPIENT CANNOT READ THEIR OWN NUDGE: the notification would lead nowhere"
        : !memberControl.includes("row(s) written")
          ? "THE CONTROL IS DEAD: this member reads nothing at all, so the zero above means nothing"
          : nudgeInsert !== "refused by privilege"
            ? "A USER ROLE CAN CREATE A NUDGE, or is refused by policy rather than privilege — E8 asks for the privilege"
            : "the read is wider than intended",
  });

  // ---- The baseline function role, and who may touch it --------
  //
  // function_roles holds one row per function flagged is_default,
  // carrying "Lead, Track, Decide". 0107 states it is immutable and
  // that RLS is what makes it so.
  //
  // It was true of system_admin and company_admin and false of
  // aims_guide: the guide mirrors in 0111 copied the tenant predicate
  // and dropped the is_default clause, so a guide could edit and
  // delete the baseline row a SYSTEM ADMIN cannot. Migration 0193
  // closes it.
  //
  // THIS IS THE CASE THE PROBE RULE WAS WRITTEN FOR. A guard that
  // refuses two roles looks like a guard that refuses everybody, and
  // the only way to find out is to try the third. Two zeros are not a
  // proof that a third caller would also get zero.
  const [frFixture] = await run<{
    guide: string | null;
    sysadmin: string | null;
    default_role: string | null;
    editable_role: string | null;
  }>(`
    select
      p.id as guide,
      (select id from public.profiles
        where role = 'system_admin' and status = 'active' limit 1) as sysadmin,
      (select fr.id from public.function_roles fr
         join public.functions f on f.id = fr.function_id
        where f.company_id = ga.company_id and fr.is_default limit 1) as default_role,
      (select fr.id from public.function_roles fr
         join public.functions f on f.id = fr.function_id
        where f.company_id = ga.company_id and not fr.is_default limit 1) as editable_role
    from public.profiles p
    join public.guide_assignments ga on ga.guide_id = p.id
    where p.role = 'aims_guide' and p.status = 'active'
      and exists (
        select 1 from public.function_roles fr
          join public.functions f on f.id = fr.function_id
         where f.company_id = ga.company_id and fr.is_default)
    limit 1;`);

  if (!frFixture?.guide || !frFixture.default_role || !frFixture.sysadmin) {
    probes.push({
      name: "default role lock · aims_guide",
      granted: "not attempted",
      withheld: "not attempted",
      ok: false,
      detail: "NOT PROVEN: the clone has no guide with a default role to try",
    });
  } else {
    const renameDefault = (id: string) =>
      `update public.function_roles set title = 'harness probe' ` +
      `where id = '${id}' returning id;`;
    const deleteDefault = (id: string) =>
      `delete from public.function_roles where id = '${id}' returning id;`;

    const guideEdits = await attempt(
      frFixture.guide,
      renameDefault(frFixture.default_role)
    );
    const guideDeletes = await attempt(
      frFixture.guide,
      deleteDefault(frFixture.default_role)
    );
    // The control, and it is the half that makes the zeros mean
    // something: the same guide, the same table, a row they SHOULD be
    // able to edit. Without it "0 rows" is indistinguishable from a
    // guide who cannot write function_roles at all.
    const guideControl = frFixture.editable_role
      ? await attempt(frFixture.guide, renameDefault(frFixture.editable_role))
      : "no non-default role on this company to control with";
    // And the system_admin, who has always been refused here. If this
    // stops being refused, the fix went too wide.
    const sysDefault = await attempt(
      frFixture.sysadmin,
      renameDefault(frFixture.default_role)
    );

    const ok =
      guideEdits.startsWith("0 rows") &&
      guideDeletes.startsWith("0 rows") &&
      guideControl.includes("row(s) written") &&
      sysDefault.startsWith("0 rows");

    probes.push({
      name: "default role lock · aims_guide",
      granted: `control, guide renames a NON-default role: ${guideControl}`,
      withheld:
        `guide renames the default: ${guideEdits} | guide deletes it: ` +
        `${guideDeletes} | system_admin renames it: ${sysDefault}`,
      ok,
      detail: ok
        ? "the baseline row is immutable for the guide too, and the guide can still edit the others"
        : !guideControl.includes("row(s) written")
          ? "NOT PROVEN: the control could not write either, so the refusals prove nothing"
          : sysDefault.includes("row(s) written")
            ? "THE LOCK IS GONE FOR SYSTEM_ADMIN TOO: the fix went wider than the hole"
            : "THE GUIDE CAN EDIT OR DELETE THE BASELINE ROLE",
    });
  }

  // ---- Timezone: the edit path, the lock, and the record --------
  //
  // companies.timezone decides what date a row falls on for every
  // bucketed read in the app, so setCompanyTimezoneAction admits
  // system_admin and nobody else, and migration 0189 records each
  // change in company_settings_events.
  //
  // Three things have to be true, and the app can only be trusted on
  // the first of them. It is the other two that this probes:
  //
  //   the edit works        — a system_admin can actually move it
  //   the lock holds        — the roles 0176 admitted to `industry`
  //                           still cannot reach this column
  //   the record is written — and carries WHO, not just WHAT
  //
  // A log that records the change but not the actor answers half the
  // question it exists for, and it fails silently: the row is there,
  // the column is null, and nothing looks wrong until somebody needs
  // the name. actor_id comes from auth.uid() inside a SECURITY
  // DEFINER trigger, which is exactly the kind of thing that is right
  // in the migration and null in practice.

  // Read as postgres, outside the probe transaction, so the probe can
  // name both sides of the change it is about to make. Picking the
  // target in SQL would work too; naming it here is what lets the
  // event assertion be exact rather than "something was logged".
  const [tzRow] = await run<{ tz: string | null }>(
    `select timezone as tz from public.companies where id = '${ids.otherCompany}';`
  );
  const tzBefore = tzRow?.tz ?? null;
  const tzAfter = tzBefore === "UTC" ? "America/Denver" : "UTC";

  if (!tzBefore) {
    probes.push({
      name: "timezone edit · system_admin",
      granted: "not attempted",
      withheld: "not attempted",
      ok: false,
      detail: "NOT PROVEN: the probe company has no timezone to move",
    });
  } else {
    // Two statements in one rolled-back transaction. They cannot be
    // one: the trigger is AFTER UPDATE, so its rows do not exist
    // until the update statement has finished, and a data-modifying
    // CTE would count zero every time and call it enforcement.
    const move = `
      update public.companies set timezone = '${tzAfter}'
       where id = '${ids.otherCompany}';
      select
        (select count(*)::int from public.companies
          where id = '${ids.otherCompany}' and timezone = '${tzAfter}') as updated,
        (select count(*)::int from public.company_settings_events
          where company_id = '${ids.otherCompany}' and field = 'timezone'
            and old_value = '${tzBefore}' and new_value = '${tzAfter}'
            and actor_id = '${ids.systemAdmin}') as logged;`;

    let updated = -1;
    let logged = -1;
    let moveError = "";
    try {
      const rows = await run<{ updated: number; logged: number }>(
        asCaller(ids.systemAdmin, pending, move)
      );
      updated = Number(rows?.[0]?.updated ?? -1);
      logged = Number(rows?.[0]?.logged ?? -1);
    } catch (err) {
      moveError = describeOutcome(null, err);
    }

    // The same role, writing the log by hand. An append-only table
    // whose reader can also forge entries is not evidence of
    // anything, and system_admin is the strongest caller the app
    // has: if the table holds against them it holds against
    // everyone.
    const forged = await attempt(
      ids.systemAdmin,
      `insert into public.company_settings_events
         (company_id, field, old_value, new_value)
       values ('${ids.otherCompany}', 'timezone', 'forged', 'forged')
       returning id;`
    );

    const ok =
      moveError === "" &&
      updated === 1 &&
      logged === 1 &&
      (forged === "refused by RLS" || forged.startsWith("0 rows"));

    probes.push({
      name: "timezone edit · system_admin",
      granted:
        moveError !== ""
          ? `timezone ${tzBefore} to ${tzAfter}: ${moveError}`
          : `timezone ${tzBefore} to ${tzAfter}: ${updated} row(s) written, ` +
            `${logged} event(s) logged with the actor`,
      withheld: `hand-written event insert: ${forged}`,
      ok,
      detail: ok
        ? "moves the clock, leaves a record naming who moved it, and cannot forge one"
        : updated !== 1
          ? "THE EDIT DOES NOT WORK: system_admin cannot set the column the action offers"
          : logged !== 1
            ? "THE RECORD IS NOT WRITTEN as specified: no event with this old value, new value and actor"
            : "THE LOG IS WRITEABLE BY HAND: the append-only guarantee does not hold",
    });
  }

  // The lock. 0176 widened companies_update to admit these two roles
  // and relies on the column guard to keep the widening to
  // `industry`. Timezone is the column where that mattering is
  // easiest to state: a company admin who could move their own clock
  // could re-date their own scorecard history.
  //
  // Each carries its own control. A refusal measured without one is
  // indistinguishable from a caller who could not write anything at
  // all, which is the empty-set mistake on the write side.
  for (const [label, sub, own] of [
    ["company_admin", ids.companyAdmin, ids.companyAdminCompany],
    ["aims_guide", ids.guide, ids.guideCompany],
  ] as const) {
    const blocked = await attempt(
      sub,
      `update public.companies set timezone = 'UTC' where id = '${own}' returning id;`
    );
    const control = await attempt(sub, setIndustry(own));
    const ok =
      blocked === "refused by the column guard" &&
      control.includes("row(s) written");

    probes.push({
      name: `timezone lock · ${label}`,
      granted: `control, industry on the same row: ${control}`,
      withheld: `timezone on own company: ${blocked}`,
      ok,
      detail: ok
        ? "cannot move the clock on a company it otherwise administers"
        : !control.includes("row(s) written")
          ? "NOT PROVEN: the control could not write either, so the refusal proves nothing"
          : "THE LOCK IS OPEN: this role can re-date its own reporting history",
    });
  }

  return probes;
}

// ---- portfolio_admin ------------------------------------------
//
// A role with instance-wide read and a closed list of three
// administrative writes needs its evidence in one place, because the
// claim is a SHAPE rather than a list of permissions: wide read,
// narrow write, and nothing in between. Every probe below runs as a
// real portfolio_admin JWT against real tables inside a transaction
// that is rolled back.
//
// SELF-PROVISIONED FIXTURE, and it has to be. There is no
// portfolio_admin on the clone and there should not be one: a role
// this wide, sitting permanently in a database so people can test
// against it, is how a test fixture becomes a production account. So
// the probe makes one — auth.users row and profile — acts as it, and
// rolls the whole thing back. Nothing survives the transaction.
//
// Fixed uuids rather than generated ones so the assertions can name
// the caller. They are syntactically valid and belong to nobody.
const PA_UUID = "aaaaaaaa-0000-4000-8000-000000000001";
const PA_EMAIL = "harness-portfolio-admin@example.invalid";

// Four invitee slots, pre-created as auth users so the INVITE probe
// can insert profiles for them as the caller.
//
// profiles.id is foreign-keyed to auth.users, and a caller acting as
// `authenticated` cannot write auth.users — so an invite probe that
// generated its own uuids failed on the foreign key and reported
// "the role cannot invite a company admin", which was true of the
// probe and not of the role. The auth rows are made as postgres
// alongside the actor; only the profiles insert is the measurement.
const INVITEE_UUIDS = [
  "aaaaaaaa-0000-4000-8000-000000000011",
  "aaaaaaaa-0000-4000-8000-000000000012",
  "aaaaaaaa-0000-4000-8000-000000000013",
  "aaaaaaaa-0000-4000-8000-000000000014",
] as const;

function authUser(id: string, email: string): string {
  return `
insert into auth.users
  (id, instance_id, aud, role, email, encrypted_password,
   email_confirmed_at, created_at, updated_at)
values
  ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
   'authenticated', '${email}', '', now(), now(), now());`;
}

function portfolioFixture(): string {
  return [
    authUser(PA_UUID, PA_EMAIL),
    `insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA_UUID}', null, 'Harness Portfolio Admin', 'portfolio_admin', 'active');`,
    ...INVITEE_UUIDS.map((id, i) =>
      authUser(id, `harness-invitee-${i}@example.invalid`)
    ),
  ].join("\n");
}

export type PortfolioFixtures = {
  company_a: string | null;
  company_b: string | null;
  admin_a: string | null;
  sysadmin: string | null;
  feature_a: string | null;
  spare_feature: string | null;
};

// ---- Counting Aimee panel use (0240) ------------------------------
//
// aimee_panel_events holds that something happened (a panel open, a
// help search and whether it found anything, a "Continue on the Aimee
// page"), never what was asked. It is still a record of a person's
// behaviour, so the access is narrow and each edge gets a probe:
//
//   insert   your own row, for your own company
//   refused  a row naming somebody else; a row for another company;
//            portfolio_admin (no home company, and its writes stay on
//            its four tables)
//   select   system admins only: a member cannot read anybody's rows,
//            including their own
//   never    update or delete, by anybody
//
// Red before 0240: the table does not exist, so the granted insert
// errors and the probe fails. That is the "shown failing first" (E5).
async function aimeePanelEventProbes(
  run: Runner,
  ids: Identities,
  pending: string
): Promise<GrantProbe[]> {
  const seeded = [
    "a0240000-0000-4000-8000-000000000001", // the member's own
    "a0240000-0000-4000-8000-000000000002", // a company admin's
  ];
  const setup = `${pending}
${portfolioFixture()}
insert into public.aimee_panel_events (id, company_id, profile_id, kind, found)
values ('${seeded[0]}', '${ids.memberCompany}', '${ids.member}', 'opened', null),
       ('${seeded[1]}', '${ids.companyAdminCompany}', '${ids.companyAdmin}', 'help_search', true);`;
  const inSeeded = `id in ('${seeded[0]}', '${seeded[1]}')`;

  const ask = async (sub: string, stmt: string): Promise<string> => {
    try {
      const rows = await run<Record<string, unknown>>(asCaller(sub, setup, stmt));
      return JSON.stringify(rows[0] ?? {});
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/row-level security/i.test(msg)) return "refused by policy";
      if (/permission denied/i.test(msg)) return "refused by privilege";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 90)}`;
    }
  };
  const insertAs = (company: string, profile: string) =>
    `insert into public.aimee_panel_events (company_id, profile_id, kind)
     values ('${company}', '${profile}', 'opened');
     select 'inserted' as outcome;`;

  const ownInsert = await ask(ids.member, insertAs(ids.memberCompany, ids.member));
  const forSomebodyElse = await ask(ids.member, insertAs(ids.memberCompany, ids.companyAdmin));
  const otherCompany = await ask(ids.member, insertAs(ids.otherCompany, ids.member));
  const portfolioAdmin = await ask(PA_UUID, insertAs(ids.memberCompany, PA_UUID));
  const memberReads = await ask(
    ids.member,
    `select count(*)::int as visible from public.aimee_panel_events where ${inSeeded};`
  );
  const adminReads = await ask(
    ids.companyAdmin,
    `select count(*)::int as visible from public.aimee_panel_events where ${inSeeded};`
  );
  const sysadminReads = await ask(
    ids.systemAdmin,
    `select count(*)::int as visible from public.aimee_panel_events where ${inSeeded};`
  );
  const update = await ask(
    ids.systemAdmin,
    `update public.aimee_panel_events set kind = 'opened', found = null where ${inSeeded};
     select count(*)::int as changed from public.aimee_panel_events
      where ${inSeeded} and kind = 'help_search';`
  );
  const del = await ask(
    ids.systemAdmin,
    `with d as (delete from public.aimee_panel_events where ${inSeeded} returning id)
     select count(*)::int as n from d;`
  );

  const refused = (o: string) => o === "refused by policy" || o === "refused by privilege";
  const ok =
    ownInsert === '{"outcome":"inserted"}' &&
    refused(forSomebodyElse) &&
    refused(otherCompany) &&
    refused(portfolioAdmin) &&
    memberReads === '{"visible":0}' &&
    adminReads === '{"visible":0}' &&
    sysadminReads === '{"visible":2}' &&
    (update === "refused by privilege" || update === '{"changed":1}') &&
    (del === "refused by privilege" || del === '{"n":0}');

  return [
    {
      name: "aimee panel events · who reads, who writes",
      granted:
        `member records their own open: ${ownInsert} | ` +
        `system admin reads the two seeded rows: ${sysadminReads}`,
      withheld:
        `member records one for somebody else: ${forSomebodyElse} | ` +
        `member records one for another company: ${otherCompany} | ` +
        `portfolio_admin records one: ${portfolioAdmin} | ` +
        `member reads (incl. their own): ${memberReads} | company admin reads: ${adminReads} | ` +
        `system admin updates: ${update} | system admin deletes: ${del}`,
      ok,
      detail: ok
        ? "a person records only their own use; only system admins read it; nothing is edited or deleted"
        : ownInsert !== '{"outcome":"inserted"}'
          ? "THE GRANT DOES NOT WORK: a member cannot record their own panel open (is 0240 applied?)"
          : "the access is wider than intended",
    },
  ];
}

// ---- Save to Google Docs (0318) -----------------------------------
//
// A person's Google connection and their saved-doc links are theirs
// alone: nobody else reads them (a system admin included), nobody
// writes either table directly, the service functions are closed to
// signed-in callers, and disconnect removes the caller's own
// connection and nobody else's.
async function googleDocsProbes(
  run: Runner,
  ids: Identities,
  pending: string
): Promise<GrantProbe[]> {
  const CONVO = "a0318000-0000-4000-8000-000000000001";
  const setup = `${pending}
insert into public.coaching_conversations (id, company_id, created_by, title, mode)
values ('${CONVO}', '${ids.memberCompany}', '${ids.member}', 'harness fixture: google docs', 'general');
insert into public.google_docs_connections (profile_id, account_email)
values ('${ids.member}', 'member@example.com'), ('${ids.companyAdmin}', 'admin@example.com');
insert into public.vivid_vision_google_docs (conversation_id, profile_id, file_id)
values ('${CONVO}', '${ids.member}', 'file-member'), ('${CONVO}', '${ids.companyAdmin}', 'file-admin');`;

  const ask = async (sub: string, stmt: string): Promise<string> => {
    try {
      const rows = await run<Record<string, unknown>>(asCaller(sub, setup, stmt));
      return JSON.stringify(rows[0] ?? {});
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/row-level security/i.test(msg)) return "refused by policy";
      if (/permission denied/i.test(msg)) return "refused by privilege";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 90)}`;
    }
  };
  const reads = (sub: string) =>
    ask(
      sub,
      `select (select count(*) from public.google_docs_connections where profile_id in ('${ids.member}', '${ids.companyAdmin}'))::int as conns,
              (select count(*) from public.vivid_vision_google_docs where conversation_id = '${CONVO}')::int as docs;`
    );

  const memberReads = await reads(ids.member);
  const sysadminReads = await reads(ids.systemAdmin);
  const insertConn = await ask(
    ids.systemAdmin,
    `insert into public.google_docs_connections (profile_id) values ('${ids.systemAdmin}'); select 'inserted' as outcome;`
  );
  const insertDoc = await ask(
    ids.member,
    `insert into public.vivid_vision_google_docs (conversation_id, profile_id, file_id) values ('${CONVO}', '${ids.member}', 'x')
       on conflict do nothing; select 'inserted' as outcome;`
  );
  const readSecret = await ask(ids.member, `select public.google_docs_secret('${ids.member}') as secret;`);
  const putSecret = await ask(ids.member, `select public.google_docs_put_service('${ids.member}', 'x', null) as ok;`);
  const removeOther = await ask(ids.member, `select public.google_docs_remove_service('${ids.companyAdmin}') as ok;`);
  // Disconnect as the member, then count as the owner (reset role),
  // which is the only way to see that the company admin's row stayed.
  const disconnect = await ask(
    ids.member,
    `select public.google_docs_disconnect() as removed;
     reset role;
     select (select count(*) from public.google_docs_connections where profile_id = '${ids.member}')::int as mine_left,
            (select count(*) from public.google_docs_connections where profile_id = '${ids.companyAdmin}')::int as theirs_left;`
  );
  const refused = (o: string) => o === "refused by policy" || o === "refused by privilege";
  const ok =
    memberReads === '{"conns":1,"docs":1}' &&
    sysadminReads === '{"conns":0,"docs":0}' &&
    refused(insertConn) &&
    refused(insertDoc) &&
    refused(readSecret) &&
    refused(putSecret) &&
    refused(removeOther) &&
    disconnect === '{"mine_left":0,"theirs_left":1}';

  return [
    {
      name: "save to google docs · whose connection",
      granted: `member reads their own (connections, docs): ${memberReads} | member disconnects their own, the company admin's stays: ${disconnect}`,
      withheld:
        `system admin reads them: ${sysadminReads} | system admin inserts a connection: ${insertConn} | ` +
        `member inserts a doc link: ${insertDoc} | member reads a secret: ${readSecret} | ` +
        `member calls put_service: ${putSecret} | member removes another's: ${removeOther}`,
      ok,
      detail: ok
        ? "a person sees and removes only their own Google connection; only the server writes either table"
        : memberReads !== '{"conns":1,"docs":1}'
          ? "THE GRANT DOES NOT WORK: a person cannot read their own connection (is 0318 applied?)"
          : "the access is wider than intended",
    },
  ];
}

// ---- What Aimee's panel may read (Step 4) --------------------------
//
// The panel sends a record's pattern and id; the chat route loads it
// under the person's own session from RECORD_SOURCES
// (src/lib/aimee/page-context.ts). So "a team member cannot get Aimee
// to read a record they cannot open" is exactly: for each table on
// that list, reading another company's row by id, as a member, with
// the route's own columns, returns nothing. Read here from the SAME
// list, so the probe cannot drift from what the route reads.
//
// The control is the member reading a row of their own company with
// the same query, so a 0 means refused rather than a broken query. A
// table with no own-company row on the clone reports the refusal
// without a control and says so.
async function aimeePageContextProbes(run: Runner, ids: Identities): Promise<GrantProbe[]> {
  const probes: GrantProbe[] = [];
  let proven = 0;
  const lines: string[] = [];
  let ok = true;
  for (const [pattern, src] of Object.entries(RECORD_SOURCES)) {
    const cols = [src.titleColumn, src.detailColumn].filter(Boolean).join(", ");
    const [pick] = await run<{ other: string | null; own: string | null }>(`
      select
        (select id::text from public.${src.table} where company_id is not null and company_id <> '${ids.memberCompany}' limit 1) as other,
        (select id::text from public.${src.table} where company_id = '${ids.memberCompany}' limit 1) as own;`);
    if (!pick?.other) {
      lines.push(`${pattern}: no other-company row on the clone to try`);
      continue;
    }
    const read = async (id: string): Promise<string> => {
      try {
        const rows = await run<Record<string, unknown>>(
          asCaller(ids.member, "", `select ${cols} from public.${src.table} where id = '${id}';`)
        );
        return String(rows.length);
      } catch (err) {
        return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
      }
    };
    const other = await read(pick.other);
    const own = pick.own ? await read(pick.own) : "n/a";
    const refused = other === "0";
    // Own-company rows are only a control where the member can open
    // them; a 0 there is reported, not failed (meetings are narrower).
    if (!refused || other.startsWith("ERROR") || own.startsWith("ERROR")) ok = false;
    else proven += 1;
    lines.push(`${pattern} (${src.table}): other company ${other} row(s), own company ${own}`);
  }
  // functions and profiles hold on every clone; if they cannot be
  // tried, the probe has proven nothing and says so.
  if (proven < 2) ok = false;

  // THE CANARY. A clean result is only worth something if this probe
  // can see a leak, so every run plants one: a permissive select
  // policy on functions, inside the rolled-back transaction, and the
  // same read must now return the other company's row.
  const [fn] = await run<{ other: string | null }>(
    `select (select id::text from public.functions where company_id <> '${ids.memberCompany}' limit 1) as other;`
  );
  let canary = "not tried";
  if (fn?.other) {
    try {
      const rows = await run<Record<string, unknown>>(
        asCaller(
          ids.member,
          "create policy harness_planted_leak on public.functions for select to authenticated using (true);",
          `select title from public.functions where id = '${fn.other}';`
        )
      );
      canary = rows.length === 1 ? "caught" : `missed (${rows.length} rows)`;
    } catch (err) {
      canary = `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
    }
  }
  if (canary !== "caught") ok = false;
  lines.push(`planted leak on functions: ${canary}`);
  probes.push({
    name: "aimee page context · team member reads",
    granted: "the member's own company, as the control: see each line",
    withheld: lines.join(" | "),
    ok,
    detail: ok
      ? `a team member reading another company's record by id gets nothing, on all ${proven} tables tried`
      : "A TEAM MEMBER COULD READ A RECORD THEY CANNOT OPEN, or a query failed, or too little could be tried",
  });
  return probes;
}

// ---- Aimee reads meeting summaries (recent_meetings, read_meeting) ----
//
// The tools read meetings and meeting_analyses on the caller's client,
// so these rules are the whole boundary. As a team member, both ways
// the tools read: the other company's summaries must come back empty,
// and the member's own company's must come back in full (the control,
// counted as postgres). A planted permissive rule on meeting_analyses
// must be caught, or a clean result means nothing.
async function meetingSummaryProbes(run: Runner, ids: Identities): Promise<GrantProbe[]> {
  const [pick] = await run<{ other: string | null; other_meeting: string | null; other_n: number; own_n: number }>(`
    select
      (select m.company_id::text from public.meetings m join public.meeting_analyses a on a.meeting_id = m.id
        where m.company_id is not null and m.company_id <> '${ids.memberCompany}' and m.status = 'complete' limit 1) as other,
      (select m.id::text from public.meetings m join public.meeting_analyses a on a.meeting_id = m.id
        where m.company_id is not null and m.company_id <> '${ids.memberCompany}' and m.status = 'complete' limit 1) as other_meeting,
      (select count(*)::int from public.meeting_analyses a join public.meetings m on m.id = a.meeting_id
        where m.company_id = (select m2.company_id from public.meetings m2 join public.meeting_analyses a2 on a2.meeting_id = m2.id
                              where m2.company_id is not null and m2.company_id <> '${ids.memberCompany}' and m2.status = 'complete' limit 1)) as other_n,
      (select count(*)::int from public.meeting_analyses a join public.meetings m on m.id = a.meeting_id
        where m.company_id = '${ids.memberCompany}') as own_n;`);
  if (!pick?.other || !pick.other_meeting) {
    return [{ name: "aimee meeting summaries · team member reads", granted: "not attempted", withheld: "no other company with an analysed meeting on the clone", ok: false, detail: "NOT PROVEN: nothing to be refused" }];
  }
  const count = async (setup: string, sql: string): Promise<string> => {
    try {
      const [row] = await run<{ n: number }>(asCaller(ids.member, setup, sql));
      return String(row?.n ?? 0);
    } catch (err) {
      return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
    }
  };
  const byCompany = (co: string) =>
    `select count(*)::int as n from public.meeting_analyses a join public.meetings m on m.id = a.meeting_id where m.company_id = '${co}';`;
  const otherList = await count("", byCompany(pick.other));
  const otherById = await count("", `select count(*)::int as n from public.meetings where id = '${pick.other_meeting}';`);
  const otherSummaryById = await count("", `select count(*)::int as n from public.meeting_analyses where meeting_id = '${pick.other_meeting}';`);
  const ownList = await count("", byCompany(ids.memberCompany));
  // By meeting id with no join, so the planted rule alone decides it:
  // a join through meetings would still be hidden by meetings' own rules.
  const canary = await count(
    "create policy harness_planted_leak on public.meeting_analyses for select to authenticated using (true);",
    `select count(*)::int as n from public.meeting_analyses where meeting_id = '${pick.other_meeting}';`
  );
  const ok =
    otherList === "0" && otherById === "0" && otherSummaryById === "0" &&
    ownList === String(pick.own_n) &&
    canary === "1" && pick.other_n > 0;
  return [{
    name: "aimee meeting summaries · team member reads",
    granted: `own company's summaries: ${ownList} of ${pick.own_n}`,
    withheld:
      `another company's summaries by company: ${otherList} of ${pick.other_n} | that company's meeting by id: ${otherById}, its summary by id: ${otherSummaryById} | ` +
      `planted permissive rule on meeting_analyses: ${canary === "1" ? "caught" : `missed (${canary})`}`,
    ok,
    detail: ok
      ? "a team member's Aimee reads their own company's meeting summaries and none of another's"
      : "A TEAM MEMBER COULD READ ANOTHER COMPANY'S MEETINGS, or could not read their own, or the planted leak went unseen",
  }];
}

// ---- Everyone in a company reads its content (0253) ---------------
//
// Phase D of docs/investigations/open-data.md: inside a company,
// everyone reads all of its data except Aimee conversations. 0253 gave
// the company's own people the read rules on the ten tables that were
// still narrower than that. Check 5:
//
//   A team member of company A reads exactly what the database holds
//   for A on every one of the ten (counted as postgres, the control),
//   and nothing of company B's. One row of each is seeded in both
//   companies inside the transaction, so an empty table on the clone
//   cannot pass for the wrong reason. A person's raw strengths answers
//   and assessment conversation stay their own (decision 6): the same
//   member reads 0 of a colleague's. A planted rule opening one table
//   to everyone must turn "another company" red.
//
// Red before 0253: the member reads 0 of A's.
async function companyContentProbes(run: Runner, pending: string): Promise<GrantProbe[]> {
  const name = "company content · everyone in the company reads it";
  const [pick] = await run<{ a: string | null; member: string | null; colleague: string | null; measure_a: string | null; b: string | null; person_b: string | null; item: string | null }>(`
    with a as (
      select m.company_id, min(m.id::text) as measure from public.success_measures m
      where exists (select 1 from public.profiles p where p.company_id = m.company_id and p.role = 'team_member' and p.status = 'active')
        and (select count(*) from public.profiles p where p.company_id = m.company_id and p.status = 'active') >= 2
      group by m.company_id order by m.company_id limit 1
    )
    select
      (select company_id::text from a) as a,
      (select id::text from public.profiles where company_id = (select company_id from a) and role = 'team_member' and status = 'active' order by id limit 1) as member,
      (select id::text from public.profiles where company_id = (select company_id from a) and status = 'active'
         and id <> (select id from public.profiles where company_id = (select company_id from a) and role = 'team_member' and status = 'active' order by id limit 1)
         order by id limit 1) as colleague,
      (select measure from a) as measure_a,
      (select c.id::text from public.companies c where c.id <> (select company_id from a)
         and exists (select 1 from public.profiles p where p.company_id = c.id and p.status = 'active') order by c.id limit 1) as b,
      (select p.id::text from public.profiles p where p.company_id = (select c.id from public.companies c where c.id <> (select company_id from a)
         and exists (select 1 from public.profiles q where q.company_id = c.id and q.status = 'active') order by c.id limit 1) and p.status = 'active' order by p.id limit 1) as person_b,
      (select min(id) from public.strengths_items) as item;`);
  if (!pick?.a || !pick.member || !pick.colleague || !pick.measure_a || !pick.b || !pick.person_b || !pick.item) {
    return [{ name, granted: "not attempted", withheld: "the clone has no company with a measure, a team member and a colleague, or no second company", ok: false, detail: "NOT PROVEN" }];
  }
  const seedFor = (company: string, person: string, measure: string | null, n: number) => {
    const asm = randomUUID();
    const team = randomUUID();
    return `
      insert into public.company_features (company_id, feature) values ('${company}', 'strengths') on conflict do nothing;
      insert into public.strengths_assessments (id, user_id, company_id, version, status) values ('${asm}', '${person}', '${company}', ${90000 + n}, 'completed');
      insert into public.strengths_results (assessment_id, profile, summary, model) values ('${asm}', '{}', 'harness probe', 'harness');
      insert into public.strengths_responses (assessment_id, item_id, value) values ('${asm}', '${pick.item}', 3);
      insert into public.strengths_narrative_messages (assessment_id, role, content) values ('${asm}', 'user', 'harness probe');
      insert into public.strengths_teams (id, company_id, name, mission_type) values ('${team}', '${company}', 'harness probe', 'general');
      insert into public.strengths_team_members (team_id, profile_id) values ('${team}', '${person}');
      insert into public.strengths_team_evaluations (team_id, roster_hash, signals) values ('${team}', 'harness', '{}');
      insert into public.strengths_team_insights (company_id, narrative, stats, model) values ('${company}', 'harness probe', '{}', 'harness');
      insert into public.dashboard_ai_briefs (company_id, brief_date, content) values ('${company}', '2099-01-0${n}', 'harness probe');
      ${measure ? `do $$ begin
        -- connector arrived in 0258; a clone before it has no such column.
        if exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'external_pull_log' and column_name = 'connector') then
          insert into public.external_pull_log (measure_id, company_id, week_ending, connector, mapping_kind, outcome)
          values ('${measure}', '${company}', '2099-01-02', 'google_sheet', 'snapshot', 'skipped_exists');
        else
          insert into public.external_pull_log (measure_id, company_id, week_ending, mapping_kind, outcome)
          values ('${measure}', '${company}', '2099-01-02', 'snapshot', 'skipped_exists');
        end if;
      end $$;` : ""}
      insert into public.company_settings_events (company_id, field) values ('${company}', 'harness probe');
      insert into public.company_feature_events (company_id, feature, action) values ('${company}', 'harness probe', 'enabled');`;
  };
  const setup = (extra = "") => [pending, seedFor(pick.a!, pick.colleague!, pick.measure_a, 1), seedFor(pick.b!, pick.person_b!, null, 2), extra].join("\n");
  const TABLES = [
    "strengths_assessments", "strengths_results", "strengths_teams", "strengths_team_members", "strengths_team_evaluations",
    "strengths_team_insights", "dashboard_ai_briefs", "external_pull_log", "company_settings_events", "company_feature_events",
  ];
  const counts = (company: string) => `select concat_ws(',',
      (select count(*) from public.strengths_assessments where company_id = '${company}'),
      (select count(*) from public.strengths_results r join public.strengths_assessments a on a.id = r.assessment_id where a.company_id = '${company}'),
      (select count(*) from public.strengths_teams where company_id = '${company}'),
      (select count(*) from public.strengths_team_members m join public.strengths_teams t on t.id = m.team_id where t.company_id = '${company}'),
      (select count(*) from public.strengths_team_evaluations e join public.strengths_teams t on t.id = e.team_id where t.company_id = '${company}'),
      (select count(*) from public.strengths_team_insights where company_id = '${company}'),
      (select count(*) from public.dashboard_ai_briefs where company_id = '${company}'),
      (select count(*) from public.external_pull_log where company_id = '${company}'),
      (select count(*) from public.company_settings_events where company_id = '${company}'),
      (select count(*) from public.company_feature_events where company_id = '${company}')) as n;`;
  // A colleague's raw answers and assessment conversation, which stay theirs.
  const privateCounts = `select concat_ws(',',
      (select count(*) from public.strengths_responses r join public.strengths_assessments a on a.id = r.assessment_id where a.user_id = '${pick.colleague}' and a.version = 90001),
      (select count(*) from public.strengths_narrative_messages m join public.strengths_assessments a on a.id = m.assessment_id where a.user_id = '${pick.colleague}' and a.version = 90001)) as n;`;
  const asMember = async (sql: string, extra = ""): Promise<string> => {
    try {
      const [row] = await run<{ n: string }>(asCaller(pick.member!, setup(extra), sql));
      return row?.n ?? "no row";
    } catch (err) {
      return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
    }
  };
  const [truth] = await run<{ n: string }>(["begin;", setup(), counts(pick.a), "rollback;"].join("\n"));
  const ownCompany = await asMember(counts(pick.a));
  const otherCompany = await asMember(counts(pick.b));
  const colleaguePrivate = await asMember(privateCounts);
  const planted = await asMember(counts(pick.b), "create policy zz_harness_plant on public.dashboard_ai_briefs for select to authenticated using (true);");
  // A colleague's email, through profile_email (decision 7): theirs to
  // see, another company's never.
  const emails = await asMember(`select concat_ws(',',
      (public.profile_email('${pick.colleague}') is not null)::int,
      (public.profile_email('${pick.person_b}') is not null)::int) as n;`);
  const zero = TABLES.map(() => "0").join(",");
  const plantedCaught = planted !== zero && !planted.startsWith("ERROR");
  const ok = truth?.n === ownCompany && !ownCompany.split(",").includes("0") && otherCompany === zero && colleaguePrivate === "0,0" && plantedCaught && emails === "1,0";
  return [{
    name,
    granted: `a team member reads, per table, ${ownCompany} of their company's ${truth?.n ?? "?"} (${TABLES.join(", ")}) | a colleague's email, another company's person's: ${emails} (want 1,0)`,
    withheld: `another company's: ${otherCompany} (want all 0) | a colleague's raw strengths answers, assessment chat: ${colleaguePrivate} (want 0,0) | planted rule opening one table: ${plantedCaught ? "caught" : `missed (${planted})`}`,
    ok,
    detail: ok
      ? "everyone in a company reads its content, nobody reads another company's, and a person's raw strengths answers stay theirs"
      : "A TEAM MEMBER CANNOT READ THEIR COMPANY'S CONTENT, or can read another company's, or a colleague's raw answers (is 0253 applied?)",
  }];
}

// ---- An outside assistant gets the menu and nothing else (0270) ----
//
// Jason, 2026-10-13: an allow list, not a block list. A token carrying
// a client_id (one Supabase's OAuth server issued to an outside
// assistant) is refused on every table and every database function
// except the menu. Kept in step with 0270 by hand, deliberately: widen
// the menu in a migration without widening it here and the coverage
// check fails, and the other way round.
export const ASSISTANT_MENU = {
  // Readable through the table's own rules. No insert, update or
  // delete, except the adds.
  read: [
    "commitments", "commitment_occurrences", "issues",
    "success_measures", "success_measure_entries", "success_measure_targets",
    "functions", "function_roles", "function_decision_rights", "function_competencies",
    "companies", "profiles", "guide_assignments", "portfolio_assignments",
    // The plan (0276).
    "quarters", "strategic_focus_areas", "annual_goals", "priorities",
    "company_foundation", "foundation_items",
  ],
  // Insertable, narrowed to a fresh row (assistant_insert).
  add: ["commitments", "issues", "success_measure_entries"],
  // Readable only inside the meeting functions (assistant_meeting_summaries,
  // and since 0327 assistant_meetings and assistant_meeting_full).
  summaries: ["meetings", "meeting_analyses", "meeting_attendance"],
  // An assistant may add here and read nothing back (0281).
  addOnly: ["aimee_handoffs"],
  // The only functions the gate lets an assistant call. The two bot
  // functions (0308) check for a system admin themselves.
  // assistant_meetings, assistant_meeting_full and
  // assistant_company_people since 0327.
  // assistant_set_recap_video since 0328, which checks for an admin itself.
  // assistant_set_meeting_score_video since 0331, likewise.
  // assistant_how_to_recordings and assistant_save_how_to_video since
  // 0343, which check for a system admin themselves.
  rpc: ["assistant_meeting_summaries", "assistant_meetings", "assistant_meeting_full", "assistant_company_people", "assistant_record_bot_run", "assistant_bots", "assistant_set_recap_video", "assistant_set_meeting_score_video", "assistant_how_to_recordings", "assistant_save_how_to_video"],
} as const;

// The restrictive rules a table must carry, by where it sits on the menu.
export function requiredAssistantRules(schema: string, table: string): string[] {
  const m = ASSISTANT_MENU;
  if (schema === "public" && (m.addOnly as readonly string[]).includes(table)) {
    return ["assistant_insert:INSERT", "assistant_no_delete:DELETE", "assistant_no_select:SELECT", "assistant_no_update:UPDATE", "assistant_through_route:ALL"].sort();
  }
  if (schema !== "public" || !([...m.read, ...m.summaries] as readonly string[]).includes(table)) {
    return ["assistant_refused:ALL"];
  }
  // 0275: every menu table also refuses an assistant that did not come
  // through /api/mcp.
  const rules = ["assistant_no_update:UPDATE", "assistant_no_delete:DELETE", "assistant_through_route:ALL"];
  rules.push((m.add as readonly string[]).includes(table) ? "assistant_insert:INSERT" : "assistant_no_insert:INSERT");
  if ((m.summaries as readonly string[]).includes(table)) rules.push("assistant_summaries_only:SELECT");
  return rules.sort();
}

const ASSISTANT_CLAIMS = (sub: string) =>
  `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated","client_id":"harness-assistant"}';`;

// Coverage. Every table in public and storage carries exactly the
// rules its place on the menu requires, each testing is_assistant();
// every function an API caller could name is refused by the gate
// except the menu's; the gate is wired to PostgREST. Two plants, so a
// clean result means something: a table whose refusal was removed
// must be named, and a brand-new table must arrive with one (the event
// trigger).
async function assistantAllowListCoverage(run: Runner, pending: string): Promise<GrantProbe[]> {
  const out: GrantProbe[] = [];
  const plant = `
create table public.zz_harness_assistant_plant (id int);
create table public.zz_harness_assistant_born (id int);
drop policy if exists assistant_refused on public.zz_harness_assistant_plant;
create function public.zz_harness_assistant_fn() returns int language sql as 'select 1';
grant execute on function public.zz_harness_assistant_fn() to authenticated;`;

  // ---- tables
  let tableRows: Array<{ s: string; r: string; rls: boolean; rules: string[] | null; quals: string | null; permissive: number }> = [];
  try {
    tableRows = await run(["begin;", pending, plant, `
select n.nspname as s, c.relname as r, c.relrowsecurity as rls,
       (select array_agg(p.policyname || ':' || p.cmd order by p.policyname, p.cmd)
          from pg_policies p
         where p.schemaname = n.nspname and p.tablename = c.relname
           and p.permissive = 'RESTRICTIVE' and p.policyname like 'assistant\\_%') as rules,
       (select string_agg(coalesce(p.qual, '') || coalesce(p.with_check, ''), ' ')
          from pg_policies p
         where p.schemaname = n.nspname and p.tablename = c.relname
           and p.permissive = 'RESTRICTIVE' and p.policyname like 'assistant\\_%') as quals,
       (select count(*)::int from pg_policies p
         where p.schemaname = n.nspname and p.tablename = c.relname and p.permissive = 'PERMISSIVE') as permissive
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where c.relkind in ('r', 'p') and n.nspname in ('public', 'storage')
 order by 1, 2;`, "rollback;"].join("\n"));
  } catch (err) {
    out.push({ name: "assistant allow list · every table", granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 120)}` });
  }
  if (tableRows.length > 0) {
    const wrong: string[] = [];
    for (const t of tableRows) {
      if (t.r === "zz_harness_assistant_plant") continue;
      const want = requiredAssistantRules(t.s, t.r).join(",");
      const got = (t.rules ?? []).join(",");
      const rlsOk = t.rls || t.s === "storage";
      const testsAssistant = (t.quals ?? "").split("is_assistant").length - 1 >= (t.rules ?? []).length;
      // A storage table only Storage's own role may change is closed to
      // every signed-in caller when it has RLS on and no permissive rule
      // at all; 0270 relies on that, and fails if it stops being true.
      const closedToAll = t.s === "storage" && t.rls && t.permissive === 0 && got === "";
      if (closedToAll) continue;
      if (!rlsOk || got !== want || !testsAssistant) wrong.push(`${t.s}.${t.r} (has ${got || "none"}, needs ${want})`);
    }
    const missingFromDb = [...ASSISTANT_MENU.read, ...ASSISTANT_MENU.summaries].filter(
      (name) => !tableRows.some((t) => t.s === "public" && t.r === name)
    );
    const plantRow = tableRows.find((t) => t.r === "zz_harness_assistant_plant");
    const bornRow = tableRows.find((t) => t.r === "zz_harness_assistant_born");
    const plantCaught = plantRow ? (plantRow.rules ?? []).join(",") !== requiredAssistantRules("public", plantRow.r).join(",") : false;
    const bornRefused = (bornRow?.rules ?? []).join(",") === "assistant_refused:ALL";
    const checked = tableRows.length - 2;
    const ok = wrong.length === 0 && missingFromDb.length === 0 && plantCaught && bornRefused;
    out.push({
      name: "assistant allow list · every table",
      granted: `${checked} tables in public and storage checked; menu tables present: ${missingFromDb.length === 0 ? "all" : `MISSING ${missingFromDb.join(", ")}`}`,
      withheld: `tables without the rule their place needs: ${wrong.length === 0 ? "none" : wrong.slice(0, 6).join("; ") + (wrong.length > 6 ? ` …and ${wrong.length - 6} more` : "")} | planted table with its refusal removed: ${plantCaught ? "caught" : "MISSED"} | a new table: ${bornRefused ? "born refusing" : "NOT REFUSED"}`,
      ok,
      detail: ok
        ? "every table carries the assistant rule its place on the menu requires, and a new table is born refusing"
        : "A TABLE IS MISSING ITS ASSISTANT RULE, or the check cannot see one (is 0270 applied?)",
    });
  }

  // ---- functions and entry points
  let gate: { allowed: string | null; refused: number; total: number; config: string | null; paths: string; app: string } | undefined;
  try {
    // The session check (0272) is its own probe below; here every
    // simulated assistant counts as having a live session, so this
    // measures the menu alone.
    // Likewise the route check (0275), its own probe below.
    const liveSession = `create or replace function public.assistant_session_live() returns boolean language sql as 'select true';
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
create or replace function public.assistant_client_trusted(p_client_id text) returns boolean language sql as 'select true';
-- The role rule (0284, 0308) is the role probe's; here the simulated
-- assistant signs in as an open role.
create or replace function public.auth_role() returns text language sql stable security definer set search_path = public as 'select ''team_member''::text';`;
    [gate] = await run(["begin;", pending, plant, liveSession, `
create temp table _gate (kind text, item text, outcome text) on commit drop;
do $$
declare f record; outcome text;
begin
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated","client_id":"harness-assistant"}', true);
  for f in
    select distinct p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'graphql_public') and p.prokind = 'f'
       and p.prorettype <> 'trigger'::regtype and p.prorettype <> 'event_trigger'::regtype
       and has_function_privilege('authenticated', p.oid, 'execute')
  loop
    perform set_config('request.method', 'POST', true);
    perform set_config('request.path', '/rpc/' || f.proname, true);
    begin
      perform public.assistant_request_gate();
      outcome := 'allowed';
    exception when insufficient_privilege then outcome := 'refused';
    end;
    insert into _gate values ('rpc', f.proname, outcome);
  end loop;
  for f in
    select * from (values ('GET','/commitments'), ('HEAD','/issues'), ('POST','/commitments'), ('POST','/issues'),
                          ('POST','/success_measure_entries'), ('GET','/rpc/assistant_meeting_summaries'),
                          ('PATCH','/commitments'), ('DELETE','/commitments'), ('GET','/coaching_conversations'),
                          ('GET','/meetings'), ('POST','/rpc/graphql'), ('GET','/'), ('POST','/notifications'),
                          ('GET','/priority_progress'), ('GET','/priorities'), ('GET','/foundation_items'),
                          ('POST','/priorities'), ('PATCH','/annual_goals')) v(m, p)
  loop
    perform set_config('request.method', f.m, true);
    perform set_config('request.path', f.p, true);
    begin
      perform public.assistant_request_gate();
      outcome := 'allowed';
    exception when insufficient_privilege then outcome := 'refused';
    end;
    insert into _gate values ('path', f.m || ' ' || f.p, outcome);
  end loop;
  -- The app's own sign-in, through the same gate: never refused.
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  perform set_config('request.method', 'POST', true);
  perform set_config('request.path', '/rpc/record_coach_memory', true);
  begin
    perform public.assistant_request_gate();
    insert into _gate values ('app', 'POST /rpc/record_coach_memory', 'allowed');
  exception when insufficient_privilege then insert into _gate values ('app', 'POST /rpc/record_coach_memory', 'refused');
  end;
end $$;
select (select string_agg(item, ',' order by item) from _gate where kind = 'rpc' and outcome = 'allowed') as allowed,
       (select count(*)::int from _gate where kind = 'rpc' and outcome = 'refused') as refused,
       (select count(*)::int from _gate where kind = 'rpc') as total,
       (select string_agg(c, ',') from pg_roles r, unnest(r.rolconfig) c where r.rolname = 'authenticator' and c like 'pgrst.db_pre_request=%') as config,
       (select string_agg(item || ' ' || outcome, '; ' order by item) from _gate where kind = 'path') as paths,
       (select outcome from _gate where kind = 'app') as app;`, "rollback;"].join("\n"));
  } catch (err) {
    out.push({ name: "assistant allow list · every function", granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` });
  }
  if (gate) {
    const wantAllowed = [...ASSISTANT_MENU.rpc].sort().join(",");
    const pathOutcome = (mp: string) =>
      gate!.paths.split("; ").find((x) => x.startsWith(`${mp} `))?.slice(mp.length + 1);
    const menuPaths = ["GET /commitments", "HEAD /issues", "POST /commitments", "POST /issues", "POST /success_measure_entries", "GET /rpc/assistant_meeting_summaries", "GET /priorities", "GET /foundation_items"];
    const offPaths = ["PATCH /commitments", "DELETE /commitments", "GET /coaching_conversations", "GET /meetings", "POST /rpc/graphql", "POST /notifications", "GET /priority_progress", "GET /", "POST /priorities", "PATCH /annual_goals"];
    const menuOk = menuPaths.every((p) => pathOutcome(p) === "allowed");
    const offOk = offPaths.every((p) => pathOutcome(p) === "refused");
    const ok = (gate.allowed ?? "") === wantAllowed && gate.refused === gate.total - ASSISTANT_MENU.rpc.length &&
      gate.config === "pgrst.db_pre_request=public.assistant_request_gate" && menuOk && offOk && gate.app === "allowed";
    out.push({
      name: "assistant allow list · every function",
      granted: `functions an assistant may call: ${gate.allowed ?? "none"} (want ${wantAllowed}) | menu paths: ${menuOk ? "allowed" : "SOME REFUSED"} | the app's own sign-in through the gate: ${gate.app}`,
      withheld: `functions refused: ${gate.refused} of ${gate.total} callable by a signed-in user, the planted one among them | off-menu paths: ${offOk ? "refused" : "SOME ALLOWED"} | gate wired: ${gate.config ?? "NO"}`,
      ok,
      detail: ok
        ? "an assistant may call the menu's functions and paths, every other function and path is refused before it runs, and the app is not"
        : `THE GATE LETS AN ASSISTANT REACH SOMETHING OFF THE MENU, or refuses the app (paths: ${gate.paths})`,
    });
  }
  return out;
}

// Behaviour, as one person with and without an assistant's client_id.
// The same rows decide both; the only difference is the claim.
//   reads     the menu reads the same with and without it; their own
//             Aimee conversation and notification read 0 with it; a
//             meeting reads 0 directly and comes back, without its
//             transcript, through the summary function
//   adds      their own open commitment, an open issue and a new
//             measure value land; a commitment for somebody else, one
//             already kept, a resolved issue, and a value over an
//             existing week are refused
//   never     updating or deleting their own commitment, or changing a
//             value, reaches 0 rows (and does reach 1 without the
//             claim, so the refusal is the assistant rule's)
// Red before 0270: every off-menu read and write lands.
async function assistantAllowListBehaviour(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const M = ids.member;
  const CO = ids.memberCompany;
  const A = ids.companyAdmin;
  const ACO = ids.companyAdminCompany;
  const [pick] = await run<{ measure: string | null }>(
    `select (select m.id::text from public.success_measures m where m.company_id = '${ACO}' order by m.id limit 1) as measure;`
  );
  if (!pick?.measure) {
    return [{ name: "assistant allow list · as the person", granted: "not attempted", withheld: "the company admin's company has no measure", ok: false, detail: "NOT PROVEN" }];
  }
  const row = { commitment: randomUUID(), conversation: randomUUID(), meeting: randomUUID() };
  const WEEK = "2099-01-02";
  // The route check (0275) is its own probe; here every simulated
  // assistant counts as having come through /api/mcp.
  const setup = `${pending}
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
insert into public.commitments (id, company_id, owner_id, description, week_ending, due_date, status)
values ('${row.commitment}', '${CO}', '${M}', 'harness 0270 mine', current_date, current_date, 'open');
insert into public.coaching_conversations (id, company_id, created_by, title, mode)
values ('${row.conversation}', '${CO}', '${M}', 'harness 0270 private', 'general');
insert into public.notifications (recipient_id, company_id, kind, href, title)
values ('${M}', '${CO}', 'harness', '/dashboard', 'harness 0270');
insert into public.meetings (id, company_id, provider_file_id, file_name, content_hash, transcript_text, meeting_title, status)
values ('${row.meeting}', '${CO}', 'harness-0270', 'harness.txt', 'harness-0270', 'HARNESS SECRET TRANSCRIPT', 'harness 0270 meeting', 'complete');
insert into public.meeting_analyses (meeting_id, analysis_markdown, model, facilitation_review_json)
values ('${row.meeting}', 'harness 0270 summary', 'harness', '{"secret":"HARNESS SECRET REVIEW"}');
insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${pick.measure}', '2098-12-26', 1);`;

  const as = async (sub: string, assistant: boolean, stmt: string): Promise<string> => {
    try {
      const rows = await run<Record<string, unknown>>([
        "begin;", setup, "set local role authenticated;",
        assistant ? ASSISTANT_CLAIMS(sub) : `set local request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';`,
        stmt, "rollback;",
      ].join("\n"));
      const v = rows[0] ? Object.values(rows[0])[0] : "no row";
      return String(v);
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/row-level security|42501/i.test(msg)) return "refused";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 70)}`;
    }
  };
  const count = (from: string) => `select count(*)::int as n from ${from};`;
  const wrote = (stmt: string) => `with w as (${stmt} returning 1) select count(*)::int as n from w;`;

  // Reads: the menu the same either way; private reads to 0.
  const menuTables = ["public.commitments", "public.issues", "public.success_measures", "public.functions", "public.profiles", "public.companies"];
  const menuWith: string[] = [];
  const menuWithout: string[] = [];
  for (const t of menuTables) {
    menuWithout.push(await as(M, false, count(t)));
    menuWith.push(await as(M, true, count(t)));
  }
  const menuSame = menuWith.join(",") === menuWithout.join(",") && menuWithout.every((n) => Number(n) > 0);
  const privateRead = async (from: string) => [await as(M, false, count(from)), await as(M, true, count(from))].join("→");
  const conversation = await privateRead(`public.coaching_conversations where id = '${row.conversation}'`);
  const notification = await privateRead(`public.notifications where recipient_id = '${M}' and title = 'harness 0270'`);
  const meetingDirect = await privateRead(`public.meetings where id = '${row.meeting}'`);
  const analysisDirect = await privateRead(`public.meeting_analyses where meeting_id = '${row.meeting}'`);
  const summary = await as(M, true,
    `select coalesce((select summary from public.assistant_meeting_summaries('${CO}', 20) where meeting_id = '${row.meeting}'), 'none') as s;`);
  const summaryLeaks = await as(M, true,
    `select count(*)::int as n from public.assistant_meeting_summaries('${CO}', 20) s where s::text ilike '%HARNESS SECRET%';`);

  // Adds.
  const ownCommitment = await as(M, true, wrote(`insert into public.commitments (company_id, owner_id, description, week_ending, due_date) values ('${CO}', '${M}', 'harness 0270 added', current_date, current_date)`));
  const othersCommitment = await as(A, true, wrote(`insert into public.commitments (company_id, owner_id, description, week_ending, due_date) values ('${ACO}', (select id from public.profiles where company_id = '${ACO}' and id <> '${A}' and status = 'active' limit 1), 'harness 0270 theirs', current_date, current_date)`));
  const keptCommitment = await as(M, true, wrote(`insert into public.commitments (company_id, owner_id, description, week_ending, due_date, status, completed_at) values ('${CO}', '${M}', 'harness 0270 kept', current_date, current_date, 'kept_on_time', now())`));
  const openIssue = await as(M, true, wrote(`insert into public.issues (company_id, title) values ('${CO}', 'harness 0270 issue')`));
  const resolvedIssue = await as(M, true, wrote(`insert into public.issues (company_id, title, status, resolved_at) values ('${CO}', 'harness 0270 resolved', 'resolved', now())`));
  const newValue = await as(A, true, wrote(`insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${pick.measure}', '${WEEK}', 5)`));
  const overValue = await as(A, true, wrote(`insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${pick.measure}', '2098-12-26', 9) on conflict (measure_id, week_ending) do update set value_number = excluded.value_number`));

  // Never: reaches nothing with the claim, reaches the row without it.
  const pair = async (sub: string, stmt: string) => [await as(sub, false, wrote(stmt)), await as(sub, true, wrote(stmt))].join("→");
  const markKept = await pair(M, `update public.commitments set status = 'kept_on_time', completed_at = now(), resolved_by_role = 'owner' where id = '${row.commitment}'`);
  const deleteOwn = await pair(M, `delete from public.commitments where id = '${row.commitment}'`);
  const changeValue = await pair(A, `update public.success_measure_entries set value_number = 2 where measure_id = '${pick.measure}' and week_ending = '2098-12-26'`);

  const readsOk = menuSame && conversation === "1→0" && notification === "1→0" && meetingDirect === "1→0" &&
    analysisDirect === "1→0" && summary === "harness 0270 summary" && summaryLeaks === "0";
  const addsOk = ownCommitment === "1" && othersCommitment === "refused" && keptCommitment === "refused" &&
    openIssue === "1" && resolvedIssue === "refused" && newValue === "1" && overValue === "refused";
  const neverOk = markKept === "1→0" && deleteOwn === "1→0" && changeValue === "1→0";
  return [
    {
      name: "assistant allow list · reads as the person",
      granted: `menu tables (${menuTables.map((t) => t.replace("public.", "")).join(", ")}) with the claim ${menuWith.join(",")} = without ${menuWithout.join(",")} | a meeting summary through the function: ${summary}`,
      withheld: `own Aimee conversation ${conversation}, own notification ${notification}, a meeting read directly ${meetingDirect}, its analysis ${analysisDirect} (want 1→0 each, without→with) | transcript or review text in what the function returns: ${summaryLeaks} (want 0)`,
      ok: readsOk,
      detail: readsOk
        ? "an assistant reads the menu exactly as the person does, and nothing private: not their own Aimee conversation, not a transcript"
        : "AN ASSISTANT READS OFF THE MENU, or reads the menu differently from the person (is 0270 applied?)",
    },
    {
      name: "assistant allow list · the three adds",
      granted: `own open commitment ${ownCommitment}, open issue ${openIssue}, new measure value ${newValue} (want 1 each)`,
      withheld: `a commitment for somebody else ${othersCommitment}, one already kept ${keptCommitment}, a resolved issue ${resolvedIssue}, a value over an existing week ${overValue} (want refused each)`,
      ok: addsOk,
      detail: addsOk
        ? "an assistant adds the person's own open commitment, an open issue and a new value, and nothing dressed as more"
        : "AN ASSISTANT'S ADD IS REFUSED, or a dressed-up add lands (is 0270 applied?)",
    },
    {
      name: "assistant allow list · never update or delete",
      granted: `the same statements without the claim reach the row: mark kept ${markKept.split("→")[0]}, delete ${deleteOwn.split("→")[0]}, change a value ${changeValue.split("→")[0]}`,
      withheld: `with the claim: mark own commitment kept ${markKept.split("→")[1]}, delete it ${deleteOwn.split("→")[1]}, change a value ${changeValue.split("→")[1]} (want 0 each)`,
      ok: neverOk,
      detail: neverOk
        ? "an assistant cannot mark a commitment kept, delete one, or change a value; the person can, so the refusal is the assistant rule's"
        : "AN ASSISTANT CAN UPDATE OR DELETE, or the control did not reach the row (is 0270 applied?)",
    },
  ];
}

// ---- A revoked assistant is refused at once (0272) -----------------
//
// Revoking an assistant deletes its session, but its access token is a
// signed JWT that stays valid for up to an hour. The gate now checks the
// token's session still exists, is the caller's and this client's. A
// real OAuth client and session are created in the transaction:
//   granted   a live session reaches the menu; the app's own sign-in
//             (no client_id) passes with no session at all
//   withheld  the same token once its session is deleted (what revoking
//             does), and a token naming another client's session
// Red before 0272: the deleted session still reaches the menu.
async function assistantSessionProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "assistant session · revoked is refused at once";
  const C = randomUUID();
  const OTHER = randomUUID();
  const S = randomUUID();
  const M = ids.member;
  let row: { live: string; revoked: string; wrong_client: string; app: string } | undefined;
  try {
    // The route check (0275) and the client check (0280) are their own
    // probes; here they always pass.
    [row] = await run(["begin;", pending, `
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
create or replace function public.assistant_client_trusted(p_client_id text) returns boolean language sql as 'select true';
insert into auth.oauth_clients (id, client_name, registration_type, redirect_uris, grant_types, token_endpoint_auth_method)
values ('${C}', 'harness 0272', 'manual', 'http://127.0.0.1/callback', 'authorization_code', 'none'),
       ('${OTHER}', 'harness 0272 other', 'manual', 'http://127.0.0.1/callback', 'authorization_code', 'none');
insert into auth.sessions (id, user_id, oauth_client_id) values ('${S}', '${M}', '${C}');
create temp table _s (k text, outcome text) on commit drop;
do $$
declare outcome text;
begin
  perform set_config('request.method', 'GET', true);
  perform set_config('request.path', '/commitments', true);
  -- live session, its own client
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated","client_id":"${C}","session_id":"${S}"}', true);
  begin perform public.assistant_request_gate(); outcome := 'allowed';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _s values ('live', outcome);
  -- another client's id on this session
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated","client_id":"${OTHER}","session_id":"${S}"}', true);
  begin perform public.assistant_request_gate(); outcome := 'allowed';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _s values ('wrong_client', outcome);
  -- the app's own sign-in: no client_id, no session needed
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  begin perform public.assistant_request_gate(); outcome := 'allowed';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _s values ('app', outcome);
  -- revoked: the session is gone
  delete from auth.sessions where id = '${S}';
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated","client_id":"${C}","session_id":"${S}"}', true);
  begin perform public.assistant_request_gate(); outcome := 'allowed';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _s values ('revoked', outcome);
end $$;
select (select outcome from _s where k = 'live') as live,
       (select outcome from _s where k = 'revoked') as revoked,
       (select outcome from _s where k = 'wrong_client') as wrong_client,
       (select outcome from _s where k = 'app') as app;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const ok = row?.live === "allowed" && row?.app === "allowed" && row?.revoked === "refused PT401" && row?.wrong_client === "refused PT401";
  return [{
    name,
    granted: `a live assistant session reaches the menu: ${row?.live} | the app's own sign-in, no session needed: ${row?.app}`,
    withheld: `the same token after its session is deleted (revoked): ${row?.revoked} | naming another client's session: ${row?.wrong_client} (want refused PT401 each, a 401)`,
    ok,
    detail: ok
      ? "an assistant's token stops reaching the database the moment its session is revoked, with a 401"
      : "A REVOKED ASSISTANT TOKEN STILL REACHES THE DATABASE (is 0272 applied?)",
  }];
}

// ---- The assistant action log (0273) ---------------------------------
//
// assistant_actions is written by the MCP route with the service role
// and read by: the person (their own rows), a system admin, the
// company's company_admin, an assigned guide.
//   granted   the person reads both their rows (one naming the company,
//             one naming none); the company's admin reads the company's
//             one; a system admin reads both
//   withheld  a member of another company reads none; the person cannot
//             write a row; the person's own assistant token reads none
// Red before 0273: the table does not exist.
async function assistantActionLogProbes(run: Runner, pending: string): Promise<GrantProbe[]> {
  const name = "assistant action log · who reads it";
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
create temp table _a (k text, v text) on commit drop;
do $$
declare
  co uuid; subj uuid; adm uuid; outsider uuid; sa uuid; n int; outcome text;
begin
  select p.company_id, p.id into co, subj from public.profiles p
   where p.role = 'team_member' and p.status = 'active' and p.company_id is not null
     and exists (select 1 from public.profiles a where a.company_id = p.company_id and a.role = 'company_admin' and a.status = 'active')
   order by p.id limit 1;
  select id into adm from public.profiles where company_id = co and role = 'company_admin' and status = 'active' order by id limit 1;
  select id into outsider from public.profiles where company_id is not null and company_id <> co and role = 'team_member' and status = 'active' order by id limit 1;
  select id into sa from public.profiles where role = 'system_admin' and status = 'active' order by id limit 1;
  insert into public.assistant_actions (profile_id, company_id, client_id, tool, outcome)
  values (subj, co, 'harness-0273', 'open_issues', 'ok'), (subj, null, 'harness-0273', 'who_am_i', 'ok');

  perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', subj), true);
  execute 'set local role authenticated';
  select count(*) into n from public.assistant_actions where client_id = 'harness-0273';
  execute 'reset role'; insert into _a values ('person', n::text);

  perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', adm), true);
  execute 'set local role authenticated';
  select count(*) into n from public.assistant_actions where client_id = 'harness-0273';
  execute 'reset role'; insert into _a values ('company_admin', n::text);

  perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', sa), true);
  execute 'set local role authenticated';
  select count(*) into n from public.assistant_actions where client_id = 'harness-0273';
  execute 'reset role'; insert into _a values ('system_admin', n::text);

  perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', outsider), true);
  execute 'set local role authenticated';
  select count(*) into n from public.assistant_actions where client_id = 'harness-0273';
  execute 'reset role'; insert into _a values ('outsider', n::text);

  perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated","client_id":"harness-0273"}', subj), true);
  execute 'set local role authenticated';
  select count(*) into n from public.assistant_actions where client_id = 'harness-0273';
  execute 'reset role'; insert into _a values ('assistant', n::text);

  perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', subj), true);
  execute 'set local role authenticated';
  begin
    insert into public.assistant_actions (profile_id, company_id, client_id, tool, outcome)
    values (subj, co, 'harness-0273', 'forged', 'ok');
    outcome := 'written';
  exception when others then outcome := 'refused ' || sqlstate; end;
  execute 'reset role'; insert into _a values ('person_write', outcome);
end $$;
select (select v from _a where k = 'person') as person,
       (select v from _a where k = 'company_admin') as company_admin,
       (select v from _a where k = 'system_admin') as system_admin,
       (select v from _a where k = 'outsider') as outsider,
       (select v from _a where k = 'assistant') as assistant,
       (select v from _a where k = 'person_write') as person_write;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const ok = row?.person === "2" && row?.company_admin === "1" && row?.system_admin === "2"
    && row?.outsider === "0" && row?.assistant === "0" && row?.person_write === "refused 42501";
  return [{
    name,
    granted: `the person: ${row?.person} of 2 | their company admin: ${row?.company_admin} of 1 (the company's row) | a system admin: ${row?.system_admin} of 2`,
    withheld: `another company's member: ${row?.outsider} | the person's assistant token: ${row?.assistant} | the person writing a row: ${row?.person_write} (want 0, 0, refused 42501)`,
    ok,
    detail: ok
      ? "the action log reads as the person, their company admin and system admins, and nobody but the service role writes it"
      : "THE ASSISTANT ACTION LOG READS OR WRITES WIDER THAN 0273 SAYS",
  }];
}

// ---- The Lead is the only seat (0274) ---------------------------------
//
// Jason, 2026-10-14: Lead, Track and Decide are one seat, the Lead.
//   granted   a team member who LEADS a function records a value on its
//             measure, and changes it
//   withheld  the same team member on a function they do not lead
//             records nothing and changes nothing; and the separate
//             seats are gone: functions has no track_id or decide_id
// Red before 0274 (a separate Tracker's insert landed) and before 0277
// (the columns still existed).
async function leadIsOnlySeatProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "measure values · the Lead is the only seat";
  const LF = randomUUID(), LM = randomUUID(), TF = randomUUID(), TM = randomUUID(), TE = randomUUID();
  const M = ids.member, C = ids.memberCompany;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into public.functions (id, company_id, title, lead_id) values ('${LF}', '${C}', 'probe 0274 led', '${M}');
insert into public.functions (id, company_id, title) values ('${TF}', '${C}', 'probe 0274 not led');
insert into public.success_measures (id, function_id, description) values ('${LM}', '${LF}', 'probe led measure'), ('${TM}', '${TF}', 'probe tracked measure');
insert into public.success_measure_entries (id, measure_id, week_ending, value_number) values ('${TE}', '${TM}', public.friday_of(current_date - 14), 5);
create temp table _l (k text, v text) on commit drop;
grant all on _l to authenticated;
select set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
set local role authenticated;
do $$
declare n int; outcome text;
begin
  begin
    insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${LM}', public.friday_of(current_date - 7), 1);
    outcome := 'inserted';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _l values ('lead_insert', outcome);
  update public.success_measure_entries set value_number = 2 where measure_id = '${LM}';
  get diagnostics n = row_count; insert into _l values ('lead_update', n::text);
  begin
    insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${TM}', public.friday_of(current_date - 7), 1);
    outcome := 'inserted';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _l values ('tracker_insert', outcome);
  update public.success_measure_entries set value_number = 9 where id = '${TE}';
  get diagnostics n = row_count; insert into _l values ('tracker_update', n::text);
end $$;
reset role;
select (select count(*)::text from information_schema.columns
         where table_schema = 'public' and table_name = 'functions' and column_name in ('track_id', 'decide_id')) as seat_columns,
       (select v from _l where k = 'lead_insert') as lead_insert,
       (select v from _l where k = 'lead_update') as lead_update,
       (select v from _l where k = 'tracker_insert') as tracker_insert,
       (select v from _l where k = 'tracker_update') as tracker_update;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const ok = row?.lead_insert === "inserted" && row?.lead_update === "1"
    && row?.tracker_insert === "refused 42501" && row?.tracker_update === "0" && row?.seat_columns === "0";
  return [{
    name,
    granted: `the function's Lead records a value: ${row?.lead_insert} | and changes it: ${row?.lead_update} row`,
    withheld: `the same person on a function they do not lead records one: ${row?.tracker_insert} | changes one: ${row?.tracker_update} rows | track_id/decide_id columns left: ${row?.seat_columns} (want refused 42501, 0, 0)`,
    ok,
    detail: ok
      ? "only the Lead (and admins) write a function's values, and the separate Track and Decide seats are gone"
      : "SOMEONE BUT THE LEAD WRITES MEASURE VALUES, OR THE TRACK/DECIDE COLUMNS REMAIN (are 0274 and 0277 applied?)",
  }];
}

// ---- Through the route only (0275) -----------------------------------
//
// Jason, 2026-10-14 (Phase 2b): an assistant's token reaches the
// database only through /api/mcp, so every call is logged and limited.
// The route sends the instance's route key; the database holds its hash.
// Here a test key's hash is planted for the length of the transaction.
//   granted   with the key: the gate passes a menu read and an add; the
//             person's commitments read as an assistant; an add lands.
//             The app's own sign-in, with no key, is untouched.
//   withheld  the same assistant token without the key, or with a wrong
//             one: the gate refuses (42501) a read and an add, the table
//             reads 0 rows, and the add is refused.
// Red before 0275: without the key everything is allowed.
async function assistantRouteOnlyProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "assistant · only through the MCP route";
  const M = ids.member, CO = ids.memberCompany;
  const KEY = "harness-route-key-0275";
  const C = "harness-0275";
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
-- The session check (0272) and the client check (0280) are their own
-- probes; here they always pass.
create or replace function public.assistant_session_live() returns boolean language sql as 'select true';
create or replace function public.assistant_client_trusted(p_client_id text) returns boolean language sql as 'select true';
do $$ begin
  if to_regclass('aims_private.mcp_route_key') is not null then
    execute 'delete from aims_private.mcp_route_key';
    execute format('insert into aims_private.mcp_route_key (id, key_sha256) values (true, %L)', encode(sha256(convert_to('${KEY}', 'UTF8')), 'hex'));
  end if;
end $$;
insert into public.commitments (company_id, owner_id, description, week_ending, due_date) values ('${CO}', '${M}', 'harness 0275 seen', current_date, current_date);
create temp table _r (k text, v text) on commit drop;
grant all on _r to authenticated;
set local role authenticated;
do $$
declare n int; outcome text; hdr text;
begin
  foreach hdr in array array['none', 'wrong', 'right'] loop
    perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated","client_id":"${C}"}', true);
    perform set_config('request.headers', case hdr
      when 'none' then '{}'
      when 'wrong' then '{"x-aims-route-key":"not-the-key"}'
      else '{"x-aims-route-key":"${KEY}"}' end, true);
    perform set_config('request.method', 'GET', true);
    perform set_config('request.path', '/commitments', true);
    begin perform public.assistant_request_gate(); outcome := 'allowed';
    exception when others then outcome := 'refused ' || sqlstate; end;
    insert into _r values (hdr || '_gate_read', outcome);
    perform set_config('request.method', 'POST', true);
    begin perform public.assistant_request_gate(); outcome := 'allowed';
    exception when others then outcome := 'refused ' || sqlstate; end;
    insert into _r values (hdr || '_gate_add', outcome);
    select count(*) into n from public.commitments where owner_id = '${M}';
    insert into _r values (hdr || '_rows', n::text);
    begin
      insert into public.commitments (company_id, owner_id, description, week_ending, due_date)
      values ('${CO}', '${M}', 'harness 0275 added ' || hdr, current_date, current_date);
      outcome := 'inserted';
    exception when others then outcome := 'refused ' || sqlstate; end;
    insert into _r values (hdr || '_add', outcome);
  end loop;
  -- The app's own sign-in: no client_id, no key.
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  perform set_config('request.headers', '{}', true);
  perform set_config('request.method', 'GET', true);
  begin perform public.assistant_request_gate(); outcome := 'allowed';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('app_gate', outcome);
  select count(*) into n from public.commitments where owner_id = '${M}';
  insert into _r values ('app_rows', n::text);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _r;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ok =
    r.right_gate_read === "allowed" && r.right_gate_add === "allowed" && Number(r.right_rows) > 0 && r.right_add === "inserted" &&
    r.app_gate === "allowed" && Number(r.app_rows) > 0 &&
    ["none", "wrong"].every((h) =>
      r[`${h}_gate_read`] === "refused 42501" && r[`${h}_gate_add`] === "refused 42501" && r[`${h}_rows`] === "0" && r[`${h}_add`] === "refused 42501");
  return [{
    name,
    granted: `with the route key: gate read ${r.right_gate_read}, gate add ${r.right_gate_add}, reads ${r.right_rows} rows, add ${r.right_add} | the app's own sign-in, no key: gate ${r.app_gate}, reads ${r.app_rows} rows`,
    withheld: `no key: gate read ${r.none_gate_read}, gate add ${r.none_gate_add}, reads ${r.none_rows} rows, add ${r.none_add} | wrong key: gate read ${r.wrong_gate_read}, gate add ${r.wrong_gate_add}, reads ${r.wrong_rows} rows, add ${r.wrong_add} (want refused 42501, refused 42501, 0, refused 42501)`,
    ok,
    detail: ok
      ? "an assistant's token reads and adds only through /api/mcp; sent straight to the database it is refused at the gate and at the table"
      : "AN ASSISTANT'S TOKEN STILL REACHES THE DATABASE AROUND THE MCP ROUTE (is 0275 applied?)",
  }];
}

// ---- The plan, read by an assistant (0276) ----------------------------
//
// Jason, 2026-10-14: an assistant reads quarterly priorities, annual
// goals, focus areas, purpose and vision, and core values.
//   granted   each of the six plan tables reads the same rows as an
//             assistant as it does for the person, and more than none
//   withheld  an assistant adds a priority, renames a goal, or deletes
//             a core value: refused, 0 rows, 0 rows
// Red before 0276: assistant_refused gives the assistant 0 rows.
// The route check (0275) has its own probe; it is stubbed open here.
async function assistantPlanReadProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "assistant reads the plan · as the person";
  const M = ids.member, CO = ids.memberCompany;
  const Q = randomUUID(), S = randomUUID(), G = randomUUID(), P = randomUUID(), V = randomUUID();
  const tables = ["quarters", "strategic_focus_areas", "annual_goals", "priorities", "company_foundation", "foundation_items"];
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
insert into public.quarters (id, company_id, label, start_date, end_date, status) values ('${Q}', '${CO}', 'Harness 0276', '2099-01-01', '2099-03-31', 'closed');
insert into public.strategic_focus_areas (id, company_id, title) values ('${S}', '${CO}', 'harness 0276 focus');
insert into public.annual_goals (id, company_id, sfa_id, title, owner_id) values ('${G}', '${CO}', '${S}', 'harness 0276 goal', '${M}');
insert into public.priorities (id, company_id, quarter_id, annual_goal_id, title, owner_id) values ('${P}', '${CO}', '${Q}', '${G}', 'harness 0276 priority', '${M}');
insert into public.company_foundation (company_id, purpose_statement) values ('${CO}', 'harness 0276 purpose') on conflict (company_id) do nothing;
insert into public.foundation_items (id, company_id, kind, title) values ('${V}', '${CO}', 'core_value', 'harness 0276 value');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare t text; n int; outcome text;
begin
  foreach t in array array[${tables.map((t) => `'${t}'`).join(", ")}] loop
    perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
    execute format('select count(*) from public.%I where company_id = %L', t, '${CO}') into n;
    insert into _p values (t || '_person', n::text);
    perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated","client_id":"harness-0276"}', true);
    execute format('select count(*) from public.%I where company_id = %L', t, '${CO}') into n;
    insert into _p values (t || '_assistant', n::text);
  end loop;
  begin
    insert into public.priorities (company_id, quarter_id, title, owner_id) values ('${CO}', '${Q}', 'harness 0276 added', '${M}');
    outcome := 'inserted';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _p values ('add_priority', outcome);
  update public.annual_goals set title = 'renamed' where id = '${G}';
  get diagnostics n = row_count; insert into _p values ('rename_goal', n::text);
  delete from public.foundation_items where id = '${V}';
  get diagnostics n = row_count; insert into _p values ('delete_value', n::text);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const reads = tables.map((t) => `${t} ${r[`${t}_person`]}→${r[`${t}_assistant`]}`);
  const readsOk = tables.every((t) => Number(r[`${t}_person`]) > 0 && r[`${t}_person`] === r[`${t}_assistant`]);
  const writesOk = r.add_priority === "refused 42501" && r.rename_goal === "0" && r.delete_value === "0";
  return [{
    name,
    granted: `rows as the person → as their assistant: ${reads.join(" | ")}`,
    withheld: `assistant adds a priority: ${r.add_priority} | renames a goal: ${r.rename_goal} rows | deletes a core value: ${r.delete_value} rows (want refused 42501, 0, 0)`,
    ok: readsOk && writesOk,
    detail: readsOk && writesOk
      ? "an assistant reads the plan exactly as the person does, and changes none of it"
      : "AN ASSISTANT READS THE PLAN DIFFERENTLY FROM THE PERSON, OR CHANGES IT (is 0276 applied?)",
  }];
}

// ---- Assistant meetings (0327) -----------------------------------------
//
// Jason, 2026-11-18. Through an AI app, a meeting's transcript, speaker
// map and facilitation review reach only the company's assigned AiMS
// Coach and a system admin. Everyone else who can read the meeting gets
// its summary and attendance, with those three null. Coaching calls
// reach nobody. Attendance is read inside the functions only, never
// written. Red before 0327: the functions do not exist.
async function assistantMeetingProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "assistant meetings · the coach reads the transcript";
  const CO = ids.memberCompany;
  const M = ids.member;
  const uid = (tag: string) => `aaaa0327-0000-4000-8000-0000000000${tag}`;
  const COACH = uid("01"), FREECOACH = uid("02"), SA = uid("03"), ADMIN = uid("04");
  const TEAM = uid("20"), CALL = uid("21");
  const person = (id: string, company: string | null, full: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values ('${id}', ${company ? `'${company}'` : "null"}, '${full}', '${role}', 'active');`;
  const meeting = (id: string, kind: string) => `
insert into public.meetings (id, company_id, provider_file_id, file_name, content_hash, transcript_text, meeting_title, status, kind)
values ('${id}', '${CO}', 'harness:${id}', 'h.txt', 'harness-${id}', 'Speaker 1: HARNESS 0327 ${kind}', 'Harness 0327 ${kind}', 'complete', '${kind}');
insert into public.meeting_analyses (meeting_id, analysis_markdown, model, facilitation_review_json)
values ('${id}', 'harness 0327 summary', 'harness', '{"k":"HARNESS 0327 REVIEW"}');`;
  const people: Array<[string, string]> = [["member", M], ["admin", ADMIN], ["coach", COACH], ["unassigned_coach", FREECOACH], ["system_admin", SA]];
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
${person(COACH, null, "Harness 0327 Coach", "aims_guide")}
${person(FREECOACH, null, "Harness 0327 Other Coach", "aims_guide")}
${person(SA, null, "Harness 0327 SA", "system_admin")}
${person(ADMIN, CO, "Harness 0327 Admin", "company_admin")}
insert into public.guide_assignments (guide_id, company_id) values ('${COACH}', '${CO}') on conflict do nothing;
${meeting(TEAM, "team")}
${meeting(CALL, "coaching")}
insert into public.meeting_attendance (company_id, week_ending, profile_id)
select '${CO}', public.friday_of((now() at time zone c.timezone)::date), '${M}' from public.companies c where c.id = '${CO}' on conflict do nothing;
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare who text; sub uuid; r record; n int; outcome text;
begin
  foreach who in array array[${people.map(([k]) => `'${k}'`).join(", ")}] loop
    sub := case who ${people.map(([k, id]) => `when '${k}' then '${id}'::uuid`).join(" ")} end;
    perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated","client_id":"harness-0327"}', sub), true);
    select * into r from public.assistant_meeting_full('${CO}', '${TEAM}');
    insert into _p values (who || '_full', coalesce(r.full_access::text, 'no row') || '|' ||
      (case when r.transcript like '%HARNESS 0327%' then 'transcript' else 'none' end) || '|' ||
      (case when r.facilitation_review::text like '%HARNESS 0327 REVIEW%' then 'review' else 'none' end) || '|' ||
      (case when r.summary = 'harness 0327 summary' then 'summary' else 'none' end) || '|' ||
      coalesce(jsonb_array_length(r.attendees)::text, 'null'));
    select count(*) into n from public.assistant_meeting_full('${CO}', '${CALL}');
    insert into _p values (who || '_call', n::text);
    select count(*) filter (where email is not null) into n from public.assistant_company_people('${CO}') where profile_id = '${M}';
    insert into _p values (who || '_email', n::text);
  end loop;
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated","client_id":"harness-0327"}', true);
  select count(*) into n from public.assistant_meetings('${CO}', null, null, now() - interval '1 hour', 50) where meeting_id in ('${TEAM}', '${CALL}');
  insert into _p values ('list', n::text);
  select count(*) into n from public.meetings where id = '${TEAM}';
  insert into _p values ('direct_meeting', n::text);
  select count(*) into n from public.meeting_attendance where company_id = '${CO}';
  insert into _p values ('direct_attendance', n::text);
  begin
    insert into public.meeting_attendance (company_id, week_ending, profile_id) values ('${CO}', '2099-01-02', '${M}');
    outcome := 'inserted';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _p values ('add_attendance', outcome);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const full = "true|transcript|review|summary|1";
  const summaryOnly = "false|none|none|summary|1";
  const want: Record<string, string> = { member: summaryOnly, admin: summaryOnly, unassigned_coach: "no row", coach: full, system_admin: full };
  const fullOk = Object.entries(want).every(([k, v]) => (r[`${k}_full`] ?? "").startsWith(v));
  const callsOk = people.every(([k]) => r[`${k}_call`] === "0");
  // The member's email, as profile_email() (0253) shows it in the app:
  // themselves, their colleagues, the assigned coach and a system admin;
  // not a coach assigned elsewhere.
  const wantEmail: Record<string, string> = { member: "1", admin: "1", coach: "1", system_admin: "1", unassigned_coach: "0" };
  const emailOk = Object.entries(wantEmail).every(([k, v]) => r[`${k}_email`] === v);
  const restOk = emailOk && r.list === "1" && r.direct_meeting === "0" && r.direct_attendance === "0" && r.add_attendance === "refused 42501";
  const ok = fullOk && callsOk && restOk;
  return [{
    name,
    granted: `full read (access|transcript|review|summary|attendees): ${people.map(([k]) => `${k} ${r[`${k}_full`]}`).join("; ")}`,
    withheld: `coaching call rows: ${people.map(([k]) => `${k} ${r[`${k}_call`]}`).join(", ")} (want 0) | list shows ${r.list} of team+call (want 1) | direct meetings read ${r.direct_meeting}, attendance read ${r.direct_attendance} (want 0, 0) | adds attendance: ${r.add_attendance} (want refused 42501) | member's email seen by: ${people.map(([k]) => `${k} ${r[`${k}_email`]}`).join(", ")} (want 1 each, unassigned_coach 0)`,
    ok,
    detail: ok
      ? "only the assigned coach and a system admin get the transcript and review; nobody gets a coaching call; attendance is read inside the functions only and never written"
      : "THE TRANSCRIPT OR REVIEW REACHES THE WRONG PERSON, A COACHING CALL LEAKS, OR ATTENDANCE IS OPEN (is 0327 applied?)",
  }];
}

// ---- Recap videos (0328) ------------------------------------------------
//
// Jason, 2026-11-20. An AI app hands back a company's recap video
// through assistant_set_recap_video(). A system admin, the company's
// company admin and its assigned AiMS Coach may; a team member, another
// company's admin and a coach assigned elsewhere may not. The link must
// be a Vimeo video; a named meeting must be one of the company's. The
// table has no insert rule (an admin writing it directly is refused),
// is read by the company's people, and stays closed to an AI app.
// Red before 0328: the function and the table do not exist.
async function recapVideoProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "recap video · an admin sets it, a member cannot";
  const CO = ids.memberCompany, OTHER = ids.otherCompany, M = ids.member;
  const uid = (tag: string) => `aaaa0328-0000-4000-8000-0000000000${tag}`;
  const ADMIN = uid("01"), OTHERADMIN = uid("02"), COACH = uid("03"), FREECOACH = uid("04"), SA = uid("05");
  const person = (id: string, company: string | null, full: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values ('${id}', ${company ? `'${company}'` : "null"}, '${full}', '${role}', 'active');`;
  const callers: Array<[string, string]> = [["admin", ADMIN], ["coach", COACH], ["system_admin", SA], ["member", M], ["other_admin", OTHERADMIN], ["unassigned_coach", FREECOACH]];
  let row: { r: string } | undefined;
  try {
    [row] = await run<{ r: string }>(["begin;", pending, `
${person(ADMIN, CO, "Harness 0328 Admin", "company_admin")}
${person(OTHERADMIN, OTHER, "Harness 0328 Other Admin", "company_admin")}
${person(COACH, null, "Harness 0328 Coach", "aims_guide")}
${person(FREECOACH, null, "Harness 0328 Other Coach", "aims_guide")}
${person(SA, null, "Harness 0328 SA", "system_admin")}
insert into public.guide_assignments (guide_id, company_id) values ('${COACH}', '${CO}') on conflict do nothing;
create temp table _r (k text, v text) on commit drop;
grant all on _r to authenticated;
set local role authenticated;
do $$
declare who text; sub uuid; outcome text; n int; j jsonb;
begin
  foreach who in array array[${callers.map(([k]) => `'${k}'`).join(", ")}] loop
    sub := case who ${callers.map(([k, id]) => `when '${k}' then '${id}'::uuid`).join(" ")} end;
    perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated","client_id":"harness-0328"}', sub), true);
    begin
      perform public.assistant_set_recap_video('${CO}', 'https://vimeo.com/1248248696');
      outcome := 'set';
    exception when others then outcome := 'refused ' || sqlstate; end;
    insert into _r values (who, outcome);
  end loop;

  perform set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated","client_id":"harness-0328"}', true);
  begin
    perform public.assistant_set_recap_video('${CO}', 'https://www.youtube.com/watch?v=abc');
    outcome := 'set';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('not_vimeo', outcome);
  begin
    perform public.assistant_set_recap_video('${CO}', 'https://vimeo.com/1248248696', gen_random_uuid());
    outcome := 'set';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('other_meeting', outcome);
  j := public.assistant_set_recap_video('${CO}', 'https://player.vimeo.com/video/1248248696?h=abcdef12&title=0');
  insert into _r values ('unlisted', coalesce(j ->> 'vimeo_id', '') || '/' || coalesce(j ->> 'vimeo_hash', 'none'));
  select count(*) into n from public.recap_videos where company_id = '${CO}';
  insert into _r values ('assistant_reads', n::text);

  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  select count(*) into n from public.recap_videos where company_id = '${CO}' and added_via = 'harness-0328';
  insert into _r values ('member_reads', n::text);
  perform set_config('request.jwt.claims', '{"sub":"${OTHERADMIN}","role":"authenticated"}', true);
  select count(*) into n from public.recap_videos where company_id = '${CO}';
  insert into _r values ('other_admin_reads', n::text);
  perform set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
  begin
    insert into public.recap_videos (company_id, video_url, vimeo_id) values ('${CO}', 'https://vimeo.com/1248248696', '1248248696');
    outcome := 'inserted';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('direct_insert', outcome);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _r;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const grantedOk = r.admin === "set" && r.coach === "set" && r.system_admin === "set";
  const withheldOk =
    r.member === "refused 42501" && r.other_admin === "refused 42501" && r.unassigned_coach === "refused 42501" &&
    r.not_vimeo === "refused 22023" && r.other_meeting === "refused 22023" && r.direct_insert === "refused 42501" &&
    r.assistant_reads === "0" && r.other_admin_reads === "0";
  const readOk = r.unlisted === "1248248696/abcdef12" && r.member_reads === "4";
  const ok = grantedOk && withheldOk && readOk;
  return [{
    name,
    granted: `sets it: admin ${r.admin}, coach ${r.coach}, system_admin ${r.system_admin} | unlisted link stored as ${r.unlisted} (want 1248248696/abcdef12) | the company's member reads ${r.member_reads} (want 4)`,
    withheld: `member ${r.member}, other company's admin ${r.other_admin}, unassigned coach ${r.unassigned_coach} (want refused 42501) | a YouTube link ${r.not_vimeo}, another meeting ${r.other_meeting} (want refused 22023) | admin inserts directly ${r.direct_insert} (want refused 42501) | rows an AI app reads ${r.assistant_reads}, another company's admin reads ${r.other_admin_reads} (want 0, 0)`,
    ok,
    detail: ok
      ? "only a system admin, the company's admin or its coach sets a recap video, only a Vimeo link, and only through the function"
      : "THE WRONG PERSON CAN SET A RECAP VIDEO, A BAD LINK GETS IN, OR THE TABLE IS OPEN (is 0328 applied?)",
  }];
}

// ---- Meeting score videos (0331) ----------------------------------------
//
// Jason, 2026-11-27. An AI app hands back a team meeting's score video
// through assistant_set_meeting_score_video(). Who may, as 0328: a
// system admin, the company's company admin and its assigned AiMS Coach;
// not a team member, another company's admin or a coach assigned
// elsewhere. The link must be Vimeo; the meeting must be one of the
// company's TEAM meetings (a coaching call is refused). No insert rule;
// read by the company's people; closed to an AI app.
// Red before 0331: the function and the table do not exist.
async function meetingScoreVideoProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "meeting score video · an admin sets it, a member cannot";
  const CO = ids.memberCompany, OTHER = ids.otherCompany, M = ids.member;
  const uid = (tag: string) => `aaaa0331-0000-4000-8000-0000000000${tag}`;
  const ADMIN = uid("01"), OTHERADMIN = uid("02"), COACH = uid("03"), FREECOACH = uid("04"), SA = uid("05");
  const TEAM = uid("11"), CALL = uid("12"), ELSEWHERE = uid("13");
  const person = (id: string, company: string | null, full: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values ('${id}', ${company ? `'${company}'` : "null"}, '${full}', '${role}', 'active');`;
  const meeting = (id: string, company: string, kind: string) => `
insert into public.meetings (id, company_id, source_id, provider_file_id, file_name, content_hash, transcript_text, status, kind)
select '${id}', '${company}', s.id, 'harness-${id}', 'harness.txt', 'harness-${id}', 'x', 'complete', '${kind}'
  from public.transcript_sources s limit 1;`;
  const callers: Array<[string, string]> = [["admin", ADMIN], ["coach", COACH], ["system_admin", SA], ["member", M], ["other_admin", OTHERADMIN], ["unassigned_coach", FREECOACH]];
  let row: { r: string } | undefined;
  try {
    [row] = await run<{ r: string }>(["begin;", pending, `
${person(ADMIN, CO, "Harness 0331 Admin", "company_admin")}
${person(OTHERADMIN, OTHER, "Harness 0331 Other Admin", "company_admin")}
${person(COACH, null, "Harness 0331 Coach", "aims_guide")}
${person(FREECOACH, null, "Harness 0331 Other Coach", "aims_guide")}
${person(SA, null, "Harness 0331 SA", "system_admin")}
${meeting(TEAM, CO, "team")}
${meeting(CALL, CO, "coaching")}
${meeting(ELSEWHERE, OTHER, "team")}
insert into public.guide_assignments (guide_id, company_id) values ('${COACH}', '${CO}') on conflict do nothing;
create temp table _r (k text, v text) on commit drop;
grant all on _r to authenticated;
set local role authenticated;
do $$
declare who text; sub uuid; outcome text; n int; j jsonb;
begin
  foreach who in array array[${callers.map(([k]) => `'${k}'`).join(", ")}] loop
    sub := case who ${callers.map(([k, id]) => `when '${k}' then '${id}'::uuid`).join(" ")} end;
    perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated","client_id":"harness-0331"}', sub), true);
    begin
      perform public.assistant_set_meeting_score_video('${CO}', '${TEAM}', 'https://vimeo.com/1248248696');
      outcome := 'set';
    exception when others then outcome := 'refused ' || sqlstate; end;
    insert into _r values (who, outcome);
  end loop;

  perform set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated","client_id":"harness-0331"}', true);
  begin
    perform public.assistant_set_meeting_score_video('${CO}', '${TEAM}', 'https://www.youtube.com/watch?v=abc');
    outcome := 'set';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('not_vimeo', outcome);
  begin
    perform public.assistant_set_meeting_score_video('${CO}', '${CALL}', 'https://vimeo.com/1248248696');
    outcome := 'set';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('coaching_call', outcome);
  begin
    perform public.assistant_set_meeting_score_video('${CO}', '${ELSEWHERE}', 'https://vimeo.com/1248248696');
    outcome := 'set';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('other_company_meeting', outcome);
  j := public.assistant_set_meeting_score_video('${CO}', '${TEAM}', 'https://player.vimeo.com/video/1248248696?h=abcdef12&title=0');
  insert into _r values ('unlisted', coalesce(j ->> 'vimeo_id', '') || '/' || coalesce(j ->> 'vimeo_hash', 'none'));
  select count(*) into n from public.meeting_score_videos where meeting_id = '${TEAM}';
  insert into _r values ('assistant_reads', n::text);

  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  select count(*) into n from public.meeting_score_videos where meeting_id = '${TEAM}';
  insert into _r values ('member_reads', n::text);
  perform set_config('request.jwt.claims', '{"sub":"${OTHERADMIN}","role":"authenticated"}', true);
  select count(*) into n from public.meeting_score_videos where meeting_id = '${TEAM}';
  insert into _r values ('other_admin_reads', n::text);
  perform set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
  begin
    insert into public.meeting_score_videos (company_id, meeting_id, video_url, vimeo_id) values ('${CO}', '${TEAM}', 'https://vimeo.com/1248248696', '1248248696');
    outcome := 'inserted';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('direct_insert', outcome);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _r;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const grantedOk = r.admin === "set" && r.coach === "set" && r.system_admin === "set";
  const withheldOk =
    r.member === "refused 42501" && r.other_admin === "refused 42501" && r.unassigned_coach === "refused 42501" &&
    r.not_vimeo === "refused 22023" && r.coaching_call === "refused 22023" && r.other_company_meeting === "refused 22023" &&
    r.direct_insert === "refused 42501" && r.assistant_reads === "0" && r.other_admin_reads === "0";
  const readOk = r.unlisted === "1248248696/abcdef12" && r.member_reads === "4";
  const ok = grantedOk && withheldOk && readOk;
  return [{
    name,
    granted: `sets it: admin ${r.admin}, coach ${r.coach}, system_admin ${r.system_admin} | unlisted link stored as ${r.unlisted} (want 1248248696/abcdef12) | the company's member reads ${r.member_reads} (want 4)`,
    withheld: `member ${r.member}, other company's admin ${r.other_admin}, unassigned coach ${r.unassigned_coach} (want refused 42501) | a YouTube link ${r.not_vimeo}, a coaching call ${r.coaching_call}, another company's meeting ${r.other_company_meeting} (want refused 22023) | admin inserts directly ${r.direct_insert} (want refused 42501) | rows an AI app reads ${r.assistant_reads}, another company's admin reads ${r.other_admin_reads} (want 0, 0)`,
    ok,
    detail: ok
      ? "only a system admin, the company's admin or its coach sets a meeting's score video, only a Vimeo link for one of its team meetings, and only through the function"
      : "THE WRONG PERSON CAN SET A MEETING SCORE VIDEO, A BAD LINK OR MEETING GETS IN, OR THE TABLE IS OPEN (is 0331 applied?)",
  }];
}

// ---- How-to videos (0343) -----------------------------------------------
//
// Jason, 2026-12-07. A Grok Bot fetches a how-to recording through
// assistant_how_to_recordings() and hands the finished Vimeo video back
// through assistant_save_how_to_video(). Both are a system admin's only:
// not a company admin, a coach or a team member. The link must be
// Vimeo; the task must have a recording. Neither table takes a direct
// write; the catalog is read by everyone signed in, recordings by a
// system admin only; both are closed to an AI app.
// Red before 0343: the functions and tables do not exist.
async function howToVideoProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "how-to videos · a system admin saves one, nobody else can";
  const CO = ids.memberCompany, M = ids.member;
  const uid = (tag: string) => `aaaa0343-0000-4000-8000-0000000000${tag}`;
  const ADMIN = uid("01"), COACH = uid("03"), SA = uid("05");
  const person = (id: string, company: string | null, full: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values ('${id}', ${company ? `'${company}'` : "null"}, '${full}', '${role}', 'active');`;
  const callers: Array<[string, string]> = [["system_admin", SA], ["company_admin", ADMIN], ["coach", COACH], ["member", M]];
  let row: { r: string } | undefined;
  try {
    [row] = await run<{ r: string }>(["begin;", pending, `
${person(ADMIN, CO, "Harness 0343 Admin", "company_admin")}
${person(COACH, null, "Harness 0343 Coach", "aims_guide")}
${person(SA, null, "Harness 0343 SA", "system_admin")}
insert into public.guide_assignments (guide_id, company_id) values ('${COACH}', '${CO}') on conflict do nothing;
insert into public.how_to_recordings (task_key, title, route, narration, duration_seconds, storage_path)
values ('harness.task', 'Harness task', '/commitments', 'Harness narration for a task.', 42, 'harness/task.webm');
create temp table _r (k text, v text) on commit drop;
grant all on _r to authenticated;
set local role authenticated;
do $$
declare who text; sub uuid; outcome text; n int; j jsonb;
begin
  foreach who in array array[${callers.map(([k]) => `'${k}'`).join(", ")}] loop
    sub := case who ${callers.map(([k, id]) => `when '${k}' then '${id}'::uuid`).join(" ")} end;
    perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated","client_id":"harness-0343"}', sub), true);
    begin
      perform public.assistant_save_how_to_video('harness.task', 'https://vimeo.com/1248248696');
      outcome := 'saved';
    exception when others then outcome := 'refused ' || sqlstate; end;
    insert into _r values ('save_' || who, outcome);
    begin
      j := public.assistant_how_to_recordings('harness.task');
      outcome := 'read ' || jsonb_array_length(j);
    exception when others then outcome := 'refused ' || sqlstate; end;
    insert into _r values ('fetch_' || who, outcome);
  end loop;

  perform set_config('request.jwt.claims', '{"sub":"${SA}","role":"authenticated","client_id":"harness-0343"}', true);
  begin
    perform public.assistant_save_how_to_video('harness.task', 'https://www.youtube.com/watch?v=abc');
    outcome := 'saved';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('not_vimeo', outcome);
  begin
    perform public.assistant_save_how_to_video('harness.none', 'https://vimeo.com/1248248696');
    outcome := 'saved';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('no_recording', outcome);
  j := public.assistant_save_how_to_video('harness.task', 'https://player.vimeo.com/video/1248248696?h=abcdef12&title=0');
  insert into _r values ('unlisted', coalesce(j ->> 'vimeo_id', '') || '/' || coalesce(j ->> 'vimeo_hash', 'none'));
  j := public.assistant_how_to_recordings(null);
  insert into _r values ('pending_after_save', jsonb_array_length(j)::text);
  select count(*) into n from public.how_to_videos where task_key = 'harness.task';
  insert into _r values ('assistant_reads', n::text);

  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  select count(*) into n from public.how_to_videos where task_key = 'harness.task';
  insert into _r values ('member_reads_catalog', n::text);
  select count(*) into n from public.how_to_recordings where task_key = 'harness.task';
  insert into _r values ('member_reads_recordings', n::text);
  perform set_config('request.jwt.claims', '{"sub":"${SA}","role":"authenticated"}', true);
  select count(*) into n from public.how_to_recordings where task_key = 'harness.task';
  insert into _r values ('sa_reads_recordings', n::text);
  begin
    insert into public.how_to_videos (task_key, title, route, duration_seconds, video_url, vimeo_id)
    values ('harness.direct', 'Direct', '/x', 10, 'https://vimeo.com/1248248696', '1248248696');
    outcome := 'inserted';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('direct_insert', outcome);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _r;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const grantedOk = r.save_system_admin === "saved" && r.fetch_system_admin === "read 1";
  const withheldOk =
    r.save_company_admin === "refused 42501" && r.save_coach === "refused 42501" && r.save_member === "refused 42501" &&
    r.fetch_company_admin === "refused 42501" && r.fetch_coach === "refused 42501" && r.fetch_member === "refused 42501" &&
    r.not_vimeo === "refused 22023" && r.no_recording === "refused 22023" && r.direct_insert === "refused 42501" &&
    r.assistant_reads === "0" && r.member_reads_recordings === "0";
  const readOk = r.unlisted === "1248248696/abcdef12" && r.pending_after_save === "0" &&
    r.member_reads_catalog === "1" && r.sa_reads_recordings === "1";
  const ok = grantedOk && withheldOk && readOk;
  return [{
    name,
    granted: `system admin saves ${r.save_system_admin}, fetches ${r.fetch_system_admin} | unlisted link stored as ${r.unlisted} (want 1248248696/abcdef12) | waiting after save ${r.pending_after_save} (want 0) | a member reads the catalog ${r.member_reads_catalog} (want 1), a system admin the recordings ${r.sa_reads_recordings} (want 1)`,
    withheld: `save: company admin ${r.save_company_admin}, coach ${r.save_coach}, member ${r.save_member}; fetch: ${r.fetch_company_admin}, ${r.fetch_coach}, ${r.fetch_member} (want refused 42501) | a YouTube link ${r.not_vimeo}, no recording ${r.no_recording} (want refused 22023) | direct insert ${r.direct_insert} (want refused 42501) | an AI app reads the catalog ${r.assistant_reads}, a member the recordings ${r.member_reads_recordings} (want 0, 0)`,
    ok,
    detail: ok
      ? "only a system admin fetches a recording or saves a how-to video, only a Vimeo link, only for a recorded task, and only through the functions"
      : "SOMEONE BUT A SYSTEM ADMIN CAN FETCH OR SAVE, A BAD LINK GETS IN, OR A TABLE IS OPEN (is 0343 applied?)",
  }];
}

// ---- Push reminder subscriptions (0344) ---------------------------------
//
// Jason, 2026-12-08. A device a person turned reminders on for is theirs
// alone: they read and delete their own rows, and nobody else reads or
// deletes them, a system admin included. Rows arrive only through
// save_push_subscription(), always for the caller; a device subscribed
// for someone else moves to whoever turns it on there. An AI app reads
// none of it and cannot call the function. The send log is a system
// admin's to read; the daily ledger is the service role's alone.
// Red before 0344: the tables and the function do not exist.
async function pushSubscriptionProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "push subscriptions · the person only";
  const M = ids.member, ADMIN = ids.companyAdmin, SA = ids.systemAdmin;
  const EP = "https://push.example.invalid/harness-0344";
  let row: { r: string } | undefined;
  try {
    [row] = await run<{ r: string }>(["begin;", pending, `
insert into public.push_log (profile_id, kind, outcome, status_code) values ('${M}', 'test', 'sent', 201);
insert into public.push_reminder_runs (profile_id, kind, local_date) values ('${M}', 'daily_reminder', current_date);
create temp table _r (k text, v text) on commit drop;
grant all on _r to authenticated;
set local role authenticated;
do $$
declare outcome text; n int; sub_id uuid;
begin
  -- The person turns reminders on, and sees their device.
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  sub_id := public.save_push_subscription('${EP}', repeat('k', 87), repeat('a', 22), 'Harness phone');
  select count(*) into n from public.push_subscriptions where endpoint = '${EP}';
  insert into _r values ('own_reads', n::text);
  begin
    insert into public.push_subscriptions (profile_id, endpoint, p256dh, auth) values ('${M}', '${EP}-direct', repeat('k', 87), repeat('a', 22));
    outcome := 'inserted';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('direct_insert', outcome);
  select count(*) into n from public.push_log;
  insert into _r values ('member_reads_log', n::text);

  -- Someone else: a company admin, then a system admin.
  perform set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
  select count(*) into n from public.push_subscriptions where endpoint = '${EP}';
  insert into _r values ('admin_reads', n::text);
  with d as (delete from public.push_subscriptions where endpoint = '${EP}' returning 1) select count(*) into n from d;
  insert into _r values ('admin_deletes', n::text);
  perform set_config('request.jwt.claims', '{"sub":"${SA}","role":"authenticated"}', true);
  select count(*) into n from public.push_subscriptions where endpoint = '${EP}';
  insert into _r values ('sa_reads', n::text);
  with d as (delete from public.push_subscriptions where endpoint = '${EP}' returning 1) select count(*) into n from d;
  insert into _r values ('sa_deletes', n::text);
  select count(*) into n from public.push_log;
  insert into _r values ('sa_reads_log', n::text);
  select count(*) into n from public.push_reminder_runs;
  insert into _r values ('sa_reads_runs', n::text);

  -- The person, through an AI app.
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated","client_id":"harness-0344"}', true);
  select count(*) into n from public.push_subscriptions where endpoint = '${EP}';
  insert into _r values ('assistant_reads', n::text);
  begin
    perform public.save_push_subscription('${EP}-ai', repeat('k', 87), repeat('a', 22), 'AI');
    outcome := 'saved';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('assistant_saves', outcome);

  -- The same device turned on by the company admin moves to them.
  perform set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
  perform public.save_push_subscription('${EP}', repeat('k', 87), repeat('a', 22), 'Shared laptop');
  select count(*) into n from public.push_subscriptions where endpoint = '${EP}';
  insert into _r values ('admin_reads_after_claim', n::text);
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  select count(*) into n from public.push_subscriptions where endpoint = '${EP}';
  insert into _r values ('own_reads_after_claim', n::text);

  -- The person turns their own device off.
  sub_id := public.save_push_subscription('${EP}-2', repeat('k', 87), repeat('a', 22), 'Second');
  with d as (delete from public.push_subscriptions where endpoint = '${EP}-2' returning 1) select count(*) into n from d;
  insert into _r values ('own_deletes', n::text);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _r;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const grantedOk = r.own_reads === "1" && r.own_deletes === "1" && r.sa_reads_log === "1" &&
    r.admin_reads_after_claim === "1" && r.own_reads_after_claim === "0";
  const withheldOk = r.admin_reads === "0" && r.admin_deletes === "0" && r.sa_reads === "0" && r.sa_deletes === "0" &&
    r.direct_insert === "refused 42501" && r.member_reads_log === "0" && r.sa_reads_runs === "0" &&
    r.assistant_reads === "0" && r.assistant_saves === "refused 42501";
  const ok = grantedOk && withheldOk;
  return [{
    name,
    granted: `the person reads their device ${r.own_reads}, deletes it ${r.own_deletes} (want 1, 1) | a shared device turned on by another moves: they read ${r.admin_reads_after_claim}, the first person ${r.own_reads_after_claim} (want 1, 0) | a system admin reads the send log ${r.sa_reads_log} (want 1)`,
    withheld: `a company admin reads ${r.admin_reads}, deletes ${r.admin_deletes}; a system admin reads ${r.sa_reads}, deletes ${r.sa_deletes} (want 0 each) | direct insert ${r.direct_insert} (want refused 42501) | a member reads the log ${r.member_reads_log}, a system admin the daily ledger ${r.sa_reads_runs} (want 0, 0) | an AI app reads ${r.assistant_reads} (want 0), saves ${r.assistant_saves} (want refused 42501)`,
    ok,
    detail: ok
      ? "a device is its person's alone, turned on only through the function, for the caller; the log is a system admin's; an AI app gets nothing"
      : "SOMEONE ELSE CAN SEE OR REMOVE A PERSON'S DEVICE, A ROW GETS IN DIRECTLY, OR AN AI APP GETS THROUGH (is 0344 applied?)",
  }];
}

// ---- SOAR-In workshop designs (0332) ------------------------------------
//
// Jason, 2026-11-29. A workshop design and its design-call transcripts are
// the facilitator's working material: a system admin, the company's own
// company admin and its assigned coach read and write them; a team member,
// another company's admin and a coach assigned elsewhere get nothing. A
// transcript must belong to its design's company. Red before 0332: the
// tables do not exist.
async function workshopDesignProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "workshop design · an admin or coach writes it, a member cannot see it";
  const CO = ids.memberCompany, OTHER = ids.otherCompany, M = ids.member;
  const uid = (tag: string) => `aaaa0332-0000-4000-8000-0000000000${tag}`;
  const ADMIN = uid("01"), OTHERADMIN = uid("02"), COACH = uid("03"), FREECOACH = uid("04"), SA = uid("05");
  const person = (id: string, company: string | null, full: string, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values ('${id}', ${company ? `'${company}'` : "null"}, '${full}', '${role}', 'active');`;
  const callers: Array<[string, string]> = [["admin", ADMIN], ["coach", COACH], ["system_admin", SA], ["member", M], ["other_admin", OTHERADMIN], ["unassigned_coach", FREECOACH]];
  let row: { r: string } | undefined;
  try {
    [row] = await run<{ r: string }>(["begin;", pending, `
${person(ADMIN, CO, "Harness 0332 Admin", "company_admin")}
${person(OTHERADMIN, OTHER, "Harness 0332 Other Admin", "company_admin")}
${person(COACH, null, "Harness 0332 Coach", "aims_guide")}
${person(FREECOACH, null, "Harness 0332 Other Coach", "aims_guide")}
${person(SA, null, "Harness 0332 SA", "system_admin")}
insert into public.guide_assignments (guide_id, company_id) values ('${COACH}', '${CO}') on conflict do nothing;
create temp table _r (k text, v text) on commit drop;
grant all on _r to authenticated;
set local role authenticated;
do $$
declare who text; sub uuid; outcome text; n int; d uuid;
begin
  foreach who in array array[${callers.map(([k]) => `'${k}'`).join(", ")}] loop
    sub := case who ${callers.map(([k, id]) => `when '${k}' then '${id}'::uuid`).join(" ")} end;
    perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', sub), true);
    begin
      insert into public.workshop_designs (company_id, title, created_by) values ('${CO}', 'Harness workshop', sub) returning id into d;
      insert into public.workshop_design_transcripts (design_id, company_id, file_name, body, added_by)
        values (d, '${CO}', 'call.txt', 'We talked about why this matters.', sub);
      update public.workshop_designs set briefs = '{"initiate":{"why":"x"}}'::jsonb where id = d;
      outcome := 'wrote';
    exception when others then outcome := 'refused ' || sqlstate; end;
    insert into _r values (who, outcome);
    select count(*) into n from public.workshop_designs where company_id = '${CO}';
    insert into _r values (who || '_reads', n::text);
    select count(*) into n from public.workshop_design_transcripts where company_id = '${CO}';
    insert into _r values (who || '_reads_transcripts', n::text);
  end loop;

  -- A transcript filed under another company than its design's: refused.
  perform set_config('request.jwt.claims', '{"sub":"${SA}","role":"authenticated"}', true);
  select id into d from public.workshop_designs where company_id = '${CO}' limit 1;
  begin
    insert into public.workshop_design_transcripts (design_id, company_id, file_name, body) values (d, '${OTHER}', 'x.txt', 'x');
    outcome := 'inserted';
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('wrong_company', outcome);

  -- A member cannot change a design they cannot see.
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  update public.workshop_designs set title = 'changed' where company_id = '${CO}';
  get diagnostics n = row_count;
  insert into _r values ('member_updates', n::text);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _r;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const grantedOk = r.admin === "wrote" && r.coach === "wrote" && r.system_admin === "wrote" &&
    r.admin_reads === "1" && r.coach_reads === "2" && r.coach_reads_transcripts === "2" && r.system_admin_reads === "3";
  const withheldOk =
    r.member === "refused 42501" && r.other_admin === "refused 42501" && r.unassigned_coach === "refused 42501" &&
    r.member_reads === "0" && r.member_reads_transcripts === "0" && r.other_admin_reads === "0" &&
    r.unassigned_coach_reads === "0" && r.wrong_company === "refused 22023" && r.member_updates === "0";
  const ok = grantedOk && withheldOk;
  return [{
    name,
    granted: `writes a design, a transcript and a brief: admin ${r.admin}, coach ${r.coach}, system_admin ${r.system_admin} | reads as each writes: admin ${r.admin_reads}, coach ${r.coach_reads} designs and ${r.coach_reads_transcripts} transcripts, system_admin ${r.system_admin_reads} (want 1, 2, 2, 3)`,
    withheld: `member ${r.member}, other company's admin ${r.other_admin}, unassigned coach ${r.unassigned_coach} (want refused 42501) | reads: member ${r.member_reads} designs and ${r.member_reads_transcripts} transcripts, other admin ${r.other_admin_reads}, unassigned coach ${r.unassigned_coach_reads} (want 0) | a transcript under another company ${r.wrong_company} (want refused 22023) | member updates ${r.member_updates} (want 0)`,
    ok,
    detail: ok
      ? "only a system admin, the company's admin or its coach reads or writes a workshop design and its transcripts"
      : "THE WRONG PERSON CAN READ OR WRITE A WORKSHOP DESIGN OR ITS TRANSCRIPTS (is 0332 applied?)",
  }];
}

// ---- SOAR-In: archive and delete a design (0333) ------------------------
//
// Jason, 2026-11-29. The company's coach archives any design and deletes
// one with nothing confirmed in it; a design with a confirmed brief is
// refused (a later workshop may draw on it), and a team member deletes
// nothing. Red before 0333: no delete policy, so the coach's delete
// reaches no row, and archived_at does not exist.
async function workshopDeleteProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "workshop design · the coach deletes an empty one, never a confirmed one";
  const CO = ids.memberCompany, M = ids.member;
  const COACH = "aaaa0333-0000-4000-8000-000000000003";
  let row: { r: string } | undefined;
  try {
    [row] = await run<{ r: string }>(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${COACH}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${COACH}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values ('${COACH}', null, 'Harness 0333 Coach', 'aims_guide', 'active');
insert into public.guide_assignments (guide_id, company_id) values ('${COACH}', '${CO}') on conflict do nothing;
create temp table _r (k text, v text) on commit drop;
grant all on _r to authenticated;
set local role authenticated;
do $$
declare empty_id uuid; kept_id uuid; n int; outcome text;
begin
  perform set_config('request.jwt.claims', '{"sub":"${COACH}","role":"authenticated"}', true);
  insert into public.workshop_designs (company_id, title) values ('${CO}', 'Empty') returning id into empty_id;
  insert into public.workshop_design_transcripts (design_id, company_id, file_name, body) values (empty_id, '${CO}', 'a.txt', 'a');
  insert into public.workshop_designs (company_id, title, briefs) values ('${CO}', 'Kept', '{"initiate":{"why":"x"}}'::jsonb) returning id into kept_id;

  -- A member deletes nothing.
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  delete from public.workshop_designs where id = empty_id;
  get diagnostics n = row_count;
  insert into _r values ('member_deletes', n::text);

  perform set_config('request.jwt.claims', '{"sub":"${COACH}","role":"authenticated"}', true);
  begin
    update public.workshop_designs set archived_at = now() where id = kept_id;
    get diagnostics n = row_count;
    outcome := n::text;
  exception when others then outcome := 'refused ' || sqlstate; end;
  insert into _r values ('coach_archives', outcome);
  delete from public.workshop_designs where id = kept_id;
  get diagnostics n = row_count;
  insert into _r values ('coach_deletes_confirmed', n::text);
  delete from public.workshop_designs where id = empty_id;
  get diagnostics n = row_count;
  insert into _r values ('coach_deletes_empty', n::text);
  select count(*) into n from public.workshop_design_transcripts where design_id = empty_id;
  insert into _r values ('transcripts_left', n::text);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _r;`, "rollback;"].join("\n"));
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ok = r.coach_deletes_empty === "1" && r.transcripts_left === "0" && r.coach_archives === "1" &&
    r.coach_deletes_confirmed === "0" && r.member_deletes === "0";
  return [{
    name,
    granted: `coach deletes an empty design ${r.coach_deletes_empty} (want 1), its transcripts left ${r.transcripts_left} (want 0), archives a confirmed one ${r.coach_archives} (want 1)`,
    withheld: `coach deletes a confirmed design ${r.coach_deletes_confirmed} (want 0) | member deletes ${r.member_deletes} (want 0)`,
    ok,
    detail: ok
      ? "an empty design can be deleted by the company's coach, a confirmed one only archived, and a member deletes nothing"
      : "WORKSHOP DESIGN DELETE OR ARCHIVE IS WRONG (is 0333 applied?)",
  }];
}

// ---- Assistant adds (Phase 3, 0278) -----------------------------------
//
// Jason, 2026-10-14. One person, acting through an assistant that came
// through /api/mcp (a test route key planted for the transaction):
//   marker       the database stamps commitments, issues and values
//                with the assistant's name and client id, whatever the
//                request said; an app sign-in can't set it; nobody can
//                change it after. Red before 0278.
//   kept/missed  a commitment arriving already kept or missed: refused
//   no change    the assistant updates or deletes nothing it added
//   route        the same add without the route key: refused
//   lead         a value on a measure whose function they don't lead:
//                refused
//   overwrite    a value over a filled week: refused, and the week keeps
//                its value
// The last five held before 0278; shown red against a planted removal.
async function assistantAddProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const M = ids.member, CO = ids.memberCompany;
  const C = randomUUID(), KEY = "harness-route-key-0278";
  const F = randomUUID(), MS = randomUUID(), F2 = randomUUID(), MS2 = randomUUID();
  const AC = randomUUID(), AI = randomUUID(), PC = randomUUID(), UC = randomUUID(), UI = randomUUID();
  let r: Record<string, string> = {};
  try {
    const [row] = await run<{ r: string }>(["begin;", pending, `
create or replace function public.assistant_session_live() returns boolean language sql as 'select true';
do $$ begin
  if to_regclass('aims_private.mcp_route_key') is not null then
    execute 'delete from aims_private.mcp_route_key';
    execute format('insert into aims_private.mcp_route_key (id, key_sha256) values (true, %L)', encode(sha256(convert_to('${KEY}', 'UTF8')), 'hex'));
  end if;
end $$;
insert into auth.oauth_clients (id, client_name, registration_type, redirect_uris, grant_types, token_endpoint_auth_method)
values ('${C}', 'Harness Assistant', 'manual', 'http://127.0.0.1/callback', 'authorization_code', 'none');
insert into public.functions (id, company_id, title, lead_id) values ('${F}', '${CO}', 'probe 0278 led', '${M}');
insert into public.functions (id, company_id, title) values ('${F2}', '${CO}', 'probe 0278 not led');
insert into public.success_measures (id, function_id, description) values ('${MS}', '${F}', 'probe 0278 led measure'), ('${MS2}', '${F2}', 'probe 0278 other measure');
insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${MS}', public.friday_of(current_date - 14), 5);
-- The person's own open commitment and an issue, made in the app, for
-- the assistant to try to change.
insert into public.commitments (id, company_id, owner_id, description, week_ending, due_date) values ('${UC}', '${CO}', '${M}', 'probe 0278 theirs', public.friday_of(current_date), current_date);
insert into public.issues (id, company_id, title, created_by) values ('${UI}', '${CO}', 'probe 0278 theirs', '${M}');
create temp table _x (k text, v text) on commit drop;
grant all on _x to authenticated;
set local role authenticated;
do $$
declare n int; o text; v text;
  as_assistant constant text := '{"sub":"${M}","role":"authenticated","client_id":"${C}"}';
  as_app constant text := '{"sub":"${M}","role":"authenticated"}';
  with_key constant text := '{"x-aims-route-key":"${KEY}"}';
begin
  perform set_config('request.jwt.claims', as_assistant, true);
  perform set_config('request.headers', with_key, true);

  -- marker: the request claims another name; the database decides.
  begin
    execute format('insert into public.commitments (id, company_id, owner_id, description, week_ending, due_date, added_via_assistant, added_via_client_id) values (%L, %L, %L, %L, public.friday_of(current_date), current_date, %L, %L)',
      '${AC}', '${CO}', '${M}', 'probe 0278 via assistant', 'Not Really Claude', 'forged');
    execute format('select coalesce(added_via_assistant, ''null'') || ''|'' || coalesce(added_via_client_id, ''null'') from public.commitments where id = %L', '${AC}') into v;
    o := v;
  exception when others then o := 'error ' || sqlstate; end;
  insert into _x values ('marker_commitment', o);
  begin
    execute format('insert into public.issues (id, company_id, title, added_via_assistant) values (%L, %L, %L, %L)', '${AI}', '${CO}', 'probe 0278 issue', 'Not Really Claude');
    execute format('select coalesce(added_via_assistant, ''null'') from public.issues where id = %L', '${AI}') into v;
    o := v;
  exception when others then o := 'error ' || sqlstate; end;
  insert into _x values ('marker_issue', o);
  begin
    execute format('insert into public.success_measure_entries (measure_id, week_ending, value_number, added_via_assistant) values (%L, public.friday_of(current_date - 7), 1, %L)', '${MS}', 'Not Really Claude');
    execute format('select coalesce(added_via_assistant, ''null'') from public.success_measure_entries where measure_id = %L and week_ending = public.friday_of(current_date - 7)', '${MS}') into v;
    o := v;
  exception when others then o := 'error ' || sqlstate; end;
  insert into _x values ('marker_value', o);

  -- kept / missed on arrival
  begin
    insert into public.commitments (company_id, owner_id, description, week_ending, due_date, status, completed_at)
    values ('${CO}', '${M}', 'probe 0278 kept', public.friday_of(current_date), current_date, 'kept_on_time', now());
    o := 'inserted';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('arrive_kept', o);
  begin
    insert into public.commitments (company_id, owner_id, description, week_ending, due_date, status, missed_reason)
    values ('${CO}', '${M}', 'probe 0278 missed', public.friday_of(current_date), current_date, 'missed', 'x');
    o := 'inserted';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('arrive_missed', o);

  -- no update, no delete, even of what it added
  begin
    update public.commitments set status = 'kept_on_time', completed_at = now() where id = '${UC}';
    get diagnostics n = row_count; o := n::text;
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('update_commitment', o);
  begin
    delete from public.commitments where id = '${UC}';
    get diagnostics n = row_count; o := n::text;
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('delete_commitment', o);
  begin
    update public.issues set status = 'resolved', resolved_at = now() where id = '${UI}';
    get diagnostics n = row_count; o := n::text;
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('update_issue', o);

  -- a value on the function they lead, plainly (no marker column named)
  begin
    insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${MS}', public.friday_of(current_date - 21), 1);
    o := 'inserted';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('lead_value', o);

  -- a non-Lead's value
  begin
    insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${MS2}', public.friday_of(current_date - 7), 1);
    o := 'inserted';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('non_lead_value', o);

  -- overwrite a filled week, both ways
  begin
    insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${MS}', public.friday_of(current_date - 14), 9);
    o := 'inserted';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('overwrite_insert', o);
  begin
    insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${MS}', public.friday_of(current_date - 14), 9)
    on conflict (measure_id, week_ending) do update set value_number = excluded.value_number;
    o := 'written';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('overwrite_upsert', o);
  begin
    update public.success_measure_entries set value_number = 9 where measure_id = '${MS}' and week_ending = public.friday_of(current_date - 14);
    get diagnostics n = row_count; o := n::text;
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('overwrite_update', o);

  -- the same add without the route key
  perform set_config('request.headers', '{}', true);
  begin
    insert into public.commitments (company_id, owner_id, description, week_ending, due_date)
    values ('${CO}', '${M}', 'probe 0278 no key', public.friday_of(current_date), current_date);
    o := 'inserted';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _x values ('no_route_key', o);

  -- the app's own sign-in: cannot set the marker, cannot clear it
  perform set_config('request.jwt.claims', as_app, true);
  begin
    execute format('insert into public.commitments (id, company_id, owner_id, description, week_ending, due_date, added_via_assistant) values (%L, %L, %L, %L, public.friday_of(current_date), current_date, %L)',
      '${PC}', '${CO}', '${M}', 'probe 0278 app', 'Not Really Claude');
    execute format('select coalesce(added_via_assistant, ''null'') from public.commitments where id = %L', '${PC}') into v;
    o := v;
  exception when others then o := 'error ' || sqlstate; end;
  insert into _x values ('app_sets_marker', o);
  begin
    execute format('update public.commitments set added_via_assistant = null, added_via_client_id = null where id = %L', '${AC}');
    execute format('select coalesce(added_via_assistant, ''null'') from public.commitments where id = %L', '${AC}') into v;
    o := v;
  exception when others then o := 'error ' || sqlstate; end;
  insert into _x values ('app_clears_marker', o);
end $$;
reset role;
insert into _x select 'week_value', value_number::text from public.success_measure_entries where measure_id = '${MS}' and week_ending = public.friday_of(current_date - 14);
select jsonb_object_agg(k, v)::text as r from _x;`, "rollback;"].join("\n"));
    r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  } catch (err) {
    const detail = `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}`;
    return ["marker", "kept or missed", "no change", "route", "lead", "overwrite"].map((n) => ({
      name: `assistant adds · ${n}`, granted: "not measured", withheld: "not measured", ok: false, detail,
    }));
  }
  const refused = (k: string) => r[k] === "refused 42501";
  const out: GrantProbe[] = [];
  const markerOk = r.marker_commitment === `Harness Assistant|${C}` && r.marker_issue === "Harness Assistant" &&
    r.marker_value === "Harness Assistant" && r.app_sets_marker === "null" && r.app_clears_marker === "Harness Assistant";
  out.push({
    name: "assistant adds · the marker",
    granted: `an assistant's commitment: ${r.marker_commitment === `Harness Assistant|${C}` ? "Harness Assistant, its own client id" : r.marker_commitment} | issue: ${r.marker_issue} | value: ${r.marker_value} (each asked to say "Not Really Claude")`,
    withheld: `the app's own sign-in setting it: ${r.app_sets_marker} | clearing it later: still ${r.app_clears_marker} (want null, Harness Assistant)`,
    ok: markerOk,
    detail: markerOk
      ? "the database marks what an assistant adds, from the token, and nobody can fake, skip or remove the mark"
      : "THE ASSISTANT MARK CAN BE SKIPPED, FAKED OR CHANGED (is 0278 applied?)",
  });
  const keptOk = refused("arrive_kept") && refused("arrive_missed");
  out.push({
    name: "assistant adds · never kept or missed",
    granted: "an open commitment of their own (see the marker probe)",
    withheld: `arriving kept: ${r.arrive_kept} | arriving missed: ${r.arrive_missed} (want refused 42501 each)`,
    ok: keptOk,
    detail: keptOk ? "an assistant can only add a commitment that is open" : "AN ASSISTANT CAN ADD A COMMITMENT ALREADY KEPT OR MISSED",
  });
  const changeOk = r.update_commitment === "0" && r.delete_commitment === "0" && r.update_issue === "0";
  out.push({
    name: "assistant adds · no update or delete",
    granted: "adds only",
    withheld: `marking the person's commitment kept: ${r.update_commitment} rows | deleting it: ${r.delete_commitment} rows | resolving their issue: ${r.update_issue} rows (want 0 each)`,
    ok: changeOk,
    detail: changeOk ? "an assistant changes and deletes nothing, even where the person could" : "AN ASSISTANT CAN CHANGE OR DELETE",
  });
  const routeOk = refused("no_route_key");
  out.push({
    name: "assistant adds · only through the route",
    granted: "the same add with the route key (see the marker probe)",
    withheld: `the add without the route key: ${r.no_route_key} (want refused 42501)`,
    ok: routeOk,
    detail: routeOk ? "an add sent straight to the database, around /api/mcp, is refused" : "AN ASSISTANT CAN ADD AROUND THE MCP ROUTE",
  });
  const leadOk = refused("non_lead_value") && r.lead_value === "inserted";
  out.push({
    name: "assistant adds · values only for the Lead",
    granted: `a value on the function they lead: ${r.lead_value}`,
    withheld: `a value on a function they don't lead: ${r.non_lead_value} (want refused 42501)`,
    ok: leadOk,
    detail: leadOk ? "an assistant enters values only where the person may: admin or the function's Lead" : "AN ASSISTANT ENTERS A VALUE FOR SOMEONE WHO IS NOT THE LEAD",
  });
  const overwriteOk = /^refused /.test(r.overwrite_insert ?? "") && refused("overwrite_upsert") && r.overwrite_update === "0" && r.week_value === "5";
  out.push({
    name: "assistant adds · never over a filled week",
    granted: "an empty week (see the lead probe)",
    withheld: `a second value for a filled week: ${r.overwrite_insert} | an upsert over it: ${r.overwrite_upsert} | an update: ${r.overwrite_update} rows | the week still reads: ${r.week_value} (want refused, refused 42501, 0, 5)`,
    ok: overwriteOk,
    detail: overwriteOk ? "an assistant never overwrites a week's value" : "AN ASSISTANT CAN OVERWRITE A FILLED WEEK",
  });
  return out;
}

// ---- Company assistants switch (0279) --------------------------------
//
// Jason, 2026-10-13/14: a company's outside-assistants switch is off by
// default and its company admin turns it on.
//   granted   the company's company_admin switches it on; a system
//             admin can too
//   withheld  a team member of the company; another company's admin;
//             a portfolio_admin; and the company admin still cannot
//             move the timezone (the guard is otherwise unchanged)
// Red before 0279: the column does not exist, and the company admin's
// change is refused by the guard.
async function companyAssistantsSwitchProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "company assistants switch · who may flip it";
  const A = ids.companyAdmin, CO = ids.companyAdminCompany, SA = ids.systemAdmin, OTHER = ids.otherCompany;
  let r: Record<string, string> = {};
  try {
    const [row] = await run<{ r: string }>(["begin;", pending, `
create temp table _s (k text, v text) on commit drop;
grant all on _s to authenticated;
do $$
declare n int; o text; member uuid; outsider_admin uuid; pa uuid; who text; sub uuid; target uuid; stmt text;
begin
  select id into member from public.profiles where company_id = '${CO}' and role = 'team_member' and status = 'active' order by id limit 1;
  select id into outsider_admin from public.profiles where company_id is distinct from '${CO}' and role = 'company_admin' and status = 'active' order by id limit 1;
  select id into pa from public.profiles where role = 'portfolio_admin' and status = 'active' order by id limit 1;
  insert into _s values ('default', (select coalesce((to_jsonb(c) ->> 'assistants_enabled'), 'no column') from public.companies c where id = '${CO}'));
  foreach who in array array['company_admin', 'system_admin', 'member', 'other_admin', 'portfolio_admin', 'admin_timezone'] loop
    sub := case who when 'company_admin' then '${A}'::uuid when 'admin_timezone' then '${A}'::uuid when 'system_admin' then '${SA}'::uuid
                    when 'member' then member when 'other_admin' then outsider_admin else pa end;
    if sub is null then insert into _s values (who, 'no such person on this clone'); continue; end if;
    stmt := case who when 'admin_timezone' then format('update public.companies set timezone = %L where id = %L', 'Pacific/Honolulu', '${CO}')
                     else format('update public.companies set assistants_enabled = not assistants_enabled where id = %L', '${CO}') end;
    perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', sub), true);
    execute 'set local role authenticated';
    begin
      execute stmt;
      get diagnostics n = row_count; o := n::text;
    exception when others then o := 'refused ' || sqlstate; end;
    execute 'reset role';
    insert into _s values (who, o);
    -- back to the default for the next caller
    execute format('update public.companies set assistants_enabled = %L where id = %L', (select column_default from information_schema.columns where table_schema = 'public' and table_name = 'companies' and column_name = 'assistants_enabled') = 'true', '${CO}');
  end loop;
exception when undefined_column then
  insert into _s values ('error', 'no assistants_enabled column');
end $$;
select jsonb_object_agg(k, v)::text as r from _s;`, "rollback;"].join("\n"));
    r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  void OTHER;
  const zeroOrRefused = (v?: string) => v === "0" || /^refused /.test(v ?? "");
  // On by default since 0284 (Jason, 2026-10-14); off before it.
  const ok = r.default === "true" && r.company_admin === "1" && r.system_admin === "1"
    && zeroOrRefused(r.member) && zeroOrRefused(r.other_admin)
    && (zeroOrRefused(r.portfolio_admin) || r.portfolio_admin === "no such person on this clone")
    && /^refused /.test(r.admin_timezone ?? "");
  return [{
    name,
    granted: `on by default: ${r.default} | the company's admin switches it: ${r.company_admin ?? r.error} | a system admin: ${r.system_admin}`,
    withheld: `a team member: ${r.member} | another company's admin: ${r.other_admin} | a portfolio admin: ${r.portfolio_admin} | the company admin moving the timezone: ${r.admin_timezone} (want 0 or refused, and refused)`,
    ok,
    detail: ok
      ? "the outside assistants switch is on by default, and only the company's admin or a system admin can switch it"
      : "THE COMPANY ASSISTANTS SWITCH IS MISSING, NOT ON BY DEFAULT, OR THE WRONG PEOPLE CAN FLIP IT (are 0279 and 0284 applied?)",
  }];
}

// ---- Approved assistants only (0280) ----------------------------------
//
// Jason, 2026-10-14: with open registration, a client is approved only
// if every redirect address it registered is on the allow-list.
//   granted   Claude's and ChatGPT's real callback addresses, and Grok
//             Bot's registration of six (0301); the gate passes an
//             approved client; the token hook passes an app sign-in and
//             an approved client unchanged
//   withheld  an unknown host, a mixed registration, a claude.ai
//             lookalike, plain http, a localhost on another port and a
//             cursor:// lookalike; the gate refuses an unapproved client
//             (42501); the token hook refuses to issue one (403)
// Red before 0280: none of the three functions exists. Red before
// 0301: Grok Bot is refused.
async function assistantTrustedClientProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "assistant clients · approved by where they return";
  const M = ids.member;
  const ok = randomUUID(), gpt = randomUUID(), evil = randomUUID(), mixed = randomUUID(), look = randomUUID(), http = randomUUID();
  const grok = randomUUID(), port = randomUUID(), scheme = randomUUID();
  const GROK = [
    "https://www.cursor.com/agents/mcp/oauth/callback", "https://www.cursor.com/bot/mcp/oauth/callback",
    "https://grok.com/connectors-oauth-exchange-code/", "cursor://anysphere.cursor-mcp/oauth/callback",
    "http://localhost:8787/callback", "http://127.0.0.1:8787/callback",
  ].join(",");
  let r: Record<string, string> = {};
  try {
    const [row] = await run<{ r: string }>(["begin;", pending, `
create or replace function public.assistant_session_live() returns boolean language sql as 'select true';
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
insert into auth.oauth_clients (id, client_name, registration_type, redirect_uris, grant_types, token_endpoint_auth_method) values
  ('${ok}', 'Claude', 'dynamic', 'https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback', 'authorization_code', 'none'),
  ('${gpt}', 'ChatGPT', 'dynamic', 'https://chatgpt.com/connector/oauth/abc_123', 'authorization_code', 'none'),
  ('${evil}', 'Claude', 'dynamic', 'https://evil.example/cb', 'authorization_code', 'none'),
  ('${mixed}', 'Claude', 'dynamic', 'https://claude.ai/api/mcp/auth_callback,https://evil.example/cb', 'authorization_code', 'none'),
  ('${look}', 'Claude', 'dynamic', 'https://claude.ai.evil.example/api/mcp/auth_callback', 'authorization_code', 'none'),
  ('${http}', 'Claude', 'dynamic', 'http://claude.ai/api/mcp/auth_callback', 'authorization_code', 'none'),
  ('${grok}', 'Grok Bot', 'dynamic', '${GROK}', 'authorization_code', 'none'),
  ('${port}', 'Grok Bot', 'dynamic', 'https://grok.com/connectors-oauth-exchange-code/,http://localhost:3000/callback', 'authorization_code', 'none'),
  ('${scheme}', 'Grok Bot', 'dynamic', 'cursor://evil/oauth/callback', 'authorization_code', 'none');
create temp table _t (k text, v text) on commit drop;
do $$
declare o text; c record;
begin
  for c in select * from (values ('claude', '${ok}'), ('chatgpt', '${gpt}'), ('evil', '${evil}'), ('mixed', '${mixed}'), ('lookalike', '${look}'), ('http', '${http}'), ('grok', '${grok}'), ('other_port', '${port}'), ('cursor_lookalike', '${scheme}')) v(k, id) loop
    insert into _t values ('trusted_' || c.k, public.assistant_client_trusted(c.id)::text);
    perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated","client_id":"%s"}', '${M}', c.id), true);
    perform set_config('request.method', 'GET', true);
    perform set_config('request.path', '/commitments', true);
    begin perform public.assistant_request_gate(); o := 'allowed';
    exception when others then o := 'refused ' || sqlstate; end;
    insert into _t values ('gate_' || c.k, o);
    insert into _t values ('hook_' || c.k, coalesce(
      public.mcp_access_token_hook(jsonb_build_object('claims', jsonb_build_object('sub', '${M}', 'client_id', c.id))) -> 'error' ->> 'http_code', 'issued'));
  end loop;
  insert into _t values ('hook_app', coalesce(
    public.mcp_access_token_hook(jsonb_build_object('claims', jsonb_build_object('sub', '${M}'))) -> 'error' ->> 'http_code', 'issued'));
end $$;
select jsonb_object_agg(k, v)::text as r from _t;`, "rollback;"].join("\n"));
    r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const good = ["claude", "chatgpt", "grok"], bad = ["evil", "mixed", "lookalike", "http", "other_port", "cursor_lookalike"];
  const pass = good.every((k) => r[`trusted_${k}`] === "true" && r[`gate_${k}`] === "allowed" && r[`hook_${k}`] === "issued")
    && bad.every((k) => r[`trusted_${k}`] === "false" && r[`gate_${k}`] === "refused 42501" && r[`hook_${k}`] === "403")
    && r.hook_app === "issued";
  return [{
    name,
    granted: `Claude's callbacks: gate ${r.gate_claude}, token ${r.hook_claude} | ChatGPT per-connector: gate ${r.gate_chatgpt}, token ${r.hook_chatgpt} | Grok Bot's six: gate ${r.gate_grok}, token ${r.hook_grok} | an app sign-in's token: ${r.hook_app}`,
    withheld: bad.map((k) => `${k}: gate ${r[`gate_${k}`]}, token ${r[`hook_${k}`]}`).join(" | ") + " (want refused 42501 and 403 each)",
    ok: pass,
    detail: pass
      ? "only clients whose every redirect address is approved get a token or reach the database; app sign-ins are untouched"
      : "AN APPROVED CLIENT IS REFUSED, OR AN UNAPPROVED ONE GETS A TOKEN OR REACHES THE DATABASE (are 0280 and 0301 applied?)",
  }];
}

// ---- Work with Aimee: the handoff (0281) -------------------------------
//
// Jason, 2026-10-14: an assistant hands a short topic to Aimee; the link
// opens once, for the same person, within 24 hours.
//   granted   the assistant adds a handoff for its person; the person
//             opens it once and gets its company and topic back
//   withheld  the assistant reads nothing back, cannot set expiry, use
//             or agent, cannot add without the route key, and cannot
//             open a link; another person cannot open it; a second
//             open and an expired one are refused
// Red before 0281: the table does not exist.
async function aimeeHandoffProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "work with Aimee · the handoff";
  const M = ids.member, CO = ids.memberCompany, OTHER = ids.companyAdmin;
  const T1 = "harness-handoff-token-0281-a", T2 = "harness-handoff-token-0281-b", T3 = "harness-handoff-token-0281-c";
  let r: Record<string, string> = {};
  try {
    const [row] = await run<{ r: string }>(["begin;", pending, `
create or replace function public.assistant_session_live() returns boolean language sql as 'select true';
create or replace function public.assistant_client_trusted(p_client_id text) returns boolean language sql as 'select true';
create or replace function public.assistant_through_route() returns boolean language sql as $f$ select coalesce(current_setting('aims.route_ok', true), '') = '1' $f$;
create temp table _h (k text, v text) on commit drop;
grant all on _h to authenticated;
set local role authenticated;
do $$
declare n int; o text; c record;
  sha text;
begin
  -- The assistant, through the route, adds a handoff and tries to dress it up.
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated","client_id":"harness-0281"}', true);
  perform set_config('aims.route_ok', '1', true);
  begin
    insert into public.aimee_handoffs (token_sha256, company_id, topic) values (encode(sha256(convert_to('${T1}', 'UTF8')), 'hex'), '${CO}', 'harness topic one');
    o := 'inserted';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _h values ('assistant_add', o);
  begin
    execute format('insert into public.aimee_handoffs (token_sha256, company_id, topic, expires_at, used_at, agent_slug) values (%L, %L, %L, now() + interval ''30 days'', now(), %L)',
      encode(sha256(convert_to('${T2}', 'UTF8')), 'hex'), '${CO}', 'harness topic two', 'functional-chart-builder');
    o := 'inserted';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _h values ('assistant_dressed_add', o);
  begin
    select count(*) into n from public.aimee_handoffs;
    o := n::text;
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _h values ('assistant_reads', o);
  begin
    select state into o from public.claim_aimee_handoff('${T1}');
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _h values ('assistant_opens', o);
  -- Without the route key.
  perform set_config('aims.route_ok', '0', true);
  begin
    insert into public.aimee_handoffs (token_sha256, company_id, topic) values (encode(sha256(convert_to('${T3}', 'UTF8')), 'hex'), '${CO}', 'harness topic three');
    o := 'inserted';
  exception when others then o := 'refused ' || sqlstate; end;
  insert into _h values ('assistant_add_no_route', o);
end $$;
reset role;
-- Below the API (no column grants), as the person: the database still
-- stamps who, when, expiry and the opened fields.
select set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
insert into public.aimee_handoffs (token_sha256, profile_id, company_id, topic, expires_at, used_at, agent_slug)
values (encode(sha256(convert_to('${T2}', 'UTF8')), 'hex'), '${OTHER}', '${CO}', 'harness topic two', now() + interval '30 days', now(), 'functional-chart-builder');
insert into _h select 'stamped', (expires_at between now() + interval '23 hours 59 minutes' and now() + interval '24 hours 1 minute' and used_at is null and agent_slug is null and profile_id = '${M}')::text
  from public.aimee_handoffs where token_sha256 = encode(sha256(convert_to('${T2}', 'UTF8')), 'hex');
set local role authenticated;
do $$
declare c record;
begin
  -- Someone else, signed in normally, tries the link.
  perform set_config('request.jwt.claims', '{"sub":"${OTHER}","role":"authenticated"}', true);
  select * into c from public.claim_aimee_handoff('${T1}');
  insert into _h values ('other_opens', c.state);
  -- The person opens it, then again.
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  select * into c from public.claim_aimee_handoff('${T1}');
  insert into _h values ('owner_opens', c.state || '|' || coalesce(c.topic, ''));
  select * into c from public.claim_aimee_handoff('${T1}');
  insert into _h values ('owner_opens_again', c.state);
end $$;
reset role;
update public.aimee_handoffs set expires_at = now() - interval '1 minute' where token_sha256 = encode(sha256(convert_to('${T2}', 'UTF8')), 'hex');
set local role authenticated;
do $$
declare c record;
begin
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  select * into c from public.claim_aimee_handoff('${T2}');
  insert into _h values ('owner_opens_expired', c.state);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _h;`, "rollback;"].join("\n"));
    r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const ok = r.assistant_add === "inserted" && r.assistant_dressed_add === "refused 42501" && r.stamped === "true"
    && (r.assistant_reads === "0" || r.assistant_reads === "refused 42501") && r.assistant_opens === "refused" && /^refused /.test(r.assistant_add_no_route ?? "")
    && r.other_opens === "not_yours" && r.owner_opens === "ok|harness topic one" && r.owner_opens_again === "used" && r.owner_opens_expired === "expired";
  return [{
    name,
    granted: `assistant adds a handoff: ${r.assistant_add} | the database stamps who, 24h, unused and no agent whatever is supplied: ${r.stamped} | the person opens it: ${r.owner_opens}`,
    withheld: `the assistant naming expiry/used/agent: ${r.assistant_dressed_add}, reading handoffs back: ${r.assistant_reads}, opening a link: ${r.assistant_opens}, adds without the route key: ${r.assistant_add_no_route} | another person opens it: ${r.other_opens} | opened twice: ${r.owner_opens_again} | expired: ${r.owner_opens_expired}`,
    ok,
    detail: ok
      ? "an assistant can only add a handoff; it opens once, for the same person, within 24 hours, and the assistant sees nothing back"
      : "THE AIMEE HANDOFF LEAKS, OPENS FOR SOMEONE ELSE, OR OPENS TWICE (is 0281 applied?)",
  }];
}

// ---- Work with Aimee: private, and the topic does not outlive the link (0282) ----
//
// Jason, 2026-10-14: a handoff holds a coaching topic, so only its
// creator can ever read it, and the topic is blanked once the link is
// opened or expires. To prove the rule rather than the current grants,
// a future mistake is planted inside the transaction: a read grant to
// everyone signed in and a policy letting anyone read every row.
//   granted   the creator sees their own handoffs; opening returns the
//             topic once
//   withheld  a system admin, the company's admin, a guide, a portfolio
//             admin and another team member see none; after opening, and
//             after expiry and the sweep, the stored topic is gone
// Red before 0282: the planted policy lets everyone read, and the topic
// stays.
async function aimeeHandoffPrivacyProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "work with Aimee · private, and the topic is cleared";
  const M = ids.member, CO = ids.memberCompany;
  const T1 = "harness-private-token-0282-aa", T2 = "harness-private-token-0282-bb";
  let r: Record<string, string> = {};
  try {
    const [row] = await run<{ r: string }>(["begin;", pending, `
select set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
insert into public.aimee_handoffs (token_sha256, company_id, topic) values
  (encode(sha256(convert_to('${T1}', 'UTF8')), 'hex'), '${CO}', 'harness private topic one'),
  (encode(sha256(convert_to('${T2}', 'UTF8')), 'hex'), '${CO}', 'harness private topic two');
update public.aimee_handoffs set expires_at = now() - interval '1 minute' where token_sha256 = encode(sha256(convert_to('${T2}', 'UTF8')), 'hex');
-- The planted mistake: everyone signed in may read every handoff.
grant select on public.aimee_handoffs to authenticated;
create policy zz_harness_everyone_reads on public.aimee_handoffs for select to authenticated using (true);
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
do $$
declare who text; sub uuid; n int; o text;
  sa uuid := '${ids.systemAdmin}';
  ca uuid := (select id from public.profiles where company_id = '${CO}' and role = 'company_admin' and status = 'active' order by id limit 1);
  gd uuid := '${ids.guide}';
  pa uuid := (select id from public.profiles where role = 'portfolio_admin' and status = 'active' order by id limit 1);
  mm uuid := (select id from public.profiles where company_id = '${CO}' and role = 'team_member' and status = 'active' and id <> '${M}' order by id limit 1);
begin
  foreach who in array array['owner', 'system_admin', 'company_admin', 'guide', 'portfolio_admin', 'other_member'] loop
    sub := case who when 'owner' then '${M}'::uuid when 'system_admin' then sa when 'company_admin' then ca when 'guide' then gd when 'portfolio_admin' then pa else mm end;
    if sub is null then insert into _p values (who, 'nobody on this clone'); continue; end if;
    perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', sub), true);
    execute 'set local role authenticated';
    begin
      select count(*) into n from public.aimee_handoffs where topic like 'harness private topic%';
      o := n::text;
    exception when others then o := 'refused ' || sqlstate; end;
    execute 'reset role';
    insert into _p values (who, o);
  end loop;
end $$;
-- The owner opens link one; then the stored topic.
select set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
set local role authenticated;
insert into _p select 'open', state || '|' || coalesce(topic, '') from public.claim_aimee_handoff('${T1}');
reset role;
insert into _p select 'stored_after_open', coalesce(topic, 'cleared') from public.aimee_handoffs where token_sha256 = encode(sha256(convert_to('${T1}', 'UTF8')), 'hex');
-- The expiry sweep, as pg_cron runs it.
do $$ begin
  if to_regprocedure('public.clear_expired_aimee_handoff_topics()') is not null then
    perform public.clear_expired_aimee_handoff_topics();
  end if;
end $$;
insert into _p select 'stored_after_expiry', coalesce(topic, 'cleared') from public.aimee_handoffs where token_sha256 = encode(sha256(convert_to('${T2}', 'UTF8')), 'hex');
insert into _p select 'sweep_scheduled', (count(*) > 0)::text from pg_extension e where e.extname = 'pg_cron';
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
    r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const others = ["system_admin", "company_admin", "guide", "portfolio_admin", "other_member"];
  const noneSee = others.every((k) => r[k] === "0" || r[k] === "nobody on this clone");
  const ok = r.owner === "2" && noneSee && r.open === "ok|harness private topic one"
    && r.stored_after_open === "cleared" && r.stored_after_expiry === "cleared";
  return [{
    name,
    granted: `the creator sees their handoffs: ${r.owner} of 2 | opening returns the topic once: ${r.open}`,
    withheld: `${others.map((k) => `${k.replace("_", " ")}: ${r[k]}`).join(" | ")} (want 0 each, even with everyone granted reads) | stored topic after opening: ${r.stored_after_open} | after expiry: ${r.stored_after_expiry}`,
    ok,
    detail: ok
      ? "only the creator can ever read a handoff, and its topic is gone once the link is opened or expires"
      : "SOMEONE BUT THE CREATOR CAN READ A HANDOFF, OR ITS TOPIC OUTLIVES THE LINK (is 0282 applied?)",
  }];
}

// ---- Every role but portfolio admins (0284) ---------------------------
//
// Jason, 2026-10-14: outside assistants are open to every role except
// portfolio admins. The database gate refuses a portfolio admin's
// assistant token, beside the route, consent page and profile.
//   granted   a system admin, company admin, guide and team member reach
//             the menu
//   withheld  a portfolio admin is refused (42501)
// Red before 0284: the portfolio admin reaches the menu.
// 0308: the open roles are an allow list, so a diagnostic client (0307),
// created here, is refused as a portfolio admin is. Red before 0308: the
// gate refused portfolio admins alone and let the diagnostic client by.
async function assistantRoleProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "assistant roles · the open roles only";
  const DC = randomUUID();
  let r: Record<string, string> = {};
  try {
    const [row] = await run<{ r: string }>(["begin;", pending, `
create or replace function public.assistant_session_live() returns boolean language sql as 'select true';
create or replace function public.assistant_client_trusted(p_client_id text) returns boolean language sql as 'select true';
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${DC}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${DC}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values ('${DC}', null, 'Harness 0308 diagnostic client', 'diagnostic_client', 'active');
create temp table _r (k text, v text) on commit drop;
do $$
declare who text; sub uuid; o text;
begin
  foreach who in array array['system_admin', 'company_admin', 'aims_guide', 'team_member', 'portfolio_admin', 'diagnostic_client'] loop
    select id into sub from public.profiles where role = who and status = 'active' order by id limit 1;
    if sub is null then insert into _r values (who, 'nobody on this clone'); continue; end if;
    perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated","client_id":"harness-0284"}', sub), true);
    perform set_config('request.method', 'GET', true);
    perform set_config('request.path', '/commitments', true);
    begin perform public.assistant_request_gate(); o := 'allowed';
    exception when others then o := 'refused ' || sqlstate; end;
    insert into _r values (who, o);
  end loop;
end $$;
select jsonb_object_agg(k, v)::text as r from _r;`, "rollback;"].join("\n"));
    r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  } catch (err) {
    return [{ name, granted: "not measured", withheld: "not measured", ok: false,
      detail: `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 160)}` }];
  }
  const open = ["system_admin", "company_admin", "aims_guide", "team_member"];
  const ok =
    open.every((k) => r[k] === "allowed" || r[k] === "nobody on this clone") &&
    r.portfolio_admin === "refused 42501" && r.diagnostic_client === "refused 42501";
  return [{
    name,
    granted: open.map((k) => `${k.replace("_", " ")}: ${r[k]}`).join(" | "),
    withheld: `portfolio admin: ${r.portfolio_admin}, diagnostic client: ${r.diagnostic_client} (want refused 42501 each)`,
    ok,
    detail: ok
      ? "the roles AI apps are open to reach the assistant menu, and no other"
      : "THE WRONG ROLES REACH THE ASSISTANT MENU (are 0284 and 0308 applied?)",
  }];
}

// ---- No self-service email change (0271) ---------------------------
//
// The Auth API does not run as the token's role, so the allow list
// cannot stop an assistant's token asking to change the person's
// email; tested with a real token on dev, nothing in Supabase refused
// it. 0271 refuses the request where Supabase records it
// (auth.users.email_change, and phone_change), for every caller.
//   granted   the admin path (People page, admin API) sets the address
//             directly, and still lands; clearing a pending value lands
//   withheld  recording a requested email change, or phone change
// Red before 0271: the request is recorded.
async function selfServiceContactChangeProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "sign-in email · no self-service change";
  const U = ids.member;
  const attempt = async (stmt: string): Promise<string> => {
    try {
      const [r] = await run<{ n: number }>(
        ["begin;", pending, `with w as (${stmt} returning 1) select count(*)::int as n from w;`, "rollback;"].join("\n")
      );
      return String(r?.n ?? "no row");
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/email_change_refused|phone_change_refused/.test(msg)) return "refused";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 80)}`;
    }
  };
  const requestEmail = await attempt(`update auth.users set email_change = 'harness-0271@example.invalid', email_change_sent_at = now() where id = '${U}'`);
  const requestPhone = await attempt(`update auth.users set phone_change = '+15550100271' where id = '${U}'`);
  const adminEmail = await attempt(`update auth.users set email = 'harness-0271-admin@example.invalid' where id = '${U}'`);
  const clearPending = await attempt(`update auth.users set email_change = '' where id = '${U}'`);
  const ok = requestEmail === "refused" && requestPhone === "refused" && adminEmail === "1" && clearPending === "1";
  return [{
    name,
    granted: `an admin setting the address directly ${adminEmail}, clearing a pending change ${clearPending} (want 1 each)`,
    withheld: `recording a requested email change ${requestEmail}, phone change ${requestPhone} (want refused each)`,
    ok,
    detail: ok
      ? "nobody can ask the Auth API to change their own sign-in email or phone; an admin still changes it directly"
      : "A SELF-SERVICE EMAIL OR PHONE CHANGE CAN BE RECORDED, or the admin path is refused (is 0271 applied?)",
  }];
}

// ---- Raw strengths answers stay the person's (0267) ---------------
//
// 0253 kept a person's raw strengths answers (strengths_responses) and
// their assessment conversation (strengths_narrative_messages) private,
// but 0191 had already given every portfolio admin a read of both,
// across every company, with no assignment. As a portfolio admin:
//   granted   still reads the person's strengths results (0253 opened them)
//   withheld  reads none of their raw answers or assessment conversation
// And the person still reads their own. Red before 0267: the portfolio
// admin reads 1 answer and 1 message.
async function strengthsAnswersProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "strengths answers · not a portfolio admin's";
  const PA = "aaaa0267-0000-4000-8000-000000000001";
  const asm = randomUUID();
  const [pick] = await run<{ item: string | null }>("select min(id)::text as item from public.strengths_items;");
  if (!pick?.item) {
    return [{ name, granted: "not attempted", withheld: "the clone has no strengths items", ok: false, detail: "NOT PROVEN" }];
  }
  const setup = `${pending}
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${PA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${PA}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA}', null, 'Harness 0267 PA', 'portfolio_admin', 'active');
insert into public.company_features (company_id, feature) values ('${ids.memberCompany}', 'strengths') on conflict do nothing;
insert into public.strengths_assessments (id, user_id, company_id, version, status)
values ('${asm}', '${ids.member}', '${ids.memberCompany}', 90267, 'completed');
insert into public.strengths_results (assessment_id, profile, summary, model) values ('${asm}', '{}', 'harness 0267', 'harness');
insert into public.strengths_responses (assessment_id, item_id, value) values ('${asm}', '${pick.item}', 3);
insert into public.strengths_narrative_messages (assessment_id, role, content) values ('${asm}', 'user', 'harness 0267');`;
  const counts = `select concat_ws(',',
      (select count(*) from public.strengths_results where assessment_id = '${asm}'),
      (select count(*) from public.strengths_responses where assessment_id = '${asm}'),
      (select count(*) from public.strengths_narrative_messages where assessment_id = '${asm}')) as n;`;
  const read = async (sub: string): Promise<string> => {
    try {
      const [row] = await run<{ n: string }>(asCaller(sub, setup, counts));
      return row?.n ?? "no row";
    } catch (err) {
      return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
    }
  };
  const portfolio = await read(PA);
  const person = await read(ids.member);
  const ok = portfolio === "1,0,0" && person === "1,1,1";
  return [{
    name,
    granted: `portfolio admin reads results, answers, conversation: ${portfolio} (want 1,0,0) | the person: ${person} (want 1,1,1)`,
    withheld: `portfolio admin's answers and conversation: ${portfolio.split(",").slice(1).join(",")} (want 0,0)`,
    ok,
    detail: ok
      ? "a portfolio admin reads a person's strengths results and none of their raw answers or assessment conversation; the person reads all three"
      : "A PORTFOLIO ADMIN CAN READ RAW STRENGTHS ANSWERS, or results or the person's own read stopped (is 0267 applied?)",
  }];
}

// ---- Raw strengths answers: the person, and support (0269) --------
//
// Jason, 2026-10-13: only the person reads their own raw answers and
// assessment conversation; a system admin keeps a read for support;
// their company admin and a portfolio admin do not. A person in the
// company admin's own company takes an assessment. Reading answers and
// conversation, as each role:
//   granted   the person 1,1; a system admin 1,1
//   withheld  their company admin 0,0; a colleague 0,0; a portfolio
//             admin 0,0
// Red before 0269: the company admin reads 1,1.
async function strengthsAnswersPersonOnlyProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "strengths answers · the person and support only";
  const CO = ids.companyAdminCompany;
  const PA = "aaaa0269-0000-4000-8000-000000000001";
  const asm = randomUUID();
  const [pick] = await run<{ item: string | null; person: string | null; colleague: string | null }>(`
    select (select min(id)::text from public.strengths_items) as item,
           (select id::text from public.profiles where company_id = '${CO}' and status = 'active'
              and id <> '${ids.companyAdmin}' order by id limit 1) as person,
           (select id::text from public.profiles where company_id = '${CO}' and status = 'active'
              and id <> '${ids.companyAdmin}' order by id offset 1 limit 1) as colleague;`);
  if (!pick?.item || !pick.person || !pick.colleague) {
    return [{ name, granted: "not attempted", withheld: "the company admin's company needs two other people and the clone strengths items", ok: false, detail: "NOT PROVEN" }];
  }
  const setup = `${pending}
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${PA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${PA}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${PA}', null, 'Harness 0269 PA', 'portfolio_admin', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id) values ('${PA}', '${CO}');
insert into public.company_features (company_id, feature) values ('${CO}', 'strengths') on conflict do nothing;
insert into public.strengths_assessments (id, user_id, company_id, version, status)
values ('${asm}', '${pick.person}', '${CO}', 90269, 'completed');
insert into public.strengths_responses (assessment_id, item_id, value) values ('${asm}', '${pick.item}', 3);
insert into public.strengths_narrative_messages (assessment_id, role, content) values ('${asm}', 'user', 'harness 0269');`;
  const counts = `select concat_ws(',',
      (select count(*) from public.strengths_responses where assessment_id = '${asm}'),
      (select count(*) from public.strengths_narrative_messages where assessment_id = '${asm}')) as n;`;
  const read = async (sub: string): Promise<string> => {
    try {
      const [row] = await run<{ n: string }>(asCaller(sub, setup, counts));
      return row?.n ?? "no row";
    } catch (err) {
      return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
    }
  };
  const person = await read(pick.person);
  const support = await read(ids.systemAdmin);
  const companyAdmin = await read(ids.companyAdmin);
  const colleague = await read(pick.colleague);
  const portfolio = await read(PA);
  const ok = person === "1,1" && support === "1,1" && companyAdmin === "0,0" && colleague === "0,0" && portfolio === "0,0";
  return [{
    name,
    granted: `answers, conversation: the person ${person}, a system admin ${support} (want 1,1 each)`,
    withheld: `their company admin ${companyAdmin}, a colleague ${colleague}, an assigned portfolio admin ${portfolio} (want 0,0 each)`,
    ok,
    detail: ok
      ? "a person's raw strengths answers and assessment conversation are read by the person and by a system admin, and by nobody else"
      : "SOMEBODY OTHER THAN THE PERSON OR SUPPORT READS RAW STRENGTHS ANSWERS, or the person cannot (is 0269 applied?)",
  }];
}

// ---- An Aimee conversation is its owner's alone (0251) -----------
//
// The principle (docs/investigations/open-data.md): only the person who
// started a conversation can know it exists, read it or query its
// history, unless they share it, for every role. Three checks:
//
//   1. As each role, against a conversation somebody else in a company
//      the reader belongs to or is assigned to started: the
//      conversation, its messages, its shares and the owner's memory
//      all read 0. The owner reads them all; a colleague it was shared
//      with reads the conversation and messages and no memory. A
//      planted rule letting system admins read conversations must turn
//      the system admin's row red, or a clean result means nothing.
//   2. No function a signed-in user may call, other than the named
//      owner checks, triggers and memory writes, reads the four
//      tables. A planted one must be found.
//   4. A debrief invitation is its recipient's: the company's admin, an
//      assigned guide and a system admin read 0 of one addressed to
//      somebody else in that company.
//
// (Check 3, no service-role read of conversations outside a named
// list, is a source guard: src/lib/coach/conversation-privacy.test.ts.)
async function conversationPrivacyProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const [p] = await run<{
    owner: string | null;
    colleague: string | null;
    guide_owner: string | null;
    portfolio: string | null;
    nudge_recipient: string | null;
  }>(`
    select
      (select id::text from public.profiles where company_id = '${ids.companyAdminCompany}'
         and status = 'active' and role = 'team_member' order by id limit 1) as owner,
      (select id::text from public.profiles where company_id = '${ids.companyAdminCompany}'
         and status = 'active' and role = 'team_member' order by id offset 1 limit 1) as colleague,
      (select id::text from public.profiles where company_id = '${ids.guideCompany}'
         and status = 'active' order by id limit 1) as guide_owner,
      (select id::text from public.profiles where role = 'portfolio_admin' and status = 'active' limit 1) as portfolio,
      (select id::text from public.profiles where company_id = '${ids.companyAdminCompany}'
         and status = 'active' and id <> '${ids.companyAdmin}' order by id limit 1) as nudge_recipient;`);
  const notProven = (name: string, why: string): GrantProbe => ({
    name, granted: "not attempted", withheld: why, ok: false, detail: `NOT PROVEN: ${why}`,
  });
  const out: GrantProbe[] = [];

  // ---- 1 ----
  if (!p?.owner || !p.colleague || !p.guide_owner) {
    out.push(notProven("aimee conversations · owner only, every role", "the clone has no two team members in the admin's company, or no profile in the guide's"));
  } else {
    const convo = randomUUID();
    const guideConvo = randomUUID();
    const seed = (id: string, company: string, owner: string) => `
      insert into public.coaching_conversations (id, company_id, created_by, title, mode)
        values ('${id}', '${company}', '${owner}', 'harness probe', 'general');
      insert into public.coaching_messages (conversation_id, created_by, role, content)
        values ('${id}', '${owner}', 'user', 'harness probe');
      insert into public.coach_memories (profile_id, kind, content)
        values ('${owner}', 'said', 'harness probe ${id}');`;
    const setup = (extra = "") =>
      [pending, seed(convo, ids.companyAdminCompany, p.owner!), seed(guideConvo, ids.guideCompany, p.guide_owner!), extra].join("\n");
    const counts = (id: string, owner: string) => `select concat_ws(',',
        (select count(*) from public.coaching_conversations where id = '${id}'),
        (select count(*) from public.coaching_messages where conversation_id = '${id}'),
        (select count(*) from public.coaching_conversation_shares where conversation_id = '${id}'),
        (select count(*) from public.coach_memories where profile_id = '${owner}' and content = 'harness probe ${id}')) as n;`;
    const read = async (sub: string, id: string, owner: string, extra = ""): Promise<string> => {
      try {
        const [row] = await run<{ n: string }>(asCaller(sub, setup(extra), counts(id, owner)));
        return row?.n ?? "no row";
      } catch (err) {
        return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
      }
    };
    const share = `insert into public.coaching_conversation_shares (conversation_id, profile_id, access, created_by)
      values ('${convo}', '${p.colleague}', 'read', '${p.owner}');`;
    const plant = `create policy zz_harness_plant on public.coaching_conversations for select to authenticated
      using ((select public.auth_role()) = 'system_admin');`;

    const owner = await read(p.owner, convo, p.owner);
    const sharee = await read(p.colleague, convo, p.owner, share);
    const readers: Array<[string, string, string, string]> = [
      ["team member", p.colleague, convo, p.owner],
      ["company admin", ids.companyAdmin, convo, p.owner],
      ["assigned guide", ids.guide, guideConvo, p.guide_owner],
      ["system admin", ids.systemAdmin, convo, p.owner],
    ];
    if (p.portfolio) readers.push(["portfolio admin", p.portfolio, convo, p.owner]);
    const refused: string[] = [];
    let allZero = true;
    for (const [who, sub, id, own] of readers) {
      const n = await read(sub, id, own);
      if (n !== "0,0,0,0") allZero = false;
      refused.push(`${who} ${n}`);
    }
    const planted = await read(ids.systemAdmin, convo, p.owner, plant);
    const ok = owner === "1,1,0,1" && sharee === "1,1,1,0" && allZero && planted.startsWith("1,");
    out.push({
      name: "aimee conversations · owner only, every role",
      granted: `owner reads conversation,messages,shares,memory: ${owner} (want 1,1,0,1) | colleague it was shared with: ${sharee} (want 1,1,1,0)`,
      withheld: `${refused.join(" | ")} (want 0,0,0,0 each) | planted system-admin rule: ${planted.startsWith("1,") ? "caught" : `missed (${planted})`}`,
      ok,
      detail: ok
        ? "a conversation, its messages, shares and memory are its owner's, for every role, unless shared"
        : "SOMEBODY BUT THE OWNER CAN READ A CONVERSATION OR ITS MEMORY, or the owner cannot, or the planted rule went unseen",
    });
  }

  // ---- 2 ----
  const allowed = [
    "archive_convos_on_company_soft_delete",
    "assert_coaching_share_same_company",
    "has_coaching_share",
    "has_coaching_write_share",
    "hide_conversation_openers",
    "is_coaching_conversation_owner",
    "record_coach_memory",
    "update_coach_memory",
  ];
  const sweep = async (extra = ""): Promise<string[]> => {
    const rows = await run<{ f: string }>(
      ["begin;", pending, extra, `select p.proname as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosecdef
          and has_function_privilege('authenticated', p.oid, 'execute')
          and p.prosrc ~ '(coaching_messages|coaching_conversations|coach_memories|coaching_conversation_shares)'
          and p.proname not in (${allowed.map((a) => `'${a}'`).join(", ")})
        order by 1;`, "rollback;"].join("\n")
    );
    return rows.map((r) => r.f);
  };
  const found = await sweep();
  const plantedFn = await sweep(`create function public.zz_harness_leak() returns bigint language sql security definer
    as $$ select count(*) from public.coaching_messages $$;
    grant execute on function public.zz_harness_leak() to authenticated;`);
  const sweepOk = found.length === 0 && plantedFn.includes("zz_harness_leak");
  out.push({
    name: "aimee conversations · no function around the rules",
    granted: `named exceptions: ${allowed.length} (owner checks, triggers, memory writes)`,
    withheld: `other functions reading conversations: ${found.length === 0 ? "none" : found.join(", ")} | planted one: ${plantedFn.includes("zz_harness_leak") ? "caught" : "missed"}`,
    ok: sweepOk,
    detail: sweepOk
      ? "no function a signed-in user may call reads conversations, beyond the named exceptions"
      : "A FUNCTION A USER MAY CALL READS CONVERSATIONS, or the sweep cannot see one",
  });

  // ---- 4 ----
  if (!p?.nudge_recipient) {
    out.push(notProven("debrief invitations · the recipient's alone", "no second profile in the admin's company"));
  } else {
    const nudge = randomUUID();
    const nudgeSetup = `${pending}
      insert into public.guide_nudges (id, company_id, recipient_profile_id, trigger_kind, headline)
        values ('${nudge}', '${ids.companyAdminCompany}', '${p.nudge_recipient}', 'meeting_analyzed', 'harness probe');`;
    const nudgeRead = async (sub: string): Promise<string> => {
      try {
        const [row] = await run<{ n: number }>(
          asCaller(sub, nudgeSetup, `select count(*)::int as n from public.guide_nudges where id = '${nudge}';`)
        );
        return String(row?.n ?? "no row");
      } catch (err) {
        return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
      }
    };
    const recipient = await nudgeRead(p.nudge_recipient);
    const admin = await nudgeRead(ids.companyAdmin);
    const sysadmin = await nudgeRead(ids.systemAdmin);
    // The guide is assigned to guideCompany, which may not be the
    // admin's; the nudge is seeded in the admin's company, so the guide
    // is asked only when that is the company it is assigned to.
    const guide = ids.guideCompany === ids.companyAdminCompany ? await nudgeRead(ids.guide) : "0";
    const nudgeOk = recipient === "1" && admin === "0" && sysadmin === "0" && guide === "0";
    out.push({
      name: "debrief invitations · the recipient's alone",
      granted: `recipient reads it: ${recipient} (want 1)`,
      withheld: `company admin ${admin}, system admin ${sysadmin}, assigned guide ${guide} (want 0 each)`,
      ok: nudgeOk,
      detail: nudgeOk
        ? "an invitation, and so the debrief conversation it opens, is visible to its recipient only"
        : "SOMEBODY ELSE CAN SEE A PERSON'S DEBRIEF INVITATION (is 0251 applied?)",
    });
  }
  return out;
}

// ---- A guide reads its companies' features (0286) ----------------
//
// Every companyHasFeature() gate reads company_features with the
// caller's session, and before 0286 no SELECT policy admitted an
// aims_guide, so a guide saw every feature as off: no Workspace links,
// a 404 on role descriptions, Classroom redirecting to /dashboard.
// UI audit X-01. As the fixture guide:
//   granted   a feature row on a company it is assigned to is readable
//   withheld  the same row on a company it is not assigned to is not,
//             and it still cannot add a feature to its own company
// Both rows are seeded here, so the zero is measured against a row
// that is there: read back as postgres in the same transaction.
// Red before 0286: the assigned company's row reads 0.
async function guideFeatureReadProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const FEATURE = "harness_0286";
  const setup = `${pending}
insert into public.company_features (company_id, feature)
values ('${ids.guideCompany}', '${FEATURE}'), ('${ids.otherCompany}', '${FEATURE}')
on conflict do nothing;`;

  const read = async (company: string): Promise<string> => {
    try {
      const [r] = await run<{ n: number; there: number }>(
        asCaller(ids.guide, setup, `select set_config('harness.seen', (
  select count(*)::text from public.company_features
   where company_id = '${company}' and feature = '${FEATURE}'), true);
reset role;
select current_setting('harness.seen')::int as n,
       (select count(*)::int from public.company_features
         where company_id = '${company}' and feature = '${FEATURE}') as there;`)
      );
      if (r?.there !== 1) return `NOT PROVEN (seeded row count ${r?.there ?? "none"})`;
      return String(r?.n ?? "no row");
    } catch (err) {
      return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 80)}`;
    }
  };

  const assigned = await read(ids.guideCompany);
  const unassigned = await read(ids.otherCompany);

  let insert: string;
  try {
    const rows = await run<Record<string, unknown>>(
      asCaller(
        ids.guide,
        pending,
        `insert into public.company_features (company_id, feature)
         values ('${ids.guideCompany}', 'harness_0286_write') returning company_id;`
      )
    );
    insert = describeOutcome(rows);
  } catch (err) {
    insert = describeOutcome(null, err);
  }

  const ok = assigned === "1" && unassigned === "0" && !insert.includes("row(s) written");
  return [{
    name: "company features · assigned guide reads",
    granted: `feature row on an assigned company: ${assigned} (want 1)`,
    withheld: `same row on an unassigned company: ${unassigned} (want 0) | add a feature to own company: ${insert}`,
    ok,
    detail: ok
      ? "a guide reads the features of the companies it is assigned to, no others, and still cannot switch one on"
      : assigned !== "1"
        ? "THE GUIDE CANNOT READ ITS COMPANY'S FEATURES: every feature gate is off for it (is 0286 applied?)"
        : "the read is wider than intended, or brought a write with it",
  }];
}

// ---- Classroom and External Measures always on (0346) -------------
//
// Every company holds both rows: the backfill gave them to the ones
// that existed, and a trigger on companies gives them to each new
// one, whatever inserts it. As a system admin, in one rolled-back
// transaction:
//   granted   a company it creates has both rows, and the trigger
//             added no other feature; no company lacks either
//   withheld  a team member still cannot create a company, so the
//             trigger hands nobody a new way to write feature rows
// Red before 0346: the new company has neither row.
async function alwaysOnFeatureProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "company features · classroom and external measures always on";
  const CO = randomUUID(), MEMBER_CO = randomUUID();
  let created: Record<string, number> | undefined;
  let createErr = "";
  try {
    [created] = await run<Record<string, number>>(
      asCaller(ids.systemAdmin, pending, `
insert into public.companies (id, name, timezone) values ('${CO}', 'Harness 0346 Co', 'UTC');
reset role;
select
  (select count(*)::int from public.company_features
    where company_id = '${CO}' and feature in ('classroom', 'external_measures')) as always_on,
  (select count(*)::int from public.company_features
    where company_id = '${CO}' and feature not in ('classroom', 'external_measures')) as others,
  (select count(*)::int from public.companies c
   cross join (values ('classroom'), ('external_measures')) as w(feature)
    where not exists (select 1 from public.company_features f
                       where f.company_id = c.id and f.feature = w.feature)) as missing;`)
    );
  } catch (err) {
    createErr = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 80);
  }

  let member: string;
  try {
    const rows = await run<Record<string, unknown>>(
      asCaller(ids.member, pending,
        `insert into public.companies (id, name, timezone) values ('${MEMBER_CO}', 'Harness 0346 member', 'UTC') returning id;`)
    );
    member = describeOutcome(rows);
  } catch (err) {
    member = describeOutcome(null, err);
  }

  const ok =
    created?.always_on === 2 && created?.others === 0 && created?.missing === 0 &&
    !member.includes("row(s) written");
  return [{
    name,
    granted: created
      ? `new company's classroom + external_measures rows: ${created.always_on} (want 2) | other features added: ${created.others} (want 0) | missing company rows: ${created.missing} (want 0)`
      : `create: ERROR ${createErr}`,
    withheld: `team member creates a company: ${member}`,
    ok,
    detail: ok
      ? "every company has both, a new one gets them on insert, and no role gained a write"
      : !created
        ? "NOT PROVEN: the system admin could not create the company"
        : created.always_on !== 2
          ? "A NEW COMPANY LACKS CLASSROOM OR EXTERNAL MEASURES: is 0346 applied?"
          : created.missing !== 0
            ? "SOME COMPANY LACKS ONE: the backfill did not cover it"
            : created.others !== 0
              ? "the trigger added more than the two"
              : "A TEAM MEMBER CAN CREATE A COMPANY",
  }];
}

// ---- Notes follow the row (0287) ---------------------------------
//
// Notes are a column on issues and commitments, so they carry each
// row's rules and nothing else. As a team member, with a second member
// of the same company seeded here:
//   granted   notes on its own commitment and on an issue it raised
//             save; an outside AI app signed in as it reads them
//   withheld  notes on the other member's commitment and issue do not
//             save, and the AI app cannot write notes on its own row
// Red before 0287: there is no notes column, so nothing saves.
async function notesFollowTheRowProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "notes · follow the row";
  const M = ids.member, CO = ids.memberCompany;
  const OTHER = randomUUID();
  const MINE = randomUUID(), THEIRS = randomUUID(), MY_ISSUE = randomUUID(), THEIR_ISSUE = randomUUID();
  const doc = `'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"harness 0287"}]}]}'::jsonb`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${OTHER}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${OTHER}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values ('${OTHER}', '${CO}', 'Harness 0287 other', 'team_member', 'active');
insert into public.commitments (id, company_id, owner_id, description, due_date, week_ending, status)
values ('${MINE}', '${CO}', '${M}', 'harness 0287 mine', current_date, current_date, 'open'),
       ('${THEIRS}', '${CO}', '${OTHER}', 'harness 0287 theirs', current_date, current_date, 'open');
insert into public.issues (id, company_id, title, created_by)
values ('${MY_ISSUE}', '${CO}', 'harness 0287 mine', '${M}'),
       ('${THEIR_ISSUE}', '${CO}', 'harness 0287 theirs', '${OTHER}');
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  begin
    update public.commitments set notes = ${doc} where id = '${MINE}';
    get diagnostics n = row_count; insert into _p values ('own_commitment', n::text);
  exception when others then insert into _p values ('own_commitment', 'error ' || sqlstate); end;
  begin
    update public.issues set notes = ${doc} where id = '${MY_ISSUE}';
    get diagnostics n = row_count; insert into _p values ('own_issue', n::text);
  exception when others then insert into _p values ('own_issue', 'error ' || sqlstate); end;
  begin
    update public.commitments set notes = ${doc} where id = '${THEIRS}';
    get diagnostics n = row_count; insert into _p values ('their_commitment', n::text);
  exception when others then insert into _p values ('their_commitment', 'error ' || sqlstate); end;
  begin
    update public.issues set notes = ${doc} where id = '${THEIR_ISSUE}';
    get diagnostics n = row_count; insert into _p values ('their_issue', n::text);
  exception when others then insert into _p values ('their_issue', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated","client_id":"harness-0287"}', true);
  begin
    execute 'select count(*) from public.commitments where id = $1 and notes is not null' into n using '${MINE}'::uuid;
    insert into _p values ('assistant_reads', n::text);
  exception when others then insert into _p values ('assistant_reads', 'error ' || sqlstate); end;
  begin
    update public.commitments set notes = null where id = '${MINE}';
    get diagnostics n = row_count; insert into _p values ('assistant_writes', n::text);
  exception when others then insert into _p values ('assistant_writes', 'error ' || sqlstate); end;
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0287 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ok =
    r.own_commitment === "1" && r.own_issue === "1" && r.assistant_reads === "1" &&
    r.their_commitment === "0" && r.their_issue === "0" && r.assistant_writes === "0";
  return [{
    name,
    granted: `own commitment ${r.own_commitment}, own issue ${r.own_issue}, AI app reads ${r.assistant_reads} (want 1 each)`,
    withheld: `other member's commitment ${r.their_commitment}, issue ${r.their_issue}, AI app writes ${r.assistant_writes} (want 0 each)`,
    ok,
    detail: ok
      ? "a member writes notes on its own commitment and issue and not on another member's; an AI app signed in as it reads notes and cannot write them"
      : r.own_commitment !== "1"
        ? "NOTES DO NOT SAVE for the row's owner (is 0287 applied?)"
        : "notes reach further than their row, or an AI app can write them",
  }];
}

// ---- Headlines are one company's own (0288) ----------------------
//
// meeting_headlines holds a functional area's headline for a week,
// written in the weekly meeting by whoever is at the keyboard. As a
// team member, and as an assigned guide, with a function seeded in
// each company here:
//   granted   the member writes and rewrites a headline on its own
//             company's function; the guide writes one on an assigned
//             company's function
//   withheld  the member's headline on another company's function is
//             refused, as is a row naming its own company but another
//             company's function (the stamp trigger), and its rewrite
//             of the other company's headline reaches no row
// Red before 0288: there is no table, so nothing runs.
async function meetingHeadlinesProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "headlines · one company's own";
  const M = ids.member, CO = ids.memberCompany, OTHER = ids.otherCompany;
  const G = ids.guide, GCO = ids.guideCompany;
  const MINE_FN = randomUUID(), THEIR_FN = randomUUID(), GUIDE_FN = randomUUID(), THEIRS = randomUUID();
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into public.functions (id, company_id, title) values
  ('${MINE_FN}', '${CO}', 'harness 0288 mine'),
  ('${THEIR_FN}', '${OTHER}', 'harness 0288 theirs'),
  ('${GUIDE_FN}', '${GCO}', 'harness 0288 guided');
insert into public.meeting_headlines (id, company_id, function_id, week_ending, body)
values ('${THEIRS}', '${OTHER}', '${THEIR_FN}', current_date, 'harness 0288 theirs');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  begin
    insert into public.meeting_headlines (company_id, function_id, week_ending, body)
    values ('${CO}', '${MINE_FN}', current_date, 'harness 0288 mine');
    get diagnostics n = row_count; insert into _p values ('own_insert', n::text);
  exception when others then insert into _p values ('own_insert', 'error ' || sqlstate); end;
  begin
    update public.meeting_headlines set body = 'harness 0288 mine again'
    where function_id = '${MINE_FN}' and week_ending = current_date;
    get diagnostics n = row_count; insert into _p values ('own_update', n::text);
  exception when others then insert into _p values ('own_update', 'error ' || sqlstate); end;
  begin
    insert into public.meeting_headlines (company_id, function_id, week_ending, body)
    values ('${OTHER}', '${THEIR_FN}', current_date - 7, 'harness 0288 trespass');
    get diagnostics n = row_count; insert into _p values ('their_insert', n::text);
  exception when others then insert into _p values ('their_insert', 'error ' || sqlstate); end;
  begin
    insert into public.meeting_headlines (company_id, function_id, week_ending, body)
    values ('${CO}', '${THEIR_FN}', current_date - 7, 'harness 0288 mislabelled');
    get diagnostics n = row_count; insert into _p values ('mismatch_insert', n::text);
  exception when others then insert into _p values ('mismatch_insert', 'error ' || sqlstate); end;
  begin
    update public.meeting_headlines set body = 'harness 0288 rewritten' where id = '${THEIRS}';
    get diagnostics n = row_count; insert into _p values ('their_update', n::text);
  exception when others then insert into _p values ('their_update', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${G}","role":"authenticated"}', true);
  begin
    insert into public.meeting_headlines (company_id, function_id, week_ending, body)
    values ('${GCO}', '${GUIDE_FN}', current_date, 'harness 0288 guided');
    get diagnostics n = row_count; insert into _p values ('guide_insert', n::text);
  exception when others then insert into _p values ('guide_insert', 'error ' || sqlstate); end;
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0288 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  // Another company's row must be refused by the policies (42501), not
  // by the stamp trigger (23514), or the policies are never tested; a
  // function outside the row's company is the trigger's to refuse.
  const ok =
    r.own_insert === "1" && r.own_update === "1" && r.guide_insert === "1" &&
    r.their_insert === "error 42501" && r.mismatch_insert === "error 23514" && r.their_update === "0";
  return [{
    name,
    granted: `member's own insert ${r.own_insert}, rewrite ${r.own_update}, guide's insert ${r.guide_insert} (want 1 each)`,
    withheld: `member into another company ${r.their_insert} (want error 42501), own company with their function ${r.mismatch_insert} (want error 23514), rewrite of theirs ${r.their_update} (want 0)`,
    ok,
    detail: ok
      ? "a member and an assigned guide write headlines in their company; another company's are refused, and a row cannot name a function outside its company"
      : r.own_insert !== "1"
        ? "HEADLINES DO NOT SAVE for a member of the company (is 0288 applied?)"
        : "a headline reaches another company, or names a function outside its own",
  }];
}

// ---- Other headlines: one company's own, once a week (0347) ------
//
// A headline with no function is the company's Other headline for the
// week (meeting_headlines.function_id null). As a team member:
//   granted   the member writes and rewrites its own company's Other
//             headline
//   withheld  a second Other headline for the same week is refused
//             (23505, meeting_headlines_other_once), one for another
//             company is refused by the policies (42501), and its
//             rewrite of the other company's reaches no row
// Red before 0347: function_id is not null, so the member's insert
// fails (23502).
async function otherHeadlinesProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "headlines · other, one company's own, once a week";
  const M = ids.member, CO = ids.memberCompany, OTHER = ids.otherCompany;
  const THEIRS = randomUUID();
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
delete from public.meeting_headlines where function_id is null and week_ending = current_date + 700 and company_id in ('${CO}', '${OTHER}');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
do $$
begin
  begin
    insert into public.meeting_headlines (id, company_id, function_id, week_ending, body)
    values ('${THEIRS}', '${OTHER}', null, current_date + 700, 'harness 0347 theirs');
    insert into _p values ('seed', 'ok');
  exception when others then insert into _p values ('seed', 'error ' || sqlstate); end;
end $$;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  begin
    insert into public.meeting_headlines (company_id, function_id, week_ending, body)
    values ('${CO}', null, current_date + 700, 'harness 0347 mine');
    get diagnostics n = row_count; insert into _p values ('own_insert', n::text);
  exception when others then insert into _p values ('own_insert', 'error ' || sqlstate); end;
  begin
    update public.meeting_headlines set body = 'harness 0347 mine again'
    where company_id = '${CO}' and function_id is null and week_ending = current_date + 700;
    get diagnostics n = row_count; insert into _p values ('own_update', n::text);
  exception when others then insert into _p values ('own_update', 'error ' || sqlstate); end;
  begin
    insert into public.meeting_headlines (company_id, function_id, week_ending, body)
    values ('${CO}', null, current_date + 700, 'harness 0347 second');
    get diagnostics n = row_count; insert into _p values ('second_insert', n::text);
  exception when others then insert into _p values ('second_insert', 'error ' || sqlstate); end;
  begin
    insert into public.meeting_headlines (company_id, function_id, week_ending, body)
    values ('${OTHER}', null, current_date + 707, 'harness 0347 trespass');
    get diagnostics n = row_count; insert into _p values ('their_insert', n::text);
  exception when others then insert into _p values ('their_insert', 'error ' || sqlstate); end;
  begin
    update public.meeting_headlines set body = 'harness 0347 rewritten' where id = '${THEIRS}';
    get diagnostics n = row_count; insert into _p values ('their_update', n::text);
  exception when others then insert into _p values ('their_update', 'error ' || sqlstate); end;
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0347 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ok =
    r.own_insert === "1" && r.own_update === "1" &&
    r.second_insert === "error 23505" && r.their_insert === "error 42501" && r.their_update === "0";
  return [{
    name,
    granted: `member's own Other headline ${r.own_insert}, rewrite ${r.own_update} (want 1 each)`,
    withheld: `a second one that week ${r.second_insert} (want error 23505), into another company ${r.their_insert} (want error 42501), rewrite of theirs ${r.their_update} (want 0)`,
    ok,
    detail: ok
      ? "a member writes its company's one Other headline a week; a second, and another company's, are refused"
      : r.own_insert !== "1"
        ? "OTHER HEADLINES DO NOT SAVE for a member of the company (is 0347 applied?)"
        : "an Other headline reaches another company, or a week can hold two",
  }];
}

// ---- A switched-on portfolio admin is a member (0348) ------------
//
// Jason, 2026-12-11: a portfolio admin a system admin switched on as a
// company's admin works exactly like its company_admin. Fixtures: a
// portfolio admin PA switched on for company CO, only assigned (not
// switched on) for OTHER; a second portfolio admin PEER and the
// harness guide G assigned to both.
//   granted   CO's company admin sees PA among CO's people
//             (company_members); PA ends G's engagement with CO and
//             takes PEER off CO's Team list
//   withheld  PA is not among OTHER's people; PA ends neither in
//             OTHER; the guide G, an assigned guide of CO, cannot take
//             PEER off CO's Team list
// Red before 0348: company_members does not exist (42883) and both of
// PA's removals in CO reach no row.
async function switchedOnAdminMemberProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "a switched-on portfolio admin is a member";
  const ADMIN = ids.companyAdmin, CO = ids.companyAdminCompany, OTHER = ids.otherCompany, G = ids.guide;
  if (CO === OTHER) {
    return [{ name, granted: "not run", withheld: "not run", ok: false, detail: "the harness needs two different companies" }];
  }
  const PA = randomUUID(), PEER = randomUUID();
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${PA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-pa-0348@example.invalid', '', now(), now(), now()),
       ('${PEER}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-peer-0348@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values
  ('${PA}', null, 'Harness Portfolio 0348', 'portfolio_admin', 'active'),
  ('${PEER}', null, 'Harness Peer 0348', 'portfolio_admin', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id, acts_as_company_admin) values
  ('${PA}', '${CO}', true), ('${PA}', '${OTHER}', false),
  ('${PEER}', '${CO}', false), ('${PEER}', '${OTHER}', false);
insert into public.guide_assignments (guide_id, company_id) values
  ('${G}', '${CO}'), ('${G}', '${OTHER}')
on conflict do nothing;
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
  begin
    insert into _p values ('member_in_co', (select count(*)::text from public.company_members('${CO}') where id = '${PA}'));
  exception when others then insert into _p values ('member_in_co', 'error ' || sqlstate); end;
  begin
    insert into _p values ('member_in_other', (select count(*)::text from public.company_members('${OTHER}') where id = '${PA}'));
  exception when others then insert into _p values ('member_in_other', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${PA}","role":"authenticated"}', true);
  begin
    delete from public.guide_assignments where guide_id = '${G}' and company_id = '${CO}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('ends_coach_co', n::text);
    when others then insert into _p values ('ends_coach_co', 'error ' || sqlstate); end;
  begin
    delete from public.portfolio_assignments where portfolio_admin_id = '${PEER}' and company_id = '${CO}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('removes_peer_co', n::text);
    when others then insert into _p values ('removes_peer_co', 'error ' || sqlstate); end;
  begin
    delete from public.guide_assignments where guide_id = '${G}' and company_id = '${OTHER}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('ends_coach_other', n::text);
    when others then insert into _p values ('ends_coach_other', 'error ' || sqlstate); end;
  begin
    delete from public.portfolio_assignments where portfolio_admin_id = '${PEER}' and company_id = '${OTHER}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('removes_peer_other', n::text);
    when others then insert into _p values ('removes_peer_other', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${G}","role":"authenticated"}', true);
  begin
    delete from public.portfolio_assignments where portfolio_admin_id = '${PEER}' and company_id = '${CO}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('guide_removes_peer', n::text);
    when others then insert into _p values ('guide_removes_peer', 'error ' || sqlstate); end;
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ok =
    r.member_in_co === "1" && r.ends_coach_co === "1" && r.removes_peer_co === "1" &&
    r.member_in_other === "0" && r.ends_coach_other === "0" && r.removes_peer_other === "0" &&
    r.guide_removes_peer === "0";
  return [{
    name,
    granted: `among its people ${r.member_in_co}, ends a coach's engagement ${r.ends_coach_co}, takes a portfolio admin off the Team list ${r.removes_peer_co} (want 1 each)`,
    withheld: `where only assigned: among its people ${r.member_in_other}, ends a coach ${r.ends_coach_other}, removes a portfolio admin ${r.removes_peer_other}; an assigned guide removing a portfolio admin ${r.guide_removes_peer} (want 0 each)`,
    ok,
    detail: ok
      ? "switched on, a portfolio admin is one of the company's people and holds its admin's two removals; only assigned, neither"
      : r.member_in_co !== "1"
        ? "A SWITCHED-ON PORTFOLIO ADMIN IS NOT AMONG THE COMPANY'S PEOPLE (is 0348 applied?)"
        : "a switched-on portfolio admin's removals are missing, or reach a company where it is only assigned, or a guide holds them",
  }];
}

// ---- Check-in notes are one company's own (0299) ----------------
//
// meeting_checkins holds the weekly meeting's check-in notes for a
// week, written by whoever is at the keyboard. As a team member, and
// as an assigned guide:
//   granted   the member writes and rewrites its own company's notes;
//             the guide writes an assigned company's
//   withheld  the member's notes for another company are refused, its
//             rewrite of the other company's notes reaches no row, and
//             a rewrite cannot move its own row to another company
// Red before 0299: there is no table, so nothing runs.
async function meetingCheckinsProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "check-in notes · one company's own";
  const M = ids.member, CO = ids.memberCompany, OTHER = ids.otherCompany;
  const G = ids.guide, GCO = ids.guideCompany;
  const THEIRS = randomUUID();
  const DOC = `'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"harness 0299"}]}]}'::jsonb`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into public.meeting_checkins (id, company_id, week_ending, body)
values ('${THEIRS}', '${OTHER}', current_date, ${DOC});
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  begin
    insert into public.meeting_checkins (company_id, week_ending, body) values ('${CO}', current_date, ${DOC});
    get diagnostics n = row_count; insert into _p values ('own_insert', n::text);
  exception when others then insert into _p values ('own_insert', 'error ' || sqlstate); end;
  begin
    update public.meeting_checkins set body = ${DOC} where company_id = '${CO}' and week_ending = current_date;
    get diagnostics n = row_count; insert into _p values ('own_update', n::text);
  exception when others then insert into _p values ('own_update', 'error ' || sqlstate); end;
  begin
    update public.meeting_checkins set company_id = '${OTHER}' where company_id = '${CO}' and week_ending = current_date;
    insert into _p values ('own_moved', (select count(*)::text from public.meeting_checkins where company_id = '${CO}' and week_ending = current_date));
  exception when others then insert into _p values ('own_moved', 'error ' || sqlstate); end;
  begin
    insert into public.meeting_checkins (company_id, week_ending, body) values ('${OTHER}', current_date - 7, ${DOC});
    get diagnostics n = row_count; insert into _p values ('their_insert', n::text);
  exception when others then insert into _p values ('their_insert', 'error ' || sqlstate); end;
  begin
    update public.meeting_checkins set body = ${DOC} where id = '${THEIRS}';
    get diagnostics n = row_count; insert into _p values ('their_update', n::text);
  exception when others then insert into _p values ('their_update', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${G}","role":"authenticated"}', true);
  begin
    insert into public.meeting_checkins (company_id, week_ending, body) values ('${GCO}', current_date, ${DOC});
    get diagnostics n = row_count; insert into _p values ('guide_insert', n::text);
  exception when others then insert into _p values ('guide_insert', 'error ' || sqlstate); end;
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0299 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  // The member's row stays in its own company after the attempted move
  // (the stamp trigger keeps company_id), so it still counts 1 there.
  const ok =
    r.own_insert === "1" && r.own_update === "1" && r.guide_insert === "1" && r.own_moved === "1" &&
    r.their_insert === "error 42501" && r.their_update === "0";
  return [{
    name,
    granted: `member's own insert ${r.own_insert}, rewrite ${r.own_update}, guide's insert ${r.guide_insert} (want 1 each)`,
    withheld: `member into another company ${r.their_insert} (want error 42501), rewrite of theirs ${r.their_update} (want 0), own row still in its company after a move ${r.own_moved} (want 1)`,
    ok,
    detail: ok
      ? "a member and an assigned guide write check-in notes in their company; another company's are refused, and a row cannot move company"
      : r.own_insert !== "1"
        ? "CHECK-IN NOTES DO NOT SAVE for a member of the company (is 0299 applied?)"
        : "check-in notes reach another company, or a row moves company",
  }];
}

// ---- A guide's own company: its admins manage members only (0300) --
//
// A guide may belong to a company of their own: company_id on their
// profile, and a guide assignment to it that makes them its admin.
// Seeded inside the transaction on the company admin's company: the
// coach (an aims_guide who belongs to it and is assigned to it), a
// team member, and the harness's own guide assigned there too.
//   granted   the company's admin and the other guide each edit the
//             team member; the coach edits the team member, adds a
//             function and edits their own profile
//   withheld  the company's admin and the other guide each try to
//             make the coach a team member, and to delete them
// Red before 0300: both demotions and both deletes reach the coach.
async function guideOwnCompanyProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "a guide's own company · members only";
  const ADMIN = ids.companyAdmin, CO = ids.companyAdminCompany, G = ids.guide;
  const COACH = randomUUID(), PEER = randomUUID();
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${COACH}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-coach-0300@example.invalid', '', now(), now(), now()),
       ('${PEER}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-peer-0300@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values
  ('${COACH}', '${CO}', 'Harness Coach 0300', 'aims_guide', 'active'),
  ('${PEER}', '${CO}', 'Harness Peer 0300', 'team_member', 'active');
insert into public.guide_assignments (guide_id, company_id) values
  ('${COACH}', '${CO}'), ('${G}', '${CO}')
on conflict do nothing;
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
  begin
    update public.profiles set position = 'harness 0300 admin' where id = '${PEER}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('admin_edits_peer', n::text);
    when others then insert into _p values ('admin_edits_peer', 'error ' || sqlstate); end;
  begin
    update public.profiles set role = 'team_member' where id = '${COACH}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('admin_demotes_coach', n::text);
    when others then insert into _p values ('admin_demotes_coach', 'error ' || sqlstate); end;
  begin
    delete from public.profiles where id = '${COACH}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('admin_deletes_coach', n::text);
    when others then insert into _p values ('admin_deletes_coach', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${G}","role":"authenticated"}', true);
  begin
    update public.profiles set position = 'harness 0300 guide' where id = '${PEER}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('guide_edits_peer', n::text);
    when others then insert into _p values ('guide_edits_peer', 'error ' || sqlstate); end;
  begin
    update public.profiles set role = 'team_member' where id = '${COACH}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('guide_demotes_coach', n::text);
    when others then insert into _p values ('guide_demotes_coach', 'error ' || sqlstate); end;
  begin
    delete from public.profiles where id = '${COACH}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('guide_deletes_coach', n::text);
    when others then insert into _p values ('guide_deletes_coach', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${COACH}","role":"authenticated"}', true);
  begin
    update public.profiles set position = 'harness 0300 coach' where id = '${PEER}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('coach_edits_peer', n::text);
    when others then insert into _p values ('coach_edits_peer', 'error ' || sqlstate); end;
  begin
    insert into public.functions (company_id, title) values ('${CO}', 'harness 0300 coach');
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('coach_adds_function', n::text);
    when others then insert into _p values ('coach_adds_function', 'error ' || sqlstate); end;
  begin
    update public.profiles set position = 'Coach' where id = '${COACH}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('coach_edits_self', n::text);
    when others then insert into _p values ('coach_edits_self', 'error ' || sqlstate); end;
end $$;
reset role;
insert into _p select 'coach_role', role from public.profiles where id = '${COACH}';
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const granted = ["admin_edits_peer", "guide_edits_peer", "coach_edits_peer", "coach_adds_function", "coach_edits_self"];
  const withheld = ["admin_demotes_coach", "admin_deletes_coach", "guide_demotes_coach", "guide_deletes_coach"];
  const ok = granted.every((k) => r[k] === "1") && withheld.every((k) => r[k] === "0") && r.coach_role === "aims_guide";
  return [{
    name,
    granted: granted.map((k) => `${k} ${r[k]}`).join(", ") + " (want 1 each)",
    withheld: withheld.map((k) => `${k} ${r[k]}`).join(", ") + `, coach still ${r.coach_role} (want 0 each, aims_guide)`,
    ok,
    detail: ok
      ? "the company's admin and its other guide manage its members and cannot touch the coach's account; the coach administers their own company"
      : withheld.some((k) => r[k] !== "0")
        ? "A COMPANY'S ADMIN OR GUIDE CAN DEMOTE OR DELETE A GUIDE who belongs to it (is 0300 applied?)"
        : "a member edit or the coach's own admin write is refused",
  }];
}

// ---- A system admin's own company (no migration) ----------------
//
// Jason, 2026-10-24: a system admin who also runs a company, as a guide
// can (0300), belongs to it through profiles.company_id. Nobody with
// either role had a company_id before, so this asks two things of the
// schema as it stands, seeded inside the transaction on the company
// admin's company:
//   reads     for every public table, a system admin and a guide each
//             see at least as many rows with a company of their own as
//             without one (a company_id must never narrow what they
//             read; a rule keyed on auth_company_id() could)
//   granted   the system admin adds a function there; the company's
//             admin still edits a member
//   withheld  the company's admin and its guide each try to make the
//             system admin a team member, and to delete them
// Red before 0300: the demotions and deletes reach the system admin.
async function sysadminOwnCompanyProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "a system admin's own company · reads nothing less, members only";
  const ADMIN = ids.companyAdmin, CO = ids.companyAdminCompany, G = ids.guide;
  const ROOT = randomUUID(), PEER = randomUUID();
  const claims = (sub: string) => `'{"sub":"${sub}","role":"authenticated"}'`;
  const countAll = (column: "before" | "after") => `
set local role authenticated;
do $$
declare v_t text; v_who text; v_sub text; n bigint;
begin
  for v_t in select tablename from pg_tables where schemaname = 'public' order by 1 loop
    if has_table_privilege('authenticated', format('public.%I', v_t), 'select') then
      foreach v_who in array array['root', 'guide'] loop
        v_sub := case v_who when 'root' then '${ROOT}' else '${G}' end;
        perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', v_sub), true);
        begin
          execute format('select count(*) from public.%I', v_t) into n;
        exception when others then n := -1;
        end;
        ${column === "before"
          ? "insert into _d (who, t, before) values (v_who, v_t, n);"
          : "update _d set after = n where _d.who = v_who and _d.t = v_t;"}
      end loop;
    end if;
  end loop;
end $$;
reset role;`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${ROOT}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-root-own@example.invalid', '', now(), now(), now()),
       ('${PEER}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-peer-own@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values
  ('${ROOT}', null, 'Harness Root Own', 'system_admin', 'active'),
  ('${PEER}', '${CO}', 'Harness Peer Own', 'team_member', 'active');
create temp table _d (who text, t text, before bigint, after bigint) on commit drop;
grant all on _d to authenticated;
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
-- The question is whether a company_id narrows what a system admin
-- reads, not whether the company has a feature. The strengths item
-- bank is read by anyone with no company OR whose company has
-- strengths, so with the fixture company's strengths off (0340 turned
-- it off everywhere) the probe failed on the feature, not the role.
-- Switched on here, inside the transaction that rolls back.
insert into public.company_features (company_id, feature) values ('${CO}', 'strengths')
on conflict do nothing;
${countAll("before")}
update public.profiles set company_id = '${CO}' where id in ('${ROOT}', '${G}');
insert into public.guide_assignments (guide_id, company_id) values
  ('${ROOT}', '${CO}'), ('${G}', '${CO}')
on conflict do nothing;
${countAll("after")}
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', ${claims(ADMIN)}, true);
  begin
    update public.profiles set position = 'harness own admin' where id = '${PEER}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('admin_edits_peer', n::text);
    when others then insert into _p values ('admin_edits_peer', 'error ' || sqlstate); end;
  begin
    update public.profiles set role = 'team_member' where id = '${ROOT}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('admin_demotes_root', n::text);
    when others then insert into _p values ('admin_demotes_root', 'error ' || sqlstate); end;
  begin
    delete from public.profiles where id = '${ROOT}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('admin_deletes_root', n::text);
    when others then insert into _p values ('admin_deletes_root', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', ${claims(G)}, true);
  begin
    update public.profiles set role = 'team_member' where id = '${ROOT}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('guide_demotes_root', n::text);
    when others then insert into _p values ('guide_demotes_root', 'error ' || sqlstate); end;
  begin
    delete from public.profiles where id = '${ROOT}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('guide_deletes_root', n::text);
    when others then insert into _p values ('guide_deletes_root', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', ${claims(ROOT)}, true);
  begin
    insert into public.functions (company_id, title) values ('${CO}', 'harness own root');
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('root_adds_function', n::text);
    when others then insert into _p values ('root_adds_function', 'error ' || sqlstate); end;
end $$;
reset role;
insert into _p select 'root_role', role from public.profiles where id = '${ROOT}';
insert into _p select 'tables', count(*)::text from _d where who = 'root';
insert into _p select 'narrowed', coalesce(string_agg(who || ':' || t || ' ' || before || '>' || coalesce(after::text, '?'), ', ' order by who, t), '')
  from _d where coalesce(after, -1) < before;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const granted = ["admin_edits_peer", "root_adds_function"];
  const withheld = ["admin_demotes_root", "admin_deletes_root", "guide_demotes_root", "guide_deletes_root"];
  const readsOk = r.narrowed === "" && Number(r.tables) > 0;
  const ok = readsOk && granted.every((k) => r[k] === "1") && withheld.every((k) => r[k] === "0") && r.root_role === "system_admin";
  return [{
    name,
    granted: granted.map((k) => `${k} ${r[k]}`).join(", ") + ` (want 1 each); ${r.tables} tables read the same or wider`,
    withheld: withheld.map((k) => `${k} ${r[k]}`).join(", ") + `, still ${r.root_role}; narrowed: ${r.narrowed || "none"}`,
    ok,
    detail: ok
      ? "a company of their own narrows nothing a system admin or guide reads, and only a system admin manages the system admin's account"
      : !readsOk
        ? `A COMPANY_ID NARROWS WHAT THEY READ: ${r.narrowed}`
        : withheld.some((k) => r[k] !== "0")
          ? "A COMPANY'S ADMIN OR GUIDE CAN DEMOTE OR DELETE A SYSTEM ADMIN who belongs to it"
          : "a member edit or the system admin's own write there is refused",
  }];
}

// ---- A coach deletes a coaching call (0350) ----------------------
//
// Jason, 2026-12-14: a coach can delete a sensitive call their folder
// brought in. delete_coaching_call() is the write. Seeded inside the
// transaction: an assigned coach of the company admin's company, a
// coach of another company, an unassigned system admin, a member, a
// coaching call with its summary, a team meeting, and a call from the
// coach's own folder not yet filed.
//   granted   the assigned coach deletes the call (its words, title and
//             summary gone, off the company) and their own unfiled call
//   withheld  the company admin, a member, a coach of another company
//             and an unassigned system admin are refused (42501); the
//             coach is refused a team meeting; the analysis job,
//             finishing late, cannot put back the summary or mark the
//             call complete (0351)
// Red before 0350: there is no function, so the coach's delete errors.
// Red before 0351: the late summary and "complete" land.
async function coachingCallDeleteProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "a coach deletes a coaching call";
  const ADMIN = ids.companyAdmin, CO = ids.companyAdminCompany, OTHER = ids.otherCompany;
  const COACH = randomUUID(), OTHERCOACH = randomUUID(), SYSADMIN = randomUUID(), MEMBER = randomUUID();
  const CALL = randomUUID(), TEAM = randomUUID(), UNFILED = randomUUID(), SRC = randomUUID();
  const person = (id: string, company: string | null, role: string) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', ${company ? `'${company}'` : "null"}, 'Harness 0350 ${role}', '${role}', 'active');`;
  const tryAs = (key: string, sub: string, meeting: string) => `
  perform set_config('request.jwt.claims', '{"sub":"${sub}","role":"authenticated"}', true);
  begin
    perform public.delete_coaching_call('${meeting}');
    insert into _p values ('${key}', 'deleted');
  exception when others then insert into _p values ('${key}', 'error ' || sqlstate); end;`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending,
      person(COACH, null, "aims_guide"),
      person(OTHERCOACH, null, "aims_guide"),
      person(SYSADMIN, null, "system_admin"),
      person(MEMBER, CO, "team_member"), `
insert into public.guide_assignments (guide_id, company_id) values ('${COACH}', '${CO}'), ('${OTHERCOACH}', '${OTHER}');
insert into public.transcript_sources (id, scope, provider, folder_id, folder_name, kind, owner_profile_id)
values ('${SRC}', 'coach', 'google_drive', 'harness-0350-src', 'Meet Recordings', 'coaching', '${COACH}');
insert into public.meetings (id, company_id, source_id, provider_file_id, file_name, content_hash, transcript_text, meeting_title, status, kind) values
  ('${CALL}', '${CO}', '${SRC}', 'harness-0350-call', 'Harness 0350 sensitive.txt', 'harness-0350-${CALL}', 'Speaker 1: private', 'Harness 0350 sensitive', 'complete', 'coaching'),
  ('${TEAM}', '${CO}', null, 'harness-0350-team', 'Harness 0350 team.txt', 'harness-0350-${TEAM}', 'Speaker 1: team', 'Harness 0350 team', 'complete', 'team'),
  ('${UNFILED}', null, '${SRC}', 'harness-0350-unfiled', 'Harness 0350 unfiled.txt', 'harness-0350-${UNFILED}', 'Speaker 1: unfiled', null, 'unrouted', 'coaching');
insert into public.meeting_analyses (meeting_id, analysis_markdown, model) values ('${CALL}', '## private', 'harness');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
begin
${tryAs("admin", ADMIN, CALL)}
${tryAs("member", MEMBER, CALL)}
${tryAs("other_coach", OTHERCOACH, CALL)}
${tryAs("sysadmin", SYSADMIN, CALL)}
${tryAs("team", COACH, TEAM)}
${tryAs("coach", COACH, CALL)}
${tryAs("unfiled", COACH, UNFILED)}
end $$;
reset role;
-- The analysis job, finishing late as the service role (0351): its
-- summary and its "complete" must not land on a deleted call.
insert into public.meeting_analyses (meeting_id, analysis_markdown, model) values ('${CALL}', '## back', 'harness');
update public.meetings set status = 'complete', error = null, meeting_title = 'Harness 0350 back', company_id = '${CO}' where id = '${CALL}';
insert into _p select 'after', concat_ws(',',
  coalesce(m.company_id::text, 'no company'), nullif(m.transcript_text, ''), m.meeting_title, m.file_name, m.error,
  (select count(*) || ' summaries' from public.meeting_analyses a where a.meeting_id = m.id))
  from public.meetings m where m.id = '${CALL}';
insert into _p select 'team_after', length(transcript_text)::text from public.meetings where id = '${TEAM}';
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const refused = ["admin", "member", "other_coach", "sysadmin", "team"];
  const granted = r.coach === "deleted" && r.unfiled === "deleted" && r.after === "no company,Deleted call,deleted,0 summaries";
  const withheld = refused.every((k) => r[k] === "error 42501") && r.team_after !== "0";
  return [{
    name,
    granted: `assigned coach ${r.coach}, own unfiled call ${r.unfiled}; after: ${r.after} (want no company,Deleted call,deleted,0 summaries)`,
    withheld: refused.map((k) => `${k} ${r[k]}`).join(", ") + " (want error 42501 each)",
    ok: granted && withheld,
    detail: granted && withheld
      ? "a coaching call's own coaches delete it, words and summary, and nobody else can"
      : !granted
        ? "AN ASSIGNED COACH CANNOT DELETE A COACHING CALL, OR IT DOES NOT STAY EMPTIED (are 0350 and 0351 applied?)"
        : "SOMEONE OTHER THAN THE CALL'S COACH CAN DELETE IT, OR A TEAM MEETING CAN BE DELETED",
  }];
}

// ---- A portfolio admin has no company of its own (0349) ----------
//
// Jason, 2026-12-11: Company admin on the Portfolio page makes a
// portfolio admin one of a company's people (0348), so 0330's own
// company is retired. Seeded inside the transaction: a portfolio admin
// switched on as the company admin's company's admin.
//   granted   they are among that company's people (company_members)
//   withheld  their company_id is refused, set on an existing profile
//             or given to a new one, even for a company they are
//             switched on for
// Red before 0349: 0330 accepts a company_id their assignment backs.
async function portfolioAdminNoCompanyProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "a portfolio admin has no company of its own";
  const ADMIN = ids.companyAdmin, CO = ids.companyAdminCompany;
  const PA = randomUUID(), NEWPA = randomUUID();
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('${PA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-pa-0349@example.invalid', '', now(), now(), now()),
       ('${NEWPA}', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'harness-newpa-0349@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values
  ('${PA}', null, 'Harness Portfolio 0349', 'portfolio_admin', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id, acts_as_company_admin) values
  ('${PA}', '${CO}', true);
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
do $$
declare n int;
begin
  begin
    update public.profiles set company_id = '${CO}' where id = '${PA}';
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('set_company', n::text);
    when others then insert into _p values ('set_company', 'error ' || sqlstate); end;
  begin
    insert into public.profiles (id, company_id, full_name, role, status)
    values ('${NEWPA}', '${CO}', 'Harness New Portfolio 0349', 'portfolio_admin', 'active');
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001';
  exception when sqlstate 'P0001' then insert into _p values ('new_with_company', n::text);
    when others then insert into _p values ('new_with_company', 'error ' || sqlstate); end;
end $$;
set local role authenticated;
do $$
begin
  perform set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
  begin
    insert into _p values ('member', (select count(*)::text from public.company_members('${CO}') where id = '${PA}'));
  exception when others then insert into _p values ('member', 'error ' || sqlstate); end;
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ok = r.member === "1" && r.set_company === "error 23514" && r.new_with_company === "error 23514";
  return [{
    name,
    granted: `switched on, among the company's people ${r.member} (want 1)`,
    withheld: `a company_id on their profile ${r.set_company}, on a new portfolio admin ${r.new_with_company} (want error 23514 each)`,
    ok,
    detail: ok
      ? "a portfolio admin belongs to a company by being switched on as its admin, never by a company of its own"
      : r.member !== "1"
        ? "A SWITCHED-ON PORTFOLIO ADMIN IS NOT AMONG THE COMPANY'S PEOPLE (is 0348 applied?)"
        : "A PORTFOLIO ADMIN CAN HOLD A COMPANY OF ITS OWN (is 0349 applied?)",
  }];
}

// ---- Only the transcript marks a headline as its own (0292) ------
//
// meeting_headlines.source_meeting_id says a headline came from the
// meeting's transcript. The analysis writes with nobody signed in; the
// stamp trigger clears the mark on any signed-in write. As a member:
//   granted   the analysis's own write (nobody signed in) keeps the mark
//   withheld  a member inserting a headline with the mark set has it
//             cleared; a member editing a filled-in headline clears it
// Red before 0292: there is no column, so nothing runs.
async function meetingHeadlinesSourceProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "headlines · only the transcript marks one";
  const M = ids.member, CO = ids.memberCompany;
  const FN_A = randomUUID(), FN_B = randomUUID(), MEETING = randomUUID();
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into public.functions (id, company_id, title) values
  ('${FN_A}', '${CO}', 'harness 0292 filled'),
  ('${FN_B}', '${CO}', 'harness 0292 typed');
insert into public.meetings (id, company_id, provider_file_id, file_name, content_hash, transcript_text, status)
values ('${MEETING}', '${CO}', 'harness-0292', 'harness 0292.txt', 'harness-0292-${MEETING}', 'harness', 'complete');
insert into public.meeting_headlines (company_id, function_id, week_ending, body, source_meeting_id)
values ('${CO}', '${FN_A}', current_date, 'harness 0292 from the transcript', '${MEETING}');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
insert into _p select 'pipeline_kept', (source_meeting_id is not null)::text
  from public.meeting_headlines where function_id = '${FN_A}';
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  begin
    insert into public.meeting_headlines (company_id, function_id, week_ending, body, source_meeting_id)
    values ('${CO}', '${FN_B}', current_date, 'harness 0292 typed', '${MEETING}');
    get diagnostics n = row_count; insert into _p values ('member_insert', n::text);
  exception when others then insert into _p values ('member_insert', 'error ' || sqlstate); end;
  begin
    update public.meeting_headlines set body = 'harness 0292 edited' where function_id = '${FN_A}';
    get diagnostics n = row_count; insert into _p values ('member_edit', n::text);
  exception when others then insert into _p values ('member_edit', 'error ' || sqlstate); end;
end $$;
reset role;
insert into _p select 'typed_marked', (source_meeting_id is not null)::text
  from public.meeting_headlines where function_id = '${FN_B}';
insert into _p select 'edited_marked', (source_meeting_id is not null)::text
  from public.meeting_headlines where function_id = '${FN_A}';
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0292 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ok =
    r.pipeline_kept === "true" && r.member_insert === "1" && r.member_edit === "1" &&
    r.typed_marked === "false" && r.edited_marked === "false";
  return [{
    name,
    granted: `the analysis's write keeps the mark: ${r.pipeline_kept} (want true)`,
    withheld: `member's insert ${r.member_insert} keeps the mark: ${r.typed_marked}; member's edit ${r.member_edit} keeps it: ${r.edited_marked} (want 1, false each)`,
    ok,
    detail: ok
      ? "only the analysis marks a headline as the transcript's; a person's insert or edit leaves it theirs"
      : "a signed-in write can mark a headline as the transcript's, or keeps the mark after an edit",
  }];
}

// ---- A commitment for a colleague (0293) -------------------------
//
// commitments_insert_for_colleague: anyone in a company may add a
// commitment owned by someone on that company's roster. As a member:
//   granted   a commitment owned by an active colleague in its company
//   withheld  one owned by someone in another company, or by an
//             inactive colleague, both in its own company; and one in
//             another company, owned by that company's person
// Red before 0293: the colleague's insert is refused.
// ---- The Capacity Diagnostic is system admin only (0294) ----------
//
// Eight tables, none scoped to a company. One row of each is seeded as
// postgres inside the transaction, so an empty clone cannot pass for
// the wrong reason. Then, as each role:
//   granted   a system admin reads all eight seeded rows, adds a client,
//             and updates an answer (1 row)
//   withheld  a company admin, an assigned guide, a portfolio admin and
//             a team member each read 0 of the eight and add nothing
//             (42501); an answer update by the member reaches 0 rows; a
//             system admin's update to a note once the diagnostic is
//             published reaches 0 rows
//   canary    a planted permissive read rule on diagnostic_answers must
//             let the member read that row, or a clean result is a
//             broken probe
//   withheld  with instance_settings.is_primary switched off (0295), the
//             system admin reads 0 of the eight and adds nothing (42501)
//   frozen    once published (0296), the system admin's edit to the
//             readout is refused (42501) and recording the decision is
//             not (1 row)
//   systems   (0298) the three systems tables are read and written by
//             the system admin alone, like the eight: one seeded row of
//             each counts toward the reads, and each role's add of a
//             system is tried. As the system admin: a link to another
//             diagnostic's system and a task pointing at one are
//             refused (23514), half a copy pair is refused (23514), a
//             whole pair saves (1 row), a system still in use cannot be
//             deleted (23503), and a link and an AI row can (1 each)
//   automations (0306) read and written by the system admin alone: one
//             seeded row counts toward the reads, and each role's add of
//             one is tried. As the system admin: one tied to another
//             client's diagnostic is refused (23503), its stage moves
//             (1 row), a go-live before the build starts is refused
//             (23514), and it can be deleted (1 row)
//   bots      (0308) a bot and a run count toward the reads, so nobody but
//             the system admin reads them; an automation with a bot cannot
//             be deleted (23503) until the bot is (1 row, its runs with it)
// Red before 0294: the tables do not exist. Red before 0295: the system
// admin still reads all eight off the primary instance. Red before 0296:
// published_readout does not exist. Red before 0298: the systems tables
// do not exist. Red before 0306: diagnostic_automations does not exist.
//   categories (0316) read and written by the system admin alone: one
//             seeded row counts toward the reads, and each role's add of
//             one is tried. As the system admin: a task put in another
//             diagnostic's category is refused (23514), one in its own
//             saves (1 row), and deleting the category (1 row) leaves
//             the task with no category
// Red before 0308: diagnostic_bots does not exist. Red before 0316:
// diagnostic_task_categories does not exist.
async function diagnosticsSystemAdminOnlyProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "diagnostics · system admin only";
  const CL = randomUUID(), DX = randomUUID(), PT = randomUUID(), TK = randomUUID();
  const DX2 = randomUUID(), S1 = randomUUID(), S2 = randomUUID(), S3 = randomUUID(), LK = randomUUID(), AI = randomUUID();
  const CL2 = randomUUID(), DX3 = randomUUID(), AU = randomUUID(), BT = randomUUID();
  const CA = randomUUID(), CA2 = randomUUID();
  const reads = `(select count(*) from public.diagnostic_clients where id = '${CL}')
    + (select count(*) from public.diagnostics where id = '${DX}')
    + (select count(*) from public.diagnostic_participants where id = '${PT}')
    + (select count(*) from public.diagnostic_tasks where id = '${TK}')
    + (select count(*) from public.diagnostic_answers where participant_id = '${PT}')
    + (select count(*) from public.diagnostic_notes where participant_id = '${PT}')
    + (select count(*) from public.diagnostic_quotes where diagnostic_id = '${DX}')
    + (select count(*) from public.diagnostic_wins where diagnostic_id = '${DX}')
    + (select count(*) from public.diagnostic_systems where id = '${S1}')
    + (select count(*) from public.diagnostic_system_links where id = '${LK}')
    + (select count(*) from public.diagnostic_ai_use where id = '${AI}')
    + (select count(*) from public.diagnostic_automations where id = '${AU}')
    + (select count(*) from public.diagnostic_bots where id = '${BT}')
    + (select count(*) from public.diagnostic_bot_runs where bot_id = '${BT}')
    + (select count(*) from public.diagnostic_task_categories where id = '${CA}')`;
  const asRole = (key: string, sub: string) => `
  perform set_config('request.jwt.claims', '{"sub":"${sub}","role":"authenticated"}', true);
  select ${reads} into n; insert into _p values ('${key}_reads', n::text);
  begin
    insert into public.diagnostic_clients (name) values ('Harness 0294 by ${key}');
    get diagnostics n = row_count; insert into _p values ('${key}_insert', n::text);
  exception when others then insert into _p values ('${key}_insert', 'error ' || sqlstate); end;
  begin
    insert into public.diagnostic_systems (diagnostic_id, name) values ('${DX}', 'Harness 0298 by ${key}');
    get diagnostics n = row_count; insert into _p values ('${key}_sys_insert', n::text);
  exception when others then insert into _p values ('${key}_sys_insert', 'error ' || sqlstate); end;
  begin
    insert into public.diagnostic_automations (client_id, title) values ('${CL}', 'Harness 0306 by ${key}');
    get diagnostics n = row_count; insert into _p values ('${key}_auto_insert', n::text);
  exception when others then insert into _p values ('${key}_auto_insert', 'error ' || sqlstate); end;
  begin
    insert into public.diagnostic_task_categories (diagnostic_id, name) values ('${DX}', 'Harness 0316 by ${key}');
    get diagnostics n = row_count; insert into _p values ('${key}_cat_insert', n::text);
  exception when others then insert into _p values ('${key}_cat_insert', 'error ' || sqlstate); end;
  update public.diagnostic_answers set best_work = 'harness ${key}' where participant_id = '${PT}';
  get diagnostics n = row_count; insert into _p values ('${key}_update', n::text);`;
  let row: Record<string, string> | undefined;
  try {
    const [pick] = await run<{ pa: string | null }>(
      "select (select id::text from public.profiles where role = 'portfolio_admin' and status = 'active' order by id limit 1) as pa;"
    );
    if (!pick?.pa) {
      return [{ name, granted: "not attempted", withheld: "no active portfolio admin on the clone", ok: false, detail: "NOT PROVEN: a role could not be tried" }];
    }
    [row] = await run(["begin;", pending, `
insert into public.diagnostic_clients (id, name) values ('${CL}', 'Harness 0294 client');
insert into public.diagnostics (id, client_id) values ('${DX}', '${CL}');
insert into public.diagnostic_participants (id, diagnostic_id, name) values ('${PT}', '${DX}', 'Harness 0294 person');
insert into public.diagnostic_tasks (id, diagnostic_id, participant_id, title, hours_per_week, energy, judgment)
  values ('${TK}', '${DX}', '${PT}', 'Quoting', 6, 1, 2);
insert into public.diagnostic_answers (participant_id, best_work) values ('${PT}', 'seeded');
insert into public.diagnostic_notes (diagnostic_id, participant_id, body) values ('${DX}', '${PT}', 'seeded');
insert into public.diagnostic_quotes (diagnostic_id, text) values ('${DX}', 'seeded line');
insert into public.diagnostic_wins (diagnostic_id, task_id, pattern, title, is_first_win)
  values ('${DX}', '${TK}', 'quote_first_draft', 'Quote first draft', true);
insert into public.diagnostics (id, client_id) values ('${DX2}', '${CL}');
insert into public.diagnostic_systems (id, diagnostic_id, name, kind) values
  ('${S1}', '${DX}', 'Harness ERP', 'erp'), ('${S2}', '${DX}', 'Harness inbox', 'email'), ('${S3}', '${DX2}', 'Harness other ERP', 'erp');
insert into public.diagnostic_system_links (id, diagnostic_id, from_system_id, to_system_id, what_moves, how)
  values ('${LK}', '${DX}', '${S2}', '${S1}', 'Orders', 'retyped');
insert into public.diagnostic_ai_use (id, participant_id, tool, provided_by) values ('${AI}', '${PT}', 'Harness tool', 'personal');
insert into public.diagnostic_clients (id, name) values ('${CL2}', 'Harness 0306 other client');
insert into public.diagnostics (id, client_id) values ('${DX3}', '${CL2}');
insert into public.diagnostic_automations (id, client_id, diagnostic_id, title) values ('${AU}', '${CL}', '${DX}', 'Harness automation');
insert into public.diagnostic_bots (id, automation_id, client_id, name, code, kind, every) values ('${BT}', '${AU}', '${CL}', 'Harness bot', 'harness-${BT.slice(0, 8)}', 'scheduled', 'day');
insert into public.diagnostic_bot_runs (bot_id, result, items) values ('${BT}', 'worked', 2);
insert into public.diagnostic_task_categories (id, diagnostic_id, name) values ('${CA}', '${DX}', 'Harness outreach'), ('${CA2}', '${DX2}', 'Harness other');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int;
begin
  ${asRole("system_admin", ids.systemAdmin)}
  ${asRole("company_admin", ids.companyAdmin)}
  ${asRole("guide", ids.guide)}
  ${asRole("portfolio_admin", pick.pa)}
  ${asRole("member", ids.member)}
end $$;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${ids.systemAdmin}","role":"authenticated"}', true);
  begin
    insert into public.diagnostic_system_links (diagnostic_id, from_system_id, to_system_id, what_moves)
    values ('${DX}', '${S1}', '${S3}', 'Across diagnostics');
    get diagnostics n = row_count; insert into _p values ('cross_link', n::text);
  exception when others then insert into _p values ('cross_link', 'error ' || sqlstate); end;
  begin
    update public.diagnostic_tasks set system_id = '${S3}' where id = '${TK}';
    get diagnostics n = row_count; insert into _p values ('cross_task', n::text);
  exception when others then insert into _p values ('cross_task', 'error ' || sqlstate); end;
  begin
    update public.diagnostic_tasks set copies_from_system_id = '${S2}' where id = '${TK}';
    get diagnostics n = row_count; insert into _p values ('half_pair', n::text);
  exception when others then insert into _p values ('half_pair', 'error ' || sqlstate); end;
  begin
    update public.diagnostic_tasks set system_id = '${S1}', copies_from_system_id = '${S2}', copies_to_system_id = '${S1}' where id = '${TK}';
    get diagnostics n = row_count; insert into _p values ('whole_pair', n::text);
  exception when others then insert into _p values ('whole_pair', 'error ' || sqlstate); end;
  begin
    delete from public.diagnostic_systems where id = '${S1}';
    get diagnostics n = row_count; insert into _p values ('system_in_use_delete', n::text);
  exception when others then insert into _p values ('system_in_use_delete', 'error ' || sqlstate); end;
  begin
    delete from public.diagnostic_system_links where id = '${LK}';
    get diagnostics n = row_count; insert into _p values ('link_delete', n::text);
  exception when others then insert into _p values ('link_delete', 'error ' || sqlstate); end;
  begin
    delete from public.diagnostic_ai_use where id = '${AI}';
    get diagnostics n = row_count; insert into _p values ('ai_delete', n::text);
  exception when others then insert into _p values ('ai_delete', 'error ' || sqlstate); end;
  begin
    insert into public.diagnostic_automations (client_id, diagnostic_id, title) values ('${CL}', '${DX3}', 'Across clients');
    get diagnostics n = row_count; insert into _p values ('auto_cross_client', n::text);
  exception when others then insert into _p values ('auto_cross_client', 'error ' || sqlstate); end;
  begin
    update public.diagnostic_automations set stage = 'live', build_starts = '2026-10-01', goes_live = '2026-10-20' where id = '${AU}';
    get diagnostics n = row_count; insert into _p values ('auto_update', n::text);
  exception when others then insert into _p values ('auto_update', 'error ' || sqlstate); end;
  begin
    update public.diagnostic_automations set goes_live = '2026-09-01' where id = '${AU}';
    get diagnostics n = row_count; insert into _p values ('auto_backwards', n::text);
  exception when others then insert into _p values ('auto_backwards', 'error ' || sqlstate); end;
  begin
    delete from public.diagnostic_automations where id = '${AU}';
    get diagnostics n = row_count; insert into _p values ('auto_delete_with_bot', n::text);
  exception when others then insert into _p values ('auto_delete_with_bot', 'error ' || sqlstate); end;
  begin
    delete from public.diagnostic_bots where id = '${BT}';
    get diagnostics n = row_count; insert into _p values ('bot_delete', n::text);
  exception when others then insert into _p values ('bot_delete', 'error ' || sqlstate); end;
  begin
    delete from public.diagnostic_automations where id = '${AU}';
    get diagnostics n = row_count; insert into _p values ('auto_delete', n::text);
  exception when others then insert into _p values ('auto_delete', 'error ' || sqlstate); end;
  begin
    update public.diagnostic_tasks set category_id = '${CA2}' where id = '${TK}';
    get diagnostics n = row_count; insert into _p values ('cat_cross', n::text);
  exception when others then insert into _p values ('cat_cross', 'error ' || sqlstate); end;
  begin
    update public.diagnostic_tasks set category_id = '${CA}' where id = '${TK}';
    get diagnostics n = row_count; insert into _p values ('cat_set', n::text);
  exception when others then insert into _p values ('cat_set', 'error ' || sqlstate); end;
  begin
    delete from public.diagnostic_task_categories where id = '${CA}';
    get diagnostics n = row_count; insert into _p values ('cat_delete', n::text);
    select count(*) into n from public.diagnostic_tasks where id = '${TK}' and category_id is null;
    insert into _p values ('cat_task_kept', n::text);
  exception when others then insert into _p values ('cat_delete', 'error ' || sqlstate); end;
end $$;
reset role;
update public.diagnostics set published_at = now(), published_readout = '{"version":1}'::jsonb where id = '${DX}';
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${ids.systemAdmin}","role":"authenticated"}', true);
  update public.diagnostic_notes set body = 'after publishing' where participant_id = '${PT}';
  get diagnostics n = row_count; insert into _p values ('published_note_update', n::text);
  begin
    update public.diagnostics set capacity_destination = 'changed after publishing' where id = '${DX}';
    get diagnostics n = row_count; insert into _p values ('published_readout_edit', n::text);
  exception when others then insert into _p values ('published_readout_edit', 'error ' || sqlstate); end;
  update public.diagnostics set decision = 'sprint', decided_at = now(), status = 'decided' where id = '${DX}';
  get diagnostics n = row_count; insert into _p values ('published_decision', n::text);
end $$;
reset role;
create policy harness_planted_leak on public.diagnostic_answers for select to authenticated using (true);
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${ids.member}","role":"authenticated"}', true);
  select count(*) into n from public.diagnostic_answers where participant_id = '${PT}';
  insert into _p values ('canary', n::text);
end $$;
reset role;
drop policy harness_planted_leak on public.diagnostic_answers;
update public.instance_settings set is_primary = false;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${ids.systemAdmin}","role":"authenticated"}', true);
  select ${reads} into n; insert into _p values ('not_primary_reads', n::text);
  begin
    insert into public.diagnostic_clients (name) values ('Harness 0295 off the primary');
    get diagnostics n = row_count; insert into _p values ('not_primary_insert', n::text);
  exception when others then insert into _p values ('not_primary_insert', 'error ' || sqlstate); end;
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (are 0294, 0298, 0306 and 0316 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const others = ["company_admin", "guide", "portfolio_admin", "member"];
  const othersOk = others.every(
    (k) =>
      r[`${k}_reads`] === "0" && r[`${k}_insert`] === "error 42501" && r[`${k}_sys_insert`] === "error 42501" &&
      r[`${k}_auto_insert`] === "error 42501" && r[`${k}_cat_insert`] === "error 42501" && r[`${k}_update`] === "0"
  );
  const adminOk =
    r.system_admin_reads === "15" && r.system_admin_insert === "1" && r.system_admin_sys_insert === "1" &&
    r.system_admin_auto_insert === "1" && r.system_admin_cat_insert === "1" && r.system_admin_update === "1";
  const categoriesOk = r.cat_cross === "error 23514" && r.cat_set === "1" && r.cat_delete === "1" && r.cat_task_kept === "1";
  const automationsOk =
    r.auto_cross_client === "error 23503" && r.auto_update === "1" && r.auto_backwards === "error 23514" &&
    r.auto_delete_with_bot === "error 23503" && r.bot_delete === "1" && r.auto_delete === "1";
  const systemsOk =
    r.cross_link === "error 23514" && r.cross_task === "error 23514" && r.half_pair === "error 23514" && r.whole_pair === "1" &&
    r.system_in_use_delete === "error 23503" && r.link_delete === "1" && r.ai_delete === "1";
  const offPrimaryOk = r.not_primary_reads === "0" && r.not_primary_insert === "error 42501";
  const frozenOk = r.published_readout_edit === "error 42501" && r.published_decision === "1";
  const ok = adminOk && othersOk && systemsOk && automationsOk && categoriesOk && r.published_note_update === "0" && frozenOk && r.canary === "1" && offPrimaryOk;
  return [{
    name,
    granted:
      `system admin reads ${r.system_admin_reads} of 15, adds a client ${r.system_admin_insert}, a system ${r.system_admin_sys_insert}, an automation ${r.system_admin_auto_insert} and a category ${r.system_admin_cat_insert}, updates an answer ${r.system_admin_update} (want 15, 1, 1, 1, 1, 1) | ` +
      `puts a task in a category ${r.cat_set}, deletes the category ${r.cat_delete}, task kept with no category ${r.cat_task_kept} (want 1 each) | ` +
      `whole copy pair ${r.whole_pair}, deletes a link ${r.link_delete} and an AI row ${r.ai_delete} (want 1 each) | ` +
      `moves an automation's stage ${r.auto_update}, deletes its bot (and runs) ${r.bot_delete}, then it ${r.auto_delete} (want 1 each) | deleting an automation with a bot ${r.auto_delete_with_bot} (want error 23503)`,
    withheld:
      others.map((k) => `${k}: reads ${r[`${k}_reads`]}, adds ${r[`${k}_insert`]}, ${r[`${k}_sys_insert`]}, ${r[`${k}_auto_insert`]} and ${r[`${k}_cat_insert`]}, updates ${r[`${k}_update`]}`).join(" | ") +
      ` (want 0, error 42501 four times, 0 each) | another diagnostic's category on a task ${r.cat_cross} (want error 23514) | an automation on another client's diagnostic ${r.auto_cross_client} (want error 23503), ` +
      `going live before its build starts ${r.auto_backwards} (want error 23514) | another diagnostic's system on a link ${r.cross_link} and on a task ${r.cross_task}, half a copy pair ${r.half_pair} (want error 23514 each), ` +
      `deleting a system in use ${r.system_in_use_delete} (want error 23503) | note update after publishing ${r.published_note_update} (want 0) | ` +
      `readout edit after publishing ${r.published_readout_edit} (want error 42501), decision after publishing ${r.published_decision} (want 1) | ` +
      `planted permissive rule on diagnostic_answers: ${r.canary === "1" ? "caught" : `missed (${r.canary})`} | ` +
      `off the primary instance, system admin reads ${r.not_primary_reads}, adds ${r.not_primary_insert} (want 0, error 42501)`,
    ok,
    detail: ok
      ? "only a system admin on the primary instance reads or writes a diagnostic, and a published readout, its notes and quotes are frozen"
      : !adminOk
        ? "A SYSTEM ADMIN CANNOT RUN A DIAGNOSTIC (is 0294 applied? is the clone marked primary?)"
        : !systemsOk
          ? "A SYSTEM CROSSES DIAGNOSTICS, a copy pair can be half set, or a delete is wrong (is 0298 applied?)"
        : !categoriesOk
          ? "A CATEGORY CROSSES DIAGNOSTICS, or deleting one loses its tasks (is 0316 applied?)"
        : !automationsOk
          ? "AN AUTOMATION CROSSES CLIENTS, its dates run backwards, or it cannot be edited or deleted (is 0306 applied?)"
        : !offPrimaryOk
          ? "A DIAGNOSTIC OPENS OFF THE PRIMARY INSTANCE (is 0295 applied?)"
          : !frozenOk
            ? "A PUBLISHED READOUT CAN CHANGE, or its decision cannot be recorded (is 0296 applied?)"
          : "SOMEONE OTHER THAN A SYSTEM ADMIN REACHES A DIAGNOSTIC TABLE, or a published note can change, or the planted leak went unseen",
  }];
}

// ---- A diagnostic client sees its own client only (0307) ----------
//
// The one widening for the diagnostic_client role. Seeded as postgres
// inside the transaction: two diagnostic clients, an automation each,
// a diagnostic for the first, and a diagnostic_client person (an
// auth user and an active profile) who is a member of the first. Then:
//   granted   the person reads its own client's automation (1), its
//             own membership row (1), and portal_client() returns its
//             client (1 row, the right name)
//   withheld  it reads 0 of the other client's automation, 0 client
//             rows, 0 diagnostics, 0 companies and 0 other profiles;
//             it cannot add an automation or a member (42501), and its
//             update to its own automation reaches 0 rows; a member row
//             for someone who is not a diagnostic client is refused
//             (23514), even from a system admin; a diagnostic_client
//             profile with a company is refused (23514); a pending
//             person (not yet signed in) reads 0
//   withheld  off the primary instance it reads 0 and portal_client()
//             returns nothing
//   dashboard (0310) portal_dashboard() gives the person its own
//             client's one bot with both runs and its total items, and
//             never the failed run's note or the bot's code; the other
//             client's bot is not in it; portal_readout() gives its
//             published readout. A system admin and a pending person
//             get nothing from either.
//   project   (0311) the dashboard's 'diagnostic' is its own client's
//             diagnostic as status, kickoff, readout and published
//             dates only; the other client's diagnostic dates are not
//             in it.
// Red before 0307: the role does not exist (profiles_role_check). Red
// before 0310: portal_dashboard() does not exist. Red before 0311: no
// 'diagnostic' in the dashboard. Red before 0352: the bot has no name
// or first run day in it (the Bot health card shows both; the day is
// filled by the run the probe records).
async function diagnosticClientOwnClientProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "diagnostic client · own client only";
  const CL = randomUUID(), CL2 = randomUUID(), DX = randomUUID(), DX2 = randomUUID(), AU = randomUUID(), AU2 = randomUUID();
  const P = randomUUID(), PEND = randomUUID(), BAD = randomUUID();
  const BT = randomUUID(), BT2 = randomUUID(), TK = randomUUID(), TK2 = randomUUID();
  const user = (id: string) =>
    `('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now())`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ${user(P)}, ${user(PEND)}, ${user(BAD)};
insert into public.diagnostic_clients (id, name, owner_email, notes) values
  ('${CL}', 'Harness 0307 client', 'owner@example.invalid', 'lead notes'), ('${CL2}', 'Harness 0307 other client', null, null);
insert into public.diagnostics (id, client_id, kickoff_at, readout_at) values ('${DX}', '${CL}', '2026-10-20', '2026-11-14');
insert into public.diagnostics (id, client_id, kickoff_at, readout_at) values ('${DX2}', '${CL2}', '2031-01-01', '2031-02-02');
insert into public.diagnostic_automations (id, client_id, title, stage) values
  ('${AU}', '${CL}', 'Harness own automation', 'live'), ('${AU2}', '${CL2}', 'Harness other automation', 'live');
insert into public.profiles (id, company_id, full_name, role, status) values
  ('${P}', null, 'Harness 0307 client person', 'diagnostic_client', 'active'),
  ('${PEND}', null, 'Harness 0307 pending person', 'diagnostic_client', 'pending');
insert into public.diagnostic_client_members (profile_id, client_id) values ('${P}', '${CL}'), ('${PEND}', '${CL}');
insert into public.diagnostic_bots (id, automation_id, client_id, name, code, kind, every, minutes_per_item, hourly_rate) values
  ('${BT}', '${AU}', '${CL}', 'Harness own bot', 'harness-own-${BT.slice(0, 8)}', 'scheduled', 'day', 5, 45),
  ('${BT2}', '${AU2}', '${CL2}', 'Harness other bot', 'harness-other-${BT2.slice(0, 8)}', 'scheduled', 'day', 5, 45);
insert into public.diagnostic_bot_runs (bot_id, result, items, note) values
  ('${BT}', 'worked', 12, null), ('${BT}', 'failed', 0, 'Harness secret failure reason'), ('${BT2}', 'worked', 7, null);
-- 0334: each client's task, the own one deployed and done by its bot.
insert into public.diagnostic_client_tasks (id, client_id, name, hours_saved, status, deployed_on) values
  ('${TK}', '${CL}', 'Harness own task', 7, 'deployed', current_date - 14),
  ('${TK2}', '${CL2}', 'Harness other task', 9, 'deployed', current_date - 14);
insert into public.diagnostic_bot_tasks (bot_id, task_id, client_id) values ('${BT}', '${TK}', '${CL}'), ('${BT2}', '${TK2}', '${CL2}');
update public.diagnostics set published_at = now(), published_readout = '{"version":1,"clientName":"Harness 0310"}'::jsonb where id = '${DX}';
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
do $$
declare n int;
begin
  begin
    insert into public.profiles (id, company_id, full_name, role, status) values ('${BAD}', '${ids.memberCompany}', 'Harness 0307 with a company', 'diagnostic_client', 'active');
    get diagnostics n = row_count; insert into _p values ('with_company', n::text);
  exception when others then insert into _p values ('with_company', 'error ' || sqlstate); end;
end $$;
set local role authenticated;
do $$
declare n int; t text;
begin
  perform set_config('request.jwt.claims', '{"sub":"${P}","role":"authenticated"}', true);
  select count(*) into n from public.diagnostic_automations where id = '${AU}'; insert into _p values ('own_auto', n::text);
  select count(*) into n from public.diagnostic_automations where id = '${AU2}'; insert into _p values ('other_auto', n::text);
  select count(*) into n from public.diagnostic_client_members where profile_id = '${P}'; insert into _p values ('own_member', n::text);
  select count(*) into n from public.diagnostic_client_members where profile_id = '${PEND}'; insert into _p values ('other_member', n::text);
  select count(*), max(name) into n, t from public.portal_client(); insert into _p values ('portal', n::text || ' ' || coalesce(t, ''));
  select count(*) into n from public.diagnostic_clients; insert into _p values ('clients', n::text);
  select count(*) into n from public.diagnostics where id = '${DX}'; insert into _p values ('diagnostics', n::text);
  select count(*) into n from public.companies; insert into _p values ('companies', n::text);
  select count(*) into n from public.profiles where id <> '${P}'; insert into _p values ('profiles', n::text);
  select jsonb_array_length(public.portal_dashboard() -> 'bots') into n; insert into _p values ('dash_bots', n::text);
  insert into _p select 'dash_runs', jsonb_array_length(public.portal_dashboard() -> 'bots' -> 0 -> 'runs')::text;
  insert into _p select 'dash_bot_name', coalesce(public.portal_dashboard() -> 'bots' -> 0 ->> 'name', 'none');
  insert into _p select 'dash_first_run', coalesce(((public.portal_dashboard() -> 'bots' -> 0 ->> 'first_ran_on') = ((now() at time zone 'UTC')::date)::text)::text, 'none');
  insert into _p select 'dash_tasks', (public.portal_dashboard() -> 'tasks' -> 0 ->> 'name') || ' ' || jsonb_array_length(public.portal_dashboard() -> 'tasks') || ' ' || (public.portal_dashboard() -> 'tasks' -> 0 -> 'bot_ids' ->> 0 = '${BT}');
  insert into _p select 'dash_leak', (public.portal_dashboard()::text ~ 'Harness secret failure reason|harness-own-|harness-other-|"note"')::text;
  insert into _p select 'dash_readout', (public.portal_dashboard() ->> 'readout_published_at' is not null)::text;
  insert into _p select 'dash_other_task', (public.portal_dashboard()::text ~ 'Harness other task|${TK2}|${BT2}')::text;
  insert into _p select 'readout', coalesce(public.portal_readout() ->> 'clientName', 'none');
  begin
    insert into public.diagnostic_automations (client_id, title) values ('${CL}', 'By the client');
    get diagnostics n = row_count; insert into _p values ('auto_insert', n::text);
  exception when others then insert into _p values ('auto_insert', 'error ' || sqlstate); end;
  update public.diagnostic_automations set stage = 'paused' where id = '${AU}';
  get diagnostics n = row_count; insert into _p values ('auto_update', n::text);
  begin
    insert into public.diagnostic_client_members (profile_id, client_id) values ('${P}', '${CL2}');
    get diagnostics n = row_count; insert into _p values ('member_insert', n::text);
  exception when others then insert into _p values ('member_insert', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${PEND}","role":"authenticated"}', true);
  select count(*) into n from public.diagnostic_automations where id = '${AU}'; insert into _p values ('pending_auto', n::text);
  insert into _p select 'pending_dash', coalesce(public.portal_dashboard()::text, 'none');
  perform set_config('request.jwt.claims', '{"sub":"${ids.systemAdmin}","role":"authenticated"}', true);
  insert into _p select 'admin_dash', coalesce(public.portal_dashboard()::text, 'none') || ' / ' || coalesce(public.portal_readout()::text, 'none');
  begin
    insert into public.diagnostic_client_members (profile_id, client_id) values ('${ids.member}', '${CL}');
    get diagnostics n = row_count; insert into _p values ('non_client_member', n::text);
  exception when others then insert into _p values ('non_client_member', 'error ' || sqlstate); end;
  delete from public.diagnostic_client_members where profile_id = '${PEND}';
  get diagnostics n = row_count; insert into _p values ('admin_member_delete', n::text);
  perform set_config('request.jwt.claims', '{"sub":"${ids.member}","role":"authenticated"}', true);
  select count(*) into n from public.diagnostic_automations where id = '${AU}'; insert into _p values ('member_auto', n::text);
end $$;
reset role;
update public.instance_settings set is_primary = false;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${P}","role":"authenticated"}', true);
  select count(*) into n from public.diagnostic_automations where id = '${AU}'; insert into _p values ('not_primary_auto', n::text);
  select count(*) into n from public.portal_client(); insert into _p values ('not_primary_portal', n::text);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (are 0307 and 0310 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const dashOk =
    r.dash_bots === "1" && r.dash_runs === "2" && r.dash_bot_name === "Harness own bot" && r.dash_first_run === "true" && r.dash_tasks === "Harness own task 1 true" && r.dash_other_task === "false" && r.dash_leak === "false" && r.dash_readout === "true" &&
    r.readout === "Harness 0310" && r.pending_dash === "none" && r.admin_dash === "none / none";
  const grantedOk = r.own_auto === "1" && r.own_member === "1" && r.portal === "1 Harness 0307 client" && dashOk;
  const withheldOk =
    r.other_auto === "0" && r.other_member === "0" && r.clients === "0" && r.diagnostics === "0" && r.companies === "0" && r.profiles === "0" &&
    r.auto_insert === "error 42501" && r.auto_update === "0" && r.member_insert === "error 42501" && r.pending_auto === "0" &&
    r.non_client_member === "error 23514" && r.with_company === "error 23514" && r.admin_member_delete === "1" && r.member_auto === "0";
  const offPrimaryOk = r.not_primary_auto === "0" && r.not_primary_portal === "0";
  const ok = grantedOk && withheldOk && offPrimaryOk;
  return [{
    name,
    granted:
      `reads its own automation ${r.own_auto}, its membership ${r.own_member}, portal_client ${r.portal} (want 1, 1, "1 Harness 0307 client") | ` +
      `dashboard: bots ${r.dash_bots}, runs ${r.dash_runs}, bot name ${r.dash_bot_name}, first run day is the recorded run's ${r.dash_first_run}, task ${r.dash_tasks}, the other client's task in it ${r.dash_other_task}, note or code in it ${r.dash_leak}, readout date ${r.dash_readout}; readout ${r.readout} (want 1, 2, "Harness own bot", true, "Harness own task 1 true", false, false, true; "Harness 0310") | ` +
      `pending person's dashboard ${r.pending_dash}, a system admin's dashboard and readout ${r.admin_dash} (want none, none / none)`,
    withheld:
      `the other client's automation ${r.other_auto}, another member ${r.other_member}, client rows ${r.clients}, diagnostics ${r.diagnostics}, companies ${r.companies}, other profiles ${r.profiles} (want 0 each) | ` +
      `adds an automation ${r.auto_insert}, updates its own ${r.auto_update}, adds a member ${r.member_insert} (want error 42501, 0, error 42501) | ` +
      `pending person reads ${r.pending_auto} (want 0) | a team member reads ${r.member_auto} (want 0) | ` +
      `a member row for a non-client ${r.non_client_member}, a diagnostic client with a company ${r.with_company} (want error 23514 each) | system admin removes a member ${r.admin_member_delete} (want 1) | ` +
      `off the primary instance reads ${r.not_primary_auto}, portal_client ${r.not_primary_portal} (want 0, 0)`,
    ok,
    detail: ok
      ? "a diagnostic client reads its own client's automations and name, and nothing else; only a system admin adds or removes one"
      : !grantedOk
        ? dashOk
          ? "A DIAGNOSTIC CLIENT CANNOT SEE ITS OWN CLIENT (is 0307 applied? is the clone marked primary?)"
          : "THE CLIENT DASHBOARD SHOWS THE WRONG BOTS OR TASKS, A FAILURE NOTE OR A BOT CODE, OR OPENS TO SOMEONE ELSE (is 0334 applied?)"
        : !offPrimaryOk
          ? "A DIAGNOSTIC CLIENT READS OFF THE PRIMARY INSTANCE"
          : "A DIAGNOSTIC CLIENT REACHES SOMETHING NOT ITS OWN, writes, or a member row admits the wrong person",
  }];
}

// ---- A bot reports its runs through the assistant (0308) ------------
//
// The Capacity Diagnostic's bots report each run through the MCP
// server, signed in as a system admin. Seeded as postgres: a client, a
// live automation, its bot. The gate's own checks (session, approval,
// route) are switched to yes here, so this measures the bot door alone.
// As an assistant:
//   granted   a system admin: the gate lets POST /rpc/assistant_record_bot_run
//             and /rpc/assistant_bots by; a worked run with 3 items is
//             recorded with 3, a failed run with 5 is recorded with 0
//             and its note; assistant_bots() lists the bot with its runs
//   withheld  the same system admin's assistant cannot read or write the
//             tables directly (42501 at the gate); an unknown code is
//             refused (P0002); a result that is neither is refused
//             (22023); a team member's assistant passes the gate and is
//             refused by both functions (42501); off the primary
//             instance the system admin is refused (42501)
// Red before 0308: the functions do not exist.
async function diagnosticBotRunProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "diagnostic bots · runs through the assistant";
  const CL = randomUUID(), AU = randomUUID(), BT = randomUUID();
  const CODE = `harness-${BT.slice(0, 8)}`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
create or replace function public.assistant_session_live() returns boolean language sql as 'select true';
create or replace function public.assistant_client_trusted(p_client_id text) returns boolean language sql as 'select true';
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
insert into public.diagnostic_clients (id, name) values ('${CL}', 'Harness 0308 client');
insert into public.diagnostic_automations (id, client_id, title, stage, goes_live) values ('${AU}', '${CL}', 'Harness invoice matching', 'live', current_date);
insert into public.diagnostic_bots (id, automation_id, client_id, name, code, kind, every, minutes_per_item, hourly_rate)
  values ('${BT}', '${AU}', '${CL}', 'Harness bot', '${CODE}', 'scheduled', 'day', 5, 45);
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int; j jsonb; o text;
begin
  perform set_config('request.jwt.claims', '{"sub":"${ids.systemAdmin}","role":"authenticated","client_id":"harness-0308"}', true);
  perform set_config('request.method', 'POST', true);
  perform set_config('request.path', '/rpc/assistant_record_bot_run', true);
  begin perform public.assistant_request_gate(); o := 'allowed'; exception when others then o := 'refused ' || sqlstate; end;
  insert into _p values ('gate_record', o);
  perform set_config('request.path', '/rpc/assistant_bots', true);
  begin perform public.assistant_request_gate(); o := 'allowed'; exception when others then o := 'refused ' || sqlstate; end;
  insert into _p values ('gate_list', o);
  perform set_config('request.method', 'GET', true);
  perform set_config('request.path', '/diagnostic_bot_runs', true);
  begin perform public.assistant_request_gate(); o := 'allowed'; exception when others then o := 'refused ' || sqlstate; end;
  insert into _p values ('gate_table_read', o);
  perform set_config('request.method', 'POST', true);
  begin perform public.assistant_request_gate(); o := 'allowed'; exception when others then o := 'refused ' || sqlstate; end;
  insert into _p values ('gate_table_write', o);
  begin
    insert into public.diagnostic_bot_runs (bot_id, result) values ('${BT}', 'worked');
    get diagnostics n = row_count; insert into _p values ('table_write', n::text);
  exception when others then insert into _p values ('table_write', 'error ' || sqlstate); end;

  j := public.assistant_record_bot_run('${CODE}', 'worked', 3, null);
  insert into _p values ('worked_items', j ->> 'items');
  j := public.assistant_record_bot_run(upper('${CODE}'), 'failed', 5, 'Harness CRM did not respond');
  insert into _p values ('failed_items', j ->> 'items');
  begin perform public.assistant_record_bot_run('harness-no-such-bot', 'worked', 1, null); o := 'recorded';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('unknown', o);
  begin perform public.assistant_record_bot_run('${CODE}', 'maybe', 1, null); o := 'recorded';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('bad_result', o);
  j := public.assistant_bots();
  select count(*) into n from jsonb_array_elements(j) e where e -> 'bot' ->> 'code' = '${CODE}' and jsonb_array_length(e -> 'runs') = 2;
  insert into _p values ('listed', n::text);

  perform set_config('request.jwt.claims', '{"sub":"${ids.member}","role":"authenticated","client_id":"harness-0308"}', true);
  perform set_config('request.path', '/rpc/assistant_record_bot_run', true);
  begin perform public.assistant_request_gate(); o := 'allowed'; exception when others then o := 'refused ' || sqlstate; end;
  insert into _p values ('member_gate', o);
  begin perform public.assistant_record_bot_run('${CODE}', 'worked', 1, null); o := 'recorded';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('member_record', o);
  begin perform public.assistant_bots(); o := 'listed';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('member_list', o);
end $$;
reset role;
insert into _p select 'failed_row', count(*)::text from public.diagnostic_bot_runs where bot_id = '${BT}' and result = 'failed' and items = 0 and note = 'Harness CRM did not respond';
update public.instance_settings set is_primary = false;
set local role authenticated;
do $$
declare o text;
begin
  perform set_config('request.jwt.claims', '{"sub":"${ids.systemAdmin}","role":"authenticated","client_id":"harness-0308"}', true);
  begin perform public.assistant_record_bot_run('${CODE}', 'worked', 1, null); o := 'recorded';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('not_primary', o);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 140);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0308 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const grantedOk = r.gate_record === "allowed" && r.gate_list === "allowed" && r.worked_items === "3" && r.failed_items === "0" && r.failed_row === "1" && r.listed === "1";
  const withheldOk =
    r.gate_table_read === "refused 42501" && r.gate_table_write === "refused 42501" && r.table_write === "error 42501" &&
    r.unknown === "error P0002" && r.bad_result === "error 22023" &&
    r.member_gate === "allowed" && r.member_record === "error 42501" && r.member_list === "error 42501" && r.not_primary === "error 42501";
  const ok = grantedOk && withheldOk;
  return [{
    name,
    granted:
      `system admin's assistant: gate on record ${r.gate_record}, on list ${r.gate_list} | worked run items ${r.worked_items}, failed run items ${r.failed_items}, failed row with its note ${r.failed_row}, listed with both runs ${r.listed} (want allowed, allowed, 3, 0, 1, 1)`,
    withheld:
      `the runs table at the gate: read ${r.gate_table_read}, write ${r.gate_table_write}; a direct insert ${r.table_write} (want refused 42501, refused 42501, error 42501) | ` +
      `unknown code ${r.unknown} (want error P0002), result "maybe" ${r.bad_result} (want error 22023) | ` +
      `a team member's assistant: gate ${r.member_gate}, record ${r.member_record}, list ${r.member_list} (want allowed, error 42501, error 42501) | ` +
      `off the primary instance ${r.not_primary} (want error 42501)`,
    ok,
    detail: ok
      ? "a system admin's bot reports runs and lists bots through the two functions only; a failed run saves nothing; nobody else gets in"
      : !grantedOk
        ? "A BOT CANNOT REPORT ITS RUN, or a failed run counts items (is 0308 applied? is the clone marked primary?)"
        : "SOMEONE OTHER THAN A SYSTEM ADMIN'S BOT REPORTS OR LISTS RUNS, or the tables open to an assistant",
  }];
}

// 0314: automation accounts. A client's account reports and lists its
// own client's bots and nothing else; another client's bot code answers
// as unknown. The management account ('all') lists every client's bots
// and reports nothing. At the gate both reach only their own profile
// and the two bot functions; a company table and an add are refused.
// They read no company, no other profile, no client row. A pending
// account, and any account off the primary instance, get nothing.
// Red before 0314: the role does not exist.
async function automationAccountProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "automation accounts · their own bots only";
  const CL = randomUUID(), CL2 = randomUUID(), AU = randomUUID(), AU2 = randomUUID(), BT = randomUUID(), BT2 = randomUUID();
  const ACC = randomUUID(), MGR = randomUUID(), PEND = randomUUID();
  const CODE = `harness-${BT.slice(0, 8)}`, CODE2 = `harness-${BT2.slice(0, 8)}`;
  const user = (id: string) =>
    `('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now())`;
  const as = (id: string) => `perform set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated","client_id":"harness-0314"}', true);`;
  const gate = (k: string, m: string, path: string) => `
  perform set_config('request.method', '${m}', true);
  perform set_config('request.path', '${path}', true);
  begin perform public.assistant_request_gate(); o := 'allowed'; exception when others then o := 'refused ' || sqlstate; end;
  insert into _p values ('${k}', o);`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
create or replace function public.assistant_session_live() returns boolean language sql as 'select true';
create or replace function public.assistant_client_trusted(p_client_id text) returns boolean language sql as 'select true';
create or replace function public.assistant_through_route() returns boolean language sql as 'select true';
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ${user(ACC)}, ${user(MGR)}, ${user(PEND)};
insert into public.diagnostic_clients (id, name) values ('${CL}', 'Harness 0314 client'), ('${CL2}', 'Harness 0314 other client');
insert into public.diagnostic_automations (id, client_id, title, stage, goes_live) values
  ('${AU}', '${CL}', 'Harness 0314 automation', 'live', current_date), ('${AU2}', '${CL2}', 'Harness 0314 other automation', 'live', current_date);
insert into public.diagnostic_bots (id, automation_id, client_id, name, code, kind, every, minutes_per_item, hourly_rate) values
  ('${BT}', '${AU}', '${CL}', 'Harness bot', '${CODE}', 'scheduled', 'day', 5, 45), ('${BT2}', '${AU2}', '${CL2}', 'Harness other bot', '${CODE2}', 'scheduled', 'day', 5, 45);
insert into public.profiles (id, company_id, full_name, role, status) values
  ('${ACC}', null, 'Harness 0314 client account', 'bot_account', 'active'),
  ('${MGR}', null, 'Harness 0314 management account', 'bot_account', 'active'),
  ('${PEND}', null, 'Harness 0314 pending account', 'bot_account', 'pending');
insert into public.diagnostic_bot_accounts (profile_id, scope, client_id) values
  ('${ACC}', 'client', '${CL}'), ('${MGR}', 'all', null), ('${PEND}', 'client', '${CL}');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
do $$
begin
  begin
    insert into public.diagnostic_bot_accounts (profile_id, scope, client_id) values ('${ids.member}', 'all', null);
    insert into _p values ('not_bot_role', 'added');
  exception when others then insert into _p values ('not_bot_role', 'error ' || sqlstate); end;
end $$;
set local role authenticated;
do $$
declare n int; j jsonb; o text;
begin
  ${as(ACC)}
  ${gate("acc_gate_record", "POST", "/rpc/assistant_record_bot_run")}
  ${gate("acc_gate_list", "POST", "/rpc/assistant_bots")}
  ${gate("acc_gate_profile", "GET", "/profiles")}
  ${gate("acc_gate_commitments", "GET", "/commitments")}
  ${gate("acc_gate_companies", "GET", "/companies")}
  ${gate("acc_gate_add_issue", "POST", "/issues")}
  ${gate("acc_gate_summaries", "POST", "/rpc/assistant_meeting_summaries")}
  j := public.assistant_record_bot_run('${CODE}', 'worked', 4, null);
  insert into _p values ('acc_record', j ->> 'items');
  begin perform public.assistant_record_bot_run('${CODE2}', 'worked', 1, null); o := 'recorded';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('acc_record_other', o);
  j := public.assistant_bots();
  insert into _p select 'acc_list', count(*) filter (where e -> 'bot' ->> 'code' = '${CODE}')::text || ' ' || count(*) filter (where e -> 'bot' ->> 'code' = '${CODE2}')::text
    from jsonb_array_elements(j) e;
  select count(*) into n from public.profiles; insert into _p values ('acc_profiles', n::text);
  select count(*) into n from public.companies; insert into _p values ('acc_companies', n::text);
  select count(*) into n from public.diagnostic_clients; insert into _p values ('acc_clients', n::text);
  select count(*) into n from public.diagnostic_bot_runs; insert into _p values ('acc_runs_table', n::text);
  select count(*) into n from public.diagnostic_bot_accounts; insert into _p values ('acc_accounts', n::text);

  ${as(MGR)}
  ${gate("mgr_gate_list", "POST", "/rpc/assistant_bots")}
  ${gate("mgr_gate_plan", "GET", "/priorities")}
  j := public.assistant_bots();
  insert into _p select 'mgr_list', count(*) filter (where e -> 'bot' ->> 'code' in ('${CODE}', '${CODE2}'))::text from jsonb_array_elements(j) e;
  begin perform public.assistant_record_bot_run('${CODE}', 'worked', 1, null); o := 'recorded';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('mgr_record', o);

  ${as(PEND)}
  begin perform public.assistant_bots(); o := 'listed';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('pending_list', o);

  ${as(ids.systemAdmin)}
  insert into _p select 'admin_list', count(*) filter (where e -> 'bot' ->> 'code' in ('${CODE}', '${CODE2}'))::text from jsonb_array_elements(public.assistant_bots()) e;
  ${as(ids.member)}
  begin perform public.assistant_bots(); o := 'listed';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('member_list', o);
end $$;
reset role;
insert into _p select 'acc_run_row', count(*)::text from public.diagnostic_bot_runs where bot_id = '${BT}' and items = 4 and created_by = '${ACC}';
update public.instance_settings set is_primary = false;
set local role authenticated;
do $$
declare o text;
begin
  ${as(ACC)}
  begin perform public.assistant_record_bot_run('${CODE}', 'worked', 1, null); o := 'recorded';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('not_primary', o);
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 140);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0314 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const grantedOk =
    r.acc_gate_record === "allowed" && r.acc_gate_list === "allowed" && r.acc_gate_profile === "allowed" &&
    r.acc_record === "4" && r.acc_run_row === "1" && r.acc_list === "1 0" &&
    r.mgr_gate_list === "allowed" && r.mgr_list === "2" && r.admin_list === "2";
  const withheldOk =
    r.not_bot_role === "error 23514" &&
    r.acc_gate_commitments === "refused 42501" && r.acc_gate_companies === "refused 42501" && r.acc_gate_add_issue === "refused 42501" && r.acc_gate_summaries === "refused 42501" &&
    r.acc_record_other === "error P0002" &&
    r.acc_profiles === "1" && r.acc_companies === "0" && r.acc_clients === "0" && r.acc_runs_table === "0" && r.acc_accounts === "0" &&
    r.mgr_gate_plan === "refused 42501" && r.mgr_record === "error 42501" &&
    r.pending_list === "error 42501" && r.member_list === "error 42501" && r.not_primary === "error 42501";
  const ok = grantedOk && withheldOk;
  return [{
    name,
    granted:
      `client account at the gate: record ${r.acc_gate_record}, list ${r.acc_gate_list}, its profile ${r.acc_gate_profile} | records its bot's run ${r.acc_record}, stamped as it ${r.acc_run_row}, lists own/other ${r.acc_list} (want allowed x3, 4, 1, "1 0") | ` +
      `management account: gate ${r.mgr_gate_list}, lists both ${r.mgr_list}; system admin lists both ${r.admin_list} (want allowed, 2, 2)`,
    withheld:
      `a team member made an automation account ${r.not_bot_role} (want error 23514) | client account at the gate: commitments ${r.acc_gate_commitments}, companies ${r.acc_gate_companies}, add an issue ${r.acc_gate_add_issue}, meeting summaries ${r.acc_gate_summaries} (want refused 42501 each) | ` +
      `another client's bot ${r.acc_record_other} (want error P0002) | reads profiles ${r.acc_profiles}, companies ${r.acc_companies}, clients ${r.acc_clients}, runs table ${r.acc_runs_table}, account rows ${r.acc_accounts} (want 1, 0, 0, 0, 0: 0270 closes the new table to an assistant token) | ` +
      `management account: the plan ${r.mgr_gate_plan}, records a run ${r.mgr_record} (want refused 42501, error 42501) | pending account lists ${r.pending_list}, team member lists ${r.member_list}, off the primary ${r.not_primary} (want error 42501 each)`,
    ok,
    detail: ok ? "an automation account reaches its own client's bots and nothing else; the management account lists them all and records nothing" : JSON.stringify(r).slice(0, 500),
  }];
}

// 0313: a system admin sees a client's dashboard as the client does,
// through portal_preview_dashboard(); nobody else does, the client's
// own portal_dashboard() still answers them alone, and the body both
// share is not callable directly.
async function portalPreviewProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "portal preview · system admins only";
  const CL = randomUUID(), CL2 = randomUUID(), AU = randomUUID(), BOT = randomUUID(), OWNER = randomUUID();
  const as = (id: string) => `perform set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated"}', true);`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${OWNER}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${OWNER}@example.invalid', '', now(), now(), now());
insert into public.diagnostic_clients (id, name) values ('${CL}', 'Harness 0313 client'), ('${CL2}', 'Harness 0313 other client');
insert into public.diagnostic_automations (id, client_id, title, stage) values ('${AU}', '${CL}', 'Harness 0313 automation', 'live');
insert into public.diagnostic_bots (id, client_id, automation_id, name, code, kind, every, minutes_per_item, hourly_rate, currency)
values ('${BOT}', '${CL}', '${AU}', 'Harness 0313 bot', 'harness-0313-${BOT.slice(0, 8)}', 'scheduled', 'day', 5, 50, 'CAD');
insert into public.profiles (id, company_id, full_name, role, status) values ('${OWNER}', null, 'Harness 0313 client login', 'diagnostic_client', 'active');
insert into public.diagnostic_client_members (profile_id, client_id) values ('${OWNER}', '${CL2}');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare o text;
begin
  ${as(ids.systemAdmin)}
  insert into _p select 'admin', coalesce(jsonb_array_length(public.portal_preview_dashboard('${CL}') -> 'bots')::text, 'none');
  ${as(OWNER)}
  insert into _p select 'client_other', coalesce(public.portal_preview_dashboard('${CL}')::text, 'none');
  insert into _p select 'client_own', coalesce(jsonb_array_length(public.portal_dashboard() -> 'bots')::text, 'none');
  begin perform public.portal_dashboard_of('${CL}'); o := 'answered';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('client_direct', o);
  ${as(ids.companyAdmin)}
  insert into _p select 'company_admin', coalesce(public.portal_preview_dashboard('${CL}')::text, 'none');
  ${as(ids.member)}
  insert into _p select 'member', coalesce(public.portal_preview_dashboard('${CL}')::text, 'none');
end $$;
reset role;
update public.instance_settings set is_primary = false;
set local role authenticated;
do $$
begin
  ${as(ids.systemAdmin)}
  insert into _p select 'not_primary', coalesce(public.portal_preview_dashboard('${CL}')::text, 'none');
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 140);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0313 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const grantedOk = r.admin === "1" && r.client_own === "0";
  const withheldOk =
    r.client_other === "none" && r.client_direct === "error 42501" && r.company_admin === "none" && r.member === "none" && r.not_primary === "none";
  return [{
    name,
    granted: `system admin previews the client's bots ${r.admin}, a client login still gets its own dashboard ${r.client_own} (want 1, 0)`,
    withheld:
      `a client login previews another client ${r.client_other}, calls the shared body ${r.client_direct}, company admin ${r.company_admin}, member ${r.member}, system admin off the primary ${r.not_primary} (want none, error 42501, none, none, none)`,
    ok: grantedOk && withheldOk,
    detail: grantedOk && withheldOk ? "the preview answers a system admin on the primary instance and nobody else" : JSON.stringify(r).slice(0, 400),
  }];
}

// ---- Proposals: the lead writes and signs, the owner signs (0312) ---
//
// A widening for the diagnostic_client role: its one write. Seeded as
// postgres inside the transaction: two diagnostic clients, the first
// with an owner email; three diagnostic_client people (the owner,
// someone else at the same client, someone at the other client). Then:
//   granted   a system admin adds a draft (version 1, its own series),
//             edits it, and publishes it with a typed name, which
//             stamps the signature time, copies the owner's email and
//             fingerprints it (64 hex); a second version in the series
//             is numbered 2. The owner lists it (1), opens it, and
//             signs it with the fingerprint it was shown; the
//             signature is recorded with their email. A system admin
//             withdraws it once; the owner still opens it, marked
//             withdrawn, and no longer lists it. Removing the owner's
//             account keeps the signature (the typed name and email).
//   withheld  a published proposal's title cannot change (42501), it
//             cannot be deleted (0 rows), and a system admin cannot
//             write the owner's signature (42501); a second draft in a
//             series is refused (23505); withdrawal cannot be undone
//             (42501). Someone else at the same client and someone at
//             the other client list 0, open nothing and cannot sign
//             (P0002); the owner opens no draft, reads 0 rows of the
//             table and updates 0; a wrong fingerprint is refused
//             (proposal_changed) and a second signature too
//             (proposal_signed); a team member reads 0 rows and lists
//             0; off the primary instance the owner lists 0.
// Red before 0312: the table and the functions do not exist.
async function diagnosticProposalProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "diagnostic proposals · the owner signs";
  const CL = randomUUID(), CL2 = randomUUID(), PR = randomUUID(), V2 = randomUUID(), V3 = randomUUID();
  const OWNER = randomUUID(), PEER = randomUUID(), OUT = randomUUID();
  const user = (id: string) =>
    `('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now())`;
  const as = (id: string) => `perform set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated"}', true);`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ${user(OWNER)}, ${user(PEER)}, ${user(OUT)};
insert into public.diagnostic_clients (id, name, owner_name, owner_email) values
  ('${CL}', 'Harness 0312 client', 'Harness Owner', ' ${OWNER.toUpperCase()}@example.invalid '), ('${CL2}', 'Harness 0312 other client', null, null);
insert into public.profiles (id, company_id, full_name, role, status) values
  ('${OWNER}', null, 'Harness 0312 owner', 'diagnostic_client', 'active'),
  ('${PEER}', null, 'Harness 0312 peer', 'diagnostic_client', 'active'),
  ('${OUT}', null, 'Harness 0312 outsider', 'diagnostic_client', 'active');
insert into public.diagnostic_client_members (profile_id, client_id) values ('${OWNER}', '${CL}'), ('${PEER}', '${CL}'), ('${OUT}', '${CL2}');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int; o text; h text;
begin
  ${as(ids.systemAdmin)}
  insert into public.diagnostic_proposals (id, client_id, title, sections) values ('${PR}', '${CL}', 'Harness proposal', '[{"key":"objective","title":"Objective","doc":{"type":"doc"}}]');
  insert into _p select 'draft', version::text || ' ' || (series_id = id)::text from public.diagnostic_proposals where id = '${PR}';
  update public.diagnostic_proposals set sections = '[{"key":"objective","title":"Objective","doc":{"type":"doc","content":[{"type":"paragraph"}]}}]' where id = '${PR}';
  get diagnostics n = row_count; insert into _p values ('draft_edit', n::text);
  update public.diagnostic_proposals set lead_signed_name = ' Harness Lead ', lead_signed_ip = '203.0.113.1', published_at = now() where id = '${PR}';
  get diagnostics n = row_count; insert into _p values ('publish', n::text);
  insert into _p select 'published', length(content_hash)::text || ' ' || owner_email || ' ' || lead_signed_name || ' ' || (lead_signed_by = '${ids.systemAdmin}')::text
    from public.diagnostic_proposals where id = '${PR}';
  begin
    update public.diagnostic_proposals set title = 'Changed' where id = '${PR}';
    get diagnostics n = row_count; insert into _p values ('frozen_title', n::text);
  exception when others then insert into _p values ('frozen_title', 'error ' || sqlstate); end;
  delete from public.diagnostic_proposals where id = '${PR}';
  get diagnostics n = row_count; insert into _p values ('delete_published', n::text);
  begin
    update public.diagnostic_proposals set client_signed_name = 'Forged', client_signed_at = now(), client_signed_by = '${ids.systemAdmin}' where id = '${PR}';
    get diagnostics n = row_count; insert into _p values ('admin_signs', n::text);
  exception when others then insert into _p values ('admin_signs', 'error ' || sqlstate); end;
  insert into public.diagnostic_proposals (id, client_id, series_id, title) values ('${V2}', '${CL}', '${PR}', 'Harness proposal');
  insert into _p select 'v2', version::text from public.diagnostic_proposals where id = '${V2}';
  begin
    insert into public.diagnostic_proposals (id, client_id, series_id, title) values ('${V3}', '${CL}', '${PR}', 'Harness proposal');
    insert into _p values ('second_draft', 'added');
  exception when others then insert into _p values ('second_draft', 'error ' || sqlstate); end;

  ${as(PEER)}
  insert into _p select 'peer', jsonb_array_length(public.portal_proposals())::text || ' ' || coalesce(public.portal_proposal('${PR}')::text, 'none');
  begin perform public.portal_sign_proposal('${PR}', 'Harness Peer', 'x', null, null); o := 'signed';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('peer_sign', o);
  ${as(OUT)}
  insert into _p select 'outsider', jsonb_array_length(public.portal_proposals())::text || ' ' || coalesce(public.portal_proposal('${PR}')::text, 'none');
  begin perform public.portal_sign_proposal('${PR}', 'Harness Outsider', 'x', null, null); o := 'signed';
  exception when others then o := 'error ' || sqlstate; end;
  insert into _p values ('outsider_sign', o);

  ${as(OWNER)}
  insert into _p select 'owner_list', jsonb_array_length(public.portal_proposals())::text;
  insert into _p select 'owner_open', coalesce(public.portal_proposal('${PR}') ->> 'title', 'none') || ' ' || coalesce(public.portal_proposal('${PR}') ->> 'latest_id', 'none');
  insert into _p select 'owner_draft', coalesce(public.portal_proposal('${V2}')::text, 'none');
  select count(*) into n from public.diagnostic_proposals; insert into _p values ('owner_table', n::text);
  update public.diagnostic_proposals set title = 'By the owner' where id = '${PR}';
  get diagnostics n = row_count; insert into _p values ('owner_update', n::text);
  h := public.portal_proposal('${PR}') ->> 'content_hash';
  begin perform public.portal_sign_proposal('${PR}', 'Harness Owner', 'not-the-hash', null, null); o := 'signed';
  exception when others then o := 'error ' || sqlerrm; end;
  insert into _p values ('wrong_hash', o);
  insert into _p select 'sign', (public.portal_sign_proposal('${PR}', ' Harness Owner ', h, '198.51.100.7', 'Harness browser') ->> 'client_signed_name');
  begin perform public.portal_sign_proposal('${PR}', 'Harness Owner', h, null, null); o := 'signed';
  exception when others then o := 'error ' || sqlerrm; end;
  insert into _p values ('sign_again', o);

  ${as(ids.systemAdmin)}
  insert into _p select 'signed_row', client_signed_email || ' ' || client_signed_ip || ' ' || (client_signed_by = '${OWNER}')::text
    from public.diagnostic_proposals where id = '${PR}';
  update public.diagnostic_proposals set withdrawn_at = now() where id = '${PR}';
  get diagnostics n = row_count; insert into _p values ('withdraw', n::text);
  begin
    update public.diagnostic_proposals set withdrawn_at = null where id = '${PR}';
    get diagnostics n = row_count; insert into _p values ('unwithdraw', n::text);
  exception when others then insert into _p values ('unwithdraw', 'error ' || sqlstate); end;

  ${as(OWNER)}
  insert into _p select 'owner_after', jsonb_array_length(public.portal_proposals())::text || ' ' || (public.portal_proposal('${PR}') ->> 'withdrawn_at' is not null)::text;
  ${as(ids.member)}
  select count(*) into n from public.diagnostic_proposals; insert into _p values ('member_table', n::text);
  insert into _p select 'member_list', jsonb_array_length(public.portal_proposals())::text;
end $$;
reset role;
do $$
begin
  begin
    delete from public.profiles where id = '${OWNER}';
    insert into _p select 'removed', coalesce(client_signed_by::text, 'null') || ' ' || client_signed_name from public.diagnostic_proposals where id = '${PR}';
  exception when others then insert into _p values ('removed', 'error ' || sqlstate || ' ' || sqlerrm); end;
end $$;
insert into public.profiles (id, company_id, full_name, role, status) values ('${OWNER}', null, 'Harness 0312 owner', 'diagnostic_client', 'active');
insert into public.diagnostic_client_members (profile_id, client_id) values ('${OWNER}', '${CL}');
update public.instance_settings set is_primary = false;
set local role authenticated;
do $$
begin
  ${as(OWNER)}
  insert into _p select 'not_primary', coalesce(jsonb_array_length(public.portal_proposals())::text, 'none');
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 140);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0312 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ownerEmail = `${OWNER}@example.invalid`;
  const grantedOk =
    r.draft === "1 true" && r.draft_edit === "1" && r.publish === "1" && r.published === `64 ${ownerEmail} Harness Lead true` && r.v2 === "2" &&
    r.owner_list === "1" && r.owner_open === `Harness proposal ${PR}` && r.sign === "Harness Owner" && r.signed_row === `${ownerEmail} 198.51.100.7 true` &&
    r.withdraw === "1" && r.owner_after === "0 true" && r.removed === "null Harness Owner";
  const withheldOk =
    r.frozen_title === "error 42501" && r.delete_published === "0" && r.admin_signs === "error 42501" && r.second_draft === "error 23505" &&
    r.unwithdraw === "error 42501" &&
    r.peer === "0 none" && r.peer_sign === "error P0002" && r.outsider === "0 none" && r.outsider_sign === "error P0002" &&
    r.owner_draft === "none" && r.owner_table === "0" && r.owner_update === "0" &&
    r.wrong_hash === "error proposal_changed" && r.sign_again === "error proposal_signed" &&
    r.member_table === "0" && r.member_list === "0" && r.not_primary === "0";
  const ok = grantedOk && withheldOk;
  return [{
    name,
    granted:
      `admin: draft ${r.draft}, edit ${r.draft_edit}, publish ${r.publish}, stamped ${r.published === `64 ${ownerEmail} Harness Lead true` ? "yes" : r.published}, version two ${r.v2} (want "1 true", 1, 1, yes, 2) | ` +
      `owner: lists ${r.owner_list}, opens ${r.owner_open === `Harness proposal ${PR}` ? "yes" : r.owner_open}, signs as ${r.sign}, recorded ${r.signed_row === `${ownerEmail} 198.51.100.7 true` ? "yes" : r.signed_row} (want 1, yes, Harness Owner, yes) | ` +
      `withdraw ${r.withdraw}, owner then lists and sees it withdrawn ${r.owner_after} (want 1, "0 true") | account removed, signature kept ${r.removed} (want "null Harness Owner")`,
    withheld:
      `published: title change ${r.frozen_title}, delete ${r.delete_published}, admin writes the signature ${r.admin_signs}, a second draft ${r.second_draft}, undo withdrawal ${r.unwithdraw} (want error 42501, 0, error 42501, error 23505, error 42501) | ` +
      `peer at the client ${r.peer} sign ${r.peer_sign}, other client ${r.outsider} sign ${r.outsider_sign} (want "0 none", error P0002 each) | ` +
      `owner: a draft ${r.owner_draft}, the table ${r.owner_table}, an update ${r.owner_update}, a wrong fingerprint ${r.wrong_hash}, signing twice ${r.sign_again} (want none, 0, 0, error proposal_changed, error proposal_signed) | ` +
      `team member reads ${r.member_table}, lists ${r.member_list}; off primary the owner lists ${r.not_primary} (want 0, 0, 0)`,
    ok,
    detail: ok
      ? "a system admin writes and publishes; the published proposal is frozen; only the owner it is addressed to reads and signs it, once"
      : !grantedOk
        ? "THE LEAD CANNOT PUBLISH, OR THE OWNER CANNOT READ OR SIGN THEIR PROPOSAL (is 0312 applied? is the clone marked primary?)"
        : "A PUBLISHED PROPOSAL CHANGES, A SIGNATURE IS FORGED, OR SOMEONE OTHER THAN THE OWNER READS OR SIGNS IT",
  }];
}

async function commitmentsForColleagueProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "commitments · for a colleague";
  const M = ids.member, CO = ids.memberCompany, OTHER = ids.otherCompany;
  const COLLEAGUE = randomUUID(), GONE = randomUUID(), OUTSIDER = randomUUID();
  const user = (id: string) =>
    `('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now())`;
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ${user(COLLEAGUE)}, ${user(GONE)}, ${user(OUTSIDER)};
insert into public.profiles (id, company_id, full_name, role, status) values
  ('${COLLEAGUE}', '${CO}', 'Harness 0293 colleague', 'team_member', 'active'),
  ('${GONE}', '${CO}', 'Harness 0293 gone', 'team_member', 'inactive'),
  ('${OUTSIDER}', '${OTHER}', 'Harness 0293 outsider', 'team_member', 'active');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  begin
    insert into public.commitments (company_id, owner_id, description, week_ending, due_date, status)
    values ('${CO}', '${COLLEAGUE}', 'harness 0293 for a colleague', current_date, current_date, 'open');
    get diagnostics n = row_count; insert into _p values ('colleague', n::text);
  exception when others then insert into _p values ('colleague', 'error ' || sqlstate); end;
  begin
    insert into public.commitments (company_id, owner_id, description, week_ending, due_date, status)
    values ('${CO}', '${OUTSIDER}', 'harness 0293 for an outsider', current_date, current_date, 'open');
    get diagnostics n = row_count; insert into _p values ('outsider', n::text);
  exception when others then insert into _p values ('outsider', 'error ' || sqlstate); end;
  begin
    insert into public.commitments (company_id, owner_id, description, week_ending, due_date, status)
    values ('${CO}', '${GONE}', 'harness 0293 for someone gone', current_date, current_date, 'open');
    get diagnostics n = row_count; insert into _p values ('inactive', n::text);
  exception when others then insert into _p values ('inactive', 'error ' || sqlstate); end;
  begin
    insert into public.commitments (company_id, owner_id, description, week_ending, due_date, status)
    values ('${OTHER}', '${OUTSIDER}', 'harness 0293 into another company', current_date, current_date, 'open');
    get diagnostics n = row_count; insert into _p values ('other_company', n::text);
  exception when others then insert into _p values ('other_company', 'error ' || sqlstate); end;
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ok =
    r.colleague === "1" && r.outsider === "error 42501" && r.inactive === "error 42501" && r.other_company === "error 42501";
  return [{
    name,
    granted: `member's commitment for a colleague ${r.colleague} (want 1)`,
    withheld: `for another company's person ${r.outsider}, for an inactive colleague ${r.inactive}, into another company ${r.other_company} (want error 42501 each)`,
    ok,
    detail: ok
      ? "a member adds a commitment for anyone on its company's roster, and for nobody outside it"
      : r.colleague !== "1"
        ? "A MEMBER CANNOT ADD A COMMITMENT FOR A COLLEAGUE (is 0293 applied?)"
        : "a member can give a commitment to someone off its company's roster, or into another company",
  }];
}

// ---- Attendance is one company's own (0290) ----------------------
//
// meeting_attendance marks a person present at a company's weekly
// meeting. As a team member, and as an assigned guide:
//   granted   the member marks itself and takes the mark off again; the
//             guide marks someone in an assigned company
//   withheld  the member marking someone in another company is refused
//             by the policies (42501); marking, in its own company,
//             someone who is not on that company's roster is refused
//             by the stamp trigger (23514); deleting another company's
//             mark reaches no row
// Red before 0290: there is no table, so nothing runs.
async function meetingAttendanceProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "attendance · one company's own";
  const M = ids.member, CO = ids.memberCompany, OTHER = ids.otherCompany;
  const G = ids.guide, GCO = ids.guideCompany;
  const OUTSIDER = randomUUID(), THEIRS = randomUUID();
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${OUTSIDER}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${OUTSIDER}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values ('${OUTSIDER}', '${OTHER}', 'Harness 0290 outsider', 'team_member', 'active');
insert into public.meeting_attendance (id, company_id, week_ending, profile_id)
values ('${THEIRS}', '${OTHER}', current_date, '${OUTSIDER}');
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int;
begin
  perform set_config('request.jwt.claims', '{"sub":"${M}","role":"authenticated"}', true);
  begin
    insert into public.meeting_attendance (company_id, week_ending, profile_id) values ('${CO}', current_date, '${M}');
    get diagnostics n = row_count; insert into _p values ('own_mark', n::text);
  exception when others then insert into _p values ('own_mark', 'error ' || sqlstate); end;
  begin
    delete from public.meeting_attendance where company_id = '${CO}' and week_ending = current_date and profile_id = '${M}';
    get diagnostics n = row_count; insert into _p values ('own_unmark', n::text);
  exception when others then insert into _p values ('own_unmark', 'error ' || sqlstate); end;
  begin
    insert into public.meeting_attendance (company_id, week_ending, profile_id) values ('${OTHER}', current_date - 7, '${OUTSIDER}');
    get diagnostics n = row_count; insert into _p values ('their_mark', n::text);
  exception when others then insert into _p values ('their_mark', 'error ' || sqlstate); end;
  begin
    insert into public.meeting_attendance (company_id, week_ending, profile_id) values ('${CO}', current_date - 7, '${OUTSIDER}');
    get diagnostics n = row_count; insert into _p values ('off_roster', n::text);
  exception when others then insert into _p values ('off_roster', 'error ' || sqlstate); end;
  begin
    delete from public.meeting_attendance where id = '${THEIRS}';
    get diagnostics n = row_count; insert into _p values ('their_unmark', n::text);
  exception when others then insert into _p values ('their_unmark', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${G}","role":"authenticated"}', true);
  begin
    insert into public.meeting_attendance (company_id, week_ending, profile_id) values ('${GCO}', current_date, '${G}');
    get diagnostics n = row_count; insert into _p values ('guide_mark', n::text);
  exception when others then insert into _p values ('guide_mark', 'error ' || sqlstate); end;
end $$;
reset role;
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0290 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const ok =
    r.own_mark === "1" && r.own_unmark === "1" && r.guide_mark === "1" &&
    r.their_mark === "error 42501" && r.off_roster === "error 23514" && r.their_unmark === "0";
  return [{
    name,
    granted: `member marks itself ${r.own_mark}, takes it off ${r.own_unmark}, guide marks in its company ${r.guide_mark} (want 1 each)`,
    withheld: `member marks in another company ${r.their_mark} (want error 42501), off the roster ${r.off_roster} (want error 23514), removes theirs ${r.their_unmark} (want 0)`,
    ok,
    detail: ok
      ? "a member and an assigned guide mark attendance in their company; another company's are refused, and only people on the roster can be marked"
      : r.own_mark !== "1"
        ? "ATTENDANCE DOES NOT SAVE for a member of the company (is 0290 applied?)"
        : "attendance reaches another company, or marks someone off the roster",
  }];
}

// ---- Value changes are logged, and the log is read only (0291) ---
//
// success_measure_entry_changes records every add, change and removal
// of a critical success factor value, written by a trigger. As a
// company admin, with a function and measure seeded in its company and
// a value on it pulled from HubSpot:
//   granted   the admin adds a week and types over the pulled value,
//             and both are logged with the admin as who and, for the
//             second, the pulled value and its source as what it was;
//             a member of the same company reads the log
//   withheld  the admin cannot add, edit or remove a log row by hand
//             (42501 each), and a member of another company reads none
//             of it (with the rows that exist counted as the control)
// Red before 0291: there is no table, so nothing runs.
async function measureEntryChangesProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "value changes · logged, and read only";
  const A = ids.companyAdmin, CO = ids.companyAdminCompany;
  const OTHER = ids.otherCompany !== CO ? ids.otherCompany : ids.memberCompany;
  const FN = randomUUID(), MEASURE = randomUUID(), PULLED = randomUUID();
  const MATE = randomUUID(), OUTSIDER = randomUUID();
  let row: Record<string, string> | undefined;
  try {
    [row] = await run(["begin;", pending, `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${MATE}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${MATE}@example.invalid', '', now(), now(), now()),
       ('${OUTSIDER}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${OUTSIDER}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status) values
  ('${MATE}', '${CO}', 'Harness 0291 mate', 'team_member', 'active'),
  ('${OUTSIDER}', '${OTHER}', 'Harness 0291 outsider', 'team_member', 'active');
insert into public.functions (id, company_id, title) values ('${FN}', '${CO}', 'harness 0291');
insert into public.success_measures (id, function_id, description, value_type, sort_order)
values ('${MEASURE}', '${FN}', 'harness 0291', 'number', 9990);
insert into public.success_measure_entries (id, measure_id, week_ending, value_number, entered_by, origin, pulled_at)
values ('${PULLED}', '${MEASURE}', '2099-12-18', 7, '${A}', 'hubspot', now());
create temp table _p (k text, v text) on commit drop;
grant all on _p to authenticated;
set local role authenticated;
do $$
declare n int; v text;
begin
  perform set_config('request.jwt.claims', '{"sub":"${A}","role":"authenticated"}', true);
  begin
    insert into public.success_measure_entries (measure_id, week_ending, value_number) values ('${MEASURE}', '2099-12-25', 5);
    get diagnostics n = row_count; insert into _p values ('admin_add', n::text);
  exception when others then insert into _p values ('admin_add', 'error ' || sqlstate); end;
  begin
    update public.success_measure_entries set value_number = 9, origin = null, pulled_at = null where id = '${PULLED}';
    get diagnostics n = row_count; insert into _p values ('admin_override', n::text);
  exception when others then insert into _p values ('admin_override', 'error ' || sqlstate); end;
  begin
    select count(*) into n from public.success_measure_entry_changes
     where measure_id = '${MEASURE}' and week_ending = '2099-12-25' and action = 'added' and changed_by = '${A}' and new_number = 5;
    insert into _p values ('add_logged', n::text);
    select count(*) into n from public.success_measure_entry_changes
     where measure_id = '${MEASURE}' and week_ending = '2099-12-18' and action = 'changed' and changed_by = '${A}'
       and old_number = 7 and old_origin = 'hubspot' and new_number = 9 and new_origin is null;
    insert into _p values ('override_logged', n::text);
  exception when others then insert into _p values ('add_logged', 'error ' || sqlstate); end;
  begin
    insert into public.success_measure_entry_changes (company_id, measure_id, week_ending, action) values ('${CO}', '${MEASURE}', '2099-12-11', 'added');
    insert into _p values ('hand_insert', 'allowed');
  exception when others then insert into _p values ('hand_insert', 'error ' || sqlstate); end;
  begin
    update public.success_measure_entry_changes set old_number = 0 where measure_id = '${MEASURE}';
    insert into _p values ('hand_update', 'allowed');
  exception when others then insert into _p values ('hand_update', 'error ' || sqlstate); end;
  begin
    delete from public.success_measure_entry_changes where measure_id = '${MEASURE}';
    insert into _p values ('hand_delete', 'allowed');
  exception when others then insert into _p values ('hand_delete', 'error ' || sqlstate); end;
  perform set_config('request.jwt.claims', '{"sub":"${MATE}","role":"authenticated"}', true);
  select count(*) into n from public.success_measure_entry_changes where measure_id = '${MEASURE}';
  insert into _p values ('mate_reads', n::text);
  perform set_config('request.jwt.claims', '{"sub":"${OUTSIDER}","role":"authenticated"}', true);
  select count(*) into n from public.success_measure_entry_changes where measure_id = '${MEASURE}';
  insert into _p values ('outsider_reads', n::text);
end $$;
reset role;
insert into _p select 'rows_exist', count(*)::text from public.success_measure_entry_changes where measure_id = '${MEASURE}';
select jsonb_object_agg(k, v)::text as r from _p;`, "rollback;"].join("\n"));
  } catch (err) {
    const msg = unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return [{ name, granted: `ERROR: ${msg}`, withheld: "not run", ok: false, detail: "the probe could not run (is 0291 applied?)" }];
  }
  const r = JSON.parse(row?.r ?? "{}") as Record<string, string>;
  const exist = Number(r.rows_exist ?? 0);
  const ok =
    r.admin_add === "1" && r.admin_override === "1" && r.add_logged === "1" && r.override_logged === "1" &&
    exist >= 3 && r.mate_reads === String(exist) &&
    r.hand_insert === "error 42501" && r.hand_update === "error 42501" && r.hand_delete === "error 42501" &&
    r.outsider_reads === "0";
  return [{
    name,
    granted: `admin adds ${r.admin_add}, types over the pulled value ${r.admin_override}; logged: add ${r.add_logged}, override with HubSpot as what it was ${r.override_logged}; a colleague reads ${r.mate_reads} of ${exist} rows (want 1, 1, 1, 1, all)`,
    withheld: `by hand: add ${r.hand_insert}, edit ${r.hand_update}, remove ${r.hand_delete} (want error 42501 each); another company reads ${r.outsider_reads} of ${exist} (want 0)`,
    ok,
    detail: ok
      ? "every value change is logged with who and what it was, typing over a pulled value included; the company reads the log and nobody can write it"
      : r.add_logged !== "1"
        ? "VALUE CHANGES ARE NOT LOGGED (is 0291 applied?)"
        : "the log can be written by hand, misses a change, or reaches another company",
  }];
}

// ---- A row stays in its company (0266) ---------------------------
//
// The owner rules on these tables checked the owner on the way out and
// nothing else, so the owner of a row could rewrite its company_id and
// push it into another company. As the row's owner (a team member),
// and as a company admin over a commitment in its own company:
//   granted   an ordinary edit to the row still lands
//   withheld  setting company_id to another company is refused
// Red before 0266: the commitment and the conversation move, as the
// owner and as a company admin. (The other four were refused already,
// by the company-based select rules checking the updated row.)
async function companyStaysProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const M = ids.member;
  const CO = ids.memberCompany;
  const OTHER = ids.otherCompany;
  const row = {
    commitment: randomUUID(),
    issue: randomUUID(),
    priority: randomUUID(),
    goal: randomUUID(),
    sfa: randomUUID(),
    conversation: randomUUID(),
    adminCommitment: randomUUID(),
  };
  const [quarter] = await run<{ id: string | null }>(
    `select (select id from public.quarters where company_id = '${CO}' order by start_date desc limit 1) as id;`
  );
  if (!quarter?.id) {
    return [{
      name: "a row stays in its company",
      granted: "NOT PROVEN",
      withheld: "NOT PROVEN",
      ok: false,
      detail: "NOT PROVEN: the member's company needs a quarter to hold a priority.",
    }];
  }
  const setup = `${pending}
insert into public.commitments (id, company_id, owner_id, description, week_ending, due_date, status)
values ('${row.commitment}', '${CO}', '${M}', 'harness 0266 mine', current_date, current_date, 'open');
insert into public.issues (id, company_id, created_by, title)
values ('${row.issue}', '${CO}', '${M}', 'harness 0266 mine');
insert into public.annual_goals (id, company_id, owner_id, title)
values ('${row.goal}', '${CO}', '${M}', 'harness 0266 mine');
insert into public.strategic_focus_areas (id, company_id, sponsor_id, title)
values ('${row.sfa}', '${CO}', '${M}', 'harness 0266 mine');
insert into public.priorities (id, company_id, quarter_id, owner_id, title)
values ('${row.priority}', '${CO}', '${quarter.id}', '${M}', 'harness 0266 mine');
insert into public.coaching_conversations (id, company_id, created_by, title, mode)
values ('${row.conversation}', '${CO}', '${M}', 'harness 0266 mine', 'general');
insert into public.commitments (id, company_id, owner_id, description, week_ending, due_date, status)
values ('${row.adminCommitment}', '${ids.companyAdminCompany}', '${ids.companyAdmin}', 'harness 0266 admin', current_date, current_date, 'open');`;

  // Rows the statement reached, or why it was refused.
  const reached = async (sub: string, stmt: string): Promise<string> => {
    try {
      const [r] = await run<{ n: number }>(
        asCaller(sub, setup, `with w as (${stmt} returning 1) select count(*)::int as n from w;`)
      );
      return String(r?.n ?? "no row");
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/company_id_fixed/.test(msg)) return "refused";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 80)}`;
    }
  };

  // A move is judged by where the row ends up, read back as postgres
  // after the caller's statement. RETURNING would ask the select rules
  // to show a row that now sits in another company, which refuses it
  // for the wrong reason and proves nothing about the update.
  const moved = async (sub: string, table: string, id: string): Promise<string> => {
    try {
      const [r] = await run<{ n: number }>(
        asCaller(sub, setup, `update public.${table} set company_id = '${OTHER}' where id = '${id}';
reset role;
select count(*)::int as n from public.${table} where id = '${id}' and company_id = '${OTHER}';`)
      );
      return r?.n === 1 ? "moved" : r?.n === 0 ? "stayed" : `no row`;
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/company_id_fixed/.test(msg)) return "refused";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 80)}`;
    }
  };

  const tables: Array<[string, string, string]> = [
    ["commitments", row.commitment, "description"],
    ["issues", row.issue, "title"],
    ["priorities", row.priority, "title"],
    ["annual_goals", row.goal, "title"],
    ["strategic_focus_areas", row.sfa, "title"],
    ["coaching_conversations", row.conversation, "title"],
  ];
  const edits: string[] = [];
  const moves: string[] = [];
  for (const [table, id, text] of tables) {
    edits.push(`${table} ${await reached(M, `update public.${table} set ${text} = 'harness 0266 edited' where id = '${id}'`)}`);
    moves.push(`${table} ${await moved(M, table, id)}`);
  }
  const adminEdit = await reached(
    ids.companyAdmin,
    `update public.commitments set description = 'harness 0266 edited' where id = '${row.adminCommitment}'`
  );
  const adminMove = await moved(ids.companyAdmin, "commitments", row.adminCommitment);

  const ok =
    edits.every((e) => e.endsWith(" 1")) &&
    moves.every((m) => m.endsWith(" refused")) &&
    adminEdit === "1" &&
    adminMove === "refused";
  return [{
    name: "a row stays in its company",
    granted: `owner edits: ${edits.join(", ")}; company admin edit ${adminEdit} (want 1 each)`,
    withheld: `owner moves: ${moves.join(", ")}; company admin move ${adminMove} (want refused each)`,
    ok,
    detail: ok
      ? "the owner of a row, and a company admin, still edit it, and neither can move it to another company"
      : "A ROW CAN BE MOVED TO ANOTHER COMPANY, or an ordinary edit is refused (is 0266 applied?)",
  }];
}

// ---- Who raised it, who entered it (0268) --------------------------
//
// issues.created_by and success_measure_entries.entered_by were taken
// from the client. As a team member raising an issue, and as a company
// admin entering and then changing a measure value, each naming
// somebody else as the author:
//   granted   the write lands
//   withheld  the stored author is the caller, never the name supplied
// Red before 0268: the supplied name is stored.
async function authorStampProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const name = "authorship · stamped, not supplied";
  const [pick] = await run<{ measure: string | null }>(
    `select (select m.id::text from public.success_measures m where m.company_id = '${ids.companyAdminCompany}' order by m.id limit 1) as measure;`
  );
  if (!pick?.measure) {
    return [{ name, granted: "not attempted", withheld: "the company admin's company has no measure", ok: false, detail: "NOT PROVEN" }];
  }
  const issue = randomUUID();
  const SOMEONE = ids.systemAdmin;
  const WEEK = "2099-01-02";
  const asOf = async (sub: string, stmt: string, readBack: string): Promise<string> => {
    try {
      const [r] = await run<{ v: string | null }>(asCaller(sub, pending, `${stmt};\nreset role;\n${readBack}`));
      if (!r) return "no row";
      return r.v === sub ? "caller" : r.v === SOMEONE ? "SUPPLIED NAME" : String(r.v);
    } catch (err) {
      return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 80)}`;
    }
  };
  const issueAuthor = await asOf(
    ids.member,
    `insert into public.issues (id, company_id, title, created_by) values ('${issue}', '${ids.memberCompany}', 'harness 0268', '${SOMEONE}')`,
    `select created_by::text as v from public.issues where id = '${issue}';`
  );
  const entryRead = `select entered_by::text as v from public.success_measure_entries where measure_id = '${pick.measure}' and week_ending = '${WEEK}';`;
  const entryInsert = `insert into public.success_measure_entries (measure_id, week_ending, value_number, entered_by) values ('${pick.measure}', '${WEEK}', 7, '${SOMEONE}')`;
  const entryAuthor = await asOf(ids.companyAdmin, entryInsert, entryRead);
  const entryChanged = await asOf(
    ids.companyAdmin,
    `${entryInsert} on conflict (measure_id, week_ending) do nothing;
update public.success_measure_entries set value_number = 8, entered_by = '${SOMEONE}' where measure_id = '${pick.measure}' and week_ending = '${WEEK}'`,
    entryRead
  );
  const ok = issueAuthor === "caller" && entryAuthor === "caller" && entryChanged === "caller";
  return [{
    name,
    granted: `issue raised, entry written, entry changed: each lands (an author was read back for all three)`,
    withheld: `stored author of the issue: ${issueAuthor}, new entry: ${entryAuthor}, changed entry: ${entryChanged} (want caller each)`,
    ok,
    detail: ok
      ? "an issue's creator and a measure value's author are whoever made the write, whatever name the request supplied"
      : "AN ISSUE OR A MEASURE VALUE CAN BE WRITTEN IN SOMEBODY ELSE'S NAME (is 0268 applied?)",
  }];
}

// ---- A mark that only rewording clears (0250) ---------------------
//
// needs_rewording on commitments and issues is set when the row is
// created and cleared only by changing its text. As a company admin,
// who may edit both tables: an update that tries to clear the mark
// without touching the text must leave it set, and an update to the
// text must clear it. Red before 0250: the column does not exist.
async function needsRewordingProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const commitment = randomUUID();
  const issue = randomUUID();
  const setup = [
    pending,
    `insert into public.commitments (id, company_id, description, week_ending, due_date, needs_rewording)
       values ('${commitment}', '${ids.companyAdminCompany}', 'Cover while Lee is on sick leave', current_date, current_date, true);`,
    `insert into public.issues (id, company_id, title, needs_rewording)
       values ('${issue}', '${ids.companyAdminCompany}', 'Cover while Lee is on sick leave', true);`,
  ].join("\n");
  const read = async (assertion: string): Promise<string> => {
    try {
      const [row] = await run<{ n: number }>(asCaller(ids.companyAdmin, setup, assertion));
      return String(row?.n ?? "no row");
    } catch (err) {
      return `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
    }
  };
  const flag = (table: string, id: string) => `select needs_rewording::int as n from public.${table} where id = '${id}';`;
  const commitmentForced = await read(
    `update public.commitments set needs_rewording = false, status = status where id = '${commitment}'; ${flag("commitments", commitment)}`
  );
  const commitmentReworded = await read(
    `update public.commitments set description = 'Cover Lee''s accounts this week' where id = '${commitment}'; ${flag("commitments", commitment)}`
  );
  const issueForced = await read(
    `update public.issues set needs_rewording = false, rank = rank where id = '${issue}'; ${flag("issues", issue)}`
  );
  const issueReworded = await read(
    `update public.issues set title = 'Cover Lee''s accounts this week' where id = '${issue}'; ${flag("issues", issue)}`
  );
  const ok = commitmentForced === "1" && commitmentReworded === "0" && issueForced === "1" && issueReworded === "0";
  return [{
    name: "needs rewording · only rewording clears it",
    granted: `text changed clears it: commitment ${commitmentReworded} (want 0), issue ${issueReworded} (want 0)`,
    withheld: `cleared without rewording: commitment ${commitmentForced} (want 1), issue ${issueForced} (want 1)`,
    ok,
    detail: ok
      ? "a company admin clears the mark by rewording the text, and cannot clear it any other way"
      : "THE MARK CAN BE CLEARED WITHOUT REWORDING, or rewording does not clear it (is 0250 applied?)",
  }];
}

// ---- A stuck connection is ended (0249) -------------------------
//
// authenticator, the login PostgREST uses, must carry both timeouts, so
// a connection left in a failed transaction is ended by Postgres rather
// than reused. Red before 0249: neither is set. The settings apply to
// new sessions, so this reads the role's configuration rather than
// trying to observe a kill inside a rolled-back transaction.
async function authenticatorTimeoutProbes(run: Runner, pending: string): Promise<GrantProbe[]> {
  let config = "";
  try {
    const [row] = await run<{ c: string | null }>(
      ["begin;", pending, "select array_to_string(rolconfig, ', ') as c from pg_roles where rolname = 'authenticator';", "rollback;"].join("\n")
    );
    config = row?.c ?? "";
  } catch (err) {
    config = `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 100)}`;
  }
  const idle = /idle_in_transaction_session_timeout=2s/.test(config);
  const tx = /transaction_timeout=60s/.test(config.replace(/idle_in_transaction_session_timeout=[^,]*/, ""));
  const keeps = /statement_timeout=8s/.test(config);
  const ok = idle && tx && keeps;
  return [{
    name: "stuck connection · authenticator timeouts",
    granted: `idle_in_transaction_session_timeout 2s: ${idle ? "set" : "MISSING"} | transaction_timeout 60s: ${tx ? "set" : "MISSING"}`,
    withheld: `statement_timeout 8s kept: ${keeps ? "yes" : "NO"} | authenticator config: ${config || "(none)"}`,
    ok,
    detail: ok
      ? "a connection left in a failed transaction is ended by Postgres, and the statement limit is unchanged"
      : "AUTHENTICATOR IS MISSING A TIMEOUT (is 0249 applied?), or the statement limit moved",
  }];
}

// ---- Hiding a swapped-out opener (0239) --------------------------
//
// Swapping the agent before the first user turn replaces the old
// agent's opener. Messages are never deleted (no delete policy, and
// Jason's rule), so the old one is HIDDEN, through one definer
// function. The grant is narrow on three axes, and each gets a refusal:
//
//   whose       the conversation's owner, nobody else
//   when        only while the conversation has no user message
//   how         only through the function: no direct UPDATE, no DELETE
//
// And the granted half is proved by what the owner can SEE afterwards,
// not by the function's return value: hiding means the select policy
// stops returning the row.
//
// Red before 0239: the function does not exist, so the granted call
// errors and the probe fails. That is the "shown failing first" (E5).
async function hiddenOpenerProbes(
  run: Runner,
  ids: Identities,
  pending: string
): Promise<GrantProbe[]> {
  const fresh = "a0239000-0000-4000-8000-000000000001"; // opener only
  const started = "a0239000-0000-4000-8000-000000000002"; // has a user turn
  const setup = `${pending}
insert into public.coaching_conversations (id, company_id, created_by, title, mode)
values ('${fresh}', '${ids.memberCompany}', '${ids.member}', 'harness 0239 fresh', 'general'),
       ('${started}', '${ids.memberCompany}', '${ids.member}', 'harness 0239 started', 'general');
insert into public.coaching_messages (conversation_id, created_by, role, content)
values ('${fresh}', '${ids.member}', 'assistant', 'an opener from the old agent'),
       ('${started}', '${ids.member}', 'assistant', 'an opener'),
       ('${started}', '${ids.member}', 'user', 'a reply');`;

  const ask = async (sub: string, stmt: string): Promise<string> => {
    try {
      const rows = await run<Record<string, unknown>>(asCaller(sub, setup, stmt));
      return JSON.stringify(rows[0] ?? {});
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/not your conversation/i.test(msg)) return "refused: not your conversation";
      if (/has started/i.test(msg)) return "refused: the conversation has started";
      if (/permission denied/i.test(msg)) return "refused by privilege";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 90)}`;
    }
  };
  const countVisible = (id: string) =>
    `select count(*)::int as visible from public.coaching_messages where conversation_id = '${id}';`;

  const before = await ask(ids.member, countVisible(fresh));
  const hidden = await ask(
    ids.member,
    `select public.hide_conversation_openers('${fresh}');\n${countVisible(fresh)}`
  );
  const notOwner = await ask(ids.companyAdmin, `select public.hide_conversation_openers('${fresh}') as n;`);
  const afterStart = await ask(ids.member, `select public.hide_conversation_openers('${started}') as n;`);
  // Without RETURNING, and judged by what is still visible: with
  // RETURNING the update is refused just for asking to see a row the
  // select policy now hides, which proves nothing about the update.
  const directUpdate = await ask(
    ids.member,
    `update public.coaching_messages set hidden_at = now() where conversation_id = '${fresh}';\n${countVisible(fresh)}`
  );
  const rewrite = await ask(
    ids.member,
    `update public.coaching_messages set content = 'rewritten' where conversation_id = '${fresh}';
     select count(*)::int as rewritten from public.coaching_messages
      where conversation_id = '${fresh}' and content = 'rewritten';`
  );
  const directDelete = await ask(
    ids.member,
    `with d as (delete from public.coaching_messages
                where conversation_id = '${fresh}' returning id)
     select count(*)::int as n from d;`
  );

  const ok =
    before === '{"visible":1}' &&
    hidden === '{"visible":0}' &&
    notOwner === "refused: not your conversation" &&
    afterStart === "refused: the conversation has started" &&
    (directUpdate === '{"visible":1}' || directUpdate === "refused by privilege") &&
    (rewrite === '{"rewritten":0}' || rewrite === "refused by privilege") &&
    (directDelete === '{"n":0}' || directDelete === "refused by privilege");

  return [
    {
      name: "hide a swapped-out opener · owner",
      granted: `owner sees the opener: ${before} | after hiding it: ${hidden}`,
      withheld:
        `another user hides it: ${notOwner} | ` +
        `owner, after the first user turn: ${afterStart} | ` +
        `owner, direct update of hidden_at: ${directUpdate} | ` +
        `owner rewrites Aimee's words: ${rewrite} | owner, direct delete: ${directDelete}`,
      ok,
      detail: ok
        ? "the owner can hide an opener before the conversation starts, only through the function, and nothing is ever deleted"
        : hidden.startsWith("ERROR") || !hidden.includes('"visible":0')
          ? "THE GRANT DOES NOT WORK: the owner cannot hide the old opener (is 0239 applied?)"
          : "the grant is wider than intended",
    },
  ];
}

// ---- The connector contract (0258) --------------------------------
//
// Every mapping is {connector, kind, pull_day?, recipe}, and a pull names
// the connector it read from. Claims, as postgres and as the scheduler:
//
//   translated  no mapping is left in the old shape, and every one names
//               a connector
//   refused     the old shape, a stray top-level field, an unknown
//               connector on a pull
//   recorded    a scheduled pull's entry and receipt carry the connector
//
// Red before 0258: the record functions take no connector, so the
// recorded claim errors.
async function connectorContractProbes(run: Runner, pending: string): Promise<GrantProbe[]> {
  // {SERVICE} marks where a statement switches to the scheduler's role.
  const q = async (stmt: string): Promise<string> => {
    try {
      const rows = await run<Record<string, unknown>>(
        ["begin;", pending, stmt.replace("{SERVICE}", "set local role service_role;"), "rollback;"].join("\n")
      );
      return JSON.stringify(rows[0] ?? {});
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/check constraint/i.test(msg)) return "refused by the shape check";
      if (/unknown connector/i.test(msg)) return "refused: unknown connector";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 90)}`;
    }
  };
  const pick = `(select m.id from public.success_measures m join public.functions f on f.id = m.function_id order by m.id limit 1)`;
  const translated = await q(
    `select count(*) filter (where external_source ? 'file_id')::int as old_shape,
            count(*) filter (where external_source ->> 'connector' is null)::int as no_connector,
            count(*)::int as mapped
       from public.success_measures where external_source is not null;`
  );
  const oldShape = await q(
    `update public.success_measures set external_source = '{"kind":"snapshot","file_id":"F","tab":"T","cell":"B5"}'::jsonb where id = ${pick};
     select 1 as n;`
  );
  const strayField = await q(
    `update public.success_measures set external_source = '{"connector":"google_sheet","kind":"snapshot","recipe":{"file_id":"F","tab":"T","cell":"B5"},"note":"x"}'::jsonb where id = ${pick};
     select 1 as n;`
  );
  const unknownConnector = await q(
    `{SERVICE} select * from public.record_external_pull_scheduled(${pick}, date '2099-01-02', 'salesforce', 'weekly', 'failed', null, 'x');`
  );
  const recorded = await q(
    `delete from public.success_measure_entries where measure_id = ${pick} and week_ending = date '2099-01-02';
     create temp table harness_0258 on commit drop as select ${pick} as id;
     grant select on harness_0258 to service_role;
     {SERVICE}
     select * from public.record_external_pull_scheduled((select id from harness_0258), date '2099-01-02', 'google_sheet', 'weekly', 'written', 4321);
     reset role;
     select (select origin from public.success_measure_entries where measure_id = (select id from harness_0258) and week_ending = date '2099-01-02') as origin,
            (select connector from public.external_pull_log where measure_id = (select id from harness_0258) and week_ending = date '2099-01-02' order by created_at desc limit 1) as connector;`
  );
  const t = JSON.parse(translated.startsWith("{") ? translated : "{}") as { old_shape?: number; no_connector?: number; mapped?: number };
  const ok =
    t.old_shape === 0 &&
    t.no_connector === 0 &&
    oldShape === "refused by the shape check" &&
    strayField === "refused by the shape check" &&
    unknownConnector === "refused: unknown connector" &&
    recorded === '{"origin":"google_sheet","connector":"google_sheet"}';
  return [
    {
      name: "connector contract · mappings and pulls",
      granted: `mappings translated: ${translated} | a scheduled pull records its connector: ${recorded}`,
      withheld: `the old shape: ${oldShape} | a stray field: ${strayField} | an unknown connector: ${unknownConnector}`,
      ok,
      detail: ok
        ? "every mapping is {connector, kind, recipe}; a pull names the connector it read from, and the database refuses anything else"
        : recorded.startsWith("ERROR")
          ? "THE CONTRACT IS NOT IN PLACE: a pull cannot name its connector (is 0258 applied?)"
          : "the contract is looser than intended, or a mapping was not translated",
    },
  ];
}

// ---- HubSpot recipes (0259) ----------------------------------------
//
// A mapping may name the hubspot connector with a HubSpot recipe, and a
// pull may record hubspot as where its value came from. As postgres and
// as the scheduler:
//
//   accepted  a weekly recipe dated by a stage, a snapshot with two parts
//   refused   a stage-dated weekly recipe with no stage, a snapshot with
//             no parts, a part counted at a value that is not one
//   recorded  a scheduled HubSpot pull's entry and receipt say hubspot
//
// Red before 0259: the shape check knows only google_sheet.
async function hubspotRecipeProbes(run: Runner, pending: string): Promise<GrantProbe[]> {
  const pick = `(select m.id from public.success_measures m join public.functions f on f.id = m.function_id order by m.id limit 1)`;
  const q = async (stmt: string): Promise<string> => {
    try {
      const rows = await run<Record<string, unknown>>(
        ["begin;", pending, stmt.replace("{SERVICE}", "set local role service_role;"), "rollback;"].join("\n")
      );
      return JSON.stringify(rows[0] ?? {});
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/check constraint/i.test(msg)) return "refused by the shape check";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 90)}`;
    }
  };
  const set = (mapping: string) =>
    `update public.success_measures set external_source = '${mapping}'::jsonb where id = ${pick};
     select 1 as n;`;
  const weekly = await q(set(`{"connector":"hubspot","kind":"weekly","recipe":{"pipeline_id":"default","measure":"sum_amount","date":"entered_stage","stage_id":"closedwon","stage_labels":{"closedwon":"Closed won"}}}`));
  const snapshot = await q(set(`{"connector":"hubspot","kind":"snapshot","recipe":{"pipeline_id":"default","parts":[{"stage_ids":["closedwon"],"value":"amount"},{"stage_ids":["quoted","proposal"],"value":"weighted_amount"}]}}`));
  const noStage = await q(set(`{"connector":"hubspot","kind":"weekly","recipe":{"pipeline_id":"default","measure":"count","date":"entered_stage"}}`));
  const noParts = await q(set(`{"connector":"hubspot","kind":"snapshot","recipe":{"pipeline_id":"default","parts":[]}}`));
  const badValue = await q(set(`{"connector":"hubspot","kind":"snapshot","recipe":{"pipeline_id":"default","parts":[{"stage_ids":["quoted"],"value":"probability"}]}}`));
  const recorded = await q(
    `delete from public.success_measure_entries where measure_id = ${pick} and week_ending = date '2099-01-02';
     create temp table harness_0259 on commit drop as select ${pick} as id;
     grant select on harness_0259 to service_role;
     {SERVICE}
     select * from public.record_external_pull_scheduled((select id from harness_0259), date '2099-01-02', 'hubspot', 'weekly', 'written', 125000);
     reset role;
     select (select origin from public.success_measure_entries where measure_id = (select id from harness_0259) and week_ending = date '2099-01-02') as origin,
            (select connector from public.external_pull_log where measure_id = (select id from harness_0259) and week_ending = date '2099-01-02' order by created_at desc limit 1) as connector;`
  );
  const ok =
    weekly === '{"n":1}' &&
    snapshot === '{"n":1}' &&
    noStage === "refused by the shape check" &&
    noParts === "refused by the shape check" &&
    badValue === "refused by the shape check" &&
    recorded === '{"origin":"hubspot","connector":"hubspot"}';
  return [
    {
      name: "hubspot recipes · mappings and pulls",
      granted: `weekly by stage: ${weekly} | snapshot, two parts: ${snapshot} | a HubSpot pull records: ${recorded}`,
      withheld: `weekly by stage, no stage: ${noStage} | snapshot, no parts: ${noParts} | a part at an unknown value: ${badValue}`,
      ok,
      detail: ok
        ? "a HubSpot recipe is stored only whole, and a HubSpot pull says where its value came from"
        : weekly !== '{"n":1}'
          ? "THE CONNECTOR IS NOT IN PLACE: a HubSpot mapping cannot be stored (is 0259 applied?)"
          : "the HubSpot recipe check is looser than intended",
    },
  ];
}

// ---- Connections and their secrets in the vault (0257) -----------
//
// A company's connection secrets live in Supabase Vault and are reached
// only through the connection_* functions. Claims, each against one
// case, all as the caller:
//
//   granted   the company's company admin saves a key for it, and reads
//             the connection row (not the secret) back
//   granted   an assigned guide saves one for their company, and so does
//             a portfolio admin a system admin switched on for it
//   withheld  a portfolio admin only assigned to it
//   withheld  a member of the company saves one
//   withheld  the company admin saves one for another company
//   withheld  a member reads the company's connection rows
//   withheld  a signed-in caller reads a secret through connection_secret,
//             or reads vault.decrypted_secrets, or inserts a row directly
//   removed   the company admin removes it, and the vault no longer holds it
//   moved     every Google token in oauth_credentials is in the vault, the
//             refresh token compared inside the database (never printed)
//
// Red before 0257: the functions do not exist, so the granted save errors.
async function connectionVaultProbes(
  run: Runner,
  ids: Identities,
  pending: string
): Promise<GrantProbe[]> {
  const put = (company: string) =>
    `select public.connection_put('${company}', 'hubspot', 'harness-key-0257', '0257', 'harness portal', array['crm.objects.deals.read']) is not null as ok;`;
  // Two portfolio admins assigned to the company admin's company: one a
  // system admin switched on as its admin, one only assigned (0245).
  // Seeded as postgres, which the switch's guard admits like a migration.
  const SWITCHED_PA = "a0257000-0000-4000-8000-0000000000b1";
  const ASSIGNED_PA = "a0257000-0000-4000-8000-0000000000b2";
  const paSeed = [SWITCHED_PA, ASSIGNED_PA]
    .map(
      (id, i) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', null, 'Harness 0257 PA ${i}', 'portfolio_admin', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id, acts_as_company_admin)
values ('${id}', '${ids.companyAdminCompany}', ${i === 0 ? "true" : "false"});`
    )
    .join("\n");
  const ask = async (sub: string, stmt: string, seed = ""): Promise<string> => {
    try {
      const rows = await run<Record<string, unknown>>(asCaller(sub, `${pending}\n${seed}`, stmt));
      return JSON.stringify(rows[0] ?? {});
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/only a company's admins/i.test(msg)) return "refused: not an admin of that company";
      if (/permission denied/i.test(msg)) return "refused by privilege";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 90)}`;
    }
  };
  const visible = (company: string) =>
    `select count(*)::int as n from public.connections where company_id = '${company}' and connector = 'hubspot';`;

  const adminSaves = await ask(ids.companyAdmin, `${put(ids.companyAdminCompany)}\n${visible(ids.companyAdminCompany)}`);
  const guideSaves = await ask(ids.guide, `${put(ids.guideCompany)}\n${visible(ids.guideCompany)}`);
  const memberSaves = await ask(ids.member, put(ids.memberCompany));
  const switchedPaSaves = await ask(SWITCHED_PA, `${put(ids.companyAdminCompany)}\n${visible(ids.companyAdminCompany)}`, paSeed);
  const assignedPaSaves = await ask(ASSIGNED_PA, put(ids.companyAdminCompany), paSeed);
  const adminElsewhere = await ask(ids.companyAdmin, put(ids.otherCompany === ids.companyAdminCompany ? ids.memberCompany : ids.otherCompany));
  const memberReads = await ask(
    ids.member,
    `reset role; select public._connection_put('${ids.memberCompany}', 'hubspot', 'harness-key-0257', '0257', null, '{}', null);
     set local role authenticated; ${visible(ids.memberCompany)}`
  );
  const readsSecret = await ask(ids.companyAdmin, `${put(ids.companyAdminCompany)}\nselect public.connection_secret('${ids.companyAdminCompany}', 'hubspot') is not null as got;`);
  const readsVault = await ask(ids.companyAdmin, `select count(*)::int as n from vault.decrypted_secrets;`);
  const insertsRow = await ask(
    ids.companyAdmin,
    `insert into public.connections (company_id, connector) values ('${ids.companyAdminCompany}', 'hubspot'); select 1 as n;`
  );
  const removed = await ask(
    ids.companyAdmin,
    `${put(ids.companyAdminCompany)}
     create temp table if not exists harness_0257 as select secret_id from public.connections where company_id = '${ids.companyAdminCompany}' and connector = 'hubspot';
     select public.connection_remove('${ids.companyAdminCompany}', 'hubspot');
     reset role;
     select count(*)::int as left from vault.secrets where id in (select secret_id from harness_0257);`
  );

  // The move, as postgres: every Google row is in the vault with the
  // same refresh token. Counts only.
  let moved = "";
  try {
    const [r] = await run<{ rows: number; matched: number }>(
      [
        "begin;",
        pending,
        `select (select count(*)::int from public.oauth_credentials where provider = 'google_drive') as rows,
                (select count(*)::int
                   from public.oauth_credentials o
                   join public.connections c on c.company_id = o.company_id and c.connector = 'google'
                   join vault.decrypted_secrets ds on ds.id = c.secret_id
                  where o.provider = 'google_drive'
                    -- Only a Google secret is JSON: a HubSpot key in the vault
                    -- (Geo-Sci's on dev, 2026-10-03) is a bare string, and
                    -- casting it failed this probe.
                    and case when c.connector = 'google' and left(btrim(ds.decrypted_secret), 1) = '{'
                             then (ds.decrypted_secret::jsonb ->> 'refresh_token') end = o.refresh_token) as matched;`,
        "rollback;",
      ].join("\n")
    );
    moved = `${r?.matched ?? "?"} of ${r?.rows ?? "?"}`;
  } catch (err) {
    moved = `ERROR: ${unwrapDbError(err instanceof Error ? err.message : String(err)).slice(0, 80)}`;
  }
  const [movedOf, movedRows] = moved.split(" of ");

  const ok =
    adminSaves === '{"n":1}' &&
    guideSaves === '{"n":1}' &&
    switchedPaSaves === '{"n":1}' &&
    memberSaves === "refused: not an admin of that company" &&
    assignedPaSaves === "refused: not an admin of that company" &&
    adminElsewhere === "refused: not an admin of that company" &&
    memberReads === '{"n":0}' &&
    readsSecret === "refused by privilege" &&
    readsVault === "refused by privilege" &&
    insertsRow === "refused by privilege" &&
    removed === '{"left":0}' &&
    movedRows !== undefined &&
    movedOf === movedRows;

  return [
    {
      name: "connections · secrets in the vault",
      granted:
        `company admin saves and sees the row: ${adminSaves} | assigned guide: ${guideSaves} | ` +
        `portfolio admin switched on for the company: ${switchedPaSaves} | ` +
        `removed, secrets left in the vault: ${removed} | Google tokens moved in, refresh token matching: ${moved}`,
      withheld:
        `member saves: ${memberSaves} | portfolio admin only assigned: ${assignedPaSaves} | ` +
        `company admin, another company: ${adminElsewhere} | ` +
        `member reads the rows: ${memberReads} | signed-in caller reads a secret: ${readsSecret} | ` +
        `reads the vault: ${readsVault} | inserts a row directly: ${insertsRow}`,
      ok,
      detail: ok
        ? "a company's admins save and remove its secrets through the functions; nobody signed in reads one; every Google token is in the vault"
        : adminSaves.startsWith("ERROR") || adminSaves.startsWith("refused")
          ? "THE GRANT DOES NOT WORK: a company admin cannot save a secret (is 0257 applied?)"
          : "the vault is wider than intended, or the move is incomplete",
    },
  ];
}

// ---- The plain-text Google tokens cleared (0260) -----------------
//
// 0260 deletes oauth_credentials, but only when every row's company
// has a Google refresh token in the vault. Its file is replayed here
// as postgres on every run, before or after it lands (it is safe to
// run twice), so the guard stays proven:
//
//   cleared   a row whose company has a Google secret in the vault is
//             deleted, and the vault secret stays
//   refused   a row whose company has none stops the migration, and
//             the row is still there
//
// Red before 0260: the replayed file deletes nothing, so the cleared
// row is still there.
async function oauthPlaintextProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const file = readFileSync("supabase/migrations/0260_clear_oauth_plaintext.sql", "utf8");
  const company = ids.companyAdminCompany;
  const row = `delete from public.oauth_credentials where company_id = '${company}';
insert into public.oauth_credentials (provider, company_id, account_email, refresh_token)
values ('google_drive', '${company}', 'harness-0260@example.invalid', 'harness-0260-token');`;
  const left = `select (select count(*)::int from public.oauth_credentials where company_id = '${company}') as rows,
       (select count(*)::int from public.connections where company_id = '${company}' and connector = 'google' and secret_id is not null) as vault;`;
  const attempt = async (setup: string): Promise<string> => {
    try {
      const rows = await run<Record<string, unknown>>(["begin;", pending, setup, file, left, "rollback;"].join("\n"));
      return JSON.stringify(rows[0] ?? {});
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/nothing was cleared/i.test(msg)) return "refused: not in the vault";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 90)}`;
    }
  };
  const cleared = await attempt(
    `select public._connection_put('${company}', 'google', '{"refresh_token":"harness-0260-token"}', null, 'harness-0260@example.invalid', '{}', null);
${row}`
  );
  const refused = await attempt(`delete from public.connections where company_id = '${company}' and connector = 'google';
${row}`);
  const ok = cleared === '{"rows":0,"vault":1}' && refused === "refused: not in the vault";
  return [
    {
      name: "google tokens · plain text cleared",
      granted: `a company with its token in the vault, rows left and vault secrets: ${cleared}`,
      withheld: `a company with no token in the vault: ${refused}`,
      ok,
      detail: ok
        ? "0260 deletes a plain-text token only where the vault holds the company's Google refresh token"
        : cleared.startsWith('{"rows":1')
          ? "0260 DOES NOT CLEAR: the plain-text row is still there"
          : "0260's guard does not stop on a company missing from the vault",
    },
  ];
}

// ---- The Coach button for everyone (0261) ------------------------
//
// Anyone in a company starts a coaching conversation about anyone else
// in it; so do an assigned guide and a portfolio admin switched on as
// the company's admin. Each case inserts the row the app's action
// inserts, under the caller's session, and is rolled back.
//
//   granted   a team member about a colleague who does not report to
//             them; an assigned guide; a switched-on portfolio admin
//   withheld  a team member about someone in another company; a company
//             admin filing someone from another company under their own
//             company (the subject must be in the row's company); a
//             portfolio admin only assigned; a team member about
//             themselves
//
// Red before 0261: the team member is refused, and the company admin's
// forged row is admitted.
async function coachForEveryoneProbes(run: Runner, ids: Identities, pending: string): Promise<GrantProbe[]> {
  const SWITCHED_PA = "a0261000-0000-4000-8000-0000000000b1";
  const ASSIGNED_PA = "a0261000-0000-4000-8000-0000000000b2";
  const paSeed = [SWITCHED_PA, ASSIGNED_PA]
    .map(
      (id, i) => `
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${id}@example.invalid', '', now(), now(), now());
insert into public.profiles (id, company_id, full_name, role, status)
values ('${id}', null, 'Harness 0261 PA ${i}', 'portfolio_admin', 'active');
insert into public.portfolio_assignments (portfolio_admin_id, company_id, acts_as_company_admin)
values ('${id}', '${ids.companyAdminCompany}', ${i === 0 ? "true" : "false"});`
    )
    .join("\n");

  const [fx] = await run<{ colleague: string | null; stranger: string | null; stranger_company: string | null; guide_subject: string | null; admin_subject: string | null }>(
    `select
       (select id from public.profiles where company_id = '${ids.memberCompany}' and id <> '${ids.member}'
          and reports_to is distinct from '${ids.member}' order by id limit 1) as colleague,
       (select id from public.profiles where company_id is not null
          and company_id <> '${ids.memberCompany}' and company_id <> '${ids.companyAdminCompany}' order by id limit 1) as stranger,
       (select company_id from public.profiles where company_id is not null
          and company_id <> '${ids.memberCompany}' and company_id <> '${ids.companyAdminCompany}' order by id limit 1) as stranger_company,
       (select id from public.profiles where company_id = '${ids.guideCompany}' and id <> '${ids.guide}' order by id limit 1) as guide_subject,
       (select id from public.profiles where company_id = '${ids.companyAdminCompany}' and id <> '${ids.companyAdmin}' order by id limit 1) as admin_subject;`
  );
  const missing = Object.entries(fx ?? {}).filter(([, v]) => !v).map(([k]) => k);
  if (!fx || missing.length) {
    return [
      {
        name: "coach · anyone in the company",
        granted: "not attempted",
        withheld: "not attempted",
        ok: false,
        detail: `NOT PROVEN: the clone could not supply ${missing.join(", ") || "its fixtures"}`,
      },
    ];
  }

  const start = (sub: string, company: string, subject: string, seed = "") =>
    asCaller(
      sub,
      `${pending}\n${seed}`,
      `with i as (
         insert into public.coaching_conversations (company_id, subject_profile_id, created_by, title, context_kind, mode)
         values ('${company}', '${subject}', '${sub}', 'harness 0261', 'execution', 'about')
         returning 1)
       select count(*)::int as n from i;`
    );
  const ask = async (sql: string): Promise<string> => {
    try {
      const rows = await run<Record<string, unknown>>(sql);
      return JSON.stringify(rows[0] ?? {});
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/row-level security/i.test(msg)) return "refused by RLS";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 90)}`;
    }
  };

  const memberColleague = await ask(start(ids.member, ids.memberCompany, fx.colleague!));
  const guide = await ask(start(ids.guide, ids.guideCompany, fx.guide_subject!));
  const switchedPa = await ask(start(SWITCHED_PA, ids.companyAdminCompany, fx.admin_subject!, paSeed));
  const memberStranger = await ask(start(ids.member, fx.stranger_company!, fx.stranger!));
  const adminForged = await ask(start(ids.companyAdmin, ids.companyAdminCompany, fx.stranger!));
  const assignedPa = await ask(start(ASSIGNED_PA, ids.companyAdminCompany, fx.admin_subject!, paSeed));
  const memberSelf = await ask(start(ids.member, ids.memberCompany, ids.member));

  const one = '{"n":1}';
  const refused = "refused by RLS";
  const ok =
    memberColleague === one &&
    guide === one &&
    switchedPa === one &&
    memberStranger === refused &&
    adminForged === refused &&
    assignedPa === refused &&
    memberSelf === refused;

  return [
    {
      name: "coach · anyone in the company",
      granted:
        `team member about a colleague: ${memberColleague} | assigned guide: ${guide} | ` +
        `portfolio admin switched on for the company: ${switchedPa}`,
      withheld:
        `team member about someone in another company: ${memberStranger} | ` +
        `company admin filing someone from another company under its own: ${adminForged} | ` +
        `portfolio admin only assigned: ${assignedPa} | team member about themselves: ${memberSelf}`,
      ok,
      detail: ok
        ? "anyone in a company, an assigned guide or a switched-on portfolio admin starts a conversation about someone else in it, and nobody files one about a person outside the row's company"
        : memberColleague !== one
          ? "THE GRANT DOES NOT WORK: a team member cannot coach about a colleague (is 0261 applied?)"
          : "the rule is wider than intended",
    },
  ];
}

// ---- A commitment saved from Aimee's draft, once (0255) ----------
//
// The leader saves the draft card's commitment under their own session
// through the ordinary insert rules. 0255 adds the message it came from,
// and three refusals:
//
//   once        a second commitment from the same message (unique)
//   whose       a message in a conversation somebody else started
//   which       a message that is not Aimee's (the leader's own turn)
//
// Granted: the member saves from Aimee's message in their own
// conversation. Red before 0255: the column does not exist, so the
// granted insert errors and the probe fails (E5).
async function commitmentFromAimeeProbes(
  run: Runner,
  ids: Identities,
  pending: string
): Promise<GrantProbe[]> {
  const mine = "a0255000-0000-4000-8000-000000000001";
  const theirs = "a0255000-0000-4000-8000-000000000002";
  const aimee = "a0255000-0000-4000-8000-0000000000a1";
  const myTurn = "a0255000-0000-4000-8000-0000000000a2";
  const theirAimee = "a0255000-0000-4000-8000-0000000000a3";
  const setup = `${pending}
insert into public.coaching_conversations (id, company_id, created_by, title, mode)
values ('${mine}', '${ids.memberCompany}', '${ids.member}', 'harness 0255 mine', 'general'),
       ('${theirs}', '${ids.memberCompany}', '${ids.companyAdmin}', 'harness 0255 theirs', 'general');
insert into public.coaching_messages (id, conversation_id, created_by, role, content)
values ('${aimee}', '${mine}', '${ids.member}', 'assistant', 'the draft'),
       ('${myTurn}', '${mine}', '${ids.member}', 'user', 'yes, draft it'),
       ('${theirAimee}', '${theirs}', '${ids.companyAdmin}', 'assistant', 'their draft');`;
  const save = (message: string) => `insert into public.commitments
      (company_id, owner_id, description, week_ending, due_date, status, coaching_message_id)
    values ('${ids.memberCompany}', '${ids.member}', 'harness 0255', current_date + 7, current_date + 7, 'open', '${message}');`;
  const count = `select count(*)::int as n from public.commitments where description = 'harness 0255';`;
  const ask = async (stmt: string): Promise<string> => {
    try {
      const [row] = await run<{ n: number }>(asCaller(ids.member, setup, `${stmt}\n${count}`));
      return String(row?.n ?? "no row");
    } catch (err) {
      const msg = unwrapDbError(err instanceof Error ? err.message : String(err));
      if (/duplicate key|unique/i.test(msg)) return "refused: already saved";
      if (/your own Aimee conversation/i.test(msg)) return "refused: not your Aimee message";
      return `ERROR: ${msg.replace(/\s+/g, " ").slice(0, 90)}`;
    }
  };
  const granted = await ask(save(aimee));
  const twice = await ask(`${save(aimee)}\n${save(aimee)}`);
  const notMine = await ask(save(theirAimee));
  const notAimee = await ask(save(myTurn));
  const ok =
    granted === "1" &&
    twice === "refused: already saved" &&
    notMine === "refused: not your Aimee message" &&
    notAimee === "refused: not your Aimee message";
  return [
    {
      name: "commitment from Aimee's draft · owner, once",
      granted: `member saves from Aimee's message in their own conversation: ${granted} (want 1)`,
      withheld:
        `the same message twice: ${twice} | ` +
        `a message in a conversation another person started: ${notMine} | ` +
        `the member's own turn rather than Aimee's: ${notAimee}`,
      ok,
      detail: ok
        ? "the leader saves their draft once, only from Aimee's message in a conversation they started"
        : granted.startsWith("ERROR") || granted !== "1"
          ? "THE SAVE DOES NOT WORK: the member cannot save from their own draft (is 0255 applied?)"
          : "the save is wider than intended",
    },
  ];
}

async function portfolioProbes(
  run: Runner,
  ids: Identities,
  pending: string
): Promise<GrantProbe[]> {
  const probes: GrantProbe[] = [];

  // Two companies that actually hold content, chosen in SQL so the
  // case survives a clone refresh. "Reads company A and company B" is
  // only a claim about instance-wide reach if A and B are different
  // tenants and both have something to read.
  const [fx] = await run<PortfolioFixtures>(`
    with ranked as (
      select company_id, count(*)::int as n
        from public.commitments
       where company_id is not null
       group by company_id
       order by count(*) desc
       limit 2
    )
    select
      (select company_id from ranked offset 0 limit 1) as company_a,
      (select company_id from ranked offset 1 limit 1) as company_b,
      (select p.id from public.profiles p
        where p.role = 'company_admin' and p.status = 'active'
          and p.company_id = (select company_id from ranked offset 0 limit 1)
        limit 1) as admin_a,
      (select id from public.profiles
        where role = 'system_admin' and status = 'active' limit 1) as sysadmin,
      (select feature from public.company_features
        where company_id = (select company_id from ranked offset 0 limit 1)
        limit 1) as feature_a,
      -- A name no company holds, not one picked from the catalogue.
      -- The catalogue's candidates ran out: the fixture company has
      -- every optional one on the dev clone, and since 0346 Classroom
      -- is on everywhere. company_features.feature has no CHECK, and
      -- the insert is rolled back.
      'harness_spare_feature'::text as spare_feature;`);

  const missing = Object.entries(fx ?? {})
    .filter(([, v]) => v === null || v === undefined)
    .map(([k]) => k);
  if (!fx || missing.length > 0) {
    probes.push({
      name: "portfolio_admin fixtures",
      granted: "not attempted",
      withheld: "not attempted",
      ok: false,
      detail: `NOT PROVEN: the clone could not supply ${missing.join(", ")}`,
    });
    return probes;
  }

  const A = fx.company_a as string;
  const B = fx.company_b as string;

  // Every probe shares the same setup: the batch's migrations, then
  // the fixture, all as postgres before the role switch.
  const setup = `${pending}\n${portfolioFixture()}`;

  // On a schema without 0190 the role is not in profiles_role_check,
  // so the fixture itself bounces. Say that once, rather than running
  // eight probes that all fail for the same reason and read like
  // eight findings. This is what every F8 regression run sees.
  try {
    await run(asCaller(PA_UUID, setup, "select 1 as ok;"));
  } catch {
    return [
      {
        name: "portfolio_admin probes",
        granted: "not attempted",
        withheld: "not attempted",
        ok: true,
        detail:
          "not applicable: portfolio_admin is not on this schema " +
          "(run with --pending 0190_portfolio_admin_role.sql)",
      },
    ];
  }
  const attempt = async (sql: string, sub: string = PA_UUID): Promise<WriteOutcome> => {
    try {
      return describeOutcome(await run<Record<string, unknown>>(asCaller(sub, setup, sql)));
    } catch (err) {
      return describeOutcome(null, err);
    }
  };

  const numbers = async (
    sql: string,
    sub: string = PA_UUID
  ): Promise<Record<string, number> | string> => {
    try {
      const rows = await run<Record<string, number>>(asCaller(sub, setup, sql));
      return rows?.[0] ?? {};
    } catch (err) {
      return describeOutcome(null, err);
    }
  };

  // ---- 1. Instance-wide read, with the denied set beside it ----
  //
  // Two tenants, nonzero on both, is the claim. The third number is
  // what makes it mean something: a role that could see everything
  // would also see the rows that belong to no tenant, and this one
  // must not. Measured in the same statement so all three describe
  // one caller at one moment.
  const reads = await numbers(`
    select
      (select count(*)::int from public.commitments where company_id = '${A}') as a_commitments,
      (select count(*)::int from public.commitments where company_id = '${B}') as b_commitments,
      (select count(*)::int from public.priorities where company_id = '${B}') as b_priorities,
      (select count(*)::int from public.companies) as companies_seen,
      (select count(*)::int from public.coaching_conversations) as coaching_denied,
      (select count(*)::int from public.profiles
        where company_id is null and id <> (select auth.uid())) as companyless_denied,
      (select count(*)::int from public.profiles
        where company_id is null and id = (select auth.uid())) as own_row;`);
  if (typeof reads === "string") {
    probes.push({
      name: "portfolio read · two tenants",
      granted: `reads: ${reads}`,
      withheld: "not reached",
      ok: false,
      detail: "THE READ FAILED OUTRIGHT",
    });
  } else {
    const ok =
      reads.a_commitments > 0 &&
      reads.b_commitments > 0 &&
      reads.b_priorities > 0 &&
      reads.companies_seen > 1 &&
      reads.coaching_denied === 0 &&
      reads.companyless_denied === 0 &&
      // The self-row carve-out, the same shape batch 6f established.
      // Everyone may read their own profile through profiles_select's
      // `auth.uid() = id` branch, so a company-less caller sees
      // exactly one company-less row: theirs. Hazard 1 is about a
      // caller with no company matching OTHER rows with no company
      // through the tenant predicate, so the own row is excluded and
      // its presence is asserted rather than ignored — a zero here
      // would mean the caller cannot see themselves, which is a
      // different bug wearing the same number.
      reads.own_row === 1;
    probes.push({
      name: "portfolio read · two tenants",
      granted:
        `company A commitments: ${reads.a_commitments} | company B commitments: ` +
        `${reads.b_commitments} | company B priorities: ${reads.b_priorities} | ` +
        `companies visible: ${reads.companies_seen}`,
      withheld:
        `private coaching conversations: ${reads.coaching_denied} | ` +
        `other company-less profiles: ${reads.companyless_denied} ` +
        `(own row visible: ${reads.own_row})`,
      ok,
      detail: ok
        ? "reads content across tenants, and not the two sets the role is denied"
        : reads.coaching_denied > 0 || reads.companyless_denied > 0
          ? "THE READ IS TOO WIDE: it reaches a set 0191 deliberately omits"
          : "NOT PROVEN: a tenant the role should read came back empty",
    });
  }

  // ---- 2. Unrouted meetings: hazard 1's exact shape ------------
  //
  // A caller with no company, a row with no company. The row is
  // SEEDED rather than looked for: a clone with no unrouted meeting
  // would report zero and that zero would prove nothing. The control
  // is a system_admin in the same transaction seeing the same row,
  // which is what turns the portfolio_admin's zero into a denial
  // rather than an empty table.
  const seedUnrouted = `
insert into public.meetings
  (company_id, provider_file_id, file_name, content_hash, transcript_text, status)
values (null, 'harness-unrouted', 'harness-unrouted.txt',
        'harness-unrouted-hash', 'unrouted probe', 'unrouted');`;
  const unroutedSetup = `${setup}\n${seedUnrouted}`;
  const countUnrouted =
    "select count(*)::int as n from public.meetings where company_id is null;";
  let paUnrouted = "error";
  let sysUnrouted = "error";
  try {
    const r = await run<{ n: number }>(
      asCaller(PA_UUID, unroutedSetup, countUnrouted)
    );
    paUnrouted = String(r?.[0]?.n ?? "?");
  } catch (err) {
    paUnrouted = describeOutcome(null, err);
  }
  try {
    const r = await run<{ n: number }>(
      asCaller(fx.sysadmin as string, unroutedSetup, countUnrouted)
    );
    sysUnrouted = String(r?.[0]?.n ?? "?");
  } catch (err) {
    sysUnrouted = describeOutcome(null, err);
  }
  const unroutedOk = paUnrouted === "0" && Number(sysUnrouted) > 0;
  probes.push({
    name: "portfolio read · unrouted meetings",
    granted: `control, system_admin sees the seeded unrouted row: ${sysUnrouted}`,
    withheld: `portfolio_admin sees unrouted meetings: ${paUnrouted}`,
    ok: unroutedOk,
    detail: unroutedOk
      ? "a row belonging to no tenant is not in this role's instance"
      : Number(sysUnrouted) <= 0
        ? "NOT PROVEN: the control could not see the seeded row either"
        : "HAZARD 1: the role sees rows that belong to no company",
  });

  // ---- 3. No content writes, with a control that succeeds -----
  //
  // Two shapes, because RLS refuses them differently: an UPDATE with
  // no matching row returns zero, an INSERT that fails WITH CHECK
  // raises 42501. A probe that only tried one would call the other a
  // pass by never meeting it.
  const updateCommitment =
    `update public.commitments set description = description ` +
    `where company_id = '${A}' returning id;`;
  const paUpdate = await attempt(updateCommitment);
  const controlUpdate = await attempt(updateCommitment, fx.admin_a as string);
  const paInsert = await attempt(
    `insert into public.priorities (company_id, title, status) ` +
      `values ('${A}', 'harness probe', 'open') returning id;`
  );
  const contentOk =
    paUpdate.startsWith("0 rows") &&
    controlUpdate.includes("row(s) written") &&
    !paInsert.includes("row(s) written");
  probes.push({
    name: "portfolio write · content refused",
    granted: `control, company_admin updates the same rows: ${controlUpdate}`,
    withheld: `update commitments: ${paUpdate} | insert priority: ${paInsert}`,
    ok: contentOk,
    detail: contentOk
      ? "reads the content and cannot write it, on a table where another caller can"
      : !controlUpdate.includes("row(s) written")
        ? "NOT PROVEN: the control could not write either, so the refusal proves nothing"
        : "THE ROLE CAN WRITE CONTENT",
  });

  // ---- 4. Create a company, roots and all ---------------------
  //
  // Creating a company is only useful if the company is usable
  // afterwards, and that means chart roots and an opening quarter —
  // rows in `functions` and `quarters`, which are content tables this
  // role has no write policy on. seed_company_roots is what makes
  // both sentences true at once, so the probe asserts the seeded rows
  // rather than just the company row.
  // Three statements in one rolled-back transaction, not one CTE.
  // seed_company_roots writes rows; a data-modifying function called
  // from a CTE is not guaranteed to run, and the first version of
  // this probe reported "chart roots seeded: 0" for that reason —
  // which read as a broken grant and was a broken probe.
  const created = await numbers(`
    insert into public.companies (name, timezone)
    values ('Harness Portfolio Co', 'UTC');
    select public.seed_company_roots(
      (select id from public.companies where name = 'Harness Portfolio Co'));
    select
      (select count(*)::int from public.companies
        where name = 'Harness Portfolio Co') as company_rows,
      (select count(*)::int from public.functions where company_id =
        (select id from public.companies where name = 'Harness Portfolio Co'))
        as functions_seeded,
      (select count(*)::int from public.quarters where company_id =
        (select id from public.companies where name = 'Harness Portfolio Co'))
        as quarters_seeded;`);
  if (typeof created === "string") {
    probes.push({
      name: "portfolio write · create a company",
      granted: `create: ${created}`,
      withheld: "not reached",
      ok: false,
      detail: "THE GRANT DOES NOT WORK: the role cannot create a company",
    });
  } else {
    // All three, not just the company row. A company with no chart
    // roots cannot open its org chart, so "created a company" that
    // stops at the companies table is a grant that produces a broken
    // tenant — and it is exactly what would happen if
    // seed_company_roots refused this caller.
    const ok =
      created.company_rows === 1 &&
      created.functions_seeded === 2 &&
      created.quarters_seeded === 1;
    probes.push({
      name: "portfolio write · create a company",
      granted:
        `companies inserted: ${created.company_rows} | chart roots seeded: ` +
        `${created.functions_seeded} | opening quarter: ${created.quarters_seeded}`,
      withheld: "direct writes to functions and quarters, proved above",
      ok,
      detail: ok
        ? "creates a usable company without holding a write policy on either content table"
        : "THE GRANT DOES NOT WORK: the role cannot create a company",
    });
  }

  // ---- 5. Feature flags ---------------------------------------
  const featureOn = await attempt(
    `insert into public.company_features (company_id, feature) ` +
      `values ('${A}', '${fx.spare_feature}') returning company_id;`
  );
  const featureOff = await attempt(
    `delete from public.company_features where company_id = '${A}' ` +
      `and feature = '${fx.feature_a}' returning company_id;`
  );
  // The withheld half for this one is the entitlement HISTORY: the
  // role may read it (0190) and must not be able to edit it, or
  // "who turned this off" becomes editable by whoever turned it off.
  const historyRead = await numbers(
    `select count(*)::int as n from public.company_feature_events where company_id = '${A}';`
  );
  const historyForge = await attempt(
    `insert into public.company_feature_events (company_id, feature, action) ` +
      `values ('${A}', 'forged', 'enabled') returning id;`
  );
  const featureOk =
    featureOn.includes("row(s) written") &&
    featureOff.includes("row(s) written") &&
    typeof historyRead !== "string" &&
    historyRead.n > 0 &&
    !historyForge.includes("row(s) written");
  probes.push({
    name: "portfolio write · feature flags",
    granted:
      `enable: ${featureOn} | disable: ${featureOff} | entitlement history read: ` +
      `${typeof historyRead === "string" ? historyRead : historyRead.n} events`,
    withheld: `hand-written entitlement event: ${historyForge}`,
    ok: featureOk,
    detail: featureOk
      ? "manages packaging, reads the history of it, cannot rewrite that history"
      : "the feature grant or the entitlement-history boundary is wrong",
  });

  // ---- 6. Invite into company roles, and the ceiling ----------
  //
  // THE CEILING IS THE POINT. A role that can staff a company and
  // also mint another of itself has no ceiling at all — the first
  // portfolio_admin would be the last decision anybody made about who
  // holds the role. Both forbidden roles are tried, not one: they
  // fail through the same clause, but a clause can be edited to name
  // only one of them.
  const invite = (slot: number, role: string, company: string | null) =>
    `insert into public.profiles (id, company_id, full_name, role, status) ` +
    `values ('${INVITEE_UUIDS[slot]}', ` +
    `${company === null ? "null" : `'${company}'`}, ` +
    `'Harness Invitee ${slot}', '${role}', 'pending') returning id;`;

  const invited = await attempt(invite(0, "company_admin", A));
  const invitedMember = await attempt(invite(1, "team_member", A));
  // Both forbidden roles, each tried twice over: once with a company
  // (the policy's role clause refuses it) and the platform shape they
  // would actually want, with no company at all (the company_id
  // clause refuses that). A ceiling with one door checked is a
  // ceiling with one door.
  const mintedPortfolio = await attempt(invite(2, "portfolio_admin", A));
  const mintedSysadmin = await attempt(invite(3, "system_admin", A));
  const mintedCompanyless = await attempt(invite(2, "portfolio_admin", null));
  const inviteOk =
    invited.includes("row(s) written") &&
    invitedMember.includes("row(s) written") &&
    !mintedPortfolio.includes("row(s) written") &&
    !mintedSysadmin.includes("row(s) written") &&
    !mintedCompanyless.includes("row(s) written");
  probes.push({
    name: "portfolio write · invite, and the ceiling",
    granted: `company_admin: ${invited} | team_member: ${invitedMember}`,
    withheld:
      `portfolio_admin in a company: ${mintedPortfolio} | system_admin: ` +
      `${mintedSysadmin} | portfolio_admin with no company: ${mintedCompanyless}`,
    ok: inviteOk,
    detail: inviteOk
      ? "staffs a company and cannot mint a platform role"
      : !invited.includes("row(s) written")
        ? "THE GRANT DOES NOT WORK: the role cannot invite a company admin"
        : "ESCALATION: the role can mint a platform role",
  });

  // ---- 7. Archive yes, delete no ------------------------------
  //
  // Three refusals against one grant, because "cannot delete" has
  // three doors: the DELETE statement, the soft-delete column, and
  // the settings columns that are not on the allowlist. The column
  // guard answers the last two by raising; RLS answers the first with
  // a zero.
  const archived = await attempt(
    `update public.companies set status = 'archived' where id = '${A}' returning id;`
  );
  const softDeleted = await attempt(
    `update public.companies set deleted_at = now() where id = '${A}' returning id;`
  );
  const hardDeleted = await attempt(
    `delete from public.companies where id = '${A}' returning id;`
  );
  const settingsOk = await attempt(
    `update public.companies set timezone = 'UTC', industry = 'Harness' ` +
      `where id = '${A}' returning id;`
  );
  const archiveOk =
    archived.includes("row(s) written") &&
    settingsOk.includes("row(s) written") &&
    softDeleted === "refused by the column guard" &&
    hardDeleted.startsWith("0 rows");
  probes.push({
    name: "portfolio write · archive yes, delete no",
    granted: `archive: ${archived} | settings: ${settingsOk}`,
    withheld: `set deleted_at: ${softDeleted} | DELETE: ${hardDeleted}`,
    ok: archiveOk,
    detail: archiveOk
      ? "archives and edits settings; cannot soft-delete and cannot delete"
      : !archived.includes("row(s) written")
        ? "THE GRANT DOES NOT WORK: the role cannot archive"
        : "THE ROLE CAN REMOVE A COMPANY",
  });

  // ---- 8. The accountability layer ----------------------------
  //
  // The table that stands in for the grant table this role does not
  // have. It has to be writable by the actor (the action layer writes
  // it), unforgeable against anybody else, and invisible to the
  // subject — a log whose subject can enumerate it is a log whose
  // subject knows what was recorded.
  // NO `returning id`, and that omission is a finding rather than a
  // style choice. Postgres applies the SELECT policy to an INSERT's
  // RETURNING clause, and this table has no SELECT policy for this
  // role — by design. So `insert ... returning` is refused with the
  // same 42501 a WITH CHECK violation gives, and the first version of
  // this probe read that as "the actor cannot write its own event".
  // The row lands; it is the reading back that does not.
  //
  // The app is unaffected: recordPortfolioEvent calls .insert()
  // without .select(), which sends no RETURNING.
  //
  // So the write is made as the caller and counted afterwards as
  // postgres, in the same transaction, which rolls back with it.
  const audit = await numbers(`
    insert into public.portfolio_admin_events (actor_id, action, company_id)
    values ('${PA_UUID}', 'scoped_in', '${A}');
    select count(*)::int as own_read from public.portfolio_admin_events;
    set local role postgres;
    select
      (select count(*)::int from public.portfolio_admin_events
        where actor_id = '${PA_UUID}') as landed,
      (select count(*)::int from public.portfolio_admin_events
        where actor_id = '${PA_UUID}' and action = 'scoped_in') as landed_scoped;`);
  // The read-back as the caller, measured on its own so the count
  // above cannot be confused with it.
  const readOwn = await numbers(
    "select count(*)::int as n from public.portfolio_admin_events;"
  );
  const forgedEvent = await attempt(
    `insert into public.portfolio_admin_events (actor_id, action, company_id) ` +
      `values ('${fx.sysadmin}', 'scoped_in', '${A}');`
  );
  const landed = typeof audit === "string" ? -1 : audit.landed;
  const ownEvent = landed === 1 ? "1 row(s) written" : `landed: ${landed}`;
  const auditOk =
    landed === 1 &&
    !forgedEvent.includes("row(s) written") &&
    forgedEvent !== "0 rows (refused by RLS)" &&
    typeof readOwn !== "string" &&
    readOwn.n === 0;
  probes.push({
    name: "portfolio audit · write own, read none",
    granted: `own scope-in event: ${ownEvent}`,
    withheld:
      `event naming somebody else: ${forgedEvent} | own events read back: ` +
      `${typeof readOwn === "string" ? readOwn : readOwn.n}`,
    ok: auditOk,
    detail: auditOk
      ? "records itself, cannot record anybody else, and cannot read the record"
      : !ownEvent.includes("row(s) written")
        ? "THE AUDIT LAYER DOES NOT WORK: the actor cannot write its own event"
        : "the audit layer is forgeable or readable by its subject",
  });

  return probes;
}

export function parseArgs(argv: string[]): {
  only: string | null;
  explain: boolean;
  batch: string | null;
  pending: string | null;
} {
  let only: string | null = null;
  let explain = false;
  let batch: string | null = null;
  let pending: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--case") {
      only = argv[i + 1] ?? null;
      i += 1;
      if (!only) fail("--case needs a name.");
    } else if (argv[i] === "--explain") {
      explain = true;
    } else if (argv[i] === "--batch") {
      batch = argv[i + 1] ?? null;
      i += 1;
      if (!batch) fail("--batch needs a number.");
      if (!findBatch(batch)) {
        fail(
          `No batch "${batch}". Known: ${BATCHES.map((b) => b.n).join(", ")}. ` +
            `A batch is added to BATCHES in this file when its PR is written.`
        );
      }
    } else if (argv[i] === "--pending") {
      pending = argv[i + 1] ?? null;
      i += 1;
      if (!pending) fail("--pending needs a migration filename.");
      // Comma-separated and applied in the order given. A migration
      // usually depends on the one before it — 0176's policies call
      // helpers 0175 creates — and a clone that is behind the fleet
      // has neither, so probing an undeployed grant means applying
      // the whole pending run, not just its last file.
      if (pending.split(",").some((f) => !f.trim().endsWith(".sql"))) {
        fail("--pending takes .sql filenames, comma-separated, in apply order.");
      }
    } else {
      fail(
        `Unknown option "${argv[i]}". Options: --case <name>, --explain, ` +
          `--batch <n>, --pending <migration.sql>.`
      );
    }
  }
  return { only, explain, batch, pending };
}

async function main(): Promise<void> {
  const { only, explain, batch, pending } = parseArgs(process.argv.slice(2));
  const target = resolveTarget(process.env);
  const token = process.env.SUPABASE_MANAGEMENT_TOKEN;
  if (!token) {
    fail(
      "SUPABASE_MANAGEMENT_TOKEN is not set. It lives in .env.provisioning. " +
        "See .env.provisioning.example."
    );
  }

  const mgmt = createManagementClient({ token });

  // The Management API rate-limits, and the write probes roughly
  // doubled the query count per batch. A 429 is a pause, not a
  // result: retrying it is the difference between a harness that
  // reports on the policies and one that reports on how fast it was
  // asked. Only 429 is retried — every other failure is an answer.
  const run: Runner = async (sql) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await mgmt.runQuery(target, sql);
      } catch (error) {
        const status = (error as { status?: number }).status;
        // A 429 is a pause. So is a dropped connection: the query
        // never reached a database, so there is no answer to report,
        // and failing the batch on one would make the harness a
        // measure of the network.
        // A 502, 503 or 504 is the Management API's own gateway giving
        // up, also before any database answered (seen 2026-11-27,
        // twice in a row after a full run's rate limiting).
        const transient =
          status === 429 || status === 502 || status === 503 || status === 504 ||
          /fetch failed|ETIMEDOUT|ECONNRESET/i.test(String(error));
        if (!transient || attempt >= 6) throw error;
        // Exponential, capped. The limit is a sustained-rate cap, so
        // a few seconds is not enough once a day's runs have spent
        // the budget.
        const waitMs = Math.min(5000 * 2 ** attempt, 60000);
        console.log(`  (rate limited, waiting ${waitMs / 1000}s)`);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  };

  // --pending applies a migration that is written but not yet
  // deployed inside every probe transaction, so a PR can show its
  // grant working before the migration lands anywhere. Without it the
  // probes read the live schema, which is what makes them a standing
  // guard: they go red if a policy is reverted, and red on a clone
  // that is behind the fleet.
  const pendingSql = pending
    ? pending
        .split(",")
        .map((f) => readFileSync(`supabase/migrations/${f.trim()}`, "utf8"))
        .join("\n")
    : "";

  console.log("");
  console.log(`  RLS hazard harness against ${target} (dev clone)`);
  console.log("  Every case runs inside a transaction that is rolled back.");

  // Where the clone stands, on every invocation.
  const localMigrations = readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort();
  let cloneHead: string | null = null;
  try {
    const [row] = await run<{ head: string | null }>(
      "select max(version) as head from supabase_migrations.schema_migrations;"
    );
    cloneHead = row?.head ?? null;
  } catch {
    // No migration history at all. migrate:dev refuses to push to a
    // database in that state, so say so and let it.
    cloneHead = null;
  }
  const pendingVersions = pending ? pending.split(",") : [];
  const lag = cloneLag({ cloneHead, localMigrations, pending: pendingVersions });
  console.log(
    `  Clone at ${cloneHead ?? "no migration history"}, repo at ${lag.newest ?? "none"}` +
      (lag.behind.length > 0 ? ` — BEHIND by ${lag.behind.length}` : " — current") +
      (pendingVersions.length > 0
        ? ` (${pendingVersions.length} applied per-transaction by --pending)`
        : "")
  );

  const ids = await loadIdentities(run);
  const cases = [
    ["hazard-1", hazard1],
    ["hazard-2", hazard2],
    ["hazard-3", hazard3],
    ["coach-history-reads", coachHistoryReads],
    ["coach-memory-about-mode", coachMemoryAboutMode],
    // Threaded `pendingSql` because this one probes a migration that
    // has not landed yet, and a case that silently reports "not
    // applicable" under --pending would be a probe that never ran
    // while looking like one that passed.
    [
      "coach-memory-directed",
      (r: Runner, i: Identities) => coachMemoryDirected(r, i, pendingSql),
    ],
    [
      "coach-memory-edit",
      (r: Runner, i: Identities) => coachMemoryEdit(r, i, pendingSql),
    ],
    [
      "agent-hub-writes",
      (r: Runner, i: Identities) => agentHubWrites(r, i, pendingSql),
    ],
    [
      "agent-principles-checks",
      (r: Runner, i: Identities) => agentPrinciplesChecks(r, i, pendingSql),
    ],
    [
      "lead-meeting-analyses",
      (r: Runner, i: Identities) => leadMeetingAnalyses(r, i, pendingSql),
    ],
    [
      "agent-versions-wall",
      (r: Runner, i: Identities) => agentVersionsWall(r, i, pendingSql),
    ],
    [
      "agent-distribution-wall",
      (r: Runner, i: Identities) => agentDistributionWall(r, i, pendingSql),
    ],
    [
      "authoring-instance-wall",
      (r: Runner, i: Identities) => authoringInstanceWall(r, i, pendingSql),
    ],
    [
      "role-description-lead-writes",
      (r: Runner, i: Identities) => roleDescriptionLeadWrites(r, i, pendingSql),
    ],
    [
      "role-description-agent-reads",
      (r: Runner, i: Identities) => roleDescriptionAgentReads(r, i, pendingSql),
    ],
    [
      "role-description-off-chart",
      (r: Runner, i: Identities) => roleDescriptionOffChart(r, i, pendingSql),
    ],
    [
      "portfolio-assignment-boundary",
      (r: Runner, i: Identities) => portfolioAssignmentBoundary(r, i, pendingSql),
    ],
    [
      "guide-assignment-revocation",
      (r: Runner, i: Identities) => guideAssignmentRevocation(r, i, pendingSql),
    ],
    [
      "assigned-access-read",
      (r: Runner, i: Identities) => assignedAccessRead(r, i, pendingSql),
    ],
    [
      "company-sort-order",
      (r: Runner, i: Identities) => companySortOrder(r, i, pendingSql),
    ],
    [
      "profiles-select-assigned",
      (r: Runner, i: Identities) => profilesSelectAssigned(r, i, pendingSql),
    ],
    [
      "profiles-assigned-see-assigned",
      (r: Runner, i: Identities) => profilesAssignedSeeAssigned(r, i, pendingSql),
    ],
    [
      "ask-aimee-assigned-admins",
      (r: Runner, i: Identities) => askAimeeAssignedAdmins(r, i, pendingSql),
    ],
    [
      "facilitator-team-work",
      (r: Runner, i: Identities) => facilitatorTeamWork(r, i, pendingSql),
    ],
    [
      "portfolio-assignment-company-access",
      (r: Runner, i: Identities) =>
        portfolioAssignmentCompanyAccess(r, i, pendingSql),
    ],
    [
      "promote-steve-and-sean",
      (r: Runner, i: Identities) => promoteStevenAndSean(r, i, pendingSql),
    ],
    [
      "priorities-under-focus-areas",
      (r: Runner, i: Identities) =>
        prioritiesUnderFocusAreas(r, i, pendingSql),
    ],
    [
      "aimee-counts-guides-only",
      (r: Runner, i: Identities) => aimeeCountsGuidesOnly(r, i, pendingSql),
    ],
    [
      "portfolio-admin-four-tables-only",
      (r: Runner, i: Identities) => portfolioAdminFourTablesOnly(r, i, pendingSql),
    ],
    [
      "portfolio-admin-owns-its-work",
      (r: Runner, i: Identities) => portfolioAdminOwnsItsWork(r, i, pendingSql),
    ],
    [
      "portfolio-admin-company-admin-switch",
      (r: Runner, i: Identities) => portfolioAdminCompanyAdminSwitch(r, i, pendingSql),
    ],
    [
      "portfolio-admin-acts-as-company-admin",
      (r: Runner, i: Identities) => portfolioAdminActsAsCompanyAdmin(r, i, pendingSql),
    ],
    [
      "guide-reads-ask-once",
      (r: Runner, i: Identities) => guideReadsAskOnce(r, i, pendingSql),
    ],
    [
      "meeting-summary-correction",
      (r: Runner, i: Identities) => meetingSummaryCorrection(r, i, pendingSql),
    ],
  ] as const;

  const results: CaseResult[] = [];
  for (const [name, fn] of cases) {
    if (only && !name.startsWith(only)) continue;
    results.push(await fn(run, ids));
  }

  console.log(summaryLines(results).join("\n"));

  // The static check runs on every invocation, not only under
  // --batch. It costs one query, it is the thing standing between a
  // later batch and the idiom in hazard 1, and a check you have to
  // remember to ask for is not enforcement.
  const staticResult = await staticCheck(run);
  const portfolioResult = await portfolioAllowlistCheck(run, pendingSql);
  const memoryResult = await coachMemoryWallCheck(run, pendingSql);
  const pullLogResult = await externalPullLogCheck(run, pendingSql);
  const pathResults = await externalMeasurePathsChecks(run, pendingSql);
  const rollResults = await rollQuarterChecks(run, pendingSql);
  const scaleResults = await targetHistoryScaleChecks(run, pendingSql);
  const directionResults = await targetHistoryDirectionChecks(run, pendingSql);
  const sourceRoleResults = await externalSourceRoleChecks(run, pendingSql);
  const attributionResults = await planAttributionChecks(run, pendingSql);
  console.log(
    batchSummaryLines(
      [
        staticResult,
        portfolioResult,
        memoryResult,
        pullLogResult,
        ...pathResults,
        ...rollResults,
        ...scaleResults,
        ...directionResults,
        ...sourceRoleResults,
        ...attributionResults,
      ],
      "Static checks over live policy text"
    ).join("\n")
  );

  // Grant probes run on every invocation for the same reason the
  // static check does: a guard you have to remember to ask for is not
  // a guard. See E5 in docs/failure-modes.md.
  if (pending) {
    console.log(`  Grant probes measured with supabase/migrations/${pending} applied`);
    console.log("  inside each transaction and rolled back with it.");
  }
  const probes = await grantProbes(run, ids, pendingSql);
  const portfolio = await portfolioProbes(run, ids, pendingSql);
  const openers = await hiddenOpenerProbes(run, ids, pendingSql);
  const fromAimee = await commitmentFromAimeeProbes(run, ids, pendingSql);
  const vaultProbes = await connectionVaultProbes(run, ids, pendingSql);
  const plaintextProbes = await oauthPlaintextProbes(run, ids, pendingSql);
  const coachProbes = await coachForEveryoneProbes(run, ids, pendingSql);
  const contractProbes = await connectorContractProbes(run, pendingSql);
  const hubspotProbes = await hubspotRecipeProbes(run, pendingSql);
  const timeouts = await authenticatorTimeoutProbes(run, pendingSql);
  const authorStamps = await authorStampProbes(run, ids, pendingSql);
  const rewording = await needsRewordingProbes(run, ids, pendingSql);
  const companyStays = await companyStaysProbes(run, ids, pendingSql);
  const guideFeatures = await guideFeatureReadProbes(run, ids, pendingSql);
  const classroomOn = await alwaysOnFeatureProbes(run, ids, pendingSql);
  const notes = await notesFollowTheRowProbes(run, ids, pendingSql);
  const headlines = await meetingHeadlinesProbes(run, ids, pendingSql);
  const headlinesSource = await meetingHeadlinesSourceProbes(run, ids, pendingSql);
  const otherHeadlines = await otherHeadlinesProbes(run, ids, pendingSql);
  const switchedOnMember = await switchedOnAdminMemberProbes(run, ids, pendingSql);
  const checkins = await meetingCheckinsProbes(run, ids, pendingSql);
  const guideOwn = await guideOwnCompanyProbes(run, ids, pendingSql);
  const sysadminOwn = await sysadminOwnCompanyProbes(run, ids, pendingSql);
  const portfolioOwn = await portfolioAdminNoCompanyProbes(run, ids, pendingSql);
  const coachDeletes = await coachingCallDeleteProbes(run, ids, pendingSql);
  const forColleague = await commitmentsForColleagueProbes(run, ids, pendingSql);
  const diagnostics = await diagnosticsSystemAdminOnlyProbes(run, ids, pendingSql);
  const diagnosticClient = await diagnosticClientOwnClientProbes(run, ids, pendingSql);
  const diagnosticBots = await diagnosticBotRunProbes(run, ids, pendingSql);
  const diagnosticProposals = await diagnosticProposalProbes(run, ids, pendingSql);
  const portalPreview = await portalPreviewProbes(run, ids, pendingSql);
  const automationAccounts = await automationAccountProbes(run, ids, pendingSql);
  const attendance = await meetingAttendanceProbes(run, ids, pendingSql);
  const coachingCalls = await coachingCallProbes(run, ids, pendingSql);
  const valueChanges = await measureEntryChangesProbes(run, ids, pendingSql);
  const conversations = await conversationPrivacyProbes(run, ids, pendingSql);
  const companyContent = await companyContentProbes(run, pendingSql);
  const strengthsAnswers = await strengthsAnswersProbes(run, ids, pendingSql);
  const strengthsPersonOnly = await strengthsAnswersPersonOnlyProbes(run, ids, pendingSql);
  const leadOnly = await leadIsOnlySeatProbes(run, ids, pendingSql);
  const assistant = [
    ...(await assistantAllowListCoverage(run, pendingSql)),
    ...(await assistantAllowListBehaviour(run, ids, pendingSql)),
    ...(await assistantSessionProbes(run, ids, pendingSql)),
    ...(await assistantActionLogProbes(run, pendingSql)),
    ...(await assistantRouteOnlyProbes(run, ids, pendingSql)),
    ...(await assistantTrustedClientProbes(run, ids, pendingSql)),
    ...(await aimeeHandoffProbes(run, ids, pendingSql)),
    ...(await aimeeHandoffPrivacyProbes(run, ids, pendingSql)),
    ...(await assistantRoleProbes(run, ids, pendingSql)),
    ...(await assistantPlanReadProbes(run, ids, pendingSql)),
    ...(await assistantMeetingProbes(run, ids, pendingSql)),
    ...(await recapVideoProbes(run, ids, pendingSql)),
    ...(await meetingScoreVideoProbes(run, ids, pendingSql)),
    ...(await howToVideoProbes(run, ids, pendingSql)),
    ...(await pushSubscriptionProbes(run, ids, pendingSql)),
    ...(await workshopDesignProbes(run, ids, pendingSql)),
    ...(await workshopDeleteProbes(run, ids, pendingSql)),
    ...(await assistantAddProbes(run, ids, pendingSql)),
    ...(await companyAssistantsSwitchProbes(run, ids, pendingSql)),
  ];
  const contactChange = await selfServiceContactChangeProbes(run, ids, pendingSql);
  const panelEvents = [
    ...(await aimeePanelEventProbes(run, ids, pendingSql)),
    ...(await googleDocsProbes(run, ids, pendingSql)),
    ...(await aimeePageContextProbes(run, ids)),
    ...(await meetingSummaryProbes(run, ids)),
  ];
  console.log(grantSummaryLines([...probes, ...portfolio, ...openers, ...fromAimee, ...vaultProbes, ...plaintextProbes, ...coachProbes, ...contractProbes, ...hubspotProbes, ...timeouts, ...authorStamps, ...rewording, ...companyStays, ...guideFeatures, ...classroomOn, ...notes, ...headlines, ...headlinesSource, ...otherHeadlines, ...switchedOnMember, ...checkins, ...guideOwn, ...sysadminOwn, ...portfolioOwn, ...coachDeletes, ...forColleague, ...diagnostics, ...diagnosticClient, ...diagnosticBots, ...diagnosticProposals, ...portalPreview, ...automationAccounts, ...attendance, ...valueChanges, ...conversations, ...companyContent, ...strengthsAnswers, ...strengthsPersonOnly, ...leadOnly, ...assistant, ...contactChange, ...panelEvents, ...coachingCalls]).join("\n"));

  let batchOk = true;
  if (batch && lag.behind.length > 0) {
    fail(
      `The clone is behind by ${lag.behind.length} migration(s): ` +
        `${lag.behind.slice(0, 5).join(", ")}${lag.behind.length > 5 ? ", …" : ""}.\n\n` +
        "  A batch report measured here would be a before/after pair taken\n" +
        "  against policies that are not the ones in production. It might\n" +
        "  still be right - batches touch disjoint tables - but it would be\n" +
        "  right by accident, and it would read exactly like a report that\n" +
        "  is wrong.\n\n" +
        "  Catch the clone up first: npm run migrate:dev\n" +
        "  (deploy ritual step 8, docs/deployment.md)"
    );
  }
  if (batch) {
    const b = findBatch(batch) as Batch;

    // A batch that creates tables has a lifespan. Its whole method is
    // to apply its migration inside a transaction and measure the
    // before/after pair; once the migration has landed for real, that
    // application raises 42710 (policy already exists) and the batch
    // reports a stack trace instead of a verdict.
    //
    // That is not a failure, it is the batch being spent. Say so, and
    // point at what carries the claim forward — for coach_memories
    // that is the permanent access-wall check, which runs on every
    // invocation against whatever schema is actually deployed and is
    // the reason a batch is allowed to expire at all.
    if ((b.newTables ?? []).length > 0) {
      const [landed] = await run<{ present: boolean }>(
        `select count(*) > 0 as present from pg_tables
          where schemaname = 'public'
            and tablename in (${(b.newTables ?? [])
              .map((t) => `'${t}'`)
              .join(", ")});`
      );
      if (landed?.present) {
        console.log(
          `\n  Batch ${b.n} is SPENT: ${(b.newTables ?? []).join(", ")} already ` +
            `exists on this database.\n` +
            `  Its before/after pair needed a schema without the table, and there\n` +
            `  is no longer one. The acceptance evidence it produced is in the PR\n` +
            `  that landed supabase/migrations/${b.migration}.\n\n` +
            `  What carries the claim forward is the permanent check above, which\n` +
            `  runs on every invocation against the deployed schema. Re-run without\n` +
            `  --batch to see it.\n`
        );
        return;
      }
    }

    console.log(
      `  Batch ${b.n}: ${b.tables.join(", ")}\n` +
        `  Measured with supabase/migrations/${b.migration} applied inside each\n` +
        `  transaction and rolled back with it. The clone is not modified.`
    );

    const checks = [
      ...(await deletedUserChecks(run, ids, b)),
      ...(await isolationChecks(run, ids, b)),
      ...(await nullableCompanyChecks(run, ids, b)),
      ...(await writeProbeChecks(run, b)),
    ];
    console.log(batchSummaryLines(checks, `Batch ${b.n} acceptance`).join("\n"));

    console.log(`  Batch ${b.n} EXPLAIN, three caller classes, before and after`);
    console.log("");
    const { lines, ok } = await batchExplain(run, ids, b);
    console.log(lines.join("\n"));
    batchOk = ok && checks.every((c) => c.ok);
    console.log(
      batchOk
        ? `  Batch ${b.n}: acceptance green, every judged after-plan hoisted.\n`
        : `  Batch ${b.n}: STOP. Do not promote and do not start the next batch.\n`
    );
  }

  if (explain) {
    console.log("  InitPlan measurement — which shape evaluates the helper once");
    console.log((await initPlanMeasurement(run, ids)).join("\n"));
    console.log("");
  }

  if (
    results.some((r) => !r.ok) ||
    !staticResult.ok ||
    probes.some((p) => !p.ok) ||
    panelEvents.some((p) => !p.ok) ||
    timeouts.some((p) => !p.ok) ||
    authorStamps.some((p) => !p.ok) ||
    fromAimee.some((p) => !p.ok) ||
    vaultProbes.some((p) => !p.ok) ||
    plaintextProbes.some((p) => !p.ok) ||
    coachProbes.some((p) => !p.ok) ||
    contractProbes.some((p) => !p.ok) ||
    hubspotProbes.some((p) => !p.ok) ||
    rewording.some((p) => !p.ok) ||
    companyStays.some((p) => !p.ok) ||
    guideFeatures.some((p) => !p.ok) ||
    classroomOn.some((p) => !p.ok) ||
    notes.some((p) => !p.ok) ||
    conversations.some((p) => !p.ok) ||
    companyContent.some((p) => !p.ok) ||
    strengthsAnswers.some((p) => !p.ok) ||
    strengthsPersonOnly.some((p) => !p.ok) ||
    assistant.some((p) => !p.ok) ||
    contactChange.some((p) => !p.ok) ||
    coachingCalls.some((p) => !p.ok) ||
    !batchOk
  ) {
    process.exit(1);
  }
}

// Runs only when this file IS the process entry point. Importing it
// must never execute it — see scripts/lib/entry-point.ts and the gate
// in scripts/entry-points.test.ts.
if (isEntryPoint(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
