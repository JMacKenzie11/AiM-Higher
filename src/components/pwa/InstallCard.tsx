"use client";

import { useEffect, useState } from "react";
import ui from "@/components/ui/ui.module.css";
import styles from "./InstallCard.module.css";
import {
  clearInstallPrompt,
  heldInstallPrompt,
  onInstallPromptChange,
  runningInstalled,
} from "./install-prompt";
import { detectDevice, installRoute, type Device, type InstallRoute } from "./device";

// The install card on /profile (Jason, 2026-12-08): "Add AiMS-HQ to
// your home screen" on a phone, "…to your Dock" in Safari on a Mac,
// "Install AiMS-HQ" elsewhere.
// The one place the install is offered: nothing pops up on its own.
// Hidden only when already running installed. There is no dismiss
// (Jason, 2026-12-08): it lives on Profile, out of everyone's way, and
// a "Got it" that hid it for good left someone who tapped it by
// mistake with no way back to the steps.
//
// The steps are for the device and browser in front of the person
// (Jason, 2026-12-09), from device.ts:
//   iPhone, iPad (any browser): Share, then Add to Home Screen.
//   Safari on a Mac: File, then Add to Dock (Safari 17 and later).
//   Chrome, Edge on a computer: the browser's own install from the
//     button when it has offered one, else its address-bar icon or its
//     menu; then where the app lands on Windows, a Mac or elsewhere.
//   Android: the button, else the browser's menu.
//   Firefox 143+ on Windows: the web apps icon, then Add to taskbar.
//   Firefox elsewhere on a computer: it can't install; Chrome or Edge can.
//   Anything else: nothing, rather than steps that do not work.

// Where the card's old "Got it" was remembered. Cleared, so it shows
// again for anyone who tapped it.
const OLD_DISMISSED_KEY = "aims-install-card-dismissed";

type Shown = { route: Exclude<InstallRoute, "none">; device: Device; prompt: boolean } | null;

