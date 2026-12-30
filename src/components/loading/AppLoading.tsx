import styles from "./AppLoading.module.css";

// THE APP'S ONE LOADING SCREEN (Jason, 2026-12-09: "I think an
// animated icon would actually be better" than the grey placeholder
// rows). Every loading.tsx under (app) renders this and nothing else.
//
// The three bars of the logo as a growing chart with a bounce (Jason
// picked it from seven, 2026-12-09), centred in the page area beside
// the sidebar, and no text: "I don't want the word loading or any text
// to be in the page." A screen reader still hears "Loading" from the
// status role's label. It fades in after a short beat so a page that
// answers at once does not flash it, and keeps still under reduced
// motion.
//
// Each route keeps its own loading.tsx (re-exporting this) rather than
// relying on the one at (app): a route's boundary sits inside its own
// nested layout, so switching tabs under a shared layout replaces only
// the tab's content, not the layout's header and tabs too.
export function AppLoading() {
  return (
    <div className={styles.stage} role="status" aria-label="Loading">
      {/* brand-exempt: the logo mark bars stay round */}
      <svg className={styles.bars} viewBox="0 0 64 64" aria-hidden="true">
        <rect x="10" y="32" width="11" height="24" rx="5.5" fill="#8CC4DF" />
        <rect x="27" y="19" width="11" height="37" rx="5.5" fill="#3551A4" />
        {/* brand-exempt: the logo mark bars stay round */}
        <rect x="44" y="6" width="11" height="50" rx="5.5" fill="#D6E264" />
      </svg>
    </div>
  );
}
