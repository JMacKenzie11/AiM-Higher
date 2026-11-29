import Link from "next/link";
import { createWorkshopDesignAction } from "@/lib/workshop/actions";
import type { WorkshopDesign } from "@/lib/workshop/service";
import styles from "./ProcessMap.module.css";

// Under step 3 of the AiMS process: the way into SOAR-In (0332). With no
// design yet, Design the workshop starts one; after that, Continue your
// design opens the newest, with how far it has got.
export function PlanAction({ design }: { design: WorkshopDesign | null }) {
  if (!design) {
    return (
      <form action={createWorkshopDesignAction}>
        <button type="submit" className={styles.action}>
          Design the workshop
        </button>
      </form>
    );
  }
  const started = new Date(design.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return (
    <>
      <span className={styles.progress}>
        {design.briefs.initiate ? "Initiate done" : "Initiate in progress"} · started {started}
      </span>
      <Link href={`/workshop/${design.id}`} className={styles.action}>
        Continue your design
      </Link>
    </>
  );
}
