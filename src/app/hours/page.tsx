import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { plexSerif } from "@/lib/fonts";
import { currentLead, publicContext } from "@/lib/hours-back/store";
import { findSubscriber } from "@/lib/hours-back/kit";
import { HoursBack } from "./HoursBack";

// "Where does my week go?" The public Hours Back scorecard (0337).
// No sign-in. Reached from the landing page and from Kit emails, on the
// primary instance only. Three ways in:
//   a lead already in this browser (cookie, or their results link) goes
//     straight back to their scorecard;
//   ?e=<email> from a Kit email, for an address on the list, skips the
//     form ("Welcome back");
//   anyone else gives a first name and an email first.
export const metadata: Metadata = {
  title: { absolute: "Where does my week go? | AiMS Hours Back" },
  description: "Find out how many hours your team loses each week to repetitive work, and what it costs you in a year.",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function HoursPage({ searchParams }: { searchParams: Promise<{ e?: string }> }) {
  const ctx = await publicContext();
  if (!ctx) notFound();
  const lead = await currentLead(ctx);
  const { e } = await searchParams;
  let kit: { email: string; firstName: string } | null = null;
  if (!lead && typeof e === "string" && e.includes("@") && e.length <= 320) {
    const hit = await findSubscriber(e.trim().toLowerCase());
    if (hit) kit = { email: e.trim().toLowerCase(), firstName: hit.firstName };
  }
  return (
    <div className={plexSerif.variable}>
      <HoursBack lead={lead} kit={kit} />
    </div>
  );
}
