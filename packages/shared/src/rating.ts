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

/**
 * What a client rates, each 1 to 5. The order is the order they are asked in.
 *
 * `price` is value for money, not cheapness: 5 means "worth what I paid".
 * Asked that way round so a high number is good on every row and the master
 * score can average them without flipping one.
 *
 * These are kept apart, rather than folded into one number at write time, so
 * that a later recommendation can say what someone is known for ("friendly
 * and punctual, a little expensive"), which one number cannot.
 */
export const RATING_DIMENSIONS = ['quality', 'friendliness', 'price', 'punctuality'] as const;
export type RatingDimension = (typeof RATING_DIMENSIONS)[number];

export const rateDesignerSchema = z.object({
  quality: ratingStarsSchema,
  friendliness: ratingStarsSchema,
  price: ratingStarsSchema,
  punctuality: ratingStarsSchema,
});
export type RateDesignerInput = z.infer<typeof rateDesignerSchema>;

/**
 * The prior-weighted mean, to one decimal.
 *
 * `sum` is the total of the real stars, `count` how many there are — both
 * straight from an aggregate query, so this never needs the ratings themselves.
 * The prior applies to each dimension separately, and to the master score.
 */
export function bayesianStars(count: number, sum: number): number {
  const weighted = RATING_PRIOR_STARS * RATING_PRIOR_WEIGHT + sum;
  const weight = RATING_PRIOR_WEIGHT + count;
  return Math.round((weighted / weight) * 10) / 10;
}

/** Totals of each dimension over `count` ratings, as an aggregate query returns them. */
export type RatingSums = Record<RatingDimension, number>;

/**
 * The master score: the average of the four dimensions, each prior-weighted.
 *
 * Every rating carries all four, so the four share one count, and the mean of
 * the four weighted scores is the weighted score of the per-rating average.
 * It is computed that way, from the unrounded sums, so rounding each
 * dimension first cannot nudge the master by a tenth.
 */
export function masterStars(count: number, sums: RatingSums): number {
  const perRating = RATING_DIMENSIONS.reduce((total, d) => total + sums[d], 0) / RATING_DIMENSIONS.length;
  return bayesianStars(count, perRating);
}

export const designerRatingSchema = z.object({
  /** Prior-weighted master score, one decimal, or null while too few clients have rated to show one. */
  stars: z.number().nullable(),
  /**
   * How many real ratings are behind it; null together with `stars`. Both are
   * nulled on the server rather than hidden in the UI, so a number a client is
   * not meant to see is never sent to their browser.
   */
  count: z.number().int().nullable(),
});
export type DesignerRating = z.infer<typeof designerRatingSchema>;

const NO_SUMS: RatingSums = { quality: 0, friendliness: 0, price: 0, punctuality: 0 };

export function toDesignerRating(count: number, sums: RatingSums = NO_SUMS): DesignerRating {
  if (count < RATING_COUNT_VISIBLE_FROM) return { stars: null, count: null };
  return { stars: masterStars(count, sums), count };
}

/**
 * The master score with its four parts, for the team member themselves and
 * their managers. Not on the public booking page: clients see one number
 * until there is a reason to show more. Null below the same threshold.
 */
export const designerRatingBreakdownSchema = designerRatingSchema.extend({
  designerId: z.string(),
  quality: z.number().nullable(),
  friendliness: z.number().nullable(),
  price: z.number().nullable(),
  punctuality: z.number().nullable(),
});
export type DesignerRatingBreakdown = z.infer<typeof designerRatingBreakdownSchema>;

export function toRatingBreakdown(designerId: string, count: number, sums: RatingSums = NO_SUMS): DesignerRatingBreakdown {
  const shown = count >= RATING_COUNT_VISIBLE_FROM;
  const part = (d: RatingDimension) => (shown ? bayesianStars(count, sums[d]) : null);
  return {
    designerId,
    ...toDesignerRating(count, sums),
    quality: part('quality'),
    friendliness: part('friendliness'),
    price: part('price'),
    punctuality: part('punctuality'),
  };
}

/** A client's own rating of one designer, as returned by `GET /me/ratings`. */
export const myRatingSchema = rateDesignerSchema.extend({ designerId: z.string() });
export type MyRating = z.infer<typeof myRatingSchema>;

// ---------- Review requests ----------

/** How long after a completed visit ends the review email goes out. */
export const REVIEW_REQUEST_DELAY_MIN = 120;
/** At most this many review emails per client per team member, ever. None once they have rated. */
export const REVIEW_REQUEST_MAX_ATTEMPTS = 3;
/** And never two within this many days for the same client and team member. */
export const REVIEW_REQUEST_GAP_DAYS = 30;
/**
 * Visits older than this are not asked about: a sweep that was down for a day
 * catches up, but nobody is asked about a haircut from last month.
 */
export const REVIEW_REQUEST_LOOKBACK_DAYS = 7;

/** The page behind an emailed review link: what is being rated, and what they said before. */
export const reviewLinkSchema = z.object({
  salonName: z.string(),
  designerName: z.string(),
  serviceName: z.string(),
  /** The visit's start, for "your haircut on Tuesday". */
  visitAt: z.string(),
  timezone: z.string(),
  /** Their current rating of this team member, from any visit or from the app; null when none. */
  rating: rateDesignerSchema.nullable(),
});
export type ReviewLink = z.infer<typeof reviewLinkSchema>;
