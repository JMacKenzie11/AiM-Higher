import Link from "next/link";
import { createWorkshopDesignAction } from "@/lib/workshop/actions";
import { isFreshDesign, type WorkshopDesign } from "@/lib/workshop/service";
import styles from "./ProcessMap.module.css";

// Under step 3 of the AiMS Process: the way into SOAR-In (0332).
//   No design yet: Design the workshop.
//   A recent one (under six months): Continue your design, with how far
//     it has got, and Start a new workshop design beside it.
//   An older one: Design a new workshop first, and Open your last design,
//     for a company planning again a year or two on (Jason, 2026-11-29).
export function PlanAction({ design }: { design: WorkshopDesign | null }) {
  const startNew = (label: string, primary: boolean) => (
    <form action={createWorkshopDesignAction}>
      <button type="submit" className={primary ? styles.action : styles.actionSecondary}>
        {label}
      </button>
    </form>
  );
  if (!design) return startNew("Design the workshop", true);
  const started = new Date(design.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const progress = design.briefs.initiate ? "Initiate done" : "Initiate in progress";
  if (!isFreshDesign(design)) {
    return (
      <>
        <span className={styles.progress}>Last workshop design started {started}</span>
        <div className={styles.actions}>
          {startNew("Design a new workshop", true)}
          <Link href={`/workshop/${design.id}`} className={styles.actionSecondary}>
            Open your last design
          </Link>
        </div>
      </>
    );
  }
  return (
    <>
      <span className={styles.progress}>
        {progress} · started {started}
      </span>
      <div className={styles.actions}>
        <Link href={`/workshop/${design.id}`} className={styles.action}>
          Continue your design
        </Link>
        {startNew("Start a new workshop design", false)}
      </div>
    </>
  );
}
