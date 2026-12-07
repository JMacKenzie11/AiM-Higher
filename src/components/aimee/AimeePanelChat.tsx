"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChatView } from "@/app/(app)/coach/[profileId]/[conversationId]/ChatView";
import {
  newPanelChatAction,
  openAimeeNotificationAction,
  openPanelChatAction,
  type PanelChat,
  type PanelOpenResult,
  openPanelConversationAction,
} from "@/lib/aimee/panel-actions";
import { dismissGuideNudgeAction } from "@/lib/guide/actions";
import type { NotificationItem } from "@/lib/notifications/service";
import { forYouLabel } from "@/lib/notifications/kinds";
import { useReadOpenRecord } from "./OpenRecord";
import { panelGreeting, suggestionsFor } from "@/lib/aimee/suggestions";
import type { AimeeAsk } from "@/lib/aimee/ask";
import styles from "./AimeeLauncher.module.css";

// The panel conversation this tab is in. Session storage, so it lasts
// as long as the tab: a reload carries on, a new visit starts fresh.
const PANEL_CONVERSATION_KEY = "aimee:panel:conversation";
function storedPanelConversation(): string | null {
  try {
    return window.sessionStorage.getItem(PANEL_CONVERSATION_KEY);
  } catch {
    return null;
  }
}
function storePanelConversation(id: string) {
  try {
    window.sessionStorage.setItem(PANEL_CONVERSATION_KEY, id);
  } catch {
    // Storage off: the next visit, or a reload, starts fresh.
  }
}

// THE CONVERSATION IN AIMEE'S PANEL (Steps 3 and 5).
//
// Loaded the first time the panel opens, not with the page: the page
// underneath is somebody else's, and most page loads never open the
// panel. After that it stays mounted with the panel (keepMounted), so
// closing and reopening, or moving to another page, keeps the thread
// and any reply still arriving.
//
// A new visit opens a new conversation; within a visit (this browser
// tab: a reload, or the panel closed and opened again) it carries on
// with the one the person was in (lib/aimee/panel-open.ts). "New
// conversation" starts another. When there are earlier conversations,
// a link at the top goes to the Aimee page, where they are kept.
// A conversation started here never writes coach memory.
//
// "For you" (Step 5): Aimee's invitations to debrief a meeting, and
// chats someone shared, which used to sit in the bell. Opening one
// shows it here in place of the panel conversation; "Not now" on an
// invitation records the decline exactly as the bell did.

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string; href?: string }
  | { kind: "ready"; chat: PanelChat };

