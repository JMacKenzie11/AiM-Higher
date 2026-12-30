#!/usr/bin/env tsx
/**
 * Fails when the app drifts from the AiMS Brand Guidelines v2 (December 2026):
 *
 *   - square corners: a border-radius other than 0 or a radius token
 *   - no all-caps or capitalised labels: text-transform uppercase / capitalize
 *   - Inter is the only typeface: no Figtree, no IBM Plex Serif
 *   - asides use a spaced hyphen, never an em dash, in user-visible text
 *   - brand blue is Cobalt (#3551A4), not the old #0057ff
 *   - the primary button carries the 2px navy edge: a class named for a
 *     primary action composes btnPrimary, never btnSecondary, btnGhost or
 *     btnDanger (CSS only; a JSX button using btnSecondary directly is
 *     not seen)
 *
 * A line that genuinely needs to break a rule says why, on the same line or
 * the line above:   brand-exempt: <which exemption>
 * The exemptions are the ones the guidelines list: the logo mark and glyph,
 * avatar and headshot circles, icons and dots drawn as circles, chart dots
 * and rings, decorative curved shapes, the Aimee launcher, the Share disc.
 *
 * Like `rls:hazards`, every run first PLANTS a deliberately wrong snippet for
 * each rule and fails if the matcher misses it, so a clean result is never a
 * broken matcher.
 *
 * Usage:
 *   npm run check:brand            # fail on findings
 *   npm run check:brand -- --list  # print every finding, exit 0
 *
 * Not covered (the guard cannot see them): rendered pixels, images, PDF and
 * email layout. Those are checked by eye, once per brand change.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntryPoint } from "./lib/entry-point.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export type Finding = { file: string; line: number; rule: string; text: string };

// ---- what is scanned -----------------------------------------------------

// Off limits on purpose: Aimee's voice (a deliberate decision, changing it needs
// `npm run eval:aimee`), anything sent to a model, and tests (they quote the
// old copy to prove it is gone).
const SKIP_PATH = [
  /(^|\/)src\/lib\/aimee\//,
  /(^|\/)src\/lib\/voice\//,
  /(^|\/)prompts\//,
  // Model-facing text: prompts and the context built for the model. A dash there
  // is read by Claude, not by a person, and changing a prompt needs the evals.
  // Listed by file so the blind spot stays small.
  /src\/lib\/transcripts\/(analyze|speakers|coverage|clarity-rules|attendees)\.ts$/,
  /src\/lib\/coach\/(context|tools|voice-rules|history-tools)\.ts$/,
  /src\/lib\/coach\/turn\/title\.ts$/,
  /src\/lib\/(dashboard|hq)\/brief\.ts$/,
  /src\/lib\/measures\/(critique|target-check)\.ts$/,
  /src\/lib\/role-descriptions\/(context|generate|agent-tools)\.ts$/,
  /src\/lib\/leadership\/facilitation\/analyze\.ts$/,
  /src\/lib\/commitments\/clarity\.ts$/,
  /src\/lib\/practices\/parse-chart-proposal\.ts$/,
  /src\/lib\/guide\/meeting-label\.ts$/,
  /src\/components\/practices\/ChartProposalCard\.tsx$/,
  /src\/components\/practices\/RoleDescriptionCard\.tsx$/,
  /\.test\.[tj]sx?$/,
  /(^|\/)e2e\//,
  /\.d\.ts$/,
];

const SCAN_ROOTS = ["src", "brand"];
const EXT = new Set([".css", ".ts", ".tsx"]);

// ---- rules ---------------------------------------------------------------

const SQUARE_VAR = /var\(--(?:radius-(?:sm|md|lg|pill|btn)|panel-radius)\)/g;

function radiusIsSquare(value: string): boolean {
  let v = value.replace(/!important/g, "").trim();
  if (!v) return true;
  // calc() built on a square token is square (the token is 0).
  v = v.replace(/calc\((?:[^()]|\([^()]*\))*\)/g, (m) => (m.match(SQUARE_VAR) ? "0" : m));
  v = v.replace(SQUARE_VAR, "0").replace(/\//g, " ");
  // What is left must be zeros and the keywords that mean "no radius".
  const rest = v.replace(/\b(inherit|initial|unset|none)\b/g, "").replace(/\b0(?:px|%|em|rem)?\b/g, "");
  return rest.trim() === "";
}

type Rule = { name: string; test: (line: string, file: string) => boolean };

const isComment = (l: string) => /^\s*(\/\/|\/\*|\*|\{\/\*)/.test(l) || /^\s*<!--/.test(l);

export const RULES: Rule[] = [
  {
    name: "corner: border-radius is not square",
    test: (l, f) => {
      if (!/\.css$|\.tsx?$/.test(f)) return false;
      const css = l.match(/border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius\s*:\s*([^;}]+)/i);
      if (css) return !radiusIsSquare(css[1]);
      const inline = l.match(/\bborder(?:Top|Bottom)?(?:Left|Right)?Radius\s*:\s*([^,}]+)/);
      if (inline) {
        const v = inline[1].trim().replace(/^["'`]|["'`]$/g, "");
        return !radiusIsSquare(v.startsWith("var(") ? v : /^0(px)?$/.test(v) ? "0" : v);
      }
      const rx = l.match(/\b(?:rx|ry)=\{?["']?(\d+(?:\.\d+)?)/);
      if (rx) return Number(rx[1]) > 0;
      if (/\.roundRect\(|\barcTo\(/.test(l)) return true;
      return false;
    },
  },
  {
    name: "label: text-transform uppercase or capitalize",
    test: (l) => /text-transform\s*:\s*(uppercase|capitalize)|textTransform\s*:\s*["'](uppercase|capitalize)["']/.test(l),
  },
  {
    name: "type: Figtree or IBM Plex Serif",
    test: (l) => /figtree|plex[ -]?serif|--font-plex/i.test(l),
  },
  {
    name: "copy: em dash in user-visible text",
    test: (l, f) => /\.tsx?$/.test(f) && l.includes("\u2014"),
  },
  {
    name: "colour: old brand blue #0057ff",
    test: (l) => /#0057ff/i.test(l),
  },
];

export function scanText(file: string, text: string): Finding[] {
  if (SKIP_PATH.some((re) => re.test(file))) return [];
  const out: Finding[] = [];
  const lines = text.split("\n");
  let inBlockComment = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (inBlockComment) {
      if (trimmed.includes("*/")) inBlockComment = false;
      continue;
    }
    const open = trimmed.lastIndexOf("/*");
    if (open !== -1 && trimmed.indexOf("*/", open) === -1) {
      inBlockComment = true;
      // text before the opener on the same line is still code
      if (!trimmed.slice(0, open).replace(/[{\s]/g, "")) continue;
    }
    if (isComment(line)) continue;
    const exempt = [0, 1, 2, 3].some((back) => i - back >= 0 && lines[i - back].includes("brand-exempt:"));
    if (exempt) continue;
    // Code after a trailing comment is not scanned for the comment's own words.
    const code = line.replace(/\/\*.*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/, "$1");
    if (/console\.(log|warn|error|info|debug)\(|\[[a-z][a-z-]*\] /.test(code) && !/<[a-zA-Z]/.test(code)) continue;
    for (const rule of RULES) {
      if (rule.test(code, file)) out.push({ file, line: i + 1, rule: rule.name, text: trimmed.slice(0, 140) });
    }
  }
  out.push(...primaryFindings(file, text));
  return out;
}

