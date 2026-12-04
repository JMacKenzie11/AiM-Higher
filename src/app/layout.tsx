import type { Metadata, Viewport } from "next";
import { figtree, inter } from "@/lib/fonts";
import "./globals.css";
import { simplifyAttr } from "@/lib/ui/simplify";

export const metadata: Metadata = {
  title: {
    default: "AiMS HQ",
    template: "%s · AiMS HQ",
  },
  description: "Leadership simplified. Results amplified.",
  // Favicon + apple touch icon are auto-detected from src/app/icon.svg
  // and src/app/apple-icon.png by Next.js — no explicit `icons` field
  // needed. Both files live alongside this layout.
};

export const viewport: Viewport = {
  themeColor: "#1F3352", // ASSUMPTION: single meta-only value mirrors --aims-navy so mobile chrome matches the nav band; no hex enters the DOM.
  width: "device-width",
  initialScale: 1,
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
      <body>{children}</body>
    </html>
  );
}
