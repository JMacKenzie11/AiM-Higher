"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Drawer } from "@/components/ui/Drawer";
import { recordPanelEventAction } from "@/lib/aimee/panel-actions";
import { AIMEE_ASK_EVENT, askAimee, readAimeeAsk, type AimeeAsk } from "@/lib/aimee/ask";
import { exampleQuestion } from "@/lib/aimee/example-questions";
import type { NotificationItem } from "@/lib/notifications/service";
import { useArriving } from "@/lib/notifications/use-arriving";
import styles from "./AimeeLauncher.module.css";

// AIMEE'S PILL AND PANEL, in the corner the "?" help button used
// (docs/investigations/aimee-panel.md).
//
// THE PILL (Jason, 2026-12-07; board A of
// https://claude.ai/artifact/EQoTuuEmzmaYAxCemVyCCL, built to match it):
// "Ask Aimee anything" on the brand gradient, with her mark, in place of
// a 44px circle that was easy to miss and said nothing. Above it, one
// example question in a bubble, a different one as the person moves
// between pages, to show how wide "anything" is; clicking it asks it.
// The bubble is hidden on a phone and while the panel is open.
//
// A conversation with Aimee (AimeePanelChat): her last one started in
// the panel, or a new one, opening with a greeting and a few questions
// for the page. Everyone gets it, in place of the "?".
//
// NO "ABOUT THIS PAGE" (Jason, 2026-09-29). People do their interacting
// through Aimee; the page's help is what she answers from (search_help),
// not a document the panel shows them.
//
// ---- A PANEL THAT DOES NOT BLOCK THE PAGE ----------------------------
//
// Desktop: the house Drawer's `side` mode. A labelled complementary
// region, no scrim, no aria-modal, no focus trap. It floats over the
// page's right-hand edge (Jason, 2026-09-29) and the page keeps its
// width, so everything not under it stays usable. Opening moves focus into the panel, Escape closes it
// and returns focus to the button.
//
// Phone (768px and under, the sidebar's breakpoint): the panel covers
// the screen, so it is a dialog, with focus kept inside until closed.
//
// ---- THE SHORTCUT: Ctrl+. ----------------------------------------------
//
// Opens the panel, or brings focus back into it when it is open. Ctrl,
// not Cmd, on a Mac as well: Cmd+. is Stop in Safari and Firefox on a
// Mac, while Ctrl+. is bound by none of Chrome, Edge, Firefox or Safari
// on Mac or Windows, types no character on either, and is not an
// accessibility shortcut (VoiceOver uses Ctrl+Option, NVDA and JAWS use
// Insert or Caps Lock). Alt+A, the first proposal, types "å" on a Mac.
// The e2e spec checks the keypress reaches the page in Chromium,
// Firefox and WebKit.

// ---- THE CONVERSATION IS FETCHED ON FIRST OPEN -------------------------
//
// This launcher is in the (app) layout, so what it imports is
// downloaded on every page. The conversation brings ChatView and the
// markdown renderer with it (about 62 kB compressed), and most page
// loads never open the panel. So it is its own file: fetched when the
// pointer or keyboard focus reaches the button (so it is usually there
// before the click), drawn from the first open on, and kept mounted
// after that exactly as before.
const loadPanelChat = () => import("./AimeePanelChat");
const AimeePanelChat = dynamic(() => loadPanelChat().then((m) => m.AimeePanelChat), {
  ssr: false,
});

const PHONE = "(max-width: 768px)";

function usePhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(PHONE);
    const update = () => setPhone(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return phone;
}

export function isAimeeShortcut(e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key">): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key === ".";
}

// notifications: Aimee's own (invitations to debrief a meeting, and
// shared chats), split from the bell's by the layout
// (notifications/kinds.ts). Their count is the icon's badge.
//
// They may come as a promise: the layout sends the page before they are
// read, and the badge fills in when they land (use-arriving.ts).
const NO_NOTIFICATIONS: NotificationItem[] = [];

