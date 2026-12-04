"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import posthog from "posthog-js";
import { IntentLink } from "./IntentLink";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  HOME_GROUP,
  HOME_OPEN_COOKIE,
  NAV_GROUPS_COOKIE,
  serializeCollapsedGroups,
} from "./nav-group-state";
import { signOutAction } from "@/lib/auth/actions";
import { exitCompanyScopeAction } from "@/lib/admin/scope-actions";
import { NotificationBell } from "@/components/nav-band/NotificationBell";
import type { NotificationItem } from "@/lib/notifications/service";
import { useArriving } from "@/lib/notifications/use-arriving";

const NO_NOTIFICATIONS: readonly NotificationItem[] = [];
import styles from "./Sidebar.module.css";
import { needsAttentionCountAction } from "@/lib/welcome/attention-actions";
import type { Role } from "@/lib/types";
import { navBandsFor, type NavBand } from "./nav-bands";
import { visibleSections, visibleTabs } from "./sections";
import { simplifyOn } from "@/lib/ui/simplify";
import { SoarMark } from "@/components/brand/SoarMark";
import type { Brand } from "@/lib/brand/instance-brand";

// Left-rail primary navigation. Replaces the top NavBand: one click
// to any surface, groups become section headers instead of dropdowns
// (matches the reference design the user shared), and the collapsed
// state is remembered in a cookie so it survives navigation and full
// page loads without flicker (initial render reads from the layout).
//
// Below 768px the rail hides and a hamburger button in a slim top
// strip opens the same rail as a slide-over drawer.

const LOGO_WHITE_SRC = "/brand/aims-hq-logo-white.png";
const LOGO_INTRINSIC_WIDTH = 620;
const LOGO_INTRINSIC_HEIGHT = 142;
const LOGO_MARK_SRC = "/brand/aims-hq-logo-white.png"; // reused; collapsed rail crops via object-fit

type Feature =
  | "execution"
  | "strengths"
  | "performance_tracking"
  | "classroom";
// The shared Role union rather than a fourth copy of it. Every copy
// of this list in the codebase had to be found by the typechecker
// when portfolio_admin landed; this one now cannot drift again.
type NavRole = Role;

type NavLink = {
  kind: "link";
  label: string;
  href: string;
  icon: IconName;
  roles?: readonly NavRole[];
  feature?: Feature;
};

type NavItem =
  | {
      kind: "link";
      label: string;
      href: string;
      icon: IconName;
      roles?: readonly NavRole[];
      feature: Feature | null;
    }
  | {
      kind: "group";
      label: string;
      feature: Feature | null;
      items: readonly NavLink[];
      // Renders the group's heading in the brand accent instead of
      // the muted caption colour. Exactly one group carries it: the
      // one you are working inside all day. A second would make it
      // decoration rather than a landmark.
      //
      // A FLAG, NOT A LABEL MATCH. Styling this by selecting on the
      // word "Workspace" — in CSS or in a className ternary — is the
      // same trap DEFAULT_COLLAPSED_GROUPS documents: a rename, or a
      // capitalisation slip, silently stops matching and the only
      // symptom is a heading that quietly goes grey.
      accent?: boolean;
    };

// Roles that see the admin-shaped navigation while scoped into a
// company. portfolio_admin is here because they administer the
// container: they need the company settings surface to reach features
// and the roster. What they can DO once there is decided by RLS and
// by isAdminForCompany, which does not admit them, so every content
// write button on those pages renders read-only.
const ADMIN_ROLES: readonly NavRole[] = [
  "system_admin",
  "company_admin",
  "aims_guide",
  "portfolio_admin",
];

