import "server-only";

import { NextRequest } from "next/server";
import { forEachActiveInstance } from "@/lib/instances/for-each";
import { mirrorCatalogTo, mirrorLine, readPrimaryCatalog } from "@/lib/how-to/mirror";

// Every 15 minutes: copy the how-to video catalog from the primary (HQ),
// where Grokbot saves videos, to every other active instance
// (lib/how-to/mirror.ts). A new video reaches every instance within a
// quarter hour, and a new instance gets the whole catalog on the first
// run after it goes active.
//
// Auth: standard CRON_SECRET bearer. Vercel cron entry in vercel.json.

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

async function handle(req: NextRequest): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return new Response("CRON_SECRET not configured", { status: 500 });
  }
  const auth = req.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  // Read once, before any instance is touched: no source, no writes.
  let source;
  try {
    source = await readPrimaryCatalog();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`[how-to-catalog] reading the primary's catalog FAILED: ${message}`);
    return Response.json({ ok: false, error: message }, { status: 500 });
  }

  const summary = await forEachActiveInstance({
    job: "how-to-catalog",
    run: ({ admin, instance }) => mirrorCatalogTo(instance.subdomain, admin, source),
    line: mirrorLine,
  });

  return Response.json(summary, { status: summary.ok ? 200 : 500 });
}
