import Link from "next/link";
import styles from "./diagnostics.module.css";

// Clients and Bots (0308), as tabs at the top of each list page's
// content, never in the hero (Jason, 2026-10-29: Company settings'
// tabs). The module is on no menu (reached by its address), so this is
// how they find each other.
export function SectionNav({ current }: { current: "clients" | "bots" }) {
  return (
    <nav className={styles.tabRow} aria-label="Clients and bots">
      <Link href="/diagnostics/clients" className={current === "clients" ? styles.tabActive : styles.tab} aria-current={current === "clients" ? "page" : undefined}>
        Clients
      </Link>
      <Link href="/diagnostics/bots" className={current === "bots" ? styles.tabActive : styles.tab} aria-current={current === "bots" ? "page" : undefined}>
        Bots
      </Link>
    </nav>
  );
}
