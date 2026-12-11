import {
  bayesianStars,
  masterStars,
  RATING_COUNT_VISIBLE_FROM,
  RATING_PRIOR_STARS,
  RATING_PRIOR_WEIGHT,
  toDesignerRating,
  toRatingBreakdown,
  type RatingSums,
} from '@reserivo/shared';
import { describe, expect, it } from 'vitest';

/**
 * The scoring rule, pinned.
 *
 * Every designer starts as though they held ten 4-star ratings, so a real
 * rating has to outweigh the prior before the score moves far. These numbers
 * are the product decision, not an implementation detail — if one changes,
 * a designer's public score changes with it.
 */
describe('bayesianStars', () => {
  it('is the prior alone before anyone has rated', () => {
    expect(bayesianStars(0, 0)).toBe(RATING_PRIOR_STARS);
  });

  it('ten 5-star ratings give 4.5, not 5', () => {
    // (4 x 10 + 5 x 10) / (10 + 10)
    expect(bayesianStars(10, 50)).toBe(4.5);
  });

  it('a single rating barely moves it', () => {
    expect(bayesianStars(1, 5)).toBe(4.1);
    expect(bayesianStars(1, 1)).toBe(3.7);
  });

  it('keeps climbing towards 5 as real ratings pile up', () => {
    expect(bayesianStars(25, 125)).toBe(4.7);
    expect(bayesianStars(50, 250)).toBe(4.8);
    expect(bayesianStars(100, 500)).toBe(4.9);
  });

  it('lets a genuinely bad designer fall', () => {
    expect(bayesianStars(25, 25)).toBe(1.9);
    expect(bayesianStars(50, 50)).toBe(1.5);
  });

  it('protects a good designer from one bad review', () => {
    // 24 fives and a single one.
    expect(bayesianStars(25, 24 * 5 + 1)).toBe(4.6);
  });

  it('never leaves the 1-5 range, whatever the input', () => {
    expect(bayesianStars(1000, 1000)).toBeGreaterThanOrEqual(1);
    expect(bayesianStars(1000, 5000)).toBeLessThanOrEqual(5);
  });

  it('weights the prior exactly as many ratings as RATING_PRIOR_WEIGHT', () => {
    // As many real 5s as the prior's weight lands halfway between 4 and 5.
    const halfway = (RATING_PRIOR_STARS + 5) / 2;
    expect(bayesianStars(RATING_PRIOR_WEIGHT, RATING_PRIOR_WEIGHT * 5)).toBe(halfway);
  });
});

/** n ratings, all giving the same stars on every dimension. */
const all = (n: number, stars: number): RatingSums => ({ quality: n * stars, friendliness: n * stars, price: n * stars, punctuality: n * stars });

describe('toDesignerRating', () => {
  it('shows nothing, score or count, until there are enough real ratings', () => {
    for (let n = 0; n < RATING_COUNT_VISIBLE_FROM; n++) {
      expect(toDesignerRating(n, all(n, 5))).toEqual({ stars: null, count: null });
    }
  });

  it('shows the count from the threshold onwards', () => {
    expect(toDesignerRating(RATING_COUNT_VISIBLE_FROM, all(RATING_COUNT_VISIBLE_FROM, 5)).count).toBe(
      RATING_COUNT_VISIBLE_FROM,
    );
    expect(toDesignerRating(12, all(12, 5)).count).toBe(12);
  });

  // A public star rating is a claim that clients gave it (2026-12-08 legal review).
  it('never shows the prior by itself as a score', () => {
    expect(toDesignerRating(0).stars).toBeNull();
    expect(toDesignerRating(RATING_COUNT_VISIBLE_FROM, all(RATING_COUNT_VISIBLE_FROM, 5)).stars).not.toBeNull();
  });
});

/**
 * Four parts, one master (2026-12-10). Each part carries its own prior of ten
 * 4-star ratings, and the master is the average of the four weighted parts.
 */
describe('masterStars', () => {
  it('is the prior before anyone has rated', () => {
    expect(masterStars(0, all(0, 0))).toBe(RATING_PRIOR_STARS);
  });

  it('is the average of the four weighted dimensions', () => {
    // Ten clients: quality 5, friendliness 5, price 3, punctuality 5.
    const sums: RatingSums = { quality: 50, friendliness: 50, price: 30, punctuality: 50 };
    const parts = [bayesianStars(10, 50), bayesianStars(10, 50), bayesianStars(10, 30), bayesianStars(10, 50)];
    expect(parts).toEqual([4.5, 4.5, 3.5, 4.5]);
    expect(masterStars(10, sums)).toBe(4.3);
  });

  it('matches a single-number rating when every dimension agrees', () => {
    expect(masterStars(10, all(10, 5))).toBe(bayesianStars(10, 50));
    expect(masterStars(25, all(25, 1))).toBe(bayesianStars(25, 25));
  });
});

describe('toRatingBreakdown', () => {
  it('hides every part below the threshold, like the master', () => {
    const b = toRatingBreakdown('d', RATING_COUNT_VISIBLE_FROM - 1, all(RATING_COUNT_VISIBLE_FROM - 1, 5));
    expect(b).toEqual({ designerId: 'd', stars: null, count: null, quality: null, friendliness: null, price: null, punctuality: null });
  });

  it('shows each part prior-weighted from the threshold on', () => {
    const b = toRatingBreakdown('d', 10, { quality: 50, friendliness: 40, price: 30, punctuality: 50 });
    expect(b).toMatchObject({ count: 10, quality: 4.5, friendliness: 4, price: 3.5, punctuality: 4.5, stars: 4.1 });
  });
});
