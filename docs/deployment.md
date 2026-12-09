# Deployment: environments and the instance registry

Which database a request talks to is decided once, in middleware, by
resolving the hostname. Everything downstream reads that decision
rather than reading environment variables at the point of use. See
`src/lib/instances/` for the code and `supabase/migrations/0169_instances.sql`
for the table.

The practical consequence is the thing to internalise before deploying:

> A hostname that resolves to no instance is rewritten to
> `/instance-not-found` **before** anything touches Supabase. Not the
> marketing page, not `/sign-in`, not an app route. The whole site on
> that hostname serves one page saying nobody lives here, with a 200.

So a misconfigured environment does not throw and does not page you. It
serves a polite empty building. Both halves below have to be in place.

## The two halves

**A row in `public.instances`.** Maps a subdomain to an `env_prefix`.
Written by `npm run seed:instances`, which is idempotent and safe to
rerun. The production row is a literal in that script, so running it
with no configuration writes exactly the row production needs.

**Variables named by that prefix.** A row with `env_prefix` `PROD`
sends the resolver to `PROD_SUPABASE_URL`, `PROD_SUPABASE_ANON_KEY`
and `PROD_SUPABASE_SERVICE_KEY`. Keys are never stored in the table: a
service-role key in a row is a service-role key in every backup and
every exported query result.

The two are joined by nothing but a string. Break the join and the
request resolves to null, which is the empty building above.
`src/lib/instances/production-parity.test.ts` covers that join.

## Hostnames

| Hostname | Resolves as | Notes |
|---|---|---|
| `aims-hq.com` | `@` | Apex. 308s to www today, but must not 404. |
| `www.aims-hq.com` | `@` | `www` is decoration, stripped before lookup. |
| `acme.aims-hq.com` | `acme` | A future customer instance. Needs its own row. |
| `*.vercel.app` | preview | Never hits the registry. Uses `PREVIEW_INSTANCE_*`. |
| `localhost` | nothing | Single label, no apex row. Use `LOCAL_INSTANCE_*`. |

`@` is borrowed from DNS zone files, where it has meant "the zone's own
name" for decades. It is a row like any other, not a fallback: if
nobody seeded it, the live domain resolves to nothing. That is
deliberate. Falling back to a default database is how one customer ends
up reading another customer's rows.

## Vercel environment variables

Set these in **Project → Settings → Environment Variables**, scoped to
the environment named in each section.

### Production

