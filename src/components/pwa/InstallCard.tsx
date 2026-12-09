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
// Hidden only when already running installed. There is no dismiss
// (Jason, 2026-12-08): it lives on Profile, out of everyone's way, and
// a "Got it" that hid it for good left someone who tapped it by
// mistake with no way back to the steps.
//
//   Chrome, Edge (Android, computers): the browser's own install, from
//     the button.
//   iPhone, iPad: no install button exists there, so the two steps.
//   Safari on a Mac: File, then Add to Dock.
//   Anything else: nothing, rather than steps that do not work.

// Where the card's old "Got it" was remembered. Cleared, so it shows
// again for anyone who tapped it.
const OLD_DISMISSED_KEY = "aims-install-card-dismissed";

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
      const r = installRoute(
        navigator.userAgent,
        navigator.platform,
        navigator.maxTouchPoints,
        heldInstallPrompt() !== null,
      );
      setRoute(r === "none" ? "hidden" : r);
    };
    try {
      window.localStorage.removeItem(OLD_DISMISSED_KEY);
    } catch {
      // Storage blocked: nothing was kept there either.
    }
    decide();
    return onInstallPromptChange(decide);
  }, []);

  if (route === "hidden") return null;

  const install = async () => {
    const offer = heldInstallPrompt();
    if (!offer) return;
    await offer.prompt();
    await offer.userChoice;
    // The browser offers it once. Accepted, the app opens; declined,
    // the browser decides when to offer it again, and the card comes
    // back with it.
    clearInstallPrompt();
  };

  const intro =
    route === "prompt" ? (
      <>
        Open {appName} from its own icon, in its own window, like any other app.
      </>
    ) : route === "ios" ? (
      <>
        Open {appName} from its own icon, like any other app. In Safari or
        Chrome:
      </>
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
        {/* The installed icon exactly as it lands, unresized: a 4 KB file the service worker already holds.
            Inert (styles.icon): pressed on an iPhone it opened the image's own Share, which shares
            the picture, not the page (Jason, 2026-12-08). */}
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
              Tap the browser&apos;s own <ShareIcon /> <strong>Share</strong>{" "}
              button, the square with an arrow pointing up, not the picture
              on this page. Can&apos;t see it? Tap the web address to bring
              the browser&apos;s buttons back. If you see only{" "}
              <strong>&middot;&middot;&middot;</strong>, tap that, then{" "}
              <strong>Share</strong>. In Chrome, Share is at the top, beside
              the address.
            </li>
            <li>
              The list that opens starts with {appName}. Scroll down it and
              tap <AddIcon />{" "}
              <strong>Add to Home Screen</strong>. Not there? Tap{" "}
              <strong>More</strong> or <strong>Edit Actions</strong> at the
              bottom of the list.
            </li>
            <li>
              Tap <strong>Add</strong>. The {appName} icon is now on your
              home screen.
            </li>
            <li>
              Open {appName} from that icon and sign in once more. The app
              keeps its own sign-in, separate from the browser&apos;s.
            </li>
          </ol>
        </>
      ) : null}
      {route === "prompt" ? (
        <div className={styles.actions}>
          <button
            type="button"
            className={`${ui.btn} ${ui.btnPrimary}`}
            onClick={install}
          >
            Install {appName}
          </button>
        </div>
      ) : null}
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
