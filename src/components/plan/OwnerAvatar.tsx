import styles from "./plan-tiles.module.css";

// A person's initials in a circle, beside their name on the plan and
// in its action plans (the navy tiles, Jason 2026-12-05). One of three
// brand fills, picked from the name so a person keeps their colour
// everywhere. Decoration: the name beside it is what is read.

const FILLS = [styles.avatarNavy, styles.avatarCobalt, styles.avatarSky];

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0][0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1][0] ?? "") : "";
  return (first + last).toUpperCase();
}

export function avatarFill(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % FILLS.length;
}

// "lg" is the meeting's cards: a functional area's lead, who is here.
export function OwnerAvatar({ name, size = "sm" }: { name: string | null | undefined; size?: "sm" | "xs" | "lg" }) {
  if (!name) return null;
  return (
    <span
      aria-hidden
      className={`${styles.avatar} ${size === "xs" ? styles.avatarXs : size === "lg" ? styles.avatarLg : ""} ${FILLS[avatarFill(name)]}`}
    >
      {initials(name)}
    </span>
  );
}