export function InstallCard({
  appName,
  iconSrc,
}: {
  appName: string;
  iconSrc: string;
}) {
  const [shown, setShown] = useState<Shown>(null);

  useEffect(() => {
    const decide = () => {
      if (runningInstalled()) return setShown(null);
      const device = detectDevice(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
      const prompt = heldInstallPrompt() !== null;
      const route = installRoute(device);
      // A browser we have no steps for still gets its own install
      // when it offers one (Opera, say), as the button.
      if (route === "none") return setShown(prompt ? { route: "chromium-desktop", device, prompt } : null);
      setShown({ route, device, prompt });
    };
    try {
      window.localStorage.removeItem(OLD_DISMISSED_KEY);
    } catch {
      // Storage blocked: nothing was kept there either.
    }
    decide();
    return onInstallPromptChange(decide);
  }, []);

  if (!shown) return null;
  const { route, device, prompt } = shown;

  const install = async () => {
    const offer = heldInstallPrompt();
    if (!offer) return;
    await offer.prompt();
    await offer.userChoice;
    // The browser offers it once. Accepted, the app opens; declined,
    // the browser decides when to offer it again, and until then the
    // card gives the address-bar and menu steps instead.
    clearInstallPrompt();
  };

  const intro =
    route === "ios" ? (
      <>
        Open {appName} from its own icon, like any other app. In Safari or
        Chrome:
      </>
    ) : route === "android" ? (
      <>Open {appName} from its own icon on your home screen, like any other app.</>
    ) : route === "mac-safari" || route === "mac-safari-old" ? (
      <>Open {appName} from your Dock, in its own window, like any other app.</>
    ) : route === "firefox-desktop" ? (
      <>
        {device.os === "windows" ? (
          <>
            Firefox can add {appName} to your taskbar from version 143. Update
            Firefox, or use Chrome or Edge.
          </>
        ) : (
          <>
            Firefox can&apos;t install apps here. To open {appName} from its own
            icon, in its own window, use Chrome or Edge.
          </>
        )}
      </>
    ) : (
      <>Open {appName} from its own icon, in its own window, like any other app.</>
    );

  // The profile cards' shape: the title as the navy band (ui.bandHost),
  // then the icon that will land on the home screen beside the first
  // line, so the steps below get the card's full width on a phone.
  return (
    <section className={styles.card} aria-labelledby="install-app">
      <h2 id="install-app">
        {route === "ios" || route === "android"
          ? `Add ${appName} to your home screen`
          : route === "mac-safari" || route === "mac-safari-old"
            ? `Add ${appName} to your Dock`
            : `Install ${appName}`}
      </h2>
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
      {route === "ios" ? <IosSteps appName={appName} /> : null}
      {route === "mac-safari" ? <MacSafariSteps appName={appName} /> : null}
      {route === "mac-safari-old" ? (
        <p className={styles.text}>
          Add to Dock needs Safari 17 or later, which comes with macOS Sonoma.
          Update your Mac, or open this page in Chrome or Edge and install{" "}
          {appName} from there.
        </p>
      ) : null}
      {route === "firefox-windows" ? (
        <ol className={styles.steps}>
          <li>
            Click the web apps icon in the address bar, then{" "}
            <strong>Add to taskbar</strong>.
          </li>
          <li>
            {appName} is then on your taskbar and in your Start menu, and opens
            in its own window.
          </li>
        </ol>
      ) : null}
      {route === "firefox-desktop" ? (
        <p className={styles.text}>
          Open this page there and the steps are here. Reminders work in
          Firefox without installing.
        </p>
      ) : null}
      {route === "chromium-desktop" || route === "android" ? (
        prompt ? (
          <>
            <div className={styles.actions}>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnPrimary}`}
                onClick={install}
              >
                Install {appName}
              </button>
            </div>
            <p className={styles.text}>
              Your browser asks you to confirm: choose <strong>Install</strong>.{" "}
              {route === "android" ? (
                <>The {appName} icon is then on your home screen.</>
              ) : (
                <AfterDesktopInstall device={device} appName={appName} />
              )}
            </p>
          </>
        ) : route === "android" ? (
          <AndroidSteps device={device} appName={appName} />
        ) : (
          <DesktopSteps device={device} appName={appName} />
        )
      ) : null}
    </section>
  );
}

function IosSteps({ appName }: { appName: string }) {
  return (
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
        Open {appName} from that icon. You&apos;re usually still signed
        in; if it asks, sign in once.
      </li>
    </ol>
  );
}

function MacSafariSteps({ appName }: { appName: string }) {
  return (
    <ol className={styles.steps}>
      <li>
        In the menu bar at the top of the screen, click <strong>File</strong>,
        then <strong>Add to Dock</strong>.
      </li>
      <li>
        Click <strong>Add</strong>. The {appName} icon is now in your Dock.
      </li>
      <li>
        Open {appName} from the Dock. If it asks, sign in once.
      </li>
    </ol>
  );
}

// Chrome or Edge on a computer, when the browser hasn't offered the
// install as a button: its address-bar icon, or its menu.
function DesktopSteps({ device, appName }: { device: Device; appName: string }) {
  return (
    <ol className={styles.steps}>
      <li>
        Click the install icon at the right end of the address bar, a screen
        with an arrow, then <strong>Install</strong>.
      </li>
      <li>
        No icon there?{" "}
        {device.browser === "edge" ? (
          <>
            Open Edge&apos;s menu, <strong>&middot;&middot;&middot;</strong> at
            the top right, then <strong>Apps</strong>, then{" "}
            <strong>Install {appName}</strong> (or{" "}
            <strong>Install this site as an app</strong>).
          </>
        ) : (
          <>
            Open the browser&apos;s menu, <strong>&#8942;</strong> at the top
            right, then <strong>Cast, save, and share</strong>, then{" "}
            <strong>Install {appName}</strong> (or{" "}
            <strong>Install page as app</strong>).
          </>
        )}
      </li>
      <li>
        <AfterDesktopInstall device={device} appName={appName} />
      </li>
    </ol>
  );
}

// Where the installed app is afterwards, by system.
function AfterDesktopInstall({ device, appName }: { device: Device; appName: string }) {
  if (device.os === "windows") {
    return (
      <>
        {appName} opens in its own window and is in your Start menu. To keep
        it on your taskbar, right-click its icon there and choose{" "}
        <strong>Pin to taskbar</strong>.
      </>
    );
  }
  if (device.os === "mac") {
    return (
      <>
        {appName} opens in its own window and is in your Applications folder.
        To keep it in your Dock, right-click its icon there, then{" "}
        <strong>Options</strong>, then <strong>Keep in Dock</strong>.
      </>
    );
  }
  return <>{appName} opens in its own window and is with your other apps.</>;
}

function AndroidSteps({ device, appName }: { device: Device; appName: string }) {
  return (
    <ol className={styles.steps}>
      <li>
        Open the browser&apos;s menu:{" "}
        {device.browser === "samsung" ? (
          <>
            <strong>&#8801;</strong> at the bottom right.
          </>
        ) : (
          <>
            <strong>&#8942;</strong>, at the top right in Chrome.
          </>
        )}
      </li>
      <li>
        {device.browser === "samsung" ? (
          <>
            Tap <strong>Add page to</strong>, then <strong>Home screen</strong>,
            then <strong>Add</strong>.
          </>
        ) : (
          <>
            Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>,
            then <strong>Install</strong> or <strong>Add</strong>.
          </>
        )}
      </li>
      <li>Open {appName} from its icon on your home screen.</li>
    </ol>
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
