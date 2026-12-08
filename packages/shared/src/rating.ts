import { z } from 'zod';

export const RATING_MIN_STARS = 1;
export const RATING_MAX_STARS = 5;

/**
 * Every designer starts as though they already held ten 4-star ratings.
 *
 * Without it, the first client to leave one star would put a designer on 1.0
 * and the first to leave five would put them on a perfect 5.0 — neither of
 * which anyone should believe. The prior is the claim "assume a new designer
 * is decent until there is evidence either way", and real ratings have to
 * outweigh it before the score moves far.
 *
 * Ten 5-star ratings land on 4.5, not 5.0. Twenty-five reach 4.71, fifty 4.83.
 * A genuinely bad designer still falls: twenty-five 1-star ratings give 1.86.
 * A single bad review against an otherwise perfect designer with twenty-five
 * ratings only pulls them to 4.60, which is the point.
 */
export const RATING_PRIOR_STARS = 4;
export const RATING_PRIOR_WEIGHT = 10;

/**
 * Below this many real ratings nothing is shown at all: no score, no count.
 * A star rating on a public page is a claim that clients gave it, so a number
 * that is only (or mostly) the prior must never be displayed. Showing "4.0"
 * for someone nobody had rated was removed in the 2026-12-08 legal review:
 * a rating no consumer gave is a deceptive-practices risk (FTC Act s.5, and
 * the FTC's 2024 rule on fake reviews). Do not bring it back.
 */
export const RATING_COUNT_VISIBLE_FROM = 3;

export const ratingStarsSchema = z.number().int().min(RATING_MIN_STARS).max(RATING_MAX_STARS);

export const rateDesignerSchema = z.object({ stars: ratingStarsSchema });
export type RateDesignerInput = z.infer<typeof rateDesignerSchema>;

/**
 * The prior-weighted mean, to one decimal.
 *
 * `sum` is the total of the real stars, `count` how many there are — both
 * straight from an aggregate query, so this never needs the ratings themselves.
 */
export function bayesianStars(count: number, sum: number): number {
  const weighted = RATING_PRIOR_STARS * RATING_PRIOR_WEIGHT + sum;
  const weight = RATING_PRIOR_WEIGHT + count;
  return Math.round((weighted / weight) * 10) / 10;
}

export const designerRatingSchema = z.object({
  /** Prior-weighted score, one decimal, or null while too few clients have rated to show one. */
  stars: z.number().nullable(),
  /**
   * How many real ratings are behind it; null together with `stars`. Both are
   * nulled on the server rather than hidden in the UI, so a number a client is
   * not meant to see is never sent to their browser.
   */
  count: z.number().int().nullable(),
});
export type DesignerRating = z.infer<typeof designerRatingSchema>;

export function toDesignerRating(count: number, sum: number): DesignerRating {
  if (count < RATING_COUNT_VISIBLE_FROM) return { stars: null, count: null };
  return { stars: bayesianStars(count, sum), count };
}

/** A client's own rating of one designer, as returned by `GET /me/ratings`. */
export const myRatingSchema = z.object({
  designerId: z.string(),
  stars: ratingStarsSchema,
});
export type MyRating = z.infer<typeof myRatingSchema>;
