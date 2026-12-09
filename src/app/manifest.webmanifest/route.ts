import { currentRequestOrigin } from "@/lib/instances/origin";
import { getInstanceBrand } from "@/lib/brand/instance-brand";
import { buildManifest } from "@/lib/pwa/manifest";

// The installed app's manifest, for the host that asked (lib/pwa/manifest.ts).
// Public: a browser fetches it without credentials, so it carries
// nothing but the app's name, icons and colours. Middleware attaches
// the instance and does nothing else for this path.
export const dynamic = "force-dynamic";

export async function GET() {
  const [origin, brand] = await Promise.all([currentRequestOrigin(), getInstanceBrand()]);
  return new Response(JSON.stringify(buildManifest(origin, brand)), {
    headers: {
      "content-type": "application/manifest+json",
      // Short: the SOAR switch should reach a browser within the hour.
      "cache-control": "public, max-age=3600",
    },
  });
}
