"use client";

import { DEPOSIT_POLICY_MAX, type ConnectRedirect, type PaymentsStatus, type UpdatePaymentsInput } from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { FieldError } from "@/components/field-error";
import { SettingsRow, SettingsRows, SettingsSection, Switch } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Link } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { salonKeys, useSalon } from "@/lib/salon-context";
import { outlinePillSm, pillButtonSm } from "@/lib/v3";

export const paymentsKey = (salonId: string) => [...salonKeys.salon(salonId), "payments"] as const;

/** Managers only, like the API route. */
export function usePayments(salonId: string, enabled: boolean) {
  return useQuery({
    queryKey: paymentsKey(salonId),
    queryFn: () => api<PaymentsStatus>(`/salons/${salonId}/payments`),
    enabled,
    // While Stripe verifies, its account.updated webhook is what moves this on; keep reading until it lands.
    refetchInterval: (q) => (q.state.data?.connect === "verifying" ? 10_000 : false),
  });
}

/**
 * Settings → Payments: deposits. Entirely optional, and the pane says so
 * first, because a business that never wants deposits should be able to read
 * one paragraph and leave. Nothing here is part of the setup guide.
 *
 * Connecting is Stripe's own onboarding on the business's own account; this
 * pane only sends the manager there and reads the result back. On return the
 * account is re-read at once (`?connect=return`) rather than waiting for the
 * webhook, and an expired onboarding link (`?connect=refresh`) is renewed.
 */
