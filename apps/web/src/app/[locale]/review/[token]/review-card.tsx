"use client";

import type { RateDesignerInput, ReviewLink } from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { RatingForm } from "@/components/rating/rating-form";
import { Button } from "@/components/ui/button";
import { api, ApiError } from "@/lib/api";
import { useFocusOnChange } from "@/lib/use-focus-on-change";
import { useFormat } from "@/lib/use-format";
import { outlinePillSm } from "@/lib/v3";

export function ReviewCard({ token }: { token: string }) {
  const t = useTranslations("review");
  const f = useFormat();
  const queryClient = useQueryClient();
  const key = ["public", "review", token] as const;
  const [editing, setEditing] = useState(true);
  // Saving swaps the form for the thank-you, and Change swaps it back: focus follows.
  const ref = useFocusOnChange(editing);

  const link = useQuery({ queryKey: key, queryFn: () => api<ReviewLink>(`/public/reviews/${token}`), retry: false });
  const save = useMutation({
    mutationFn: (rating: RateDesignerInput) => api<ReviewLink>(`/public/reviews/${token}`, { method: "PUT", json: rating }),
    onSuccess: (data) => {
      queryClient.setQueryData(key, data);
      setEditing(false);
    },
  });

  if (link.isPending) {
    return <p role="status" className="rounded-lg bg-card p-8 text-body">{t("loading")}</p>;
  }
  if (link.isError) {
    return (
      <div data-component="ReviewInvalid" className="grid gap-3 rounded-lg bg-card p-8">
        <h1 className="text-3xl leading-[1.2]">{t("invalidTitle")}</h1>
        <p className="text-body">{t("invalid")}</p>
      </div>
    );
  }

  const d = link.data;
  if (!editing) {
    return (
      <div ref={ref} data-component="ReviewSaved" className="grid gap-5 rounded-lg bg-butter p-8">
        <span className="grid size-12 place-items-center rounded-full bg-foreground text-background">
          <Check aria-hidden className="size-6" />
        </span>
        <h1 className="text-4xl leading-[1.2]">{t("doneTitle")}</h1>
        <p className="text-lg text-body">{t("done", { designer: d.designerName })}</p>
        <Button variant="outline" className={`${outlinePillSm} justify-self-start`} onClick={() => setEditing(true)}>
          {t("changeAgain")}
        </Button>
      </div>
    );
  }

  return (
    <div ref={ref} data-component="ReviewCard" className="grid gap-5 rounded-lg bg-card p-8">
      <div className="grid gap-2">
        <h1 className="text-4xl leading-[1.2]">{t("title", { designer: d.designerName })}</h1>
        <p className="text-lg text-body">
          {t("summary", { service: d.serviceName, salon: d.salonName, date: f.inTz(d.visitAt, d.timezone, "dayLong") })}
        </p>
        {d.rating && <p className="text-sm text-muted-foreground">{t("already")}</p>}
      </div>
      <RatingForm
        initial={d.rating}
        saving={save.isPending}
        error={save.error ? (save.error instanceof ApiError ? save.error.message : t("failed")) : undefined}
        onSave={(rating) => save.mutate(rating)}
      />
    </div>
  );
}
