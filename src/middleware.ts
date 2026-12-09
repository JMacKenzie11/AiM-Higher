import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { resolveInstance } from "@/lib/instances/resolve";
import { lookupInstance } from "@/lib/instances/registry";
import {
  isInstanceExemptPath,
  routeForInstance,
} from "@/lib/instances/middleware-decision";
import { hostnameFromHeaders, INSTANCE_HEADER, serializeInstance } from "@/lib/instances/request";
import { APP_MANIFEST_PATH, APP_START_PARAM, APP_START_VALUE } from "@/lib/pwa/manifest";
import { isAppLaunch, launchScreenHtml } from "@/lib/pwa/launch";
import {
  SCOPE_COOKIE_NAME,
  scopedCompanyIdForProfile,
} from "@/lib/admin/scope";
import {
  scopePickerPathFor,
  needsScopePicker,
} from "@/lib/admin/scope-request";

// Middleware handles four concerns per request:
//   0. Instance resolution (first, for everything except the cron
//      routes, which are excluded outright). The hostname decides
//      which database this request belongs to. A hostname that
//      resolves to nothing is rewritten to /instance-not-found, and
//      one whose registry status is not "active" to
//      /instance-suspended; neither touches Supabase at all — no
//      session refresh, no routing, no app route reachable.
//      Everything after this point assumes an instance that exists
//      AND is being served. See the status contract in
//      src/lib/instances/types.ts.
//   1. Supabase session refresh (always).
//   2. "/" routing — unauthenticated visitors see the marketing
//      landing page; authenticated visitors go to /dashboard, whose
//      own logic routes cross-tenant roles onward to /admin/companies
//      when no company is scoped. Keeping the routing here (not in a
//      root page.tsx) lets the landing page render statically without
//      a session fetch.
//   3. Company URLs for cross-tenant roles — a system_admin or guide
//      asking for /admin/companies/[id] while scoped elsewhere (or
//      nowhere) is sent to Guide HQ to pick, rather than being scoped
//      in. Middleware no longer WRITES the scope cookie at all;
//      scoping in is a server action behind a button. See
//      scope-request.ts for the incident that drove that.
//
// The cookie-mutation pattern uses NextResponse.next({request}) —
// mirrors the supabase session refresh helper so both moves compose.

// Paths where a pending (not-yet-accepted) user IS allowed to be
// while signed in. Everywhere else, they get bounced back to
// /accept-invite so the /auth/callback → verifyOtp session that
// was created for the invite exchange can't be used to browse the
// app before a password lands. See updateSession for the profile
// check that drives this.
const PENDING_ALLOWED_PATHS: readonly string[] = [
  "/accept-invite",
  "/sign-in",
  "/forgot-password",
  "/reset-password",
];
function pendingAllowsPath(pathname: string): boolean {
  if (pathname.startsWith("/auth/")) return true;
  return PENDING_ALLOWED_PATHS.includes(pathname);
}

// An automation account (0314) signs in only to approve a bot's
// connection: sign-in, the consent screen, and its own page.
function automationAllowsPath(pathname: string): boolean {
  return pathname === "/automation-account" || pathname === "/oauth/consent" || pathname.startsWith("/auth/");
}

function portalAllowsPath(pathname: string): boolean {
  return pathname === "/portal" || pathname.startsWith("/portal/") || pathname.startsWith("/auth/");
}