// Company-scoped items. Week in Review sits second in Workspace
// so every role has the same daily entry point — a single click
// under AiMS Implementation, no split rendering by role.
const APP_ITEMS: readonly NavItem[] = [
  {
    kind: "group",
    label: "Workspace",
    feature: "execution",
    accent: true,
    items: [
      {
        kind: "link",
        label: "AiMS Implementation",
        href: "/scorecard",
        icon: "gauge",
      },
      {
        kind: "link",
        label: "Dashboard",
        href: "/dashboard",
        icon: "dashboard",
      },
      { kind: "link", label: "One-Page Plan", href: "/foundation", icon: "doc" },
      { kind: "link", label: "People", href: "/people", icon: "people" },
      { kind: "link", label: "Functional Chart", href: "/chart", icon: "chart" },
      // Restored 2026-09-04 as Critical Success Factors, the rethink
      // the surface was pulled for. Deliberately NOT gated on
      // performance_tracking: naming the results a function is
      // accountable for is the method, not a paid add-on, and the old
      // gate meant a company without the entitlement and without any
      // measures yet could not find the page to create its first one.
      // Nothing inside the page is gated on it either, as of
      // 2026-09-19: Success Tracking is the Friday nudge and the two
      // things the Saturday sweep creates, and none of those is a
      // reason to hide a column.
      { kind: "link", label: "Critical Success Factors", href: "/measures", icon: "measure" },
      { kind: "link", label: "Goals & Priorities", href: "/plan", icon: "calendar" },
      { kind: "link", label: "Issues", href: "/issues", icon: "lightbulb" },
      { kind: "link", label: "Commitments", href: "/commitments", icon: "check" },
      {
        kind: "link",
        label: "Meeting Summaries",
        href: "/leadership",
        icon: "meeting",
      },
    ],
  },
  {
    kind: "group",
    label: "Resources",
    feature: null,
    items: [
      // No Ask Aimee here since 2026-11-29 (Jason): Aimee is in her panel.
      // NO MEMORY ITEM HERE, and that is deliberate as of 2026-09-15.
      // It briefly lived in this list, on the reasoning that a person
      // should not have to already know the trust surface exists to
      // find it. True, but the nav was the wrong answer: it put "what
      // does this know about me" among the features, when it belongs
      // among the other things that ARE the person. It is a card on
      // /profile now, beside their photo and their strengths, with
      // the full list still at /ask-aimee/memory behind it.
      {
        kind: "link",
        label: "Classroom",
        href: "/classroom",
        icon: "book",
        feature: "classroom",
      },
    ],
  },
  {
    kind: "group",
    label: "Strengths",
    feature: "strengths",
    items: [
      {
        kind: "link",
        label: "My assessment",
        href: "/strengths/welcome",
        icon: "spark",
      },
      {
        kind: "link",
        label: "Teams",
        href: "/strengths/teams",
        icon: "group",
        // Everyone in the company views its teams (0253); building
        // them stays with admins and guides, on the page itself.
      },
    ],
  },
];

// THE FLEET LIST, ON ITS OWN, AT THE VERY TOP.
//
// It used to sit inside the Guide HQ group, which hid it from a
// portfolio admin twice: that band is not theirs, and the link's own
// role list left them out too. They had no route to a company's
// settings page unless they were already scoped into it.
//
// A plain link rather than a group, because a group of one is a
// disclosure triangle in front of a single destination. Its band is
// decided in nav-bands.ts like every other.
const COMPANIES_ITEMS: readonly NavItem[] = [
  {
    kind: "link",
    label: "Companies",
    href: "/admin/companies",
    icon: "building",
    // No feature gate. The fleet list is not a module a company
    // subscribes to; it is how a cross-tenant role gets anywhere.
    feature: null,
    roles: ["system_admin", "aims_guide", "portfolio_admin"],
  },
];

// Cross-tenant top items shown for aims_guide + system_admin. Guide
// HQ is the guide's home base. Week in Review used to live here too
// but now sits inside Workspace along with everything else the
// currently-scoped company sees.
const GUIDE_HQ_ITEMS: readonly NavItem[] = [
  {
    kind: "group",
    label: "Coach HQ",
    feature: null,
    items: [
      {
        kind: "link",
        label: "Overview",
        href: "/hq",
        icon: "compass",
        roles: ["system_admin", "aims_guide"],
      },

    ],
  },
];

// The portfolio owner's own top band.
//
// ONE ITEM, AND THAT IS THE DESIGN. Guide HQ's band is Overview plus
// Companies, because a guide moves between a caseload view and a fleet
// list. /portfolio is both of those for this role: it lists every
// company and it is the home page. A second link would point at
// /admin/companies, which is the fleet-admin list and not theirs.
const PORTFOLIO_ITEMS: readonly NavItem[] = [
  {
    kind: "group",
    label: "Portfolio",
    feature: null,
    items: [
      {
        kind: "link",
        label: "Overview",
        href: "/portfolio",
        icon: "layers",
        roles: ["portfolio_admin", "system_admin"],
      },
    ],
  },
];

// Bottom band for a portfolio_admin who is scoped into a company.
//
// THE ONE /admin PATH THIS ROLE'S NAV CONTAINS, and it is a
// company-scoped one: the settings page for the company they are
// currently inside, not the fleet list. Two of the role's three
// administrative writes — settings and feature flags — live on that
// page and nowhere else, so a nav with no route to it would leave the
// role holding grants it cannot reach without typing a URL.
//
// Built per-render rather than as a constant because the href carries
// the scoped company id. Absent entirely when unscoped, which is the
// state /portfolio itself is for.
function portfolioBottomItems(
  scopedCompanyId: string | null | undefined
): readonly NavItem[] {
  if (!scopedCompanyId) return [];
  return [
    {
      kind: "group",
      label: "Admin",
      feature: null,
      items: [
        {
          kind: "link",
          label: "Company settings",
          href: `/admin/companies/${scopedCompanyId}`,
          icon: "gear",
          roles: ["portfolio_admin"],
        },
      ],
    },
  ];
}

