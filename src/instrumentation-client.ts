// This file configures the initialization of Sentry on the client.
// The added config here will be used whenever a users loads a page in their browser.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import {
  browserSentryEnvironment,
  sentryEnabledForHostname,
} from "@/lib/observability/sentry-enabled";
import {
  DATA_COLLECTION,
  scrubEvent,
  scrubPersonalDataIntegration,
} from "@/lib/observability/scrub-event";

// Sentry runs on Vercel deployments only. The browser cannot see
// VERCEL, so it decides from the host the page was served on: off for
// localhost, *.local and private LAN addresses (the dev server reached
// from a phone). Local dev, local builds and e2e runs all use the dev
// database, which holds copies of client data. See docs/deployment.md,
// "Error monitoring".
const sentryEnabled =
  typeof window !== "undefined" &&
  process.env.NEXT_PUBLIC_VERCEL_ENV !== "development" &&
  sentryEnabledForHostname(window.location.hostname);

Sentry.init({
  enabled: sentryEnabled,
  // "production" or "preview" when the Vercel build exposed it.
  environment: browserSentryEnvironment(process.env.NEXT_PUBLIC_VERCEL_ENV),

  dsn: "https://cfe4404b707a11cbf34a5f659d927ad6@o4511878465978368.ingest.us.sentry.io/4511878475415552",

  // No Session Replay (Jason, 2026-12-09: never needed). Its recorder
  // took a page snapshot every 60 seconds, each time adding and
  // removing a hidden iframe, and in Safari 26.5 that crashed the page
  // ("This web app was reloaded because a problem occurred"; see
  // docs/deployment.md, Error monitoring).
  integrations: [scrubPersonalDataIntegration()],

  // 10% traces — same reasoning as sentry.server.config.ts (Vercel
  // + free tier gets loud fast). Bump if we need higher fidelity.
  tracesSampleRate: 0.1,
  // Enable logs to be sent to Sentry
  enableLogs: true,

  // No IP addresses, cookies, headers, query strings, or request and
  // response bodies. See src/lib/observability/scrub-event.ts. This
  // used to be `dataCollection: {}`, and in @sentry/core 10.69 an
  // empty object turns every category ON, including userInfo, which
  // tells Sentry to infer and store the visitor's IP address.
  sendDefaultPii: false,
  dataCollection: DATA_COLLECTION,

  beforeSend(event) {
    return scrubEvent(event);
  },
  beforeSendTransaction(event) {
    return scrubEvent(event);
  },
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
