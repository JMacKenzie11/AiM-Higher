import "server-only";

import type { Role } from "@/lib/types";
import type { ModuleFeature } from "@/lib/subscriptions/service";
import type { CoachTool } from "@/lib/coach/tools";
import { searchHelp } from "./search";
import type { HelpDoc } from "./loader";
import { matchHowToVideo, type HowToVideoEntry } from "@/lib/how-to/videos";

// Aimee's help search. The role and the company's features are closed
// over from the SESSION when the route builds the tool list: the model
// supplies a query and nothing else, so it cannot ask for another
// role's help, and a result's link is only ever a page this person can
// open (search.ts).
//
// onSearch hears whether a search found anything, and only that: it is
// how help answers are counted (aimee_panel_events), and the query is
// never passed on, because a search can hold personal detail.
export function makeSearchHelpTool(args: {
  role: Role;
  features: readonly ModuleFeature[];
  // The conversation's company: Company settings (with Connections) links
  // as its pages (pages/registry.ts, companyPage).
  companyId?: string | null;
  onSearch?: (found: boolean) => void;
  // The docs this turn already read, so a search does not read them again.
  docs?: Promise<HelpDoc[]>;
  // HOW-TO VIDEOS (lib/how-to/videos.ts). The catalog, read when a
  // search first needs it; onVideo hears the task whose video goes
  // above the reply. The model is told only not to mention it.
  videos?: () => Promise<readonly HowToVideoEntry[]>;
  onVideo?: (taskKey: string) => void;
}): CoachTool {
  return {
    definition: {
      name: "search_help",
      description:
        "Search the AiMS app's own help pages, the ones this person is allowed to read, for how a feature works or how to do something in the app. " +
        "Returns up to three matching sections with the page they belong to and, when the person can open it, the page's path to link to. " +
        "Use it for questions about using the app, not for coaching. If nothing comes back, say you could not find it in the help rather than guessing how the app works.",
      input_schema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "What the person wants to do or understand, in a few words (e.g. 'add a quarterly priority', 'what does follow-through rate mean').",
          },
        },
        required: ["query"],
      },
    },
    handler: async (input) => {
      const query =
        typeof (input as { query?: unknown })?.query === "string"
          ? (input as { query: string }).query.trim().slice(0, 200)
          : "";
      if (!query) return { status: "empty" as const, results: [] };
      const [results, catalog] = await Promise.all([
        searchHelp(query, args.role, args.features, args.companyId, 3, args.docs),
        args.videos ? args.videos().catch(() => [] as const) : Promise.resolve([] as const),
      ]);
      args.onSearch?.(results.length > 0);
      const video = matchHowToVideo(query, args.role, catalog);
      if (video) args.onVideo?.(video.task_key);
      // Said only when there is one: with no video, nothing about video.
      const videoNote = video
        ? { video_above_reply: video.title, video_note: "A one-minute video of this is shown above your reply. Do not mention or link it; answer as usual." }
        : {};
      return results.length > 0
        ? { status: "found" as const, results, ...videoNote }
        : video
          ? { status: "video_only" as const, results: [], video_above_reply: video.title, video_note: "A one-minute video of this is shown above your reply, and the help pages say nothing more. Do not mention or link the video, and do not guess at steps it does not give." }
          : { status: "none" as const, results: [], note: "Nothing in the help matched. Say so; do not guess." };
    },
  };
}