export function AimeePanelChat({
  active,
  notifications,
  composerRef,
  focusOnLoad = false,
  ask = null,
  onAskTaken,
}: {
  active: boolean;
  notifications: NotificationItem[];
  composerRef?: React.RefObject<HTMLTextAreaElement | null>;
  // Move focus into the message box once the conversation has loaded
  // (the first open, when there was nothing to focus yet). Not on a
  // phone, where it would throw up the keyboard.
  focusOnLoad?: boolean;
  // A question a page put to Aimee (lib/aimee/ask.ts). It goes into a
  // panel conversation with nothing in it yet: the one on screen when
  // it is empty, else a new one, so it never lands in the middle of
  // another thread or in a conversation someone shared.
  ask?: (AimeeAsk & { n: number }) | null;
  onAskTaken?: () => void;
}) {
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  // Whether the conversation on screen has anything from the person yet.
  const [hasTurns, setHasTurns] = useState(false);
  const loaded = useRef(false);

  // What the panel is beside, read when a message is sent: the path,
  // and a record a drawer has open. Pattern and id only (Step 4).
  const pathname = usePathname() ?? "/";
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  const readOpenRecord = useReadOpenRecord();
  const pageContext = useCallback(
    () => ({ path: pathRef.current, record: readOpenRecord() }),
    [readOpenRecord]
  );

  const show = useCallback((result: PanelOpenResult) => {
    if (result.ok) setState({ kind: "ready", chat: result.chat });
    else setState({ kind: "error", message: result.message, href: "href" in result ? result.href : undefined });
  }, []);

  const run = useCallback(
    (load: () => Promise<PanelOpenResult>, failure: string, after?: () => void) => {
      setBusy(true);
      // Off the screen at once: typing into the conversation that is
      // about to be replaced would lose what was typed, and its reply.
      setState({ kind: "loading" });
      load()
        .then((r) => {
          show(r);
          after?.();
        })
        .catch(() => setState({ kind: "error", message: failure }))
        .finally(() => setBusy(false));
    },
    [show]
  );

  useEffect(() => {
    if (!active || loaded.current) return;
    loaded.current = true;
    setState({ kind: "loading" });
    openPanelChatAction(storedPanelConversation())
      .then(show)
      .catch(() => {
        loaded.current = false;
        setState({ kind: "error", message: "Aimee could not be reached. Close the panel and try again." });
      });
  }, [active, show]);

  const ready = state.kind === "ready";
  useEffect(() => {
    if (ready && active && focusOnLoad) composerRef?.current?.focus();
  }, [ready, active, focusOnLoad, composerRef]);

  const startNew = () => run(newPanelChatAction, "A new conversation could not be started. Try again.");
  const backToPanel = () =>
    run(() => openPanelChatAction(storedPanelConversation()), "Your conversation could not be opened. Try again.");
  // A guided session started from Aimee's offer opens here, beside the
  // page, with "Your conversation" to come back.
  const openSession = (id: string) =>
    run(() => openPanelConversationAction(id), "That session could not be opened. Try again.");
  // Opening an item. On success the conversation shows and the
  // layout's notifications refresh, so the item leaves "For you" and
  // the badge counts down. When it can't be opened, the reason goes ON
  // THE ITEM and the conversation that was on screen comes back
  // (2026-09-29): an error in place of the chat lost what was there.
  const [itemErrors, setItemErrors] = useState<Record<string, { message: string; href?: string }>>({});
  const openNotification = (id: string) => {
    const previous = state;
    setBusy(true);
    setItemErrors(({ [id]: _cleared, ...rest }) => rest);
    setState({ kind: "loading" });
    openAimeeNotificationAction(id)
      .then((r) => {
        if (r.ok) {
          setState({ kind: "ready", chat: r.chat });
          router.refresh();
        } else {
          setState(previous);
          setItemErrors((e) => ({ ...e, [id]: { message: r.message, href: "href" in r ? r.href : undefined } }));
        }
      })
      .catch(() => {
        setState(previous);
        setItemErrors((e) => ({ ...e, [id]: { message: "That could not be opened. Try again." } }));
      })
      .finally(() => setBusy(false));
  };

  const chat = state.kind === "ready" ? state.chat : null;
  const isPanelConversation = chat?.conversation.origin === "panel";
  // Only the person's own: a chat someone shared from their panel is
  // origin "panel" too, and must not become the one this tab carries on.
  const panelConversationId =
    isPanelConversation && chat?.access === "owner" && chat.conversation.created_by === chat.currentUserId
      ? chat.conversation.id
      : undefined;
  useEffect(() => {
    if (panelConversationId) storePanelConversation(panelConversationId);
  }, [panelConversationId]);
  const showEarlier = Boolean(isPanelConversation && chat?.earlierConversations);

  // The page's question, handed to the conversation once it is one it
  // can go into. `delivered` is what ChatView acts on.
  const [delivered, setDelivered] = useState<(AimeeAsk & { n: number }) | null>(null);
  const takingAsk = useRef<number | null>(null);
  useEffect(() => {
    if (!ask || !chat || busy || takingAsk.current === ask.n) return;
    takingAsk.current = ask.n;
    const give = () => {
      setDelivered(ask);
      onAskTaken?.();
    };
    if (isPanelConversation && !hasTurns) give();
    else run(newPanelChatAction, "A new conversation could not be started. Try again.", give);
  }, [ask, chat, busy, isPanelConversation, hasTurns, run, onAskTaken]);

  return (
    <section className={styles.chat} aria-label="Conversation with Aimee">
      {notifications.length > 0 ? (
        <section className={styles.forYou} aria-labelledby="aimee-for-you">
          <h3 id="aimee-for-you" className={styles.forYouHeading}>
            For you
          </h3>
          <ul className={styles.forYouList}>
            {notifications.map((n) => (
              <li key={n.id} className={styles.forYouItem}>
                {n.card ? (
                  // The Guide's card (0241): which meeting, linking to
                  // its summary; the strength; and the invitation.
                  <>
                    <Link href={n.card.meetingHref} className={styles.forYouMeeting}>
                      {n.card.meetingLabel}
                    </Link>
                    <span className={`${styles.forYouTitle} ${styles.forYouHeadline}`}>{n.title}</span>
                    {n.card.invitation ? (
                      <span className={styles.forYouInvitation}>{n.card.invitation}</span>
                    ) : null}
                  </>
                ) : (
                  <>
                    {forYouLabel(n) ? <span className={styles.forYouEyebrow}>{forYouLabel(n)}</span> : null}
                    <span className={styles.forYouTitle}>{n.title}</span>
                  </>
                )}
                {itemErrors[n.id] ? (
                  <span className={styles.forYouError} role="status">
                    {itemErrors[n.id].message}
                    {itemErrors[n.id].href ? (
                      <>
                        {" "}
                        <Link href={itemErrors[n.id].href!}>Open it</Link>
                      </>
                    ) : null}
                  </span>
                ) : null}
                <span className={styles.forYouActions}>
                  <button type="button" className={styles.forYouOpen} disabled={busy} onClick={() => openNotification(n.id)}>
                    {n.kind === "guide-nudge" ? "Talk it through" : "Open the chat"}
                  </button>
                  {n.kind === "guide-nudge" ? <NotNow id={n.id} /> : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* The bar: a debrief's or shared chat's label and the way back,
          and "New conversation" once something has been said. While the
          panel's own conversation is empty it is already a new one, so
          there is nothing to show (Jason, 2026-09-29), except the link
          to earlier conversations when there are any (2026-12-07). */}
      {(chat && !isPanelConversation) || hasTurns || showEarlier ? (
      <div className={styles.chatBar}>
        {chat && !isPanelConversation ? (
          <span className={styles.chatBarLabel}>
            {chat.practice ? chat.practice.title : chat.access === "owner" ? chat.conversation.title : "Shared with you"}
            {" · "}
            <Link href={`/ask-aimee/${chat.conversation.id}`}>Open on the Aimee page</Link>
          </span>
        ) : showEarlier ? (
          <span className={styles.chatBarLabel}>
            <Link href="/ask-aimee">Earlier conversations with Aimee</Link>
          </span>
        ) : (
          <span />
        )}
        {hasTurns || (chat && !isPanelConversation) ? (
        <span className={styles.chatBarActions}>
          {chat && !isPanelConversation ? (
            <button type="button" className={styles.newButton} onClick={backToPanel} disabled={busy}>
              Your conversation
            </button>
          ) : null}
          <button type="button" className={styles.newButton} onClick={startNew} disabled={busy || state.kind === "loading"}>
            New conversation
          </button>
        </span>
        ) : null}
      </div>
      ) : null}

      {chat ? (
        <ChatView
          // A different conversation is a new component: ChatView holds
          // its thread in state and only reads initialMessages once.
          key={chat.conversation.id}
          variant="panel"
          conversation={chat.conversation}
          initialMessages={chat.messages}
          openablePatterns={chat.openablePatterns}
          currentUserId={chat.currentUserId}
          senders={chat.senders}
          access={chat.access}
          practice={chat.practice}
          subjectName={null}
          subjectPosition={null}
          firstName={null}
          // Page context is for the panel's own conversations only.
          pageContext={isPanelConversation ? pageContext : undefined}
          panelGreeting={panelGreeting(chat.firstName)}
          panelSuggestions={suggestionsFor(pathname, chat.role)}
          composerRef={composerRef}
          onHasUserTurns={setHasTurns}
          onOpenConversation={openSession}
          ask={delivered && delivered.n === takingAsk.current ? delivered : null}
        />
      ) : state.kind === "error" ? (
        <p className={styles.chatNote} role="status">
          {state.message}
          {state.href ? (
            <>
              {" "}
              <Link href={state.href}>Open it</Link>
            </>
          ) : null}
        </p>
      ) : (
        <p className={styles.chatNote} role="status">
          Loading…
        </p>
      )}
    </section>
  );
}

// "Not now" on an invitation: the same action as the bell's, which
// records that the recipient declined (guide_nudges) as well as putting
// the notification away. Disabled while in flight; the item leaves when
// the layout revalidates.
function NotNow({ id }: { id: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      className={styles.forYouNotNow}
      disabled={pending}
      onClick={() => {
        startTransition(async () => {
          await dismissGuideNudgeAction(id);
        });
      }}
    >
      {pending ? "Putting it away…" : "Not now"}
    </button>
  );
}