// Rendered at the very bottom of the nav for system admins only,
// regardless of which company they are currently scoped into.
// Kept in its own group so it reads as a distinct "platform tools"
// band rather than mixing with the current company's rail.
const SYSTEM_ADMIN_BOTTOM_ITEMS: readonly NavItem[] = [
  {
    kind: "group",
    label: "System admin",
    feature: null,
    items: [
      {
        kind: "link",
        label: "Platform",
        href: "/admin/dashboard",
        icon: "pulse",
      },
      // Classroom authoring lives here rather than in Resources so
      // the group cleanly reads as "platform-wide tools only sysadmins
      // touch." The reader-side /classroom link (feature-gated for
      // companies) stays under Resources.
      {
        kind: "link",
        label: "Classroom admin",
        href: "/admin/classroom",
        icon: "bookmark",
      },
      // Same reasoning as Classroom admin: the Hub shapes what every
      // company sees in Ask Aimee, so it belongs with the
      // platform-wide tools rather than beside the /ask-aimee link
      // the company itself uses.
      {
        kind: "link",
        label: "Agent Hub",
        href: "/admin/agents",
        icon: "hub",
      },
    ],
  },
];

// Bottom band for company admins. Sends them to the /admin/companies
// entry which redirects straight to their own company's settings
// page (see src/app/(app)/admin/companies/page.tsx). Symmetric with
// the system-admin bottom group so both admin roles have a distinct
// "platform tools" band at the bottom.
const COMPANY_ADMIN_BOTTOM_ITEMS: readonly NavItem[] = [
  {
    kind: "group",
    label: "Admin",
    feature: null,
    items: [
      {
        kind: "link",
        label: "Company settings",
        href: "/admin/companies",
        icon: "building",
        roles: ["company_admin"],
      },
    ],
  },
];

export type SidebarProps = {
  // The SOAR demo switch (lib/brand/instance-brand.ts). Absent is AiMS.
  brand?: Brand;
  userName: string;
  userAvatarUrl?: string | null;
  userRole: NavRole;
  isSystemAdmin: boolean;
  contextLabel?: string;
  showExitScope?: boolean;
  scopedCompanyName?: string;
  // The company the caller is currently scoped into, when there is
  // one. Only the portfolio band uses it, to build the settings link.
  scopedCompanyId?: string | null;
  features?: readonly string[];
  // The bell's items, or a promise of them: the layout sends the page
  // before they are read (notifications/use-arriving.ts).
  notifications?: readonly NotificationItem[] | Promise<readonly NotificationItem[]>;
  // Initial collapsed state read from cookie server-side so first
  // paint matches the persisted preference — no post-hydration flicker.
  initialCollapsed?: boolean;
  // Section-group labels the user has collapsed. Same cookie-driven
  // pattern as `initialCollapsed` — layout reads the cookie, hands
  // the parsed list in, so the first paint matches the persisted
  // state instead of flashing all-expanded and snapping shut.
  initialCollapsedGroups?: readonly string[];
  // Whether Home is open: closed unless opened this browser session
  // (nav-group-state.ts, HOME_OPEN_COOKIE).
  initialHomeOpen?: boolean;
};

