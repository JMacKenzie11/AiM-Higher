// Scores commitment wording the way the app's clarity check does, three
// times each, before it goes into a how-to script (Jason, 2026-12-07:
// every commitment a video shows passes green).
//
//   npx tsx scripts/how-to/clarity.mts 2026-12-11 "Send the packet to the district" ...
//
// Reads the prompt and model from src/lib/commitments/clarity.ts, so the
// two never drift. Prints TS for a pass; a lower-case letter is a miss.
import { config } from "dotenv";
import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";

config({ path: ".env.local" });
const src = readFileSync("src/lib/commitments/clarity.ts", "utf8");
const system = /const SYSTEM_PROMPT = `([\s\S]*?)`;/.exec(src)?.[1];
const model = /DEFAULT_MODEL = "([^"]+)"/.exec(src)?.[1];
if (!system || !model) throw new Error("Couldn't read the prompt or model from src/lib/commitments/clarity.ts.");

const [due, ...wordings] = process.argv.slice(2);
if (!due || !wordings.length) throw new Error('Usage: clarity.mts <due YYYY-MM-DD> "<commitment>" ...');
const client = new Anthropic();
let failed = false;
for (const d of wordings) {
  const runs: string[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await client.messages.create({ model, max_tokens: 400, system, messages: [{ role: "user", content: `Commitment: ${d}\nDue date: ${due}` }] });
    const text = r.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    try {
      const j = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { timeline: boolean; success: boolean; note: string | null };
      if (!j.timeline || !j.success) failed = true;
      runs.push(`${j.timeline ? "T" : "t"}${j.success ? "S" : "s"}${j.note ? ` — ${j.note}` : ""}`);
    } catch {
      failed = true;
      runs.push(`unreadable: ${text.slice(0, 120)}`);
    }
  }
  console.log(`${d}\n   ${runs.join("\n   ")}`);
}
if (failed) process.exitCode = 1;
