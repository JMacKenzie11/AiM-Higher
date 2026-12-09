import type { Brand } from "@/lib/brand/instance-brand";
import { APP_COLOURS } from "./colours.generated";

// THE INSTALLED APP (Jason, 2026-12-08): AiMS-HQ on a phone's home
// screen or a computer's dock, in its own window.
//
// One deployment serves every instance, so the manifest is built per
// request (src/app/manifest.webmanifest/route.ts): its addresses are the
// requesting host's, so an app installed from promiseone opens
// promiseone, and the SOAR demo brand (instance_settings.brand) gets
// its own name, icon and colours.
//
// start_url carries ?source=app so that someone signed out, opening the
// app, goes to sign-in rather than the public landing page (middleware).
// Signed in, / sends each role to its home as it always has. id stays
// "/" so changing start_url later never makes the app a different app.

export type AppIdentity = { name: string; shortName: string; iconBase: string; navy: string; sand: string };

export function appIdentity(brand: Brand): AppIdentity {
  const colours = APP_COLOURS[brand];
  return brand === "soar"
    ? { name: "SOAR", shortName: "SOAR", iconBase: "/icons/soar", ...colours }
    : { name: "AiMS-HQ", shortName: "AiMS-HQ", iconBase: "/icons/aims", ...colours };
}

export const APP_MANIFEST_PATH = "/manifest.webmanifest";
export const APP_START_PARAM = "source";
export const APP_START_VALUE = "app";

export function buildManifest(origin: string, brand: Brand) {
  const app = appIdentity(brand);
  return {
    id: `${origin}/`,
    name: app.name,
    short_name: app.shortName,
    description: "Leadership simplified. Results amplified.",
    start_url: `${origin}/?${APP_START_PARAM}=${APP_START_VALUE}`,
    scope: `${origin}/`,
    display: "standalone",
    orientation: "any",
    background_color: app.navy,
    theme_color: app.navy,
    icons: [
      { src: `${origin}${app.iconBase}-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `${origin}${app.iconBase}-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `${origin}${app.iconBase}-maskable-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