export function Sidebar({
  userName,
  userAvatarUrl = null,
  userRole,
  isSystemAdmin,
  contextLabel,
  showExitScope = false,
  scopedCompanyName,
  scopedCompanyId = null,
  features = [],
  notifications: notificationsSource = NO_NOTIFICATIONS,
  initialCollapsed = false,
  initialCollapsedGroups = [],
  initialHomeOpen = false,
  brand = "aims",
}: SidebarProps) {
  const pathname = usePathname() ?? "";
  const notifications = useArriving(notificationsSource, NO_NOTIFICATIONS);
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set(initialCollapsedGroups)
  );
  const [homeOpen, setHomeOpen] = useState(initialHomeOpen);
  const [mobileOpen, setMobileOpen] = useState(false);
  // Ref to the inner scrollable nav so we can position the current
  // page's link into view when the mobile drawer opens. Without this,
  // the nav's scrollTop persists between opens (or ends up scrolled
  // into the middle when the content is longer than the drawer),
  // making it look like top items — Dashboard, Companies — have
  // vanished when in fact they're just above the scroll fold.
  const navRef = useRef<HTMLElement>(null);
  const hamburgerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  // How many of the company's commitments need attention, beside
  // Commitments (the Scoreboard design). Read again on each page, so a
  // commitment closed on one page is off the count on the next.
  const [attention, setAttention] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    needsAttentionCountAction().then((n) => {
      if (live) setAttention(n);
    });
    return () => {
      live = false;
    };
  }, [pathname]);
  const badgeFor = (href: string) => (href === "/commitments" && attention ? attention : null);

  // Escape closes the mobile drawer and hands focus back to the button
  // that opened it. A menu open inside the drawer (the account menu)
  // takes the first Escape for itself and marks it handled, so one
  // press closes one thing.
  useEffect(() => {
    if (!mobileOpen) return;
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setMobileOpen(false);
      hamburgerRef.current?.focus();
    }
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [mobileOpen]);

  useEffect(() => {
    if (!mobileOpen) return;
    // Wait for the transform-based slide-in to start (rAF is enough)
    // before measuring positions, then bring the active link (or the
    // scroll top if no active link) into view. Prefer nearest so a
    // small scroll adjustment doesn't blow past the top when the
    // active item is already visible.
    const raf = requestAnimationFrame(() => {
      const nav = navRef.current;
      if (!nav) return;
      const active = nav.querySelector<HTMLElement>('[data-active="true"]');
      if (active) {
        active.scrollIntoView({ block: "nearest" });
      } else {
        nav.scrollTop = 0;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [mobileOpen]);

  const MAX_AGE = 60 * 60 * 24 * 365; // one year

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      // Persist for one year. Cookie (not localStorage) so the server
      // layout can read it on the next request and hand the correct
      // initial state to Sidebar — avoids a hydration jump.
      document.cookie = next
        ? `nav-collapsed=1; path=/; max-age=${MAX_AGE}; samesite=lax`
        : `nav-collapsed=; path=/; max-age=0; samesite=lax`;
      return next;
    });
  }

  function toggleGroup(label: string) {
    if (label === HOME_GROUP) {
      // A session cookie: no max-age, so it ends with the browser.
      const next = !homeOpen;
      document.cookie = next
        ? `${HOME_OPEN_COOKIE}=1; path=/; samesite=lax`
        : `${HOME_OPEN_COOKIE}=; path=/; max-age=0; samesite=lax`;
      setHomeOpen(next);
      return;
    }
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      // Same cookie-persistence rationale as `nav-collapsed`.
      //
      // ALWAYS WRITTEN, never cleared. Clearing it used to mean "all
      // expanded", and since Guide HQ and Portfolio now start closed
      // for somebody with no cookie, an absent cookie has to mean
      // "no preference yet" instead. Somebody who opens every group
      // gets the sentinel, so their choice survives the next page
      // load rather than snapping shut again.
      const value = serializeCollapsedGroups(next);
      document.cookie = `${NAV_GROUPS_COOKIE}=${encodeURIComponent(value)}; path=/; max-age=${MAX_AGE}; samesite=lax`;
      return next;
    });
  }

  function linkVisible(link: {
    roles?: readonly NavRole[];
    feature?: Feature | null;
  }): boolean {
    if (link.roles && !link.roles.includes(userRole)) return false;
    if (link.feature && !features.includes(link.feature)) return false;
    return true;
  }

  // Under the "nav-sections" switch (simplification review, change 4)
  // the company's pages are a handful of sections (sections.ts): each a
  // heading with its pages listed under it. A section with one page
  // for this person is that page's link alone, since a group of one is
  // a disclosure triangle in front of a single destination.
  const navSections = simplifyOn("nav-sections");
  const sectionItems: NavItem[] = visibleSections(userRole, features).flatMap((sec): NavItem[] => {
    const pages = visibleTabs(sec, userRole, features).map(
      (t): NavLink => ({ kind: "link", label: t.label, href: t.href, icon: t.icon })
    );
    // Home keeps its own name when it is one page ("Dashboard" is a
    // tab's name, read beside the others).
    // Ask Aimee is the first link after Home and Classroom the last
    // (Jason, 2026-10-30: both back in the sidebar from the account
    // menu). Where Home is one page they are the links either side of
    // nothing but it; where Home is a heading, the first and last
    // pages under it. Sidebar only: neither is one of Home's tabs.
    // Ask Aimee came off the sidebar for everyone (Jason, 2026-11-29);
    // Aimee is in her panel, and the AiMS Process links to her.
    const first: NavLink[] = [];
    const last: NavLink[] =
      sec.key === "home" && features.includes("classroom") ? [{ kind: "link", label: "Classroom", href: "/classroom", icon: "book" }] : [];
    if (pages.length === 1) {
      const item: NavItem = { ...pages[0], label: sec.key === "home" ? sec.label : pages[0].label, feature: null };
      return [item, ...[...first, ...last].map((l): NavItem => ({ ...l, feature: null }))];
    }
    return [{ kind: "group", label: sec.label, feature: null, items: [...first, ...pages, ...last] }];
  });

  const subscribedApp = navSections ? sectionItems : APP_ITEMS.flatMap<NavItem>((item) => {
    if (item.feature !== null && !features.includes(item.feature)) return [];
    if (item.kind === "link") return linkVisible(item) ? [item] : [];
    const filteredChildren = item.items.filter(linkVisible);
    if (filteredChildren.length === 0) return [];
    return [{ ...item, items: filteredChildren }];
  });

  const onAdminPicker =
    pathname === "/admin" ||
    pathname === "/admin/companies" ||
    pathname === "/admin/companies/";
  // While the caller is at Guide HQ, hide company-scoped nav items
  // (Dashboard, Chart, Plan, …) even if a scope cookie is set. The
  // cookie stays put so clicking Dashboard from anywhere else still
  // returns to the last-scoped company; /hq itself just doesn't show
  // those links because HQ is the unscoped home base.

  // GUIDE_HQ_ITEMS is Overview + Companies for guides/sysadmins.
  // Filter its children by role in case a guide-role assumption
  // changes; the group itself is admin/guide-only by construction.
  const guideHqItems = GUIDE_HQ_ITEMS.flatMap<NavItem>((item) => {
    if (item.kind === "link") return linkVisible(item) ? [item] : [];
    const filteredChildren = item.items.filter(linkVisible);
    if (filteredChildren.length === 0) return [];
    return [{ ...item, items: filteredChildren }];
  });
  // Filtered by role the same way every other band is, so the
  // constant above cannot be the only thing deciding who sees it.
  const companiesItems = COMPANIES_ITEMS.flatMap<NavItem>((item) =>
    item.kind === "link" && linkVisible(item) ? [item] : []
  );
  // The portfolio band, filtered by role the same way the guide band
  // is, so the constant above cannot be the only thing deciding who
  // sees it.
  const portfolioItems = PORTFOLIO_ITEMS.flatMap<NavItem>((item) => {
    if (item.kind === "link") return linkVisible(item) ? [item] : [];
    const filteredChildren = item.items.filter(linkVisible);
    if (filteredChildren.length === 0) return [];
    return [{ ...item, items: filteredChildren }];
  });

  // WHO SEES WHAT is decided in nav-bands.ts, as a pure function, so
  // it can be tested by calling it rather than by reading this file
  // with a regex. This maps its answer onto the actual item lists.
  const bands = navBandsFor({
    role: userRole,
    scopedIntoCompany: showExitScope,
    onPortfolioSurface: pathname === "/portfolio",
    onAdminPicker,
  });
  const byBand: Record<NavBand, readonly NavItem[]> = {
    companies: companiesItems,
    guideHq: guideHqItems,
    portfolio: portfolioItems,
    app: subscribedApp,
    systemAdminBottom: SYSTEM_ADMIN_BOTTOM_ITEMS,
    // Settings is a section of its own under "nav-sections".
    companyAdminBottom: navSections ? [] : COMPANY_ADMIN_BOTTOM_ITEMS,
    portfolioBottom: portfolioBottomItems(scopedCompanyId),
  };
  const items: NavItem[] = bands.flatMap((band) => [...byBand[band]]);

  return (
    <>
      {/* Mobile top strip — hidden on desktop. Slim so it doesn't
          steal vertical space; just the mark + hamburger + user. */}
      <div className={styles.mobileBar}>
        <button
          ref={hamburgerRef}
          type="button"
          className={styles.hamburger}
          aria-controls="sidebar-drawer"
          aria-expanded={mobileOpen}
          aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
          onClick={() => setMobileOpen((prev) => !prev)}
        >
          <span aria-hidden="true">{mobileOpen ? "×" : "☰"}</span>
        </button>
        <Link href="/" className={styles.mobileLogoLink} aria-label="AiMS HQ home">
          {brand === "soar" ? (
            <SoarMark compact />
          ) : (
            <Image
              src={LOGO_WHITE_SRC}
              alt="AiMS HQ"
              priority
              width={LOGO_INTRINSIC_WIDTH}
              height={LOGO_INTRINSIC_HEIGHT}
              className={styles.mobileLogo}
            />
          )}
        </Link>
      </div>

      <aside
        id="sidebar-drawer"
        className={styles.sidebar}
        data-collapsed={collapsed ? "true" : undefined}
        data-mobile-open={mobileOpen ? "true" : undefined}
        // The Scoreboard design, on every page (Jason, 2026-11-21).
        data-skin="scoreboard"
        aria-label="Primary"
      >
        <div className={styles.header}>
          <Link href="/" className={styles.logoLink} aria-label="AiMS HQ home">
            {brand === "soar" ? (
              <SoarMark compact={collapsed} />
            ) : (
              <Image
                src={collapsed ? LOGO_MARK_SRC : LOGO_WHITE_SRC}
                alt="AiMS HQ"
                priority
                width={LOGO_INTRINSIC_WIDTH}
                height={LOGO_INTRINSIC_HEIGHT}
                className={styles.logo}
              />
            )}
          </Link>
          <button
            type="button"
            className={styles.collapseToggle}
            onClick={toggleCollapsed}
            aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
            aria-pressed={collapsed}
            title={collapsed ? "Expand" : "Collapse"}
          >
            <span aria-hidden="true" className={styles.collapseChevron}>
              {collapsed ? "›" : "‹"}
            </span>
          </button>
        </div>

        {contextLabel ? (
          <div
            className={styles.contextPill}
            title={contextLabel}
            data-testid="context-pill"
          >
            <span className={styles.contextDot} aria-hidden="true" />
            <span className={styles.contextText}>{contextLabel}</span>
          </div>
        ) : null}

        <nav className={styles.nav} aria-label="Primary" ref={navRef}>
          {items.map((item, index) => {
            if (item.kind === "link") {
              return (
                <NavRow
                  key={item.href}
                  href={item.href}
                  icon={item.icon}
                  label={item.label}
                  active={isLinkActive(pathname, item.href)}
                  badge={badgeFor(item.href)}
                  collapsed={collapsed}
                />
              );
            }
            // In icons-only mode, section grouping is a visual concept
            // only — the label is hidden and we render all children as
            // icons regardless of the group's collapsed state. Toggling
            // groups only makes sense when the labels are visible.
            const groupCollapsed =
              !collapsed && (item.label === HOME_GROUP ? !homeOpen : collapsedGroups.has(item.label));
            const panelId = `nav-group-${item.label.toLowerCase().replace(/\s+/g, "-")}`;
            return (
              <div key={item.label} className={styles.section}>
                {collapsed ? (
                  <>
                    {index > 0 ? (
                      <div className={styles.sectionDivider} aria-hidden="true" />
                    ) : null}
                    {item.items.map((child) => (
                      <NavRow
                        key={child.href}
                        href={child.href}
                        icon={child.icon}
                        label={child.label}
                        active={isLinkActive(pathname, child.href)}
                        badge={badgeFor(child.href)}
                        collapsed={collapsed}
                      />
                    ))}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className={
                        item.accent
                          ? `${styles.sectionLabel} ${styles.sectionLabelAccent}`
                          : styles.sectionLabel
                      }
                      onClick={() => toggleGroup(item.label)}
                      aria-expanded={!groupCollapsed}
                      aria-controls={panelId}
                    >
                      <span>{item.label}</span>
                      <span
                        className={styles.sectionChevron}
                        data-open={!groupCollapsed ? "true" : undefined}
                        aria-hidden="true"
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      </span>
                    </button>
                    {!groupCollapsed ? (
                      <div id={panelId}>
                        {item.items.map((child) => (
                          <NavRow
                            key={child.href}
                            href={child.href}
                            icon={child.icon}
                            label={child.label}
                            active={isLinkActive(pathname, child.href)}
                            badge={badgeFor(child.href)}
                            collapsed={collapsed}
                          />
                        ))}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            );
          })}
        </nav>

        <div className={styles.footer}>
          <div className={styles.footerBell}>
            <NotificationBell items={[...notifications]} placement="up" />
          </div>
          <SidebarUserMenu
            userName={userName}
            userAvatarUrl={userAvatarUrl}
            showExitScope={isSystemAdmin && showExitScope}
            scopedCompanyName={scopedCompanyName}
            collapsed={collapsed}
            // Things about yourself rather than the company's work, out
            // of the sidebar under "nav-sections" (change 4).
            personalLinks={
              navSections
                ? [
                    ...(features.includes("strengths") ? [{ label: "My strengths", href: "/strengths/welcome" }] : []),
                  ]
                : []
            }
          />
        </div>
      </aside>

      {mobileOpen ? (
        <div
          className={styles.scrim}
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      ) : null}
    </>
  );
}

function NavRow({
  href,
  icon,
  label,
  active,
  collapsed,
  badge = null,
}: {
  href: string;
  icon: IconName;
  label: string;
  active: boolean;
  collapsed: boolean;
  // A count beside the label (the Scoreboard design's Commitments).
  badge?: number | null;
}) {
  return (
    <IntentLink
      href={href}
      className={styles.navRow}
      data-active={active ? "true" : undefined}
      aria-current={active ? "page" : undefined}
      title={collapsed ? label : undefined}
    >
      <span className={styles.navIcon} aria-hidden="true">
        <Icon name={icon} />
      </span>
      <span className={styles.navLabel}>{label}</span>
      {badge ? (
        <span className={styles.navBadge} aria-label={`${badge} need attention`}>
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </IntentLink>
  );
}

function isLinkActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function SidebarUserMenu({
  userName,
  userAvatarUrl,
  showExitScope,
  scopedCompanyName,
  collapsed,
  personalLinks = [],
}: {
  userName: string;
  userAvatarUrl: string | null;
  showExitScope: boolean;
  scopedCompanyName?: string;
  collapsed: boolean;
  personalLinks?: ReadonlyArray<{ label: string; href: string }>;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(event: MouseEvent) {
      if (!ref.current) return;
      if (!ref.current.contains(event.target as Node)) setOpen(false);
    }
    // Capture phase, and marked handled, so the mobile drawer's own
    // Escape (which listens in the bubble phase) leaves itself open.
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [open]);

  const initials = getInitials(userName);

  return (
    <div className={styles.userSlot} ref={ref}>
      <button
        type="button"
        className={styles.userButton}
        data-testid="user-menu-trigger"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={collapsed ? userName : undefined}
      >
        <span className={styles.userAvatar} aria-hidden="true">
          {userAvatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={userAvatarUrl}
              alt=""
              className={styles.userAvatarImg}
            />
          ) : (
            initials
          )}
        </span>
        <span className={styles.userName}>{userName}</span>
      </button>

      {open ? (
        <div className={styles.userMenu} role="menu">
          <Link href="/profile" className={styles.userMenuItem} role="menuitem">
            My profile
          </Link>
          {personalLinks.map((l) => (
            <Link key={l.href} href={l.href} className={styles.userMenuItem} role="menuitem" onClick={() => setOpen(false)}>
              {l.label}
            </Link>
          ))}
          {showExitScope ? (
            <form action={exitCompanyScopeAction}>
              <button
                type="submit"
                className={styles.userMenuItem}
                role="menuitem"
                data-testid="exit-company-scope"
              >
                Exit {scopedCompanyName ?? "company"}
              </button>
            </form>
          ) : null}
          <form
            action={signOutAction}
            onSubmit={() => posthog.reset()}
          >
            <button
              type="submit"
              className={styles.userMenuItem}
              role="menuitem"
            >
              Sign out
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "·";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// ---- Icons ---------------------------------------------------------
// Inline stroke SVGs at 18px, currentColor. One per nav item so the
// rail stays legible when collapsed to icons-only.

type IconName =
  | "dashboard"
  | "doc"
  | "people"
  | "chart"
  | "measure"
  | "calendar"
  | "check"
  | "meeting"
  | "sparkle"
  | "book"
  | "spark"
  | "building"
  | "gauge"
  | "hub"
  // EVERY DESTINATION GETS ITS OWN.
  //
  // Six icons were doing duty for two or three destinations each,
  // which is not a styling preference. On the collapsed rail the
  // label is gone and the icon is the only thing telling two rows
  // apart — "Issues/Solutions" and "Ask Aimee" both drew a sparkle,
  // so the rail showed the same mark twice and neither meant
  // anything.
  //
  // Reshuffling could not fix it: there were 14 icons and more than
  // 14 destinations, so some had to be drawn. nav-icons.test.ts
  // holds the line from here.
  //
  // The SAME destination appearing in two role-scoped menus keeps
  // one icon on purpose. /admin/companies is "Companies" in one and
  // "Company settings" in another; giving one place two faces is
  // the opposite of what this is for.
  | "lightbulb"
  | "compass"
  | "layers"
  | "group"
  | "pulse"
  | "gear"
  | "bookmark";

function Icon({ name }: { name: IconName }): ReactNode {
  switch (name) {
    // Issues become solutions, so the mark is the idea rather than
    // the problem.
    case "lightbulb":
      return (
        <Stroke>
          <path d="M9.3 18h5.4M10.3 21h3.4" />
          <path d="M12 3a6 6 0 0 0-3.4 10.9c.5.4.8 1 .8 1.6v.5h5.2v-.5c0-.6.3-1.2.8-1.6A6 6 0 0 0 12 3z" />
        </Stroke>
      );
    // A guide finding their way around somebody else's company.
    case "compass":
      return (
        <Stroke>
          <circle cx="12" cy="12" r="9" />
          <path d="M15.5 8.5l-2 5-5 2 2-5z" />
        </Stroke>
      );
    // A portfolio is companies stacked, seen from above.
    case "layers":
      return (
        <Stroke>
          <path d="M12 3l9 4.5-9 4.5-9-4.5L12 3z" />
          <path d="M3 12.5l9 4.5 9-4.5" />
          <path d="M3 17l9 4.5 9-4.5" />
        </Stroke>
      );
    // Three people standing together.
    //
    // The first draft was three circles joined by lines, which put
    // it beside "chart" and "hub" — both already node graphs — and
    // at 18px all three read as the same mark. The whole point of
    // this change is that two rows should not look alike, so a
    // third one was not the fix. Heads and shoulders instead: it
    // reads as people, and it is not "people", which is two figures
    // rather than a row of three.
    case "group":
      return (
        <Stroke>
          <circle cx="12" cy="7" r="2.6" />
          <path d="M7.6 19a4.4 4.4 0 0 1 8.8 0" />
          <circle cx="4.5" cy="10" r="2.1" />
          <path d="M1.5 18.2a3.4 3.4 0 0 1 3.6-3.3" />
          <circle cx="19.5" cy="10" r="2.1" />
          <path d="M22.5 18.2a3.4 3.4 0 0 0-3.6-3.3" />
        </Stroke>
      );
    // Platform health: a line with a life in it.
    case "pulse":
      return (
        <Stroke>
          <path d="M2 12h4l3-7 4 14 3-7h6" />
        </Stroke>
      );
    // Settings for ONE company, as against the list of them.
    case "gear":
      return (
        <Stroke>
          {/* Teeth on the RIM, not spokes to the centre. The first
              draft ran each line from r=2.6 inward and rendered as a
              sun — "brightness", not "settings". Short marks outside
              a second ring read as a cog at 18px. */}
          <circle cx="12" cy="12" r="3" />
          <circle cx="12" cy="12" r="6.4" />
          <path d="M12 2.4v3.2M12 18.4v3.2M21.6 12h-3.2M5.6 12h-3.2M18.8 5.2l-2.2 2.2M7.4 16.6l-2.2 2.2M18.8 18.8l-2.2-2.2M7.4 7.4L5.2 5.2" />
        </Stroke>
      );
    // Authoring the classroom rather than reading it: the book with
    // a marker in it.
    case "bookmark":
      return (
        <Stroke>
          <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H18a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6.5A1.5 1.5 0 0 1 5 19.5v-15z" />
          <path d="M5 17.5h14" />
          <path d="M9.5 3v7l2.2-1.6L13.9 10V3" />
        </Stroke>
      );
    case "dashboard":
      return (
        <Stroke>
          <rect x="3" y="3" width="7" height="9" rx="1.5" />
          <rect x="14" y="3" width="7" height="5" rx="1.5" />
          <rect x="14" y="12" width="7" height="9" rx="1.5" />
          <rect x="3" y="16" width="7" height="5" rx="1.5" />
        </Stroke>
      );
    case "doc":
      return (
        <Stroke>
          <path d="M6 3h9l4 4v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
          <path d="M14 3v5h5" />
          <path d="M8 13h8M8 17h5" />
        </Stroke>
      );
    case "people":
      return (
        <Stroke>
          <circle cx="9" cy="8" r="3.5" />
          <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
          <circle cx="17" cy="9" r="2.5" />
          <path d="M15 20a5.5 5.5 0 0 1 6.5-5.4" />
        </Stroke>
      );
    case "chart":
      return (
        <Stroke>
          <circle cx="12" cy="5" r="2.5" />
          <circle cx="5" cy="18" r="2.5" />
          <circle cx="19" cy="18" r="2.5" />
          <path d="M12 7.5v4M12 11.5L6 16M12 11.5L18 16" />
        </Stroke>
      );
    case "measure":
      return (
        <Stroke>
          <path d="M4 20V10M10 20V4M16 20v-8M22 20H2" />
        </Stroke>
      );
    case "calendar":
      return (
        <Stroke>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M3 10h18M8 3v4M16 3v4" />
        </Stroke>
      );
    case "check":
      return (
        <Stroke>
          <rect x="3" y="4" width="18" height="17" rx="2" />
          <path d="M8 12l3 3 5-6" />
        </Stroke>
      );
    case "meeting":
      return (
        <Stroke>
          <path d="M4 5h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" />
          <path d="M8 10h6M8 13h4" />
        </Stroke>
      );
    case "sparkle":
      return (
        <Stroke>
          <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3z" />
          <path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8L19 15z" />
        </Stroke>
      );
    case "book":
      return (
        <Stroke>
          <path d="M4 4h9a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4V4z" />
          <path d="M20 4h-2a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h3V4z" />
        </Stroke>
      );
    case "spark":
      return (
        <Stroke>
          <path d="M12 2v6M12 16v6M2 12h6M16 12h6M5 5l4 4M15 15l4 4M19 5l-4 4M9 15l-4 4" />
        </Stroke>
      );
    // A centre with spokes: the Agent Hub, literally. Distinct from
    // "sparkle", which Ask Aimee and Issues/Solutions already share,
    // and from "spark", which is the strengths asterisk.
    case "hub":
      return (
        <Stroke>
          <circle cx="12" cy="12" r="2.5" />
          <circle cx="5" cy="5" r="2" />
          <circle cx="19" cy="5" r="2" />
          <circle cx="12" cy="20" r="2" />
          <path d="M10.3 10.3 6.5 6.5M13.7 10.3l3.8-3.8M12 14.5V18" />
        </Stroke>
      );
    case "building":
      return (
        <Stroke>
          <path d="M4 21V6l8-3 8 3v15" />
          <path d="M4 21h16M9 10h.01M15 10h.01M9 14h.01M15 14h.01M9 18h.01M15 18h.01" />
        </Stroke>
      );
    case "gauge":
      // Speedometer arc + needle — reads as "how are we doing?" for
      // the AiMS Scorecard nav item.
      return (
        <Stroke>
          <path d="M4 15a8 8 0 0 1 16 0" />
          <path d="M12 15l4-4" />
          <circle cx="12" cy="15" r="1" />
        </Stroke>
      );
  }
}

function Stroke({ children }: { children: ReactNode }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}
