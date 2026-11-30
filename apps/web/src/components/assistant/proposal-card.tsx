"use client";

import type { ActionPreview, PreviewValue } from "@reserivo/shared";
import { Check, CircleAlert, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/lib/use-format";
import { outlinePillSm, pillButtonSm } from "@/lib/v3";

export type ProposalAnswer = "waiting" | "sending" | "confirmed" | "cancelled" | "skipped";

/**
 * The change Mona proposes, for the person to confirm. Everything on it comes
 * from the server's own record of the proposal, typed rather than worded, so
 * the card says exactly what will run (never the model's description of it)
 * and reads in the person's language.
 */
export function ProposalCard({
  actions,
  answer,
  onAnswer,
}: {
  actions: ActionPreview[];
  answer: ProposalAnswer;
  onAnswer: (approve: boolean) => void;
}) {
  const t = useTranslations("assistant.confirm");

  return (
    <div data-component="ProposalCard" className="grid gap-3 rounded-2xl bg-butter p-4 text-sm shadow-[inset_0_0_0_1px_var(--border)]">
      {actions.map((action, i) => (
        <section key={i} className="grid gap-2" aria-label={t(`actions.${action.action}`)}>
          <h3 className="font-semibold">{t(`actions.${action.action}`)}</h3>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            {action.fields.map((field, j) => (
              <PreviewRow key={j} label={t(`fields.${field.key}`)} value={field.value} />
            ))}
          </dl>
          {action.notices.map((notice) => (
            <p key={notice} className="flex items-start gap-2 text-body">
              <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              {t(`notices.${notice}`)}
            </p>
          ))}
        </section>
      ))}

      {answer === "waiting" || answer === "sending" ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" className={cn(pillButtonSm)} disabled={answer === "sending"} onClick={() => onAnswer(true)}>
            <Check aria-hidden />
            {t("confirm")}
          </Button>
          <Button type="button" variant="outline" className={outlinePillSm} disabled={answer === "sending"} onClick={() => onAnswer(false)}>
            {t("cancel")}
          </Button>
        </div>
      ) : (
        <p className="flex items-center gap-2 font-medium" role="status">
          {answer === "confirmed" ? <Check aria-hidden className="size-4" /> : <X aria-hidden className="size-4" />}
          {t(`answered.${answer}`)}
        </p>
      )}
    </div>
  );
}

function PreviewRow({ label, value }: { label: string; value: PreviewValue }) {
  const t = useTranslations("assistant.confirm");
  const f = useFormat();

  const shown = (() => {
    switch (value.t) {
      case "text":
        return value.v === "" ? t("removed") : value.v;
      case "when":
        return f.inTz(value.iso, value.tz, "dateTimeLong");
      case "date":
        return f.localDate(value.v, "dayLong");
      case "hours":
        return value.start === null || value.end === null ? t("closed") : `${f.minutes(value.start)}–${f.minutes(value.end)}`;
      case "weekly":
        return value.rules.length === 0 ? t("closed") : f.hours(value.rules);
      case "money":
        return f.cents(value.cents);
      case "duration":
        return f.duration(value.min);
      case "status":
        return f.status(value.v);
      case "payment":
        return f.payment(value.v);
      case "yesNo":
        return value.v ? t("yes") : t("no");
      case "services":
        return (
          <ul className="grid gap-0.5">
            {value.v.map((s, i) => (
              <li key={i}>
                {s.name} · {f.cents(s.cents)} · {f.duration(s.min)}
              </li>
            ))}
          </ul>
        );
    }
  })();

  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words whitespace-pre-wrap">{shown}</dd>
    </>
  );
}
