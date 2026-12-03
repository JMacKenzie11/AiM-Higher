"use client";

import { AimeeAvatar } from "@/components/aimee/AimeeMark";
import { askAimee } from "@/lib/aimee/ask";
import styles from "./team-meeting.module.css";

// "Did I get something wrong? Tell me and I'll fix it." (Jason,
// 2026-12-03). Opens Aimee's panel with the start of the message in the
// box, for the person to say what is wrong and send it. She corrects
// the summary with correct_meeting_summary (0338) once they confirm the
// change. Shown only to the people the database lets correct it: the
// company's admins and its coach (isAdminForCompany).

export function CorrectSummaryLink() {
  return (
    <p className={styles.correct}>
      <AimeeAvatar size="sm" />
      <span>Did I get something wrong?</span>
      <button
        type="button"
        className={styles.correctButton}
        onClick={() => askAimee({ text: "Something in this meeting's summary is wrong: ", send: false })}
      >
        Tell me and I&apos;ll fix it
      </button>
    </p>
  );
}
