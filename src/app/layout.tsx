import type { Metadata, Viewport } from "next";
import { figtree, inter } from "@/lib/fonts";
import "./globals.css";
import { simplifyAttr } from "@/lib/ui/simplify";
import { APP_MANIFEST_PATH, appIdentity } from "@/lib/pwa/manifest";
import { OpenFromReminder } from "@/components/pwa/OpenFromReminder";

// The AiMS values, static so the public pages stay static. The SOAR
// demo brand overrides the app's name, iPhone icon and colour in the
// signed-in layout ((app)/layout.tsx), where the brand is read anyway.
const app = appIdentity("aims");

export const metadata: Metadata = {
  title: {
    default: "AiMS-HQ",
    template: "%s · AiMS-HQ",
  },
  description: "Leadership simplified. Results amplified.",
  // The favicon is src/app/icon.svg, found by Next. The installed app
  // (lib/pwa/manifest.ts) is described by the manifest, built per host;
  // iPhone reads the tags below instead, from the page it is added from.
  manifest: APP_MANIFEST_PATH,
  icons: { apple: `${app.iconBase}-apple-180.png` },
  appleWebApp: {
    capable: true,
    title: app.name,
    // The page draws under the status bar, so the navy reaches the top
    // of the screen. Everything pinned to an edge pads itself by the
    // safe-area insets (globals.css, --safe-*) so nothing sits under
    // the notch or the home indicator.
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  // From brand/tokens.css via lib/pwa/colours.generated.ts, so mobile
  // chrome matches the nav band.
  themeColor: app.navy,
  width: "device-width",
  initialScale: 1,
  // Only together with the safe-area padding above; without it, content
  // would slide under the notch in landscape.
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${figtree.variable}`}
      // The simplification switches (lib/ui/simplify.ts), for the CSS
      // that reads them. Absent when every change is off.
      data-simplify={simplifyAttr()}
      // The SOAR demo switch sets data-brand here before hydration
      // (components/brand/SoarMark.tsx); this lets React accept it.
      suppressHydrationWarning
    >
      <body>
        <OpenFromReminder />
        {children}
      </body>
    </html>
  );
}
