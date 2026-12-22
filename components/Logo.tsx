import { site } from "@/config/site";

type Variant = "ink" | "paper";

/**
 * The Fenwright rule at any width: hairline, the W flourish, hairline.
 *
 * Stretching the whole image distorts the W, and clamping its height squashes
 * it. So the rule is cut into pieces (scripts/make-brand.mjs): a thin slice of
 * the hairline that is safe to stretch sideways, and the flourish, which keeps
 * its natural proportions. All three are the same height, so the hairlines meet
 * the W exactly. `height` is the height of the W in pixels.
 */
export function SignatureRule({
  className = "",
  variant = "ink",
  height = 44,
}: {
  className?: string;
  variant?: Variant;
  height?: number;
}) {
  const line = `/brand/rule-line-${variant}.png`;
  return (
    <div aria-hidden="true" className={`flex w-full items-center ${className}`} style={{ height }}>
      <img src={line} alt="" className="h-full min-w-0 flex-1 object-fill" style={{ width: 0 }} />
      <img src={`/brand/rule-center-${variant}.png`} alt="" className="h-full w-auto shrink-0" />
      <img src={line} alt="" className="h-full min-w-0 flex-1 object-fill" style={{ width: 0 }} />
    </div>
  );
}

/**
 * Fenwright lockup: the lettering from public/logo.JPG with the W wave, on a
 * transparent background. The `paper` variant is the same artwork recoloured
 * for the dark ink surface (footer).
 */
export function Logo({ variant = "ink", className = "" }: { variant?: Variant; className?: string }) {
  return <img src={`/brand/logo-${variant}.png`} alt={site.brand.wordmark} className={`h-10 w-auto ${className}`} />;
}
