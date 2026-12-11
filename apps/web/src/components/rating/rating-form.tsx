"use client";

import {
  RATING_COUNT_VISIBLE_FROM,
  RATING_DIMENSIONS,
  RATING_MAX_STARS,
  type DesignerRatingBreakdown,
  type RateDesignerInput,
  type RatingDimension,
} from "@reserivo/shared";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { FieldError } from "@/components/field-error";
import { Stars } from "@/components/rating/stars";
import { Button } from "@/components/ui/button";
import { pillButtonSm } from "@/lib/v3";
import { cn } from "cn";

/**
 * One row of five stars, as a radio group. Hovering previews; the chosen value
 * stays filled. Each star is a real button, so keyboard and screen readers get
 * "3 stars, selected" without any custom key handling.
 */
function StarPicker({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number | null;
  disabled?: boolean;
  onChange: (stars: number) => void;
}) {
  const t = useTranslations("rating");
  const [hovered, setHovered] = useState<number | null>(null);
  const shown = hovered ?? value ?? 0;

  return (
    <span role="radiogroup" aria-label={label} className="-ml-2 flex items-center" onMouseLeave={() => setHovered(null)}>
      {Array.from({ length: RATING_MAX_STARS }, (_, i) => i + 1).map((star) => (
        <button
          key={star}
          type="button"
          role="radio"
          aria-checked={value === star}
          aria-label={t("starLabel", { count: star })}
          disabled={disabled}
          onMouseEnter={() => setHovered(star)}
          onFocus={() => setHovered(star)}
          onBlur={() => setHovered(null)}
          onClick={() => onChange(star)}
          className={cn(
            "grid size-10 place-items-center rounded-full text-2xl leading-none transition-colors disabled:opacity-50",
            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
            star <= shown ? "text-primary" : "text-muted-foreground/35 hover:text-primary/60",
          )}
        >
          ★
        </button>
      ))}
    </span>
  );
}

type Draft = Record<RatingDimension, number | null>;

/**
 * The four questions (RATING_DIMENSIONS), each a row of stars, and one Save.
 * Used on the emailed review page and in My appointments. All four are
 * required, because the master score averages them.
 */
export function RatingForm({
  initial,
  saving,
  error,
  submitLabel,
  onSave,
}: {
  initial: RateDesignerInput | null;
  saving: boolean;
  error?: string;
  submitLabel?: string;
  onSave: (rating: RateDesignerInput) => void;
}) {
  const t = useTranslations("rating");
  const [draft, setDraft] = useState<Draft>(
    initial ?? { quality: null, friendliness: null, price: null, punctuality: null },
  );
  const complete = RATING_DIMENSIONS.every((d) => draft[d] !== null);

  return (
    <form
      method="post"
      data-component="RatingForm"
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (complete) onSave(draft as RateDesignerInput);
      }}
    >
      <div className="grid gap-4">
        {RATING_DIMENSIONS.map((d) => (
          <div key={d} className="grid gap-1">
            <span className="grid gap-0.5">
              <span className="text-sm font-medium">{t(`dimensions.${d}.label`)}</span>
              <span className="text-sm text-muted-foreground">{t(`dimensions.${d}.hint`)}</span>
            </span>
            <StarPicker
              label={t(`dimensions.${d}.label`)}
              value={draft[d]}
              disabled={saving}
              onChange={(stars) => setDraft((prev) => ({ ...prev, [d]: stars }))}
            />
          </div>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">{t("anonymous")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" className={pillButtonSm} disabled={!complete || saving}>
          {saving ? t("saving") : (submitLabel ?? t("save"))}
        </Button>
        {!complete && <span className="text-sm text-muted-foreground">{t("allFour")}</span>}
      </div>
      <FieldError message={error} />
    </form>
  );
}

/**
 * A team member's score with its four parts, for staff (Settings → Team).
 * Below the threshold the API sends nulls, and this says when a score will
 * appear rather than showing a number no client gave.
 */
export function RatingBreakdownLine({ rating }: { rating: DesignerRatingBreakdown }) {
  const t = useTranslations("rating");
  if (rating.stars === null || rating.count === null) {
    return (
      <p data-component="RatingBreakdownLine" className="text-sm text-muted-foreground">
        {t("notYet", { count: RATING_COUNT_VISIBLE_FROM })}
      </p>
    );
  }
  return (
    <p data-component="RatingBreakdownLine" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="flex items-center gap-1.5" title={t("ratedFrom", { stars: rating.stars, max: RATING_MAX_STARS, count: rating.count })}>
        <Stars value={rating.stars} />
        <span className="font-medium tabular-nums">{rating.stars.toFixed(1)}</span>
        <span className="text-muted-foreground">({rating.count})</span>
      </span>
      {RATING_DIMENSIONS.map((d) => (
        <span key={d} className="text-muted-foreground">
          {t(`dimensions.${d}.label`)} <span className="font-medium text-foreground tabular-nums">{rating[d]?.toFixed(1)}</span>
        </span>
      ))}
    </p>
  );
}