export function AimeeLauncher({
  notifications: notificationsSource = NO_NOTIFICATIONS,
}: {
  notifications?: NotificationItem[] | Promise<NotificationItem[]>;
}) {
  const notifications = useArriving(notificationsSource, NO_NOTIFICATIONS);
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  // One example per page visit, moving on as the person moves between
  // pages. Starts at a random place after the first render, so the
  // server and browser agree on the first paint.
  const [exampleAt, setExampleAt] = useState<number | null>(null);
  useEffect(() => {
    setExampleAt((n) => (n === null ? Math.floor(Math.random() * 1000) : n + 1));
  }, [pathname]);
  const example = exampleAt === null ? null : exampleQuestion(exampleAt);
  // True from the first open on. The conversation is not drawn before
  // that; after it, it stays mounted with the panel (keepMounted).
  const [everOpened, setEverOpened] = useState(false);
  useEffect(() => {
    if (open) setEverOpened(true);
  }, [open]);
  const phone = usePhone();
  // The message box, where focus goes on a computer. Not on a phone:
  // focusing it there throws the keyboard up the moment the panel opens.
  const composer = useRef<HTMLTextAreaElement>(null);
  // The pill, so asking from the example can hand focus to it first:
  // the example goes away when the panel opens, and the panel returns
  // focus on close to whatever had it on open.
  const launcherRef = useRef<HTMLButtonElement>(null);
  // A question a page put to Aimee (lib/aimee/ask.ts), with a number so
  // the same question asked twice is still a new ask.
  const [ask, setAsk] = useState<(AimeeAsk & { n: number }) | null>(null);
  useEffect(() => {
    let n = 0;
    function onAsk(e: Event) {
      const a = readAimeeAsk(e);
      if (!a) return;
      void loadPanelChat();
      setAsk({ ...a, n: ++n });
      setOpen(true);
    }
    window.addEventListener(AIMEE_ASK_EVENT, onAsk);
    return () => window.removeEventListener(AIMEE_ASK_EVENT, onAsk);
  }, []);

  // Counted in the database for the weekly report (aimee:uptake).
  // Only that it opened.
  useEffect(() => {
    if (open) void recordPanelEventAction("opened").catch(() => {});
  }, [open]);

  // Says the panel is open, on desktop: the corner button steps to the
  // panel's edge, and other drawers open beside it rather than under it.
  useEffect(() => {
    const root = document.documentElement;
    if (open && !phone) root.dataset.aimeePanel = "open";
    else delete root.dataset.aimeePanel;
    return () => {
      delete root.dataset.aimeePanel;
    };
  }, [open, phone]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!isAimeeShortcut(e)) return;
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        (composer.current ?? document.querySelector<HTMLElement>('[data-testid="aimee-panel"]'))?.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, pathname]);

  const launcherClass = [styles.launcher, open ? styles.launcherOpen : "", open && phone ? styles.launcherHidden : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      {example && !open && !phone ? (
        <button
          type="button"
          className={styles.example}
          data-testid="aimee-example"
          onPointerEnter={() => void loadPanelChat()}
          onClick={() => {
            launcherRef.current?.focus();
            askAimee({ text: example, send: true });
          }}
        >
          &ldquo;{example}&rdquo;
        </button>
      ) : null}
      <button
        type="button"
        ref={launcherRef}
        className={launcherClass}
        data-testid="corner-launcher"
        aria-label={
          open
            ? "Close Aimee"
            : notifications.length > 0
              ? `Ask Aimee anything, ${notifications.length} waiting for you`
              : "Ask Aimee anything"
        }
        aria-expanded={open}
        aria-controls="aimee-panel"
        title="Aimee (Ctrl+.)"
        onPointerEnter={() => void loadPanelChat()}
        onFocus={() => void loadPanelChat()}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={styles.mark} aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/aimee/aimee-icon-white-128.png" alt="" width={24} height={24} />
        </span>
        <span className={styles.label} aria-hidden="true">
          Ask Aimee <span className={styles.labelAccent}>anything</span>
        </span>
        {notifications.length > 0 ? (
          <span className={styles.badge} aria-hidden="true" data-testid="aimee-badge">
            {notifications.length}
          </span>
        ) : null}
      </button>
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title="Ask Aimee"
        side={!phone}
        trapFocus={phone}
        keepMounted
        name="aimee-panel"
        testId="aimee-panel"
        initialFocusRef={phone ? undefined : composer}
        fill
      >
        <div id="aimee-panel" className={styles.body}>
          {open || everOpened ? (
            <AimeePanelChat
              active={open}
              notifications={notifications}
              composerRef={composer}
              focusOnLoad={!phone}
              ask={ask}
              onAskTaken={() => setAsk(null)}
            />
          ) : null}
        </div>
      </Drawer>
    </>
  );
}
