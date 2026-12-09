import { currentRequestOrigin } from "@/lib/instances/origin";
import { buildManifest } from "@/lib/pwa/manifest";

// The installed app's manifest, for the host that asked (lib/pwa/manifest.ts).
// Public: a browser fetches it without credentials, so it carries
// nothing but the app's name, icons and colours. Middleware attaches
// the instance and does nothing else for this path.
export const dynamic = "force-dynamic";

export async function GET() {
  const origin = await currentRequestOrigin();
  return new Response(JSON.stringify(buildManifest(origin)), {
    headers: {
      "content-type": "application/manifest+json",
      "cache-control": "public, max-age=3600",
    },
  });
}