export default function PaymentsSettings() {
  const { salon, isManager } = useSalon();
  const t = useTranslations("settings.payments");
  const queryClient = useQueryClient();
  const connectParam = useSearchParams().get("connect");
  const payments = usePayments(salon.id, isManager);
  const set = (s: PaymentsStatus) => queryClient.setQueryData(paymentsKey(salon.id), s);

  // Stripe opens in its own tab, so this one stays put. The tab is opened on the click itself, because a
  // window opened after the request returns is a popup the browser blocks. Blocked anyway: this tab goes.
  const awayAtStripe = useRef(false);
  const connect = useMutation({
    mutationFn: (_tab: Window | null) => api<ConnectRedirect>(`/salons/${salon.id}/payments/connect`, { method: "POST" }),
    onSuccess: (res, tab) => {
      if (tab && !tab.closed) {
        tab.location.href = res.url;
        awayAtStripe.current = true;
      } else {
        window.location.assign(res.url);
      }
    },
    onError: (_e, tab) => tab?.close(),
  });
  const openStripe = () => {
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    connect.mutate(tab);
  };
  const refresh = useMutation({
    mutationFn: () => api<PaymentsStatus>(`/salons/${salon.id}/payments/refresh`, { method: "POST" }),
    onSuccess: set,
  });
  const update = useMutation({
    mutationFn: (json: UpdatePaymentsInput) => api<PaymentsStatus>(`/salons/${salon.id}/payments`, { method: "PATCH", json }),
    onSuccess: set,
  });

  // Back from Stripe: read the account now. An expired onboarding link sends the manager straight back into it.
  const handled = useRef(false);
  useEffect(() => {
    if (!isManager || handled.current) return;
    if (connectParam === "return") {
      handled.current = true;
      refresh.mutate();
    } else if (connectParam === "refresh") {
      handled.current = true;
      // This already is the Stripe tab, back from an expired link: carry on in it.
      connect.mutate(null);
    }
  }, [connectParam, isManager, refresh, connect]);

  // Back on this tab from Stripe's: read the account again, since the webhook may not have arrived yet.
  const ready = payments.data?.connect === "ready";
  useEffect(() => {
    const onFocus = () => {
      if (awayAtStripe.current && !ready && !refresh.isPending) refresh.mutate();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [ready, refresh]);

  const [policy, setPolicy] = useState<string | null>(null);

  if (!isManager) return <p className="text-sm text-body">{t("managersOnly")}</p>;
  if (payments.isPending) return <p className="text-sm text-muted-foreground">{t("loading")}</p>;
  const p = payments.data;
  if (!p) {
    return (
      <div className="grid justify-items-start gap-3">
        <FieldError message={payments.error?.message ?? t("loadFailed")} />
        <Button variant="outline" className={outlinePillSm} onClick={() => payments.refetch()}>
          {t("retry")}
        </Button>
      </div>
    );
  }

  const policyValue = policy ?? p.depositPolicy ?? "";
  const policyDirty = policy !== null && policy.trim() !== (p.depositPolicy ?? "");

  return (
    <div data-component="PaymentsSettings" className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <div className="rounded-lg bg-lavender p-4 text-sm">
        <p className="font-medium">{t("optionalTitle")}</p>
        <p className="mt-1 text-body">{t("optionalBody")}</p>
      </div>

      {/* Said up front, before anyone connects: we take nothing, only Stripe's own fee applies. */}
      <div data-component="DepositFees" className="rounded-lg bg-butter p-4 text-sm">
        <p className="font-medium">{t("feesTitle")}</p>
        <p className="mt-1 text-body">
          {t.rich("feesBody", {
            link: (chunks) => (
              <a href="https://stripe.com/pricing" target="_blank" rel="noreferrer" className="font-medium underline underline-offset-4 hover:no-underline">
                {chunks}
                <span className="sr-only"> {t("newTab")}</span>
              </a>
            ),
          })}
        </p>
      </div>

      {p.connect === "off" && <p className="rounded-lg bg-muted p-4 text-sm text-body">{t("notConfigured")}</p>}

      {p.connect !== "off" && (
        <SettingsSection title={t("stripeTitle")} hint={t("stripeHint")}>
          <SettingsRows>
            <SettingsRow label={t(`connect.${p.connect}.label`)} description={t(`connect.${p.connect}.body`)} compact>
              {/* Verifying: Stripe has everything, and its onboarding would only show an empty confirm page. */}
              {(p.connect === "none" || p.connect === "pending") && (
                <Button className={pillButtonSm} disabled={connect.isPending} onClick={openStripe}>
                  {connect.isPending ? t("opening") : p.connect === "none" ? t("connectButton") : t("resumeButton")}
                  <ExternalLink aria-hidden />
                  <span className="sr-only">{t("newTab")}</span>
                </Button>
              )}
              {(p.connect === "pending" || p.connect === "verifying") && (
                <Button variant="outline" className={outlinePillSm} disabled={refresh.isPending} onClick={() => refresh.mutate()}>
                  {t("checkAgain")}
                </Button>
              )}
            </SettingsRow>
          </SettingsRows>
          <FieldError message={connect.error?.message ?? refresh.error?.message} />
        </SettingsSection>
      )}

      {p.connect === "ready" && (
        <>
          <SettingsSection title={t("depositsTitle")}>
            <SettingsRows>
              <SettingsRow label={t("enabledLabel")} htmlFor="deposits-enabled" description={t("enabledHint")} compact>
                <Switch
                  id="deposits-enabled"
                  checked={p.depositsEnabled}
                  disabled={update.isPending}
                  onChange={(e) => update.mutate({ depositsEnabled: e.target.checked })}
                />
              </SettingsRow>
              <SettingsRow
                label={t("perServiceLabel")}
                description={t.rich("perServiceHint", {
                  link: (chunks) => (
                    <Link href={`/s/${salon.id}/settings/services`} replace className="underline underline-offset-2">
                      {chunks}
                    </Link>
                  ),
                })}
              />
            </SettingsRows>
          </SettingsSection>

          <SettingsSection title={t("termsTitle")} hint={t("termsHint")}>
            <SettingsRows>
              <div className="grid gap-2 px-4 py-4 md:px-6">
                <p className="text-sm font-medium">{t("ruleLabel")}</p>
                <p className="text-sm text-body">{t("rule", { hours: salon.cancelWindowHours })}</p>
              </div>
              <div className="grid gap-2 px-4 py-4 md:px-6">
                <label htmlFor="deposit-policy" className="text-sm font-medium">
                  {t("policyLabel")}
                </label>
                <Textarea
                  id="deposit-policy"
                  value={policyValue}
                  maxLength={DEPOSIT_POLICY_MAX}
                  rows={3}
                  placeholder={t("policyPlaceholder")}
                  onChange={(e) => setPolicy(e.target.value)}
                />
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs text-muted-foreground">{t("policyHint")}</p>
                  <Button
                    className={pillButtonSm}
                    disabled={!policyDirty || update.isPending}
                    onClick={() => update.mutate({ depositPolicy: policyValue }, { onSuccess: () => setPolicy(null) })}
                  >
                    {t("savePolicy")}
                  </Button>
                </div>
              </div>
            </SettingsRows>
            <FieldError message={update.error?.message} />
          </SettingsSection>
        </>
      )}
    </div>
  );
}
