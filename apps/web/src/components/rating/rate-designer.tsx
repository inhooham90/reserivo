"use client";

import { RATING_DIMENSIONS, type MyRating, type RateDesignerInput } from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { RatingForm } from "@/components/rating/rating-form";
import { Stars } from "@/components/rating/stars";
import { Button } from "@/components/ui/button";
import { api, ApiError } from "@/lib/api";

export const myRatingsKey = ["me", "ratings"] as const;

/**
 * Rating the team member who did a completed visit, from My appointments.
 *
 * One rating per team member: saving again replaces it, which is why the
 * request is a PUT and why an existing rating is shown with "Change" rather
 * than the control disappearing once used. People change their minds about a
 * haircut a week later. The same rating can be changed from any review link
 * they were emailed.
 *
 * Only ever rendered against a completed appointment. The API enforces that
 * independently: this is the affordance, not the rule.
 */
export function RateDesigner({ designerId, designerName }: { designerId: string; designerName: string }) {
  const t = useTranslations("rating");
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const mine = useQuery({ queryKey: myRatingsKey, queryFn: () => api<MyRating[]>("/me/ratings") });
  const saved = mine.data?.find((r) => r.designerId === designerId) ?? null;

  const rate = useMutation({
    mutationFn: (rating: RateDesignerInput) => api<MyRating>(`/me/ratings/${designerId}`, { method: "PUT", json: rating }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: myRatingsKey });
      setOpen(false);
    },
  });

  if (open) {
    return (
      <div data-component="RateDesigner" className="grid basis-full gap-4 rounded-lg bg-muted/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium">{t("rate", { name: designerName })}</p>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            {t("cancel")}
          </Button>
        </div>
        <RatingForm
          initial={saved}
          saving={rate.isPending}
          error={rate.error ? (rate.error instanceof ApiError ? rate.error.message : t("failed")) : undefined}
          onSave={(rating) => rate.mutate(rating)}
        />
      </div>
    );
  }

  if (saved) {
    // What they gave, as one number: the plain average of their four answers.
    const average = RATING_DIMENSIONS.reduce((sum, d) => sum + saved[d], 0) / RATING_DIMENSIONS.length;
    return (
      <span data-component="RateDesigner" className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">{t("yours")}</span>
        <Stars value={average} />
        <span className="sr-only">{average.toFixed(1)}</span>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          {t("change")}
        </Button>
      </span>
    );
  }

  return (
    <Button data-component="RateDesigner" size="sm" variant="outline" onClick={() => setOpen(true)}>
      {t("rate", { name: designerName })}
    </Button>
  );
}
