// HOW-TO VIDEOS IN AIMEE'S REPLIES (Jason, 2026-12-07).
//
// When Aimee's help search is about a task with a video (the catalog,
// how_to_videos, 0343), the turn puts a how_to_video block at the top
// of her reply and the chat draws it as a card above her text
// (HowToVideoCard). The server chooses the video, never the model: the
// search hears the query, this matches it against the catalog's
// phrases, and the route writes the block. With no video nothing is
// said about one.
//
// Pure, so the route, the chat and the tests share it.

export type HowToVideoEntry = {
  task_key: string;
  title: string;
  roles: string[];
  match_phrases: string[];
};

export const HOW_TO_VIDEO_TAG = "how_to_video";

const KEY = /^[a-z0-9][a-z0-9_.-]{2,79}$/;

// Words that say nothing about which task: "how do I add a commitment"
// and "add commitment" are the same question.
const STOP = new Set([
  "a", "an", "the", "i", "me", "my", "we", "our", "you", "your", "to", "do", "does", "did",
  "how", "can", "could", "would", "should", "is", "are", "it", "its", "of", "for", "on",
  "in", "at", "with", "and", "or", "please", "want", "need", "way", "one", "some",
  "someone", "something", "this", "that", "there", "what", "where", "when", "which",
]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w))
    // "commitments" asks about "commitment".
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

// The video for a help query, or null. A phrase matches when every word
// it has that means something is in the query; the most specific
// phrase wins. A video with roles is only for those roles.
export function matchHowToVideo(
  query: string,
  role: string,
  videos: readonly HowToVideoEntry[]
): HowToVideoEntry | null {
  const asked = new Set(words(query));
  if (asked.size === 0) return null;
  let best: { video: HowToVideoEntry; score: number } | null = null;
  for (const v of videos) {
    if (v.roles.length > 0 && !v.roles.includes(role)) continue;
    for (const phrase of v.match_phrases) {
      const need = words(phrase);
      if (need.length === 0 || !need.every((w) => asked.has(w))) continue;
      if (!best || need.length > best.score) best = { video: v, score: need.length };
    }
  }
  return best?.video ?? null;
}

export function howToVideoBlock(taskKey: string): string {
  return "```" + HOW_TO_VIDEO_TAG + "\n" + taskKey + "\n```\n\n";
}

const BLOCK = /```how_to_video[ \t]*\n([^\n`]*)\n```[ \t]*\n*/g;

// Takes the video blocks out of a reply: the chat draws them as cards
// above the text, and the model is never shown them again. A key that
// is not a task key is dropped.
export function splitHowToVideos(content: string): { keys: string[]; text: string } {
  if (!content.includes("```" + HOW_TO_VIDEO_TAG)) return { keys: [], text: content };
  const keys: string[] = [];
  const text = content.replace(BLOCK, (_m, key: string) => {
    const k = key.trim();
    if (KEY.test(k) && !keys.includes(k)) keys.push(k);
    return "";
  });
  return { keys, text: text.replace(/^\s+/, "") };
}

export function isHowToTaskKey(key: string): boolean {
  return KEY.test(key);
}
