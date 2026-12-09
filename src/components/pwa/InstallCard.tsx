"use client";

import { useEffect, useState } from "react";
import ui from "@/components/ui/ui.module.css";
import styles from "./InstallCard.module.css";
import {
  clearInstallPrompt,
  heldInstallPrompt,
  installRoute,
  onInstallPromptChange,
  runningInstalled,
  type InstallRoute,
} from "./install-prompt";

// "Add AiMS-HQ to your home screen", on /profile (Jason, 2026-12-08).
// The one place the install is offered: nothing pops up on its own.
// Hidden when already running installed, and once dismissed, in this
// browser (a dismissal is the person's answer, not a setting to sync).
//
//   Chrome, Edge (Android, computers): the browser's own install, from
//     the button.
//   iPhone, iPad: no install button exists there, so the two steps.
//   Safari on a Mac: File, then Add to Dock.
//   Anything else: nothing, rather than steps that do not work.

const DISMISSED_KEY = "aims-install-card-dismissed";

export function InstallCard({
  appName,
  iconSrc,
}: {
  appName: string;
  iconSrc: string;
}) {
  const [route, setRoute] = useState<InstallRoute | "hidden">("hidden");

  useEffect(() => {
    const decide = () => {
      if (runningInstalled()) return setRoute("hidden");
      try {
        if (window.localStorage.getItem(DISMISSED_KEY))
          return setRoute("hidden");
      } catch {
        // Storage blocked: show it; dismissing just won't stick.
      }
      const r = installRoute(
        navigator.userAgent,
        navigator.platform,
        navigator.maxTouchPoints,
        heldInstallPrompt() !== null,
      );
      setRoute(r === "none" ? "hidden" : r);
    };
    decide();
    return onInstallPromptChange(decide);
  }, []);

  if (route === "hidden") return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(DISMISSED_KEY, new Date().toISOString());
    } catch {
      // As above.
    }
    setRoute("hidden");
  };

  const install = async () => {
    const offer = heldInstallPrompt();
    if (!offer) return;
    await offer.prompt();
    const { outcome } = await offer.userChoice;
    // The browser offers it once; either way the card's job is done
    // for now. Accepted, the app opens; declined, it is a dismissal.
    clearInstallPrompt();
    if (outcome === "dismissed") dismiss();
  };

  const intro =
    route === "prompt" ? (
      <>
        Open {appName} from its own icon, in its own window, like any other app.
      </>
    ) : route === "ios" ? (
      <>Open {appName} from its own icon, like any other app. In Safari:</>
    ) : (
      <>
        Open {appName} from your Dock, in its own window. In Safari, choose{" "}
        <strong>File</strong>, then <strong>Add to Dock</strong>.
      </>
    );

  // The profile cards' shape: the title as the navy band (ui.bandHost),
  // then the icon that will land on the home screen beside the first
  // line, so the steps below get the card's full width on a phone.
  return (
    <section className={styles.card} aria-labelledby="install-app">
      <h2 id="install-app">Add {appName} to your home screen</h2>
      <div className={styles.intro}>
        {/* The installed icon exactly as it lands, unresized: a 4 KB file the service worker already holds. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={iconSrc}
          alt=""
          width={48}
          height={48}
          className={styles.icon}
        />
        <p className={styles.text}>{intro}</p>
      </div>
      {route === "ios" ? (
        <>
          <ol className={styles.steps}>
            <li>
              Tap <ShareIcon /> <strong>Share</strong>.
            </li>
            <li>
              Tap <AddIcon /> <strong>Add to Home Screen</strong>, then{" "}
              <strong>Add</strong>.
            </li>
          </ol>
          <p className={styles.text}>
            Then sign in once more in the app: it keeps its own sign-in,
            separate from Safari.
          </p>
        </>
      ) : null}
      <div className={styles.actions}>
        {route === "prompt" ? (
          <button
            type="button"
            className={`${ui.btn} ${ui.btnPrimary}`}
            onClick={install}
          >
            Install {appName}
          </button>
        ) : null}
        <button
          type="button"
          className={`${ui.btn} ${ui.btnGhost}`}
          onClick={dismiss}
        >
          {route === "prompt" ? "Not now" : "Got it"}
        </button>
      </div>
    </section>
  );
}

// Safari's own symbols, drawn small beside the words that name them.
function ShareIcon() {
  return (
    <svg className={styles.glyph} viewBox="0 0 20 20" aria-hidden="true">
      <path
        d="M10 2v10M6.5 5.5 10 2l3.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6 8H4.5v10h11V8H14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function AddIcon() {
  return (
    <svg className={styles.glyph} viewBox="0 0 20 20" aria-hidden="true">
      <rect
        x="3"
        y="3"
        width="14"
        height="14"
        rx="3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M10 6.5v7M6.5 10h7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