| Variable | Points at |
|---|---|
| `CONTROL_PLANE_SUPABASE_URL` | The project holding `public.instances` |
| `CONTROL_PLANE_SUPABASE_SERVICE_KEY` | Service-role key for that project |
| `PROD_SUPABASE_URL` | The production database |
| `PROD_SUPABASE_ANON_KEY` | Production anon key |
| `PROD_SUPABASE_SERVICE_KEY` | Production service-role key |
| `MEETING_READY_WEBHOOK_URL` | Optional. Where the "meeting ready" webhook posts after a team meeting is analysed (a Cursor automation today). Unset means off |
| `MEETING_READY_WEBHOOK_HEADER` | Optional. The header name that receiver checks |
| `MEETING_READY_WEBHOOK_KEY` | Optional, mark Sensitive. That header's value |
| `KIT_API_KEY` | Optional, mark Sensitive. A Kit v4 API key, for the Hours Back scorecard (`/hours`, spec §11c). Unset means the scorecard saves leads and sends Kit nothing |
| `KIT_HOURS_BACK_STARTED_TAG_ID` | Optional. The Kit tag added when someone starts the scorecard (the number in the tag's address in Kit) |
| `KIT_HOURS_BACK_FINISHED_TAG_ID` | Optional. The Kit tag added when they reach their plan; the Kit automation that sends the results starts from it |
| `HOURS_BACK_BOOKING_URL` | Optional. Where **Reserve your discovery call** goes. Unset means the landing page's deposit checkout |

The control plane lives in the production project today, so
`CONTROL_PLANE_SUPABASE_URL` and `PROD_SUPABASE_URL` currently hold the
same value. They are named separately on purpose: nothing in the
registry code may reference the app's variables, so moving the registry
to its own project later is an environment change rather than a code
change.

`AIMEE_PANEL_FOR_EVERYONE` is gone: Aimee's panel is on for everyone in
code since 2026-10-02, and the variable does nothing. Delete it from
any Vercel environment that still has it.

`MCP_ENABLED` — outside assistants (the MCP server, `/api/mcp`).
**Off unless set to `true`.** With it unset, `/api/mcp`, its metadata
under `/.well-known/oauth-protected-resource` and the consent page
`/oauth/consent` all answer 404. With it set, every role but portfolio
admins may connect an assistant (Jason, 2026-10-14; this replaced
`MCP_FOR_EVERYONE`, which nothing reads any more). An environment change
takes effect on the next deploy. The MCP route also needs the
instance's service key, which it already has, to write the action log
(`assistant_actions`, 0273) and count the rate limits from it; 0273
must be on the instance before the route is switched on there. Then 0275 and the instance's
MCP route secret: `npm run mcp:route-key -- --prefix <ENV_PREFIX>
--generate` makes a random secret for that instance, writes it to Vercel
as `<ENV_PREFIX>_MCP_ROUTE_SECRET` (sensitive, Production only) and to
`.env.provisioning`, then writes its SHA-256 to the instance's database;
redeploy for the app to send it. `--check` compares the local copy with
the database and confirms the Vercel variable is there. It is its own
secret, never derived from the service key (Jason, 2026-10-14), so
rotating either one leaves the other alone. A write to Vercel and a live
database, so on Jason's go per instance; `--dev` uses
`LOCAL_INSTANCE_MCP_ROUTE_SECRET` in `.env.local`. Each instance also needs Supabase's
OAuth server switched on in its own project (Authentication, OAuth
Server: enabled, Authorization Path `/oauth/consent`, dynamic
registration on) and its Site URL pointing at the instance, because the
consent address is built from it, and *require current password* on
(`security_update_password_require_current_password`), which is what
stops an assistant's token changing a password. Authenticator-app enrolment off
(`mfa_totp_enroll_enabled` false), which stops one enrolling a factor.
And the custom access token hook on (`hook_custom_access_token_enabled`,
URI `pg-functions://postgres/public/mcp_access_token_hook`, 0280): with
dynamic registration on, anyone can register a client, and the hook is
what refuses a token to any client whose redirect addresses are not all
on the allow-list (0280 and `src/lib/mcp/trusted-clients.ts`).
`MCP_INSTANCES` (optional) names the instances where MCP may run at all
(`@` is production), since one deployment serves every instance. AI apps are on
by default, everywhere (Jason, 2026-10-14), so a new instance gets all
of it from the provisioning step `secure-auth-and-mcp`: the auth
settings above, the OAuth server with consent at `/oauth/consent`,
dynamic registration, the token hook, the route secret and its hash,
and its subdomain added to `MCP_INSTANCES` (left alone when that is
unset, which means every instance). The step logs each check as ok or
set, by name. It reports `MCP_ENABLED` and never sets it: that switch
is global. As of 2026-10-14: dev, production and PromiseOne have all of
it.

`BOT_ALERT_WEBHOOK_URL`, `BOT_ALERT_WEBHOOK_KEY` and
`BOT_ALERT_WEBHOOK_SECRET` — where the Capacity Diagnostic's bot alerts
go (0308): Jason's Bot Management Grok Bot. With no URL, bot statuses
are still recorded and no alert is sent (the bot-health cron's log line
says "webhook not configured"). The URL is the Grok Bot webhook's
"POST to" address and the key is its "key": a Grok Bot receiver
authenticates a sender by `Authorization: Bearer <key>`, which every
alert carries when the key is set. The secret is optional, for a
receiver that checks signatures. Set the key and secret `sensitive`,
Production only. Each alert is a POST of JSON (`event`, `bot` with its
code, automation and client, `status`, `status_label`,
`previous_status`, `reason`, `last_run_at`, `at`); with the secret set
it also carries `X-AiMS-Timestamp` (Unix seconds) and
`X-AiMS-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>">`. The `/api/cron/bot-health` cron runs every 15 minutes
(`vercel.json`) and needs `CRON_SECRET` like the others.

`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — web push
for the daily commitment reminder (`src/lib/push`, 0344). One key pair
for every instance: the browser subscribes with the public key, and
every send is signed with the private one, so changing the pair cuts
off every device that turned reminders on until its person turns them
on again. Set the private key `sensitive`, in Production and Preview;
the dev clone reads them from `.env.local`. The subject is
`mailto:hello@aimshigher.tools`. With any of the three unset the
Reminders card on /profile does not show, and the `/api/cron/push-reminders`
cron (every 15 minutes, `vercel.json`) logs "not configured", sends
nothing and answers 500. Its line per instance reads `N companies at
8:00, N reminded: N sent, N gone, N failed`. `push_log` holds each
send's outcome (system admins read it): `select outcome, count(*) from
push_log where created_at > now() - interval '1 day' group by 1`.

`PROD_*` has a second job. The cron routes are excluded from instance
resolution entirely, because a scheduled invocation has no visitor and
no meaningful hostname. They read `PROD_*` through
`getCurrentInstanceConfig()`'s fallback, which throws by name rather
than guessing. See `src/lib/instances/current.ts`.

### Preview

| Variable | Points at |
|---|---|
| `PREVIEW_INSTANCE_SUPABASE_URL` | **The dev database, never production** |
| `PREVIEW_INSTANCE_SUPABASE_ANON_KEY` | Dev anon key |
| `PREVIEW_INSTANCE_SUPABASE_SERVICE_KEY` | Dev service-role key |

Preview does not need `CONTROL_PLANE_*`. A `*.vercel.app` hostname is
matched before the registry lookup, so a preview never reads the
registry and never needs to reach the control plane.

Preview URLs are generated per deployment, so they can never be
registered as instances and all share one database. Pointing them at
the dev project is what isolates preview deploys from live customer
data: a branch that drops a column or rewrites a table cannot reach
production from a preview.

A partial set here resolves to null rather than throwing. A preview is
a deployed environment, and a half-configured one should fail the
request, not take the process down. The symptom is the empty building,
so if a preview shows "no instance at this address", check that all
three are set on the Preview environment specifically.

Do **not** set `PROD_SUPABASE_*` on Preview. A preview cannot reach a
registry row anyway, but leaving production keys out of that
environment removes the question.

### Development (local)

Not Vercel. `.env.local`, and `LOCAL_INSTANCE_SUPABASE_URL` /
`_ANON_KEY` / `_SERVICE_KEY` pointed at the dev project. When those are
set the hostname is ignored entirely and every request goes to that
database, which is how a developer pins their machine. All three or
none: a partial set throws, naming what is missing.

Define them **once**. A dotenv file lets a later assignment win, so a
second copy further down the file silently overrides the first.

## Error monitoring

**Sentry runs on Vercel deployments only, labelled by environment.**
Production events carry `environment: production`, preview events
`environment: preview`, so the two never mix in one view.

It is **off** for local dev, local production builds (`next build` then
`next start`), and e2e runs. All of those talk to the dev database,
which holds copies of client data, and every Sentry event can carry
that data: error messages, stack traces, URLs, traces and logs. Off
means nothing is sent at all.

How each runtime decides, in `src/lib/observability/sentry-enabled.ts`:

| Runtime | On when | `environment` |
|---|---|---|
| Server, Edge | `VERCEL=1` and `VERCEL_ENV` is not `development` | `VERCEL_ENV` |
| Browser | the page's hostname is not localhost, `127.x`, `::1`, `*.local`, or a private LAN address (`10.x`, `172.16-31.x`, `192.168.x`) | `NEXT_PUBLIC_VERCEL_ENV`, else `production` |

The browser cannot see `VERCEL`, hence the hostname rule. The LAN
ranges are there because the dev server is opened from phones on the
same network (`192.168.x.x:3200`).

A `vercel env pull` writes `VERCEL_ENV=development` into a local file;
that is refused explicitly, so a pulled file cannot switch Sentry on.

To see a Sentry event from a change, deploy a preview and look under
the `preview` environment. There is no local switch, on purpose.

## Instance-prefixed variables belong to the provisioning tool

`{PREFIX}_SUPABASE_URL`, `{PREFIX}_SUPABASE_ANON_KEY` and
`{PREFIX}_SUPABASE_SERVICE_KEY` — `ACME_SUPABASE_URL` and so on — are
written by `npm run provision` and owned by it.

**Never edit one by hand in the Vercel dashboard.**

Not a style preference. Vercel returns no readable value for any
environment variable: a `sensitive` one comes back as an empty string,
and an `encrypted` one comes back as ciphertext, with `?decrypt=true`
making no difference. So provisioning cannot compare what is there
against what it wants. It compares a fingerprint of what it last wrote,
recorded per key in `.provisioning-state/{subdomain}.json`.

That works, and it has one blind spot: a value changed in the dashboard
still matches the recorded fingerprint, so provisioning sees no drift
and skips. The variable stays wrong until somebody notices an instance
behaving oddly, and nothing connects the two.

**If one of these has to change**, do it one of these two ways:

1. Change it through the tool — update the value in the state file and
   rerun `npm run provision`. Preferred: the fingerprint stays true.
2. If it has already been edited by hand, delete that key from
   `envFingerprints` in `.provisioning-state/{subdomain}.json`. The
   next run finds no fingerprint, rewrites the variable, and records a
   correct one.

Variables that are not instance-prefixed — `PROD_*`, `CONTROL_PLANE_*`,
`PREVIEW_INSTANCE_*` — are not touched by provisioning and are yours to
edit normally.

## Connecting to a provisioned project

Measured while building `npm run provision`, and durable because the
next thing that needs a database connection will hit all of it again.

**A new project has no dedicated IPv4 address.** The direct database
host, `db.{ref}.supabase.co`, resolves to IPv6 only. From an IPv4-only
machine or CI runner it does not time out, it is refused outright:

```
dial error (connect ECONNREFUSED 2600:1f18:5e38:3f00:…:5432)
```

The dashboard still shows that host, and the Supabase CLI still
defaults toward it, so this reads as a credentials or firewall problem
and is neither.

**Migrations connect through the session pooler on port 5432.** Not
6543. The pooler advertises 6543 and `pool_mode: transaction`, and
transaction pooling cannot run what migrations need — prepared
statements, `SET`, advisory locks. Session mode on 5432 behaves like a
direct connection and is IPv4-reachable.

**The pooler host comes from the Management API**, not from the region
string:

```
GET /v1/projects/{ref}/config/database/pooler → db_host
```

`us-east-1` happens to map to `aws-0-us-east-1.pooler.supabase.com`
today. Deriving the host from the region bakes in a naming scheme that
is Supabase's to change, and the API already answers the question.

The construction lives in `migrationConnectionUrl()` in
`scripts/lib/provisioning/supabase-management.ts`, which also
percent-encodes the password because the CLI requires the URL to be.

> **Phase 4:** the migration runner that applies a release to every
> instance must reuse `migrationConnectionUrl()` and the same pooler
> lookup rather than rebuilding a connection string. Two
> implementations of this will not stay in agreement, and the way they
> disagree is a migration that silently skips an instance.

## The Edge runtime and Sensitive variables

Middleware runs on the Edge runtime, and instance resolution runs in
middleware, so the question was whether a variable marked **Sensitive**
in Vercel reaches it. Sensitive variables cannot be read back after
creation, and Next inlines what an edge bundle can see at build time.

**Answered, on the 2026-09-06 deploy of PR #49.** All five production
variables are Sensitive, and resolution worked: `www.aims-hq.com`
resolved through the registry and a session minted against
`PROD_SUPABASE_URL` was accepted. Sensitive variables do reach edge
middleware at runtime.

Worth knowing because it is not obvious, and because the code reads
these dynamically. `resolveInstance` takes `process.env` as an argument
and `registry.ts` builds names from a row's `env_prefix`, so nothing
here is a literal `process.env.NAME` the inliner could have seen. It
relies on the runtime environment being populated, and it is.

## Marking the authoring instance

Migration 0231 gives every database a `instance_settings.is_primary`
flag that decides whether agents can be authored on it. **It defaults
to false**, so a freshly provisioned instance is read-only for agents
the moment its migrations run, with no step to remember.

Exactly one database is ever set to true:

```sh
npm run instance:primary -- @            # read it, change nothing
npm run instance:primary -- @ --set      # HQ becomes the authoring instance
npm run instance:primary -- --dev --set  # the dev clone, for local work and e2e
```

With no flag it reads and writes nothing, so the safe invocation is
also the short one. It resolves the database through the control-plane
registry rather than an env prefix, prints the URL it is about to
touch, and reads the value back afterwards rather than trusting that
the update reported success.

**`npm run seed:e2e` sets it on the dev clone itself**, because the
suite drives the Hub's editing and cannot do that against a reader.

**Nothing needs doing when you provision an instance.** False is the
default and false is what a client instance should be. The only time
this command runs is the one-off on HQ, and on the dev clone.

If the Agent Hub ever shows no controls on HQ, this flag is the first
thing to check — that is exactly the failure this polarity was chosen
to produce.

## The window after provisioning, before onboarding

**When you provision the next instance, there is work waiting for that
window.** Between the instance going live in the registry and the
client being onboarded, it is a real instance — real registry row,
real credentials, the real code path — with no customer data in it and
nothing at risk.

That is the only safe place to verify **agent distribution**, whose
schema landed in migration 0230 and whose push was deliberately
deferred for exactly this reason: today's fleet is the main instance
plus one client, so the only possible push target is somebody's live
data. See `docs/product-spec.md` §14e for the design, the rejected
alternatives, and what 0230 already contains.

Concretely, in that window:

1. Build the push and the Distribution panel (spec §14e names the
   pieces and the order the writes must happen in).
2. Run the acceptance walk against the new instance: push an agent,
   see it in that instance's picker, confirm a local admin edit is
   refused **at the database**, hold a conversation on it, push a v2
   and confirm the in-flight conversation stays pinned, retract and
   confirm the picker loses it while the conversation still answers,
   and re-push after a simulated partial failure to prove idempotency.
3. Then onboard the client.

If a push is ever needed **before** a third instance exists, the
fallback is a throwaway provisioned instance, deleted afterwards along
with its registry row. The two cheaper-looking options — a suspended
registry row for the dev clone, or pushing by connection string — were
considered and rejected; §14e says why.

### 2026-09-23: the walk moved to promiseone, deliberately

Jason's call, made with the numbers in front of him rather than in
spite of them. Waiting for a third instance meant HQ and its client
drifting further apart with no way to close the gap, so the walk runs
against `promiseone`.

What makes that acceptable, and what would not have:

- **The push can only add.** All five agents there have **zero**
  `agent_versions`, a null live pointer and a null draft. There is no
  published config on that instance for a push to replace. A single
  version anywhere would have changed this answer, and the adoption
  rule in §14g refuses exactly that case.
- **It is reversible.** `retractFromTarget` clears the live pointer,
  and conversations already running keep answering on the version they
  started with.
- **It is read-first.** The dry run is not gated and names every
  change before the apply runs.

The rest of the walk in the list above still applies, and the gate
still only flips after it passes.

### The apply gate

`AGENT_DISTRIBUTION_APPLY_ENABLED` — **off unless set to `true`.**

The push code is merged and live, but every WRITE it can make (apply
and retract) is refused unless this is set. The check is in the server
action, not only the UI: the panel renders the apply control disabled
with *"Not yet verified against a live push"*, and the action refuses
regardless, because a disabled button is a hint and the action is the
control.

**The dry run is not gated**, and does not need to be. It reads three
tables on each target — `agents`, `agent_categories`,
`company_features` — and writes nothing.

**Flip it to `true` only after the acceptance walk above passes**, in
the provisioning window, against the new instance. Not before:
flipping it early makes the first real push its own first test,
against a live customer.

Set it in the Vercel environment for Production. There is no reason
for it in Preview or Development — neither has fleet credentials that
reach a real instance.

**Why it exists rather than a feature branch.** The alternative was
leaving the apply path unmerged until the next instance. An apply path
sitting on a branch for months rots against every change to the things
it calls, and the rot is invisible until the day it matters. Merged
behind a gate it stays compiled, typechecked, linted and reviewed
alongside everything else.

## Instance status: taking an instance offline

`public.instances.status` is the switch that takes an instance on and
offline. Flipping that one column is the whole procedure. No DNS
change, no Vercel change, no environment variable touched, nothing
deleted.

Use it for non-payment, for trouble part-way through a migration, and
for a teardown in progress.

### What each value means

| | `active` | `suspended` |
|---|---|---|
| Middleware | serves the app | serves `/instance-suspended` on every path, including `/sign-in`, with HTTP **503** |
| Session refresh | yes | no, and the instance's database is never opened |
| Cron fan-out | included | omitted; its jobs do not run |
| Migration runner | migrated | skipped, and named in the summary as skipped |
| Data and keys | untouched | untouched |

503 rather than 404 or 200 is deliberate. 200 would tell an uptime
monitor a paused instance is healthy. 404 would tell a crawler the
customer's site no longer exists and should be deindexed, which is a
lasting consequence for a temporary state. 503 is the only status that
says "come back later", and it is what a billing pause or a migration
window actually means.

**Any other value is treated as `suspended`,** and reported to Sentry
as a warning naming the instance and the value. Migration 0169
constrains the column to those two, so a third one means the
constraint was dropped or something wrote past it. Of the two possible
mistakes, an instance wrongly offline is a phone call; an instance
served on the strength of a value we do not understand is a data
question.

The definition lives in `src/lib/instances/types.ts`. Every consumer
asks `isServable()` rather than comparing to a string, so there is one
definition of what counts as active.

### To suspend an instance

```sql
update public.instances set status = 'suspended' where subdomain = 'acme';
```

Against the CONTROL PLANE database, which is the production project
today. Takes effect within one registry cache TTL: 60 seconds
(`CACHE_TTL_MS` in `src/lib/instances/registry.ts`). Suspension is
deliberately not instant. If an instance has to be cut off this
second, that is an infrastructure action, not a registry one.

### To restore it

```sql
update public.instances set status = 'active' where subdomain = 'acme';
```

Also within one TTL. Nothing else is needed: no key was rotated, no
row was deleted, no environment variable changed.

### What suspension does not do

It does not stop anyone who is already signed in from holding a valid
session token until it expires. It stops every request through
middleware, which is every page and every API route under the matcher,
so there is nothing for that token to be used against. It is an access
switch, not a revocation. If credentials themselves are the problem,
rotate the instance's keys.

## Delivering reference data to existing instances

Migrations carry schema. The seed carries reference data, and it is
NOT replayed by a migration, so a row added to
`supabase/seed/instance-seed.sql` after an instance was provisioned
never reaches that instance on its own.

```bash
npm run migrate:instances -- --seed
```

Migrates each active instance and then runs the seed against it. The
seed is idempotent by construction: every insert carries an
`ON CONFLICT`, which is what makes running it against a live instance
safe. See `supabase/seed/README.md` for the maintenance rule.

Off by default because reference data changes far less often than
schema does. The seed result prints under each instance in the same
summary, so a green migration with a failed seed cannot be read as a
green instance, and a failed seed exits nonzero like any other
problem.

Order matters and is enforced: migrations first, then the seed. The
seed writes into tables the migrations create, so seeding an instance
that is behind would fail on a table that does not exist yet. An
instance whose migrations were blocked or failed is not seeded at all.

## Content that reaches every instance on its own

`npm run sync:content` mirrors declared datasets (`src/lib/sync/datasets.ts`)
from the primary to every active instance, when somebody runs it. One
dataset also runs on a schedule:

- **`how-to`, the how-to video catalog**, by the `how-to-catalog` cron
  every 15 minutes (`src/lib/how-to/mirror.ts`). Grokbot saves videos on
  the primary only, so this is how every instance gets them. **A new
  instance needs no step**: the first run after it goes active fills it.
  Check it in the Vercel log, `[how-to-catalog] <instance>: +N ~N -N`.

The Classroom is still by hand (`npm run sync:content -- --dataset
classroom`).

Both ways refuse a content table that reads back empty on the primary
(the video catalog, the Classroom's lessons: `neverEmpty` in
`datasets.ts`), since a full mirror of nothing would empty it on every
instance. Emptying one everywhere on purpose is a migration. Tables
that may be empty, such as attachments, sync as before.

## The installed app's files

The app icons, the offline page and `src/lib/pwa/colours.generated.ts`
are drawn from the brand tokens by `npx tsx
scripts/pwa/build-app-assets.mts`. Rerun it after changing
`brand/tokens.css` or `brand/tokens-soar.css`, and commit what it
writes; `src/lib/pwa/assets.test.ts` fails until you do.

After changing `public/sw.js`'s precache list or the offline page, bump
`VERSION` in `public/sw.js`. Installed copies pick the new worker up on
their next open, since `/sw.js` is served `no-cache`, and the new
version clears the old cache.

## Repair scripts

One-off data repairs live in `scripts/repair-*.ts` and follow one
shape: plan every instance first, print what would change, ask for a
typed confirmation naming the fleet total, then write. All of them
refuse to write anything if any instance could not be planned — a
fleet half-repaired is the state hardest to reason about later.

```bash
npm run repair:chart-baseline -- --dry-run          # the plan, touching nothing
npm run repair:chart-baseline                        # apply, typed confirmation
npm run repair:chart-baseline -- --instance promiseone
```

`repair:chart-baseline` removes the duplicate baseline responsibility
the Functional Chart Builder wrote onto every function of every chart
it applied. Migration 0107's trigger writes one `is_default` row
holding "Lead, Track, Decide" on every function as it is created, and
the practice prompt asked the model to emit the same thing in the
older "Leadership, Management, and Accountability (LMA)" wording; the
apply action inserted it directly underneath. Fixed at source in
\#269 — this is the history that fix does not reach.

It will not touch an `is_default` row under any predicate, and it
leaves a baseline-shaped row alone when the function has no
`is_default` row, because there the "duplicate" is the function's only
baseline. Those are reported as orphans. It also adds the baseline to
any function missing one; the partial unique index means a second can
never be created, so the script is safe to run twice.

The matcher is imported from `src/lib/chart/baseline-role.ts`, the
same function the proposal parser uses, rather than restated in SQL.
Two copies of that rule would be free to drift, and would disagree
exactly when it mattered.

`npm run repair:howard-priorities` is the same shape, for a one-off:
16 quarterly priorities on Howard Concrete Pumping that were a
commitment list typed in at the wrong level on 2026-08-18 and
re-entered correctly as commitments a quarter of an hour later.
**Already run on 2026-09-21** — 14 rows that had a commitment copy,
then the remaining 2 under `--include-unbacked`, which is a separate
flag because deleting a duplicate and discarding the only copy of
something are not the same decision. It refuses to delete any
priority with commitments hanging off it, with or without that flag,
because `commitments.priority_id` is `ON DELETE SET NULL` and would
unlink them silently rather than fail.

`npm run repair:scorecard-snapshots` is the same shape, for the
feature-gated discipline snapshots written while the weekly cron could
not read entitlements.

**Running one is Jason's call, per run.** Both are writes to live
databases.

## How we know multi-instance operations work

Run on **2026-09-07** against live infrastructure, deliberately, before
any client depended on the fleet behaving correctly. Three instances
were in the registry at the time: `@` (production, the primary),
`promiseone` (a real client), and `phase4test` (provisioned for this
exercise and torn down after it).

The purpose was not to test the code — unit tests do that. It was to
test the LOOP: that a migration authored in this repository reaches
every registered database through the runner and nothing else, that a
scheduled job does its work on every instance, that one instance
failing does not take the others with it, and that suspension is a
switch rather than a hope. Each of those is a claim about
infrastructure, and infrastructure claims are not settled by tests.

### What was run, and what it showed

**A probe migration reached every instance.** Migration 0171 created
`public.phase4_probe`, one table with one row, expand-safe by
construction because no running code reads it. `--dry-run` reported it
pending on all three instances with the connection verified on each.
The real run applied it to all three, exit 0. Confirmed afterwards by
querying each database's `supabase_migrations.schema_migrations`
directly rather than trusting the runner's own summary.

**The probe also proved migration 0170 fires fleet-wide.** No RLS
policy was written for `phase4_probe`, so row level security could
only be enabled on it by 0170's `ensure_rls` event trigger. It was
enabled on all three, including production — the instance that was
missing that trigger entirely until earlier the same day (see E2 in
`docs/failure-modes.md`). A hand-applied safety net that had drifted
out of the files was demonstrably back and working everywhere.

**One cron cycle did real work on every instance.**

```
13:32:10.704  [transcripts] @: checked 5 sources, ingested 0, analyzed 0
13:32:11.053  [transcripts] phase4test: checked 0 sources, ingested 0, analyzed 0
13:32:11.379  [transcripts] promiseone: checked 0 sources, ingested 0, analyzed 0
13:32:11.379  [transcripts] 3 instances: 3 ok, 0 failed
```

Corroborated independently of the log: all five of production's active
transcript sources carried a `last_checked_at` at or after 13:32:00Z,
the newest stamped 13:32:10.605 — a tenth of a second before the `@`
line was written. Two records, same event.

**A failing instance did not stop the others.** A registry row
`phase4bogus` was inserted with `env_prefix` `PHASE4BOGUS`, for which
no environment variables exist. This is the missing-env-vars path: a
row that is registered and active but resolves to nothing.

```
13:33:23.612  [transcripts] @: checked 5 sources, ingested 0, analyzed 0
13:33:23.669  [instances] "phase4bogus" is registered with env_prefix
              "PHASE4BOGUS" but PHASE4BOGUS_SUPABASE_URL,
              PHASE4BOGUS_SUPABASE_ANON_KEY,
              PHASE4BOGUS_SUPABASE_SERVICE_KEY are not set.
              Refusing to resolve it.
13:33:23.669  [transcripts] phase4bogus: FAILED: registered with
              env_prefix "PHASE4BOGUS" but ... are not all set
13:33:23.927  [transcripts] phase4test: checked 0 sources, ...
13:33:24.191  [transcripts] promiseone: checked 0 sources, ...
13:33:24.191  [transcripts] 4 instances: 3 ok, 1 failed
```

The timestamps are the evidence, not the counts. The failure landed at
**position 2 of 4**, and positions 3 and 4 ran anyway. A loop that
aborted on error would have stopped at two lines. Production's five
sources were all stamped during this same failed run, so the primary
completed its full ingest pass while another instance was failing.

The run returned 500, which is the point: a partial failure is visibly
red in Vercel's cron history rather than buried in a 200 body. Removing
the row returned the next run to `3 instances: 3 ok, 0 failed` with no
lingering state.

Sentry received one event for it, carrying the tag `instance =
phase4bogus`. That tag is the reason `forEachActiveInstance` wraps each
instance's work in `Sentry.withIsolationScope` rather than a plain
scope: the tag has to apply to anything captured anywhere inside that
instance's turn, including from code several awaits deep that has no
idea the fan-out exists. Without it an error from the Drive provider
arrives with no way to tell whose Drive it was. Confirmed by reading
the issue's tag panel, not inferred from the message text — the message
happens to name the prefix because the error string says so, which is a
different thing from being filterable by instance.

**Suspension took an instance offline and brought it back.**
`phase4test` was flipped to `suspended` at 13:35:36Z. Within 71 seconds
its hostname served `/instance-suspended` on `/`, `/sign-in` and
`/dashboard`, all 200, with no session cookie set on any of them —
`/dashboard` in particular stopped issuing its 307 to `/sign-in`, which
is what shows the rewrite lands ahead of the session check rather than
after it. It stayed suspended for just under four hours. The cron
omitted it entirely:

```
17:30:23.751  [transcripts] 2 instances: 2 ok, 0 failed
```

Flipped back to `active` at 17:32:15Z, it served the app again within
71 seconds, `/dashboard` back to its 307. Nothing else was touched: no
key rotated, no variable changed, no redeploy. One column.

**The contract step closed the cycle.** Migration 0172 dropped the
probe table. Applied through the runner to all three instances, exit 0,
confirmed absent from each database afterwards. 0171 and 0172 together
are one complete expand-and-contract cycle, run on production during
business hours, which is the whole argument for splitting changes that
way: neither half has a window in which any running deployment can
observe an inconsistency.

### What this did NOT prove

Stated because a proof document that overstates itself is worse than
none.

**Only one of the two failure shapes was exercised.** `phase4bogus`
fails at RESOLUTION, before the job starts — the helper never gets a
client. A failure INSIDE an instance's work (a valid-looking but wrong
key, a query error mid-pass) takes a different branch, the generic
`catch` around the job body. Both produce a red run and a tagged Sentry
event, and the second is covered by unit tests, but it has not been
driven live. If a future run wants it, a second bogus row pointing at a
syntactically valid but wrong Supabase URL is the cheapest way.

**The weekend jobs were not exercised live.** Only `/api/cron/
transcripts` was run. `scorecard` and `performance` use the same
`forEachActiveInstance` helper and the same summary machinery, so the
fan-out is shared, but their per-company bodies did not run against
multiple instances on this date. The first full-fleet weekend is the
real test of those.

**`phase4test` and `promiseone` both had zero transcript sources**, so
their per-instance lines read `checked 0 sources` throughout. That
proves they were REACHED and returned cleanly. It does not prove the
ingest pipeline works on a non-primary instance, because there was
nothing on them to ingest. Production is the only instance where the
pipeline itself was exercised.

### Things this run taught us

**Author migrations before provisioning, not during.** Migration 0171
was written while `supabase db push` was already applying 91
migrations to the new project. The Supabase CLI enumerates the
migrations directory when it runs, so 0171 could have been swept into
the provisioning push, which would have left it already applied on the
instance it was supposed to be pending on. It was not — `phase4test`
landed on 0170 with 91 applied, and the probe was genuinely pending
everywhere. That was luck, not design.

**A manual cron trigger makes this exercise cheap.** Vercel's Run
button on a cron job fires the same authenticated request the scheduler
does. Waiting for scheduled ticks would have made the failure-injection
step a half-hour of wall clock; triggering on demand made the whole
sequence minutes. `CRON_SECRET` is stored `sensitive`, so its value
cannot be read back from the Vercel API — the dashboard button is the
only way to trigger a run by hand, and it needs a person.

### Repeating this

Worth re-running after any change to `forEachActiveInstance`, the
migration runner, or middleware's instance resolution. The sequence:
provision a disposable instance, add a trivial expand migration, dry
run, real run, verify from the databases, one cron cycle, insert a
bogus registry row and trigger the cron, remove it and trigger again,
suspend and restore, contract migration, tear the instance down per
`scripts/README.md`.

The disposable instance matters. Every destructive step in that list
ran against `phase4test` and never against `promiseone`, which is a
client. A test that has to be careful about which instance it breaks is
a test that will eventually break the wrong one.

## Sentry: what we send, and what we never send

Sentry runs in three places: the browser (`src/instrumentation-client.ts`),
the Node server (`sentry.server.config.ts`) and the Edge runtime
(`sentry.edge.config.ts`). All three take their data rules from one
module, `src/lib/observability/scrub-event.ts`.

**Never sent, on any runtime:** IP addresses, cookies (including the
Supabase `sb-<ref>-auth-token` session cookie), request or response
headers, URL query strings and fragments, and request or response
bodies (form posts, server action arguments, `/api/coach` conversation
text). Also off: local variable values in stack frames, database query
values, and AI prompt and response text.

**Sent:** the error and its stack trace (with five lines of our own
source around each frame), the page path without its query string,
breadcrumbs of
clicks, navigation and network calls (method, path, status code and
body *size*, never content), and sampled performance traces (10%).

**No Session Replay** (Jason, 2026-12-09: never needed). It was
attached to every browser session, in buffer mode for replays on
error, and its recorder (rrweb) took a page snapshot every 60 seconds,
each time adding a blank hidden iframe to borrow untouched browser
functions and removing it again. In Safari 26.5 that teardown crashed
the page: Safari reloaded it with "This web app was reloaded because a
problem occurred", usually just after a click to another page. On
Jason's Mac, macOS's log (`log show`, the AiMS-HQ web app's
`WebPageProxy::processDidTerminate: reason=Crash`) showed four crashes
in eight minutes, each about 25 ms after a blank subframe was created,
and the live page creating one every 60 seconds to the millisecond.
Do not add `replayIntegration` back without checking Safari first.

**How it is enforced.** Two layers, because either alone has a hole:

1. `dataCollection` is set with every key explicit. In `@sentry/core`
   10.69, passing any `dataCollection` object, even `{}`, makes every
   category default to ON (`resolveDataCollectionOptions.js`,
   `DEFAULTS`). That is what the browser config did until
   2026-09-29. The type is `Required<…>`, so an SDK upgrade that adds
   a category fails to compile until someone decides about it.
2. `scrubEvent` runs on the way out, as `beforeSend`,
   `beforeSendTransaction` and an event processor. Some capture paths ignore `dataCollection`: the Node
   HTTP integration buffers incoming request bodies up to 10 KB unless
   told `maxIncomingRequestBodySize: "none"` (the server config now
   does), and outgoing-request breadcrumbs always carry `http.query`.

**Checking it.** `npx vitest run src/lib/observability` asserts the
SDK's resolved options are all off, and pushes a request-shaped event
through a real client with an in-memory transport. To see the browser's
actual envelopes on a dev server, with nothing sent:

```sh
node --experimental-strip-types scripts/sentry-envelope-check.ts http://localhost:3000
```

It signs in as the e2e team member, makes a fetch with a marked query
string and body, throws an error, and captures every request to
`/monitoring` and `*.sentry.io`, aborting each one. It prints what each
category contained and ends `PASS` only if an error event was captured
and none of them appear. It does not see server or edge events, which
leave Node directly.

## Save to Google Docs: its own Google app (0318)

The Vivid Vision card's *Save to Google Docs* signs each leader in with
Google on a **separate Google app** from the transcript one. The
transcript app asks for `drive.readonly`, which Google classes as
restricted: client leaders signing in to it would see "Google hasn't
verified this app" and the app would be capped at 100 people. This app
asks only for `openid`, `email` and `drive.file` (files AiMS-HQ
creates), which needs no Google review.

Set up once, in Google Cloud, by Jason:

1. **APIs & Services → Library**: enable the **Google Drive API** in the
   project the app will live in (a new project keeps it apart from the
   transcript app).
2. **OAuth consent screen**: User type **External**. App name
   **AiMS-HQ**, a support email, the app's home page
   (`https://www.aims-hq.com`), and `aims-hq.com` under authorised
   domains. Scopes: `openid`, `.../auth/userinfo.email`,
   `.../auth/drive.file`. Nothing else.
3. **Publishing status: In production.** In *Testing*, Google expires
   every person's permission after 7 days and only listed test users can
   sign in.
4. **Credentials → Create credentials → OAuth client ID**, type **Web
   application**, with these **Authorised redirect URIs** (one per
   instance, since the sign-in returns to the host it started on):
   - `https://www.aims-hq.com/api/oauth/google-docs/callback`
   - `https://promiseone.aims-hq.com/api/oauth/google-docs/callback`
   - `http://localhost:3200/api/oauth/google-docs/callback` (dev)
   - a new instance adds its own when it is provisioned.
5. In Vercel, **Production** (and **Development** for local), set
   `GOOGLE_DOCS_CLIENT_ID` and `GOOGLE_DOCS_CLIENT_SECRET` from that
   client, then redeploy. Until both are set the button is hidden
   everywhere.

Each person's tokens are a Vault secret (`google_docs_connections`),
readable only by the server; `npm run scrub:dev` removes them from the
dev clone with the company connections.

## Microsoft 365 for Teams transcripts (0325)

One app registration, in AiMS Institute's Microsoft Entra (entra.microsoft.com → App registrations), made 2026-11-12:

1. **New registration**, name `AiMS HQ`, supported accounts **Multiple Entra ID tenants** (never personal accounts), redirect URI **Web** `https://www.aims-hq.com/api/oauth/microsoft/callback`.
2. **Authentication**: add `https://promiseone.aims-hq.com/api/oauth/microsoft/callback` and `http://localhost:3200/api/oauth/microsoft/callback`. A new instance adds its own address here before its people can connect.
3. **API permissions → Microsoft Graph → Delegated**: `openid`, `email`, `profile`, `offline_access`, `User.Read`, `Calendars.Read`, `OnlineMeetings.Read`, `OnlineMeetingTranscript.Read.All`. Do **not** grant admin consent for AiMS Institute: each client's admin approves in their own organisation. The list must match `MICROSOFT_SCOPES` in `src/lib/connections/microsoft.ts`.
4. **Branding & properties**: home page `https://www.aims-hq.com`, privacy statement `https://www.aims-hq.com/privacypolicy`.
5. **Certificates & secrets → New client secret**, 24 months. Copy the **Value** column, not the Secret ID (Microsoft answers AADSTS7000215 to a Secret ID). Never paste it into a chat.
6. Set `MICROSOFT_CLIENT_ID` (the Application (client) ID, from Overview) and `MICROSOFT_CLIENT_SECRET` in Vercel (**Production** and **Development**) and in `.env.local`, then redeploy. Until both are set, Microsoft 365 is not offered anywhere.

**When the secret expires**, every Teams source starts failing with AADSTS7000222. Make a new secret (step 5), replace it in Vercel and `.env.local`, redeploy, delete the old one. Clients do not reconnect. Put a reminder in the calendar a few weeks ahead.

**A quick check that the pair works**, without a browser: a client-credentials token request to `login.microsoftonline.com/organizations/oauth2/v2.0/token`. AADSTS7000215 means the secret is wrong; AADSTS53003 (blocked by Conditional Access) means the pair was accepted, and is expected, since AiMS never uses that grant.

**Publisher verification** (optional, free, needs a Microsoft AI Cloud Partner Program ID and a verified domain) adds Microsoft's "verified" badge to the approval screen; some organisations block unverified multi-tenant apps. Not done as of 2026-11-12.

## Moving the Google tokens into the vault (0257)

The move changes where every Sheets pull and every transcript ingest
finds its Google credential. Jason (2026-10-02): Benson's numbers must
not miss a week. Benson's Sheets measures are **snapshots**: a snapshot
reads the sheet as it stands, so a missed Saturday cannot be backfilled
later. Hence the timing and the checks.

**The management token is the master key.** The Supabase Management
API returns any project's Vault root key to whoever holds the account's
management token, and `SUPABASE_MANAGEMENT_TOKEN` in `.env.provisioning`
is such a token. Whoever has it can decrypt every connection secret on
every instance: production, PromiseOne and the dev clone. **If this
machine is ever lost or compromised, revoke that token first**, in the
Supabase dashboard under Account → Access Tokens, before anything else.
Then issue a new one, and treat every vault secret as exposed: ask each
connected company to replace its key, and reconnect Google. The token
never goes into a file in the repo, a command's arguments or its output
(failure mode E3).

**When.** (Written when the Sheets pull ran Saturday 14:00 UTC; since 2026-10-06 it runs Sunday 11 PM Eastern.) Sunday to Wednesday: after one Saturday's Sheets pull has
saved on the old path, and with at least three days before the next
one (14:00 UTC). Never Thursday to Saturday. That leaves days of
ordinary transcript ingests on the new path before Saturday, and time
to go back if they fail. Planned for Sunday 2026-10-04 (Jason).

**Steps, each on Jason's go:**

1. **Before.** `npm run check:sheet-pulls -- --instance @ "Benson Seafood"`
   reads Benson's mapped measures through the current path and writes
   nothing. Keep the output. (2026-10-02: Total Pounds Received, 377557.)
2. **The fleet.** `npm run migrate:instances -- --dry-run`, then apply
   0257. It copies every Google row into the vault and leaves
   `oauth_credentials` as it was, so the deployed code keeps working
   whichever lands first.
3. **Count it.** On each instance, read-only: the number of
   `google_drive` rows in `oauth_credentials` equals the number of
   `google` connections with a secret. Counts only, never a token.
4. **Merge and deploy.** The new code reads the vault.
5. **Right after.** Run the same check as step 1 against production.
   The values should match the sheet as it stands now, read through the
   vault. Open Benson's company page; it shows the connected Google
   account, read from `connections`.
6. **The next morning.** The transcript cron log shows ingests with no
   "hasn't connected a Google account" errors.
7. **Friday.** Run the step 1 check once more, ahead of Saturday's pull.
8. **Saturday.** The pull receipts for Benson's measures say `written`.
9. **After that Saturday, on a separate go:** 0260 deletes the
   plaintext tokens from `oauth_credentials`. It deletes nothing unless
   every row's company has a Google refresh token in the vault. Done
   2026-10-03 (Jason's go). From here the way back below no longer
   applies: the vault is the only copy.

**The way back, until 0260.** Revert the merge commit and redeploy. The old code
reads `oauth_credentials`, which 0257 did not touch, so nothing else
needs undoing. The vault copies can stay. Two things to know:

- A company that **connects Google for the first time** between the
  deploy and a revert is in the vault only, and has to connect again
  after a revert.
- **A failed snapshot pull cannot be fetched later for its week.** If a
  Saturday pull fails, press *Pull now* on Benson's measure the same day,
  after the fix or the revert, while the sheet still shows that week's
  figure.

## How-to videos: recording and handing to the Grok Bot (0343)

Aimee shows a short video when someone asks how to do something. Each
one is a script in `scripts/how-to/tasks.ts`, played on the dev copy of
Meridian Construction and recorded silent; the Grok Bot voices it in
Aimee's voice, puts it on Vimeo and saves the link back.

```sh
npm run how-to:build                      # every UI switch on, as in production
npm run how-to:serve                      # port 3200, against the dev clone
npm run how-to:dev                        # the same on next dev, for a save that needs the page to refresh
npm run how-to:record -- commitments.add  # .how-to-out/<key>/recording.webm + meta.json
npm run how-to:publish -- commitments.add            # dry run
npm run how-to:publish -- commitments.add --apply    # one file and one row, main instance
npm run how-to:publish -- commitments.add --notify   # only tell the Grok Bot again
npm run how-to:stale                      # which videos are behind the app
```

- **Build with `how-to:build`, not `e2e:build`.** The UI switches
  (`NEXT_PUBLIC_UI_SIMPLIFY`) are fixed at build time, and production
  has all of them on. A video recorded on the e2e build shows a page
  nobody uses.
- **A save that needs the page to refresh is recorded on `how-to:dev`.**
  On a local production build the page sometimes does not refresh
  after a server action (docs/e2e.md, "Against a production build"),
  so Reschedule sits on "Saving…". The recorder hides Next's dev badge.
  Load the page once before recording, so the compile wait is not in
  the video.
- **Every commitment a video shows passes the clarity check green.**
  Test new wording first with `npx tsx scripts/how-to/clarity.mts
  <due date> "<wording>"`, which scores it three times with the app's
  own prompt and model. A commitment a script inserts carries that
  green score itself, since setup skips the app's scorer.
- **Record on dev, never production.** `record.mts` refuses when
  `LOCAL_INSTANCE` is production. It signs in as an active Meridian
  person with the task's role (the one its `person` names, when a
  video needs someone in particular, such as a function's lead),
  setting a fresh random password on the
  dev clone, and deletes what the script added, whether the take
  succeeds or not.
- **A video is a minute or less.** `record.mts` exits 1 over 60
  seconds. Narration runs at Aimee's pace, about 2.6 words a second.
- **When a step fails** the page is saved as `failed.png` (the full
  page) and its commitment rows as `failed-rows.json`, beside where the
  recording would be. `HOW_TO_TRACE=1` logs every request and
  navigation.
- **Publishing writes to production**: one file in the private
  `how-to-recordings` bucket and one `how_to_recordings` row. Say so,
  dry-run it, then `--apply`. It then tells the Grok Bot on the
  webhook the meeting videos use, same URL and header, with event
  `how_to.recording_ready` (task, title, page, length, and the current
  video's link when it is a re-record). The script reads
  `MEETING_READY_WEBHOOK_URL`, `_HEADER` and `_KEY` from
  `.env.provisioning`, copied from Vercel (the key is the whole header
  value, `Bearer <key>`); without them nobody is told,
  and the Grok Bot finds it with `get_how_to_recording`. Either way it
  saves the Vimeo link with `save_how_to_video`. `--notify` tells the
  Grok Bot again about the newest recording already sent, uploading
  nothing: for a webhook that failed.
- **After a merge that changes a page with a video**, `how-to:stale`
  lists it as behind. Record it again and publish it; the Grok Bot
  replaces the video on Vimeo, so its link and its catalog row stay.

## Order of operations for a deploy

**Dev is the rehearsal, not the cleanup.** The clone is a disposable
database that nobody is served from, so it is where a migration should
meet a real, non-rolled-back application for the first time. Running it
there before the fleet turns the dry run into something stronger: the
dry run proves the plan parses and both connections answer, and
`migrate:dev` proves the SQL actually applies to a database with this
schema and this data in it. A migration that is going to fail fails on
dev, where the cost is a message in a terminal.

This is a change of order, made on 2026-09-14. `migrate:dev` used to be
the last step, which made it a cleanup chore after the risk had already
been taken, and it was skipped seven times in a row before a gate was
added to catch it. A step that only tidies up gets skipped. A step that
stands between a migration and production does not.

1. Set the Production and Preview variables above.
2. Run `npm run seed:instances` against the control plane. Idempotent,
   so rerunning is free.
3. Confirm the row: `subdomain` `@`, `env_prefix` `PROD`, `status`
   `active`.
4. Open a preview deployment and sign in.
5. Merge.
6. `git checkout main && git pull`. The next three steps read migrations
   from the working tree, so they must be reading the merged ones.

   *Steps 7 to 9 apply only if the release carried a migration. If it
   did not, go straight to step 10.*

7. **Fleet dry run:** `npm run migrate:instances -- --dry-run`. Nothing
   is written. It reads the registry, verifies a connection to every
   active instance, and prints what each one would apply. This is the
   step that catches a bad registry row, an unreachable instance or a
   missing credential — before anything has been applied anywhere.
8. **Apply to the dev clone:** `npm run migrate:dev`. **This is the
   rehearsal, and it is the reason the fleet apply below is safe to
   run.** It builds the connection string from `DEV_SUPABASE_URL` and
   `DEV_DATABASE_PASSWORD` in `.env.provisioning` and the pooler host
   from the Management API, and refuses to run if that ref is also
   production or the control plane. `npm run migrate:dev -- --dry-run`
   first if you want to see what it would apply, but the canonical
   sequence is the fleet dry run above, then this as a real apply, then
   the fleet as a real apply. The older `npm run migrate:instances
   -- --db-url "<clone session pooler url>"` still works and is the
   same code path, with the string pasted instead of built.

   **A failure here halts the ritual, and that halt is the whole point
   of the step.** If `migrate:dev` does not finish cleanly, do not run
   step 9. Fix the migration, and start again from step 7 — the fleet
   has not been touched, so there is nothing to unwind. The failure
   happened on the one database in the estate whose users are nobody.

   **Dev running one step ahead of the fleet is expected here, and
   harmless.** Between step 8 and step 9 the clone is at the new head
   while production and every other instance are still at the old one.
   That window is the rehearsal. It is not a state anybody needs to
   repair, and nothing warns about it: the staleness gate in
   `npm run rls:hazards` compares the clone against the REPO, not
   against the fleet, so a clone that is ahead of the fleet reads as
   current, which it is.
9. **Fleet apply:** `npm run migrate:instances`. Only reached because
   dev took the same migrations cleanly a moment ago.
10. **Verify the fleet:** `npm run verify:fleet`. Reads the applied
    migration ledger back out of every active instance and compares it
    to `supabase/migrations`. Read-only — the single statement it
    issues is a `select` against
    `supabase_migrations.schema_migrations`, and it holds no writable
    client.

    This is not the same evidence step 9 gives you. `migrate:instances`
    reports what its RUN did; this reports what the FLEET IS. They
    differ on exactly the days it is hardest to notice: an instance the
    run never reached, a registry row added between the apply and now,
    or a push that reported success against a database that did not
    keep it.

    **It exits non-zero if any instance is behind OR unreachable.** An
    unreachable instance is not a pass with a caveat — it is the case
    the step exists to catch, because "all good" for the instances that
    answered is how the one that did not ends up as the only database
    still behind with nothing saying so. Suspended instances are passed
    over, the same ones `migrate:instances` skips.

    Named `verify:fleet`, not `verify:instances`, because the
    provisioning CLI already has a step called `verify-instance` that
    does something else entirely — it polls a newly created subdomain
    until it serves the sign-in page.

11. Check `www.aims-hq.com` and `aims-hq.com` both load, and that a cron
    route is not returning the not-found page. If the release carried a
    migration, exercise the surface it touched rather than only the
    front door.

**Fleet applies and any write to a live database are Jason's, or run on
his explicit per-run instruction.** That covers steps 8 and 9 both: dev
is a live database. See CLAUDE.md.

### What the old ordering cost

Kept because it is the argument for the new one. `migrate:dev` was step
7, after the fleet apply, and on 2026-09-13 it was skipped seven times
in a row: the fleet reached 0188 while the clone sat at 0180, which is
the state F8 batches 6a through 6f were each measured in. Their
before/after pairs happened to stand, because batches touch disjoint
tables and 0175's helpers were already present — a property of the batch
ordering, not of the instrument. One batch depending on an earlier one's
work would have produced a report that was wrong and looked exactly like
a report that was right.

A gate was added rather than a reminder. `npm run rls:hazards` prints
the clone's head against the newest local migration on every
invocation, and a `--batch` run refuses outright when the clone is
behind, naming the missing versions. That gate stays, and under the new
ordering it should almost never fire — if it does, the ritual was not
followed. A batch report is evidence; evidence from a stale instrument
is worth less than none, because it is indistinguishable from the real
thing.

### The dev clone is not migrated by the fleet, and that is deliberate

`migrate:instances` walks the registry, and the clone has no registry
row — a registry row is the switch that makes a hostname serve
customers, and the clone is disposable tooling. Giving it one to get it
migrated would make it look like an instance to every other fleet tool,
including `sync:content`. So it stays out, and migrating it is step 8
above rather than something the runner does.

The consequence used to be stated here as "after a migration lands on
the fleet, the clone is behind until somebody catches it up". **Under
the ordering above that is no longer how it goes wrong**, because the
clone is migrated BEFORE the fleet and is never the one left behind by
a completed ritual. What can still leave it behind is a ritual that was
not completed, or a migration applied to the fleet some other way.

The symptom is worth keeping, because it is what that looks like from a
laptop. Local dev and the Playwright suite both point at the clone, so a
behind-clone shows up as a feature that works in production and looks
broken locally. On 2026-09-08 that was `/admin/companies` rendering every
Follow-Through rate as a dash, because the view in migration 0174
existed on both instances and not on the clone.

Two things make that survivable. The read logs an error naming the
consequence rather than failing silently, so the browser console says
what happened. And `npm run scrub:dev` + `npm run seed:e2e` are only
needed after a *refresh* from production, not after step 8 — a
migration neither wipes the e2e fixtures nor copies fresh OAuth
credentials in, so catching the clone up costs one command and nothing
else. After a refresh, both. See docs/e2e.md.

Refreshing the clone from production is the other cure and a blunter
one: it replaces the schema wholesale, wipes every fixture, and needs
`npm run seed:e2e` afterwards. Use it when the clone's DATA is stale.
Use step 8 when only its SCHEMA is out of date. See `docs/e2e.md`.

### What a preview does and does not prove

A green preview proves `PREVIEW_INSTANCE_*` is set and that resolution,
the middleware header and the app all work end to end. That is worth
having.

It does **not** exercise the registry. `*.vercel.app` is matched in
`resolveInstance` before the registry lookup, so a preview never reads
`CONTROL_PLANE_*` and never reads `PROD_*`. The first request that
exercises those is the first production request after the merge.

Nor can you force the registry path on a preview from outside. Vercel
overwrites `x-forwarded-host` at its edge, so a spoofed header is
discarded and the request still takes the preview branch. Confirmed on
PR #49: `x-forwarded-host: nobody.example.com` resolved anyway, which it
must not have done had the header been honoured.

So the production variables have to be verified by looking at them in
the Vercel dashboard. There is no deployed check that covers them
first. Verify, then merge, then check step 10 immediately.

### The production deployment's own .vercel.app alias

A production deployment is reachable both at `www.aims-hq.com` and at
its Vercel alias, `aims-higher.vercel.app`. The alias ends in
`.vercel.app`, so it matches the preview branch of `resolveInstance`
before the registry ever gets a say.

**The alias serving `/instance-not-found` is the expected, correct
state**, and it is now a `404`.

That is worth stating as a permanent smoke test rather than a curiosity,
because the two ways it can go wrong look nothing like each other:

| Hostname | Expected | What another answer means |
|---|---|---|
| `www.aims-hq.com` and the other real domains | `200`, the app | A 404 here means the registry lost its `@` row, or the apex stopped resolving |
| `aims-higher.vercel.app` | `404`, the not-found page | A **200 with the app** means `PREVIEW_INSTANCE_*` has been widened to Production again and the alias is serving a database |
| any nonsense subdomain | `404`, the not-found page | A 200 means resolution is falling back to a default, which it must never do |

### How it got here

`PREVIEW_INSTANCE_*` was once scoped to **Production and Preview**. On
that scoping the alias resolved to the **dev** database and served the
app: fail-safe in that it could not reach customer data, but hazardous
the other way round, because someone who bookmarked the alias thinking
it was production would be doing admin work against dev and never be
told.

Measured on 2026-09-06, same deployment, same moment, under the old
scoping:

| Hostname | Session from prod DB | Session from dev DB |
|---|---|---|
| `www.aims-hq.com` | 200 | redirected to sign-in |
| `aims-higher.vercel.app` | redirected to sign-in | 200 |

The variables are now scoped to **Preview** only, verified against the
Vercel API on 2026-09-07, so the preview branch finds nothing on a
production deployment and `resolveInstance` returns null. Real previews
keep their variables; `www.aims-hq.com` never took this branch anyway.

The 404 is what makes the smoke test honest. Until 2026-09-07 the alias
answered `200` while showing "there is no instance here", so a monitor
watching the alias reported a healthy hostname and a crawler saw a page
worth keeping. The body was right and the status was wrong.

### If production comes up empty

The symptom is every path on `www.aims-hq.com` serving the
"no AiMS Higher instance at this address" page with a 200.

Revert the merge commit and push. Vercel redeploys the previous
production build, which does not resolve hostnames at all and therefore
cannot hit this. Then fix the variables and re-merge. Nothing in this
change writes to a database on a failed resolution, so there is no data
to clean up.
