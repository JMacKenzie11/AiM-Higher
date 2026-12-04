import Image from "next/image";
import styles from "./SoarMark.module.css";

// The SOAR demo logo (src/lib/brand/instance-brand.ts): the SOAR
// wordmark, transparent, then "powered by AiMS-HQ". The original is
// blue "SO" and cyan "AR", which vanishes on the blue sidebar, so this
// is the reversed version: white "SO", cyan "AR", no drop shadow.
// Compact is the collapsed sidebar: cropped to the S.
export function SoarMark({
  size = "rail",
  compact = false,
}: {
  size?: "rail" | "stage";
  compact?: boolean;
}) {
  return (
    <span className={styles.mark} data-size={size} data-compact={compact ? "true" : undefined}>
      <Image
        src="/brand/soar-logo-white.png"
        alt="SOAR"
        width={600}
        height={143}
        priority
        className={styles.logo}
      />
      {compact ? null : <span className={styles.powered}>powered by AiMS-HQ</span>}
    </span>
  );
}

// Marks <html> with the brand before the page paints, so the SOAR
// palette (brand/tokens-soar.css) applies everywhere, drawers and
// dialogs included, with no flash of the AiMS colours. Renders nothing
// for AiMS.
export function BrandAttribute({ brand }: { brand: "aims" | "soar" }) {
  if (brand !== "soar") return null;
  return (
    <script
      // A constant string: no request data reaches it.
      dangerouslySetInnerHTML={{ __html: 'document.documentElement.dataset.brand="soar"' }}
    />
  );
}
