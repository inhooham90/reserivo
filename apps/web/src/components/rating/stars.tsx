"use client";

import { RATING_MAX_STARS, type DesignerRating } from "@reserivo/shared";
import { useTranslations } from "next-intl";
import { cn } from "cn";

/**
 * A score as filled stars.
 *
 * Drawn with a clipped overlay rather than rounding to the nearest half star,
 * because 4.3 and 4.7 are meaningfully different to someone choosing between
 * two designers and both would otherwise render as 4.5.
 *
 * The stars are decorative; the number beside them is what is announced.
 */
export function Stars({ value, className }: { value: number; className?: string }) {
  const filledPercent = (value / RATING_MAX_STARS) * 100;

  return (
    <span aria-hidden className={cn("relative inline-block leading-none select-none", className)}>
      <span className="text-muted-foreground/35">{"★".repeat(RATING_MAX_STARS)}</span>
      <span
        className="absolute inset-y-0 left-0 overflow-hidden text-primary"
        style={{ width: `${filledPercent}%` }}
      >
        {"★".repeat(RATING_MAX_STARS)}
      </span>
    </span>
  );
}

/**
 * The score as a client sees it on the booking page, always with how many
 * clients it comes from. Until enough have rated, the API sends no score and
 * nothing is shown: a star rating is a claim that clients gave it.
 */
export function RatingSummary({ rating, className }: { rating: DesignerRating; className?: string }) {
  const t = useTranslations("rating");
  if (rating.stars === null || rating.count === null) return null;
  const label = t("ratedFrom", { stars: rating.stars, max: RATING_MAX_STARS, count: rating.count });

  return (
    <span className={cn("flex items-center gap-1.5 text-sm", className)} title={label}>
      <Stars value={rating.stars} />
      <span className="sr-only">{label}</span>
      <span aria-hidden className="tabular-nums font-medium">
        {rating.stars.toFixed(1)}
      </span>
      <span aria-hidden className="text-muted-foreground">
        ({rating.count})
      </span>
    </span>
  );
}
