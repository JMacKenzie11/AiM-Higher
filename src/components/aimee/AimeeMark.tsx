import styles from "./AimeeMark.module.css";

// AIMEE'S FACE (Jason, 2026-11-29: "full treatment all the way").
//
// The three rising bars from the AiMS logo. Still, they are her avatar
// beside each reply and in the chat's header. Live, they rise and fall
// while she works, in place of the three grey dots, and the round
// avatar behind them glows.

export function AimeeMark({ live = false }: { live?: boolean }) {
  return (
    <span className={live ? `${styles.mark} ${styles.live}` : styles.mark} aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

export function AimeeAvatar({
  live = false,
  size = "md",
}: {
  live?: boolean;
  // sm: beside a line of text, as the meeting page's notes from Aimee.
  size?: "md" | "header" | "sm";
}) {
  const cls = [
    styles.avatar,
    size === "header" ? styles.avatarHeader : size === "sm" ? styles.avatarSm : "",
    live ? styles.glow : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={cls} aria-hidden="true" data-testid="aimee-avatar">
      <AimeeMark live={live} />
    </span>
  );
}
