import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { appIdentity } from "@/lib/pwa/manifest";
import { redirect } from "next/navigation";
import {
  NAV_GROUPS_COOKIE,
  HOME_OPEN_COOKIE,
  homeOpenFrom,
  parseCollapsedGroups,
} from "@/components/sidebar/nav-group-state";
import { Sidebar } from "@/components/sidebar/Sidebar";
import { AimeeLauncher } from "@/components/aimee/AimeeLauncher";
import { OpenRecordProvider } from "@/components/aimee/OpenRecord";
import { WorkDrawerProvider } from "@/components/work-drawer/WorkDrawerProvider";
import { requireProfile } from "@/lib/auth/current-user";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { getCompanyFeatures } from "@/lib/subscriptions/service";
import { deriveCompanyContext } from "@/lib/companies/context-label";
import {
  getHeaderNotifications,
  type NotificationItem,
} from "@/lib/notifications/service";
import { getCompanyBasics } from "@/lib/companies/basics";
import { splitNotifications } from "@/lib/notifications/kinds";
import { InstanceProvider } from "@/lib/instances/InstanceProvider";
import { toPublicInstanceConfig } from "@/lib/instances/current";
import type { ModuleFeature } from "@/lib/subscriptions/service";
import styles from "./layout.module.css";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { NavInfoProvider } from "@/components/sidebar/NavInfo";
import { getInstanceBrand } from "@/lib/brand/instance-brand";
import { BrandAttribute } from "@/components/brand/SoarMark";
import { SoarRename } from "@/components/brand/SoarRename";
import { RegisterServiceWorker } from "@/components/pwa/RegisterServiceWorker";
import { ClearAppBadge } from "@/components/pwa/ClearAppBadge";

// The SOAR demo brand's installed-app name, iPhone icon and colour
// (lib/pwa/manifest.ts). The root layout carries the AiMS values; these
// replace them only where the brand is SOAR.
export async function generateMetadata(): Promise<Metadata> {
  const brand = await getInstanceBrand();
  if (brand !== "soar") return {};
  const app = appIdentity(brand);
  return {
    icons: { apple: `${app.iconBase}-apple-180.png` },
    appleWebApp: { capable: true, title: app.name, statusBarStyle: "black-translucent" },
  };
}

export async function generateViewport(): Promise<Viewport> {
  const brand = await getInstanceBrand();
  return brand === "soar" ? { themeColor: appIdentity(brand).navy } : {};
}