export async function middleware(request: NextRequest) {
  // Scheduled jobs first, before anything else looks at the request.
  // They are not a visitor's request: no hostname worth resolving, no
  // session to refresh, no scope to set. They choose their own
  // instance explicitly and fail loudly if they cannot. See
  // isInstanceExemptPath.
  if (isInstanceExemptPath(request.nextUrl.pathname)) {
    return NextResponse.next();
  }

  // NOTE: /hq deliberately does NOT clear the scope cookie. Preserving
  // it lets Dashboard/Chart/Plan (hidden from the sidebar while on /hq,
  // see Sidebar) still navigate back to the last-scoped company when
  // reached directly. Sidebar.tsx hides company-scoped items based on
  // pathname; the cookie stays put.

  const path = request.nextUrl.pathname;

  // The installed app's first request gets the launch screen, before
  // instance resolution or the session check: it is the same on every
  // instance and for every person, and its whole point is to paint
  // before that work is done. See lib/pwa/launch.ts.
  if (isAppLaunch(path, request.nextUrl.searchParams)) {
    return new NextResponse(launchScreenHtml(), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  // One resolution per request, before anything else. resolveInstance
  // is pure — env and the registry lookup are injected — so the order
  // here is the whole rule: local override, then preview, then the
  // registry, then nothing.
  //
  // The hostname comes from the request headers, not nextUrl: see
  // hostnameFromHeaders for why nextUrl.hostname cannot be trusted.
  const resolved = await resolveInstance(
    hostnameFromHeaders(request.headers, request.nextUrl.hostname),
    process.env,
    lookupInstance
  );
  const routing = routeForInstance({ pathname: path, instance: resolved });

  if (routing.action === "rewrite") {
    // Deliberately before the session refresh, for both boundaries.
    // An unknown hostname has no database to check a session against;
    // a suspended one has a database we are choosing not to serve.
    // Either way nothing past this point may touch Supabase.
    // The status is part of the routing decision, not a middleware
    // detail. NextResponse.rewrite carries it: the boundary page
    // still renders in full and the response answers 404 or 503
    // rather than 200. Verified against a running server for both
    // codes rather than assumed, since a rewrite taking its status
    // from the destination would have been just as plausible.
    return NextResponse.rewrite(new URL(routing.to, request.url), {
      status: routing.status,
    });
  }
  if (routing.action === "passthrough") {
    // Already on one of the boundary pages. Render it without
    // resolving, or the hostname would rewrite to it forever.
    return NextResponse.next();
  }

  // The installed app's manifest (lib/pwa/manifest.ts). A browser
  // fetches it without a session, and it must answer for everyone:
  // a pending user or a portal client redirected away from it would
  // get a page where a manifest belongs, and the app would not
  // install. It needs the instance (whose host and brand it describes)
  // and nothing else, so it gets that and skips the session entirely.
  if (path === APP_MANIFEST_PATH) {
    const headers = new Headers(request.headers);
    headers.set(INSTANCE_HEADER, serializeInstance(routing.instance));
    return NextResponse.next({ request: { headers } });
  }

  const needsPendingCheck = !pendingAllowsPath(path);
  const { response, isAuthenticated, isPending, role, profileId } =
    await updateSession(request, routing.instance, {
      checkPending: needsPendingCheck,
    });

  // Read through the same helper the app uses, NOT the raw cookie.
  //
  // THE BUG THIS FIXES. #102 bound the scope cookie to the profile it
  // was issued for, so its value became `<profileId>:<companyId>`.
  // getScopedCompanyId was updated; this line was not, and went on
  // comparing the whole bound value against a bare company id from
  // the URL. They can never be equal, so needsScopePicker returned
  // true every time and EVERY cross-tenant caller was bounced to the
  // picker on every /admin/companies/<id> visit — including straight
  // after pressing Settings, which had just scoped them into that
  // exact company.
  //
  // Reported from the browser on promiseone: "click Settings, it
  // scopes me in and then takes me to /hq".
  const currentScope = scopedCompanyIdForProfile(
    request.cookies.get(SCOPE_COOKIE_NAME)?.value,
    profileId ?? ""
  );


  // Pending users have a session (from the invite OTP exchange) but
  // haven't set a password. They must not be allowed anywhere except
  // the accept-invite surface until they do — otherwise abandoning
  // the invite flow would leak the app to whoever holds the browser.
  if (isPending && needsPendingCheck) {
    return NextResponse.redirect(new URL("/accept-invite", request.url));
  }

  // A Capacity Diagnostic client's person (0307) has one place in the
  // app: their client's dashboard at /portal. Every other page, the
  // root included, sends them there. Row security is the boundary
  // (they have no company, and read only their own client's rows);
  // this keeps them off pages that would only show them empty shells.
  if (role === "bot_account" && !automationAllowsPath(path)) {
    return NextResponse.redirect(new URL("/automation-account", request.url));
  }

  if (role === "diagnostic_client" && !portalAllowsPath(path)) {
    return NextResponse.redirect(new URL("/portal", request.url));
  }

  // Authenticated visitors don't see the marketing page. Cross-tenant
  // roles (system_admin, aims_guide) land on /hq — their home base
  // across every assigned company. Everyone else lands on /dashboard
  // which resolves to their own tenant. Root-URL routing deliberately
  // ignores the scope cookie so typing aims-hq.com/ doesn't strand a
  // sysadmin inside whichever company they last scoped into.
  // The installed app opens at /?source=app (lib/pwa/manifest.ts).
  // Signed out, / is the public landing page, which is the wrong first
  // screen for someone opening the app they installed (on an iPhone
  // the app keeps its own sign-in, and older iOS starts it signed out).
  if (
    path === "/" &&
    !isAuthenticated &&
    request.nextUrl.searchParams.get(APP_START_PARAM) === APP_START_VALUE
  ) {
    return NextResponse.redirect(new URL("/sign-in", request.url));
  }

  if (request.nextUrl.pathname === "/" && isAuthenticated) {
    // portfolio_admin is cross-tenant but does not belong on Guide
    // HQ, which is a caseload surface for coaches and admits only the
    // two roles that have one. Their home is /portfolio.
    const home =
      role === "portfolio_admin"
        ? "/portfolio"
        : role === "system_admin" || role === "aims_guide"
          ? "/hq"
          : "/dashboard";
    return NextResponse.redirect(new URL(home, request.url));
  }

  // A cross-tenant operator asking for a company they are not scoped
  // into goes to the picker. Nothing is written: the cookie only ever
  // changes through scopeIntoCompany, behind a button.
  //
  // The role check is what keeps company admins and team members out
  // of this entirely — they resolve their company from their own
  // profile row and never carry a scope cookie, so their navigation is
  // untouched.
  if (needsScopePicker({ pathname: path, currentScope, role })) {
    return NextResponse.redirect(
      new URL(scopePickerPathFor(role), request.url)
    );
  }

  return response;
}

export const config = {
  // Skip static and image assets; only run for real routes.
  //
  // `monitoring` is the Sentry tunnel (tunnelRoute in next.config.ts):
  // the browser posts error reports and traces there
  // and Next forwards them to Sentry. It is not a page and reads
  // nothing from a database, but without this it went through the
  // whole of the above, so every report cost a hostname lookup, a call
  // to the auth server and a profiles read. Sentry's own setup notes
  // ask for the tunnel to be kept out of middleware.
  //
  // The installed app's public files (lib/pwa) are out for the same
  // reasons and one more: a browser fetches them with no session, and
  // the service worker must load for everyone or it never installs.
  // The manifest is NOT out: it needs the instance resolved (above).
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|monitoring(?:$|[/?])|sw\\.js$|icons/.*\\.png$|brand/.*\\.(?:png|jpg|jpeg|svg|gif|webp)$).*)",
  ],
};