// ---- rule over a whole CSS rule, not a line ---------------------------------

export const PRIMARY_RULE = "button: primary-named class composes a non-primary button";

// A class whose name says it is the primary action (`.primaryButton`,
// `.confirmPrimary`, `.suggestPrimary`) has to compose btnPrimary, the only
// button style with the navy bottom edge. Composing btnSecondary there was
// how eight primary actions lost the edge (#780). Read per rule block, since
// the selector and the `composes:` sit on different lines, and a grouped
// selector (`.cancel, .confirmPrimary { composes: btnSecondary }`) counts.
function primaryFindings(file: string, text: string): Finding[] {
  if (!file.endsWith(".css")) return [];
  const out: Finding[] = [];
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const block = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = block.exec(stripped))) {
    const [, selector, body] = m;
    if (!/\.[A-Za-z0-9_-]*[Pp]rimary(?![a-z])/.test(selector)) continue;
    // btnPrimary itself is built on btnSecondary plus the edge: the source, not a use.
    if (/^\s*\.btnPrimary\s*$/.test(selector)) continue;
    if (!/composes\s*:[^;]*\bbtn(?:Secondary|Ghost|Danger)\b/.test(body)) continue;
    const start = m.index + (selector.length - selector.trimStart().length);
    const line = stripped.slice(0, start).split("\n").length;
    const lines = text.split("\n");
    // From three lines above the selector to the line of the closing brace,
    // and no further: a comment after the block belongs to what follows.
    const endLine = stripped.slice(0, m.index + m[0].length).split("\n").length;
    const exempt = lines.slice(Math.max(0, line - 4), endLine).some((l) => l.includes("brand-exempt:"));
    if (exempt) continue;
    out.push({ file, line, rule: PRIMARY_RULE, text: selector.trim().replace(/\s+/g, " ").slice(0, 140) });
  }
  return out;
}