// Layout for authenticated routes. Guards on session + profile and
// renders the gradient nav band. When a system_admin or aims_guide
// has scoped into a company, the persistent sub-band reads
// "<ROLE LABEL> · COMPANY NAME" per Section 7.

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireProfile();
  const role = session.profile.role;
  // A Capacity Diagnostic client's person has only /portal (0307).
  // Middleware sends them there first; this is the same rule where the
  // pages are drawn.
  if (role === "diagnostic_client") redirect("/portal");
  // An automation account has no pages (0314).
  if (role === "bot_account") redirect("/automation-account");
  const isSystemAdmin = role === "system_admin";
  const isGuide = role === "aims_guide";
  const isPortfolioAdmin = role === "portfolio_admin";
  // Whether the caller's company comes from a scope cookie rather than
  // from their own profile row. portfolio_admin belongs here for the
  // same reason the other two do: they have no company_id at all
  // (migration 0190 forbids it), so without this their effective
  // company resolves to null on every page, no entitlements load, and
  // every feature-gated nav item silently disappears while scoped in.
  const isCrossCompanyRole = isSystemAdmin || isGuide || isPortfolioAdmin;

  const roleLabel = isSystemAdmin
    ? "System admin"
    : isGuide
      ? "AiMS Coach"
      : isPortfolioAdmin
        ? "Portfolio admin"
        : null;

  let scopedCompanyId: string | null = null;

  // Resolve the effective company FIRST, then fetch its row and its
  // entitlements together. Those two have no dependency on each
  // other; they used to run back to back, and this layout renders on
  // every authenticated route, so the extra round trip was paid on
  // every page in the product.
  if (isCrossCompanyRole) {
    scopedCompanyId = await getEffectiveCompanyId(session);
  }
  const effectiveCompanyId = isCrossCompanyRole
    ? scopedCompanyId
    : session.profile.company_id;

  const [companyRow, features] = await Promise.all([
    // Shared with the page: most pages want this company's timezone,
    // and a cross-company caller's scope check has already read the
    // row (lib/companies/basics.ts). One read per request for all.
    effectiveCompanyId
      ? getCompanyBasics(effectiveCompanyId)
      : Promise.resolve(null),
    // Feature entitlements gate module-specific nav links. Cross-company
    // roles with no scoped company see no module links either way.
    effectiveCompanyId
      ? getCompanyFeatures(effectiveCompanyId)
      : Promise.resolve([] as ModuleFeature[]),
  ]);

  // Branching lives in lib/companies/context-label.ts so it carries
  // test cover — a server component can't be unit-tested here.
  //
  //   companyTimezone      — the effective company's zone, needed by
  //                          notifications to compute today /
  //                          this-Friday in the right one.
  const {
    contextLabel,
    scopedCompanyName,
    companyTimezone,
  } = deriveCompanyContext({
    isCrossCompanyRole,
    roleLabel,
    companyRow: companyRow ?? null,
  });

  // Header notifications — computed per request. State-derived, no
  // persistence yet (see lib/notifications/service.ts). Cross-company
  // roles with no scoped company get an empty list; nothing
  // company-level to notify on.
  //
  // NOT AWAITED. This layout is above every page and every loading
  // skeleton, so anything it waits for holds up the whole product. The
  // read is started here and handed to the bell and to Aimee's icon as
  // a promise; the page is sent without it and the counts arrive on
  // the same response a moment later (notifications/use-arriving.ts).
  // A failed read is an empty list and a log line, not a failed page.
  const notifications: Promise<NotificationItem[]> = effectiveCompanyId
    ? getHeaderNotifications({
        userId: session.profile.id,
        companyId: effectiveCompanyId,
        timezone: companyTimezone ?? "America/Anchorage",
        features,
      }).catch((err) => {
        console.error("[layout] header notifications failed", err);
        return [] as NotificationItem[];
      })
    : Promise.resolve([]);
  // Aimee's kinds (invitations and shared chats) go to her icon, the
  // rest stay in the bell. One query, split (notifications/kinds.ts).
  const bellNotifications = notifications.then((n) => splitNotifications(n).bell);
  const aimeeNotifications = notifications.then((n) => splitNotifications(n).aimee);

  // Read persisted collapse state so the initial render matches the
  // user's preference (no post-hydration jump). Sidebar writes these
  // cookies client-side on toggle.
  const cookieStore = await cookies();
  const initialCollapsed = cookieStore.get("nav-collapsed")?.value === "1";
  // Comma-separated list of section-group labels the user has
  // collapsed (e.g. "Disciplines,Strengths").
  //
  // NO COOKIE means no preference yet, and gets the defaults — Guide
  // HQ and Portfolio start closed. It does NOT mean "all expanded",
  // which is a separate state the sentinel carries. See
  // nav-group-state.ts for why the two have to be distinguishable.
  const initialCollapsedGroups = parseCollapsedGroups(
    cookieStore.get(NAV_GROUPS_COOKIE)?.value
  );
  // Home starts closed; opened, it stays open for the browser session.
  const initialHomeOpen = homeOpenFrom(cookieStore.get(HOME_OPEN_COOKIE)?.value);

  const brand = await getInstanceBrand();

  return (
    <InstanceProvider config={toPublicInstanceConfig(await getCurrentInstanceConfig())}>
      <BrandAttribute brand={brand} />
      {brand === "soar" ? <SoarRename /> : null}
      <RegisterServiceWorker />
      <ClearAppBadge />
        <div
          className={styles.frame}
          data-nav-collapsed={initialCollapsed ? "true" : undefined}
        >
          {/* First Tab stop on every page: jumps past the sidebar's
              18 or so links. Hidden until it has keyboard focus. */}
          <a href="#content" className={styles.skipLink}>
            Skip to content
          </a>
          <Sidebar
            brand={brand}
            userName={session.profile.full_name}
            userAvatarUrl={session.profile.avatar_url}
            userRole={session.profile.role}
            isSystemAdmin={isCrossCompanyRole}
            scopedCompanyId={scopedCompanyId}
            contextLabel={contextLabel}
            showExitScope={isCrossCompanyRole && Boolean(scopedCompanyId)}
            scopedCompanyName={scopedCompanyName}
            features={features}
            notifications={bellNotifications}
            initialCollapsed={initialCollapsed}
            initialCollapsedGroups={initialCollapsedGroups}
            initialHomeOpen={initialHomeOpen}
          />
          {/* What a drawer has open, shared with Aimee's panel (Step 4):
              the page underneath and the panel both sit inside it. */}
          <OpenRecordProvider>
            {/* One drawer for an issue or a commitment, on every page
                that lists them. Mounted here so it outlives a page
                change (an issue's delete waits out its undo chip). */}
            <WorkDrawerProvider assignsOthers={session.profile.company_id !== null}>
              <NavInfoProvider role={session.profile.role} features={features}>
                <main id="content" tabIndex={-1} className={styles.main}>{children}</main>
              </NavInfoProvider>
            </WorkDrawerProvider>
            {/* Aimee's icon and panel, in place of the old "?" help
                button: a conversation with Aimee, who answers from the
                help. docs/investigations/aimee-panel.md. */}
            <AimeeLauncher notifications={aimeeNotifications} />
          </OpenRecordProvider>
        </div>
    </InstanceProvider>
  );
}
