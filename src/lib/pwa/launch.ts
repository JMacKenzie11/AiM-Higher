import { APP_COLOURS } from "./colours.generated";
import { APP_START_PARAM, APP_START_VALUE } from "./manifest";

// THE LAUNCH SCREEN (Jason, 2026-12-09): "when I open the app, the
// screen inside the window is black for a second or two while the
// application loads."
//
// Opening the installed app asks for /?source=app (manifest.ts). Before
// this, that request went through instance resolution and the session
// check, was redirected to the person's home, and that page then
// rendered its layout and data before anything painted. Until then the
// window showed only the manifest's background_color, a dark navy.
//
// Now middleware answers that first request itself, before any of that
// work, with this one small page: the logo on the same navy, its bars
// rising and falling. Once it has painted (two animation frames, at the
// end of the body: a redirect in the head started the next navigation
// before the body existed, and a browser may then never paint it) the
// page replaces itself with the same address plus a marker, and the
// marked request takes the original path (sign-in when signed out,
// the role's home when signed in). A browser keeps the current page painted until the next one has
// something to show, so the logo stays up for exactly as long as the
// app takes to arrive.
//
// Everything is inline (no stylesheet, no image, no font) so it paints
// in the same moment the response lands. Existing installs get it
// without reinstalling: start_url is unchanged.

export const LAUNCH_DONE_PARAM = "launched";

/** The installed app's first request, before the launch screen has shown. */
export function isAppLaunch(pathname: string, params: URLSearchParams): boolean {
  return (
    pathname === "/" &&
    params.get(APP_START_PARAM) === APP_START_VALUE &&
    !params.has(LAUNCH_DONE_PARAM)
  );
}

/** Where the launch screen sends the app on: the same start, marked as shown. */
export const LAUNCH_NEXT = `/?${APP_START_PARAM}=${APP_START_VALUE}&${LAUNCH_DONE_PARAM}=1`;

export function launchScreenHtml(): string {
  const { navy } = APP_COLOURS.aims;
  // The three bars of src/app/icon.svg, each pulsing in turn. Reduced
  // motion keeps them still.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${navy}">
<title>AiMS-HQ</title>
<style>
html,body{margin:0;height:100%;background:${navy}}
body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;font:600 15px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;letter-spacing:.08em;color:#F7F7F2}
svg{width:96px;height:96px}
rect{transform-box:fill-box;transform-origin:50% 100%;animation:rise 1.4s cubic-bezier(.45,0,.25,1) infinite}
rect:nth-child(2){animation-delay:.2s}
rect:nth-child(3){animation-delay:.4s}
@keyframes rise{0%,100%{transform:scaleY(.45)}45%,65%{transform:scaleY(1)}}
p{margin:0;opacity:0;animation:fade .6s ease-out .25s forwards}
@keyframes fade{to{opacity:.85}}
@media (prefers-reduced-motion:reduce){rect{animation:none}p{animation:none;opacity:.85}}
</style>
<noscript><meta http-equiv="refresh" content="0;url=${LAUNCH_NEXT.replace(/&/g, "&amp;")}"></noscript>
</head>
<body>
<svg viewBox="0 0 64 64" role="img" aria-label="AiMS-HQ is opening">
<rect x="10" y="32" width="11" height="24" rx="5.5" fill="#8CC4DF"/>
<rect x="27" y="19" width="11" height="37" rx="5.5" fill="#3551A4"/>
<rect x="44" y="6" width="11" height="50" rx="5.5" fill="#D6E264"/>
</svg>
<p>AiMS-HQ</p>
<script>requestAnimationFrame(function(){requestAnimationFrame(function(){location.replace(${JSON.stringify(LAUNCH_NEXT)});});});</script>
</body>
</html>`;
}
