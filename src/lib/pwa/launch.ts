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
// rising as a growing chart with a bounce, as in the app's loading
// screen (components/loading/AppLoading), and no text. Once it has painted (two animation frames, at the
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
  // The three bars of src/app/icon.svg, rising in turn, as in
  // components/loading/AppLoading.module.css. Reduced motion keeps
  // them still.
  //
  // WHY NOT THE SVG (Jason, 2026-12-11: "the bars aren't animated, it
  // just shows them all really small and the same size"). Safari stops
  // updating a page once it has started navigating away from it, and
  // keeps its last frame on screen until the next page arrives. This
  // page navigates two frames after it paints, so the installed Mac
  // app showed the animation's first frame, every bar squashed flat,
  // for the whole load. Two changes:
  //   - The bars are three HTML blocks, not SVG rects. A transform on
  //     an HTML box can be handed to the compositor (will-change), which
  //     WebKit keeps animating while the page itself is no longer
  //     updated; an SVG rect's transform cannot.
  //   - The cycle starts half way (a negative delay), where all three
  //     bars stand at full height: whatever frame a browser freezes on
  //     first is the whole logo, never flat bars.
  // Geometry: the icon's 64-unit box drawn at 96px (x1.5), bars 16.5px
  // wide and rounded, standing on a line 12px above the box's foot.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${navy}">
<title>AiMS-HQ</title>
<style>
html,body{margin:0;height:100%;background:${navy}}
body{display:flex;align-items:center;justify-content:center}
.logo{position:relative;width:96px;height:96px}
/* brand-exempt: logo mark (rounded bars) */
.logo i{position:absolute;bottom:12px;width:16.5px;border-radius:8.25px;transform-origin:50% 100%;will-change:transform;animation:b1 2.2s -1.1s infinite}
.logo i:nth-child(1){left:15px;height:36px;background:#8CC4DF}
.logo i:nth-child(2){left:40.5px;height:55.5px;background:#3551A4;animation-name:b2}
.logo i:nth-child(3){left:66px;height:75px;background:#D6E264;animation-name:b3}
@keyframes b1{0%{transform:scaleY(.08);animation-timing-function:cubic-bezier(.3,0,.3,1)}14%{transform:scaleY(1.12)}20%{transform:scaleY(.95)}25%,80%{transform:scaleY(1)}92%,100%{transform:scaleY(.08)}}
@keyframes b2{0%,11%{transform:scaleY(.08);animation-timing-function:cubic-bezier(.3,0,.3,1)}25%{transform:scaleY(1.12)}31%{transform:scaleY(.95)}36%,80%{transform:scaleY(1)}92%,100%{transform:scaleY(.08)}}
@keyframes b3{0%,22%{transform:scaleY(.08);animation-timing-function:cubic-bezier(.3,0,.3,1)}36%{transform:scaleY(1.12)}42%{transform:scaleY(.95)}47%,80%{transform:scaleY(1)}92%,100%{transform:scaleY(.08)}}
@media (prefers-reduced-motion:reduce){.logo i{animation:none}}
</style>
<noscript><meta http-equiv="refresh" content="0;url=${LAUNCH_NEXT.replace(/&/g, "&amp;")}"></noscript>
</head>
<body>
<div class="logo" role="img" aria-label="AiMS-HQ is opening"><i></i><i></i><i></i></div>
<script>requestAnimationFrame(function(){requestAnimationFrame(function(){location.replace(${JSON.stringify(LAUNCH_NEXT)});});});</script>
</body>
</html>`;
}