// ---- self-test: every rule must catch a planted violation ------------------

const PLANTED: { rule: string; file: string; text: string }[] = [
  { rule: "corner: border-radius is not square", file: "x.css", text: ".a { border-radius: 12px; }" },
  { rule: "corner: border-radius is not square", file: "x.css", text: ".a { border-radius: 999px; }" },
  { rule: "corner: border-radius is not square", file: "x.tsx", text: "<div style={{ borderRadius: 8 }} />" },
  { rule: "corner: border-radius is not square", file: "x.tsx", text: '<rect rx="6" />' },
  { rule: "label: text-transform uppercase or capitalize", file: "x.css", text: ".a { text-transform: uppercase; }" },
  { rule: "type: Figtree or IBM Plex Serif", file: "x.css", text: '.a { font-family: "Figtree", sans-serif; }' },
  { rule: "copy: em dash in user-visible text", file: "x.tsx", text: "<p>Done \u2014 well done</p>" },
  { rule: "colour: old brand blue #0057ff", file: "x.ts", text: 'const c = "#0057ff";' },
  { rule: PRIMARY_RULE, file: "x.css", text: '.primaryButton {\n  composes: btnSecondary from "ui.module.css";\n}' },
  { rule: PRIMARY_RULE, file: "x.css", text: '.cancel,\n.confirmPrimary {\n  composes: btnSecondary from "ui.module.css";\n}' },
];

const CLEAN: { file: string; text: string }[] = [
  { file: "x.css", text: ".a { border-radius: 0; }" },
  { file: "x.css", text: ".a { border-radius: var(--radius-md); }" },
  { file: "x.css", text: ".a { border-radius: calc(var(--panel-radius) - 6px); }" },
  { file: "x.css", text: ".a { /* brand-exempt: avatar */ border-radius: 50%; }" },
  { file: "x.css", text: "/* brand-exempt: avatar */\n.a { border-radius: 50%; }" },
  { file: "x.tsx", text: "<p>Done - well done</p>" },
  { file: "x.ts", text: "// Figtree was removed \u2014 see fonts.ts" },
  { file: "x.css", text: '.primaryButton {\n  composes: btnPrimary from "ui.module.css";\n}' },
  { file: "x.css", text: '.primary {\n  composes: btn btnPrimary from "ui.module.css";\n}' },
  { file: "x.css", text: '.secondary {\n  composes: btnSecondary from "ui.module.css";\n}' },
  { file: "x.css", text: '/* .primaryOld { composes: btnSecondary } */\n.a { color: red; }' },
];

export function selfTest(): string[] {
  const problems: string[] = [];
  for (const p of PLANTED) {
    const got = scanText(p.file, p.text).some((f) => f.rule === p.rule);
    if (!got) problems.push(`planted violation NOT caught (${p.rule}): ${p.text}`);
  }
  for (const c of CLEAN) {
    const got = scanText(c.file, c.text);
    if (got.length) problems.push(`clean snippet wrongly flagged (${got[0].rule}): ${c.text}`);
  }
  return problems;
}

// ---- walk the repo ---------------------------------------------------------

function* walk(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else if (EXT.has(path.extname(e.name))) yield full;
  }
}

export function scanRepo(root = REPO_ROOT): Finding[] {
  const out: Finding[] = [];
  for (const r of SCAN_ROOTS) {
    const dir = path.join(root, r);
    if (!fs.existsSync(dir)) continue;
    for (const f of walk(dir)) {
      const rel = path.relative(root, f).split(path.sep).join("/");
      out.push(...scanText(rel, fs.readFileSync(f, "utf8")));
    }
  }
  return out;
}

if (isEntryPoint(import.meta.url)) {
  const problems = selfTest();
  if (problems.length) {
    console.error("check:brand self-test FAILED (the matcher is broken, not the app):");
    for (const p of problems) console.error("  - " + p);
    process.exit(2);
  }
  const findings = scanRepo();
  const list = process.argv.includes("--list");
  const byRule = new Map<string, number>();
  for (const f of findings) byRule.set(f.rule, (byRule.get(f.rule) ?? 0) + 1);
  if (findings.length) {
    for (const f of findings) console.error(`${f.file}:${f.line}  [${f.rule}]  ${f.text}`);
    console.error("");
    for (const [r, n] of byRule) console.error(`${String(n).padStart(5)}  ${r}`);
    console.error(
      `\ncheck:brand: ${findings.length} finding(s). Fix them, or mark a real exemption with "brand-exempt: <why>".`,
    );
    process.exit(list ? 0 : 1);
  }
  console.log(`check:brand: clean (self-test planted ${PLANTED.length} violations, all caught).`);
}
