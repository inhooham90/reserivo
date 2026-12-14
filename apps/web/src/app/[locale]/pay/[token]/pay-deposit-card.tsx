"use client";

import type { ConnectRedirect, DepositPayment } from "@reserivo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { FieldError } from "@/components/field-error";
import { Button } from "@/components/ui/button";
import { api, ApiError } from "@/lib/api";
import { useFormat } from "@/lib/use-format";
import { pillButton } from "@/lib/v3";

/**
 * The deposit a business asked for: what it is for, the terms, and a Pay
 * button that opens Stripe. Back from Stripe (`?paid=<session>`), the payment
 * is settled before the page is read, so it says "paid" without waiting for
 * the webhook.
 */
export function PayDepositCard({ token }: { token: string }) {
  const t = useTranslations("payDeposit");
  const f = useFormat();
  const paidSession = useSearchParams().get("paid");

  const payment = useQuery({
    queryKey: ["deposit-payment", token, paidSession],
    queryFn: async () => {
      if (paidSession) {
        await api(`/public/deposits/sessions/${encodeURIComponent(paidSession)}/settle`, { method: "POST" }).catch(() => undefined);
      }
      return api<DepositPayment>(`/public/deposits/pay/${encodeURIComponent(token)}`);
    },
    retry: false,
  });
  const checkout = useMutation({
    mutationFn: () => api<ConnectRedirect>(`/public/deposits/pay/${encodeURIComponent(token)}/checkout`, { method: "POST" }),
    onSuccess: (res) => window.location.assign(res.url),
  });

  if (payment.isPending) return <p role="status" className="text-muted-foreground">{t("loading")}</p>;
  if (!payment.data) {
    return (
      <div data-component="PayDepositInvalid" className="grid gap-3 rounded-lg bg-butter p-8">
        <h1 className="text-3xl leading-[1.2]">{t("invalidTitle")}</h1>
        <p className="text-body">{payment.error instanceof ApiError ? payment.error.message : t("failed")}</p>
      </div>
    );
  }

  const p = payment.data;
  const amount = f.cents(p.amountCents);
  const when = f.inTz(p.startAt, p.salon.timezone, "dateTimeLong");

  if (p.state === "paid" || p.state === "refunded") {
    return (
      <div data-component="PayDepositDone" className="grid gap-5 rounded-lg bg-butter p-8">
        <span className="grid size-12 place-items-center rounded-full bg-foreground text-background">
          <Check aria-hidden className="size-6" />
        </span>
        <h1 className="text-4xl leading-[1.2]">{p.state === "paid" ? t("paidTitle") : t("refundedTitle")}</h1>
        <p className="text-lg text-body">
          {p.state === "paid"
            ? t("paidBody", { amount, service: p.serviceName, salon: p.salon.name, rest: f.servicePrice(Math.max(0, p.priceCents - p.amountCents), p.priceFrom) })
            : t("refundedBody", { amount, salon: p.salon.name })}
        </p>
        <p className="text-2xl font-semibold tracking-[-0.02em]">{when}</p>
      </div>
    );
  }

  return (
    <div data-component="PayDeposit" className="grid gap-5 rounded-lg bg-card p-8">
      <h1 className="text-4xl leading-[1.2]">{t("title", { salon: p.salon.name })}</h1>
      <p className="text-lg text-body">{t("summary", { service: p.serviceName, designer: p.designerName })}</p>
      <p className="text-2xl font-semibold tracking-[-0.02em]">{when}</p>
      <dl className="grid gap-2 rounded-lg bg-muted p-5">
        <div className="flex items-baseline justify-between">
          <dt className="text-sm text-muted-foreground">{t("price")}</dt>
          <dd className="tabular-nums">{f.servicePrice(p.priceCents, p.priceFrom)}</dd>
        </div>
        <div className="flex items-baseline justify-between">
          <dt className="text-sm text-muted-foreground">{t("depositNow")}</dt>
          <dd className="text-lg font-medium tabular-nums">{amount}</dd>
        </div>
      </dl>
      <div className="grid gap-2 text-sm">
        <p className="text-body">{p.salon.cancelWindowHours > 0 ? t("rule", { hours: p.salon.cancelWindowHours, salon: p.salon.name }) : t("ruleNoWindow", { salon: p.salon.name })}</p>
        {p.depositPolicy && <p className="text-body">{t("policy", { salon: p.salon.name, policy: p.depositPolicy })}</p>}
        <p className="text-muted-foreground">{t("stripe", { salon: p.salon.name })}</p>
      </div>
      {p.state === "open" ? (
        <Button size="lg" className={pillButton} disabled={checkout.isPending || checkout.isSuccess} onClick={() => checkout.mutate()}>
          {checkout.isPending || checkout.isSuccess ? t("opening") : t("pay", { amount })}
        </Button>
      ) : (
        <p role="status" className="rounded-lg bg-butter p-4 text-sm">
          {t("closed", { salon: p.salon.name })}
        </p>
      )}
      <FieldError message={checkout.error ? (checkout.error instanceof ApiError ? checkout.error.message : t("failed")) : undefined} />
    </div>
  );
}
