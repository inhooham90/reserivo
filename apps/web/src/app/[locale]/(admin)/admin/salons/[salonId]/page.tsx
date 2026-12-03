"use client";

import type { AdminSalonDetail } from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "@/i18n/navigation";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { useFormat } from "@/lib/use-format";

export default function AdminSalonPage() {
  const f = useFormat();
  const t = useTranslations("admin");
  const common = useTranslations("common");
  const { salonId } = useParams<{ salonId: string }>();
  const salon = useQuery({
    queryKey: ["admin", "salons", salonId],
    queryFn: () => api<AdminSalonDetail>(`/admin/salons/${salonId}`),
  });

  if (salon.isPending) return <p className="text-muted-foreground">{common("loading")}</p>;
  if (salon.isError) return <p className="text-destructive">{t("salon.notFound")}</p>;
  const s = salon.data;

  return (
    <div className="grid gap-4">
      <Link href="/admin" className="text-sm text-muted-foreground underline">
        ← {t("salon.back")}
      </Link>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-3">
          <div>
            <CardTitle>{s.name}</CardTitle>
            <CardDescription>
              {/* A platform event, not a salon-local one, so it is shown in the admin's own zone — not s.timezone. */}
              /{s.slug} · {s.timezone} ·{" "}
              {t("salon.created", { date: f.inTz(s.createdAt, Intl.DateTimeFormat().resolvedOptions().timeZone, "dateWithYear") })}
            </CardDescription>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/${s.slug}`} target="_blank" />}>
              {t("salon.bookingPage")}
            </Button>
            {/* Site admins pass the tenancy guard for any salon. */}
            <Button size="sm" nativeButton={false} render={<Link href={`/s/${s.id}`} />}>
              {t("salon.openWorkspace")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
            <Stat label={t("stats.staff")} value={s.memberCount} />
            <Stat label={t("stats.services")} value={s.serviceCount} />
            <Stat label={t("stats.customers")} value={s.customerCount} />
            <Stat label={t("stats.appointments")} value={s.appointmentCount} />
            <Stat label={t("stats.upcoming")} value={s.upcomingAppointments} />
          </dl>
          <p className="text-xs text-muted-foreground">
            {t("salon.policies", {
              slot: s.policies.slotIntervalMin,
              lead: s.policies.leadTimeMin,
              days: s.policies.maxAdvanceDays,
              hours: s.policies.cancelWindowHours,
            })}
          </p>
        </CardContent>
      </Card>

      <BillingOverrideCard salon={s} />

      <Card>
        <CardHeader>
          <CardTitle>{t("salon.team")}</CardTitle>
          <CardDescription>{t("salon.teamHint")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y text-sm">
            {s.members.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 py-2">
                <span className="grid gap-0.5">
                  <Link href={`/admin/users/${m.userId}`} className="font-medium underline">
                    {m.displayName}
                  </Link>
                  <span className="text-xs text-muted-foreground">{m.email}</span>
                </span>
                <span className="flex items-center gap-2">
                  <Badge variant="secondary">{f.roles(m.roles)}</Badge>
                  {m.status !== "ACTIVE" && <Badge variant="outline">{t(`status.${m.status as "INVITED" | "ACTIVE" | "REMOVED"}`)}</Badge>}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Link href={`/admin/audit?salonId=${s.id}`} className="text-sm underline">
        {t("salon.seeAudit")} →
      </Link>
    </div>
  );
}

const OVERRIDE_CHOICES = ["AUTO", "FREE", "TRIAL"] as const;
type OverrideChoice = (typeof OVERRIDE_CHOICES)[number];

/** Free, Trial, or Paid (Stripe decides) for one business. The API audits the change. */
function BillingOverrideCard({ salon }: { salon: AdminSalonDetail }) {
  const t = useTranslations("admin.salon.billing");
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<OverrideChoice>(salon.billingOverride ?? "AUTO");
  const save = useMutation({
    mutationFn: (next: OverrideChoice) =>
      api<AdminSalonDetail>(`/admin/salons/${salon.id}/billing-override`, {
        method: "PUT",
        json: { override: next === "AUTO" ? null : next },
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(["admin", "salons", salon.id], next);
      void queryClient.invalidateQueries({ queryKey: ["admin", "salons"] });
    },
  });
  const current: OverrideChoice = salon.billingOverride ?? "AUTO";

  return (
    <Card data-component="BillingOverrideCard">
      <CardHeader>
        <CardTitle>{t("billingTitle")}</CardTitle>
        <CardDescription>{t("billingHint")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          method="post"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(choice);
          }}
        >
          <p className="text-sm">
            {t("billingNow", {
              state: t(`states.${salon.billing.state}`),
              booking: t(salon.billing.acceptingBookings ? "bookingOn" : "bookingOff"),
            })}
          </p>
          <fieldset className="grid gap-2">
            <legend className="sr-only">{t("billingTitle")}</legend>
            {OVERRIDE_CHOICES.map((id) => (
              <label key={id} className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 has-checked:border-primary">
                <input
                  type="radio"
                  name="billingOverride"
                  value={id}
                  checked={choice === id}
                  onChange={() => setChoice(id)}
                  className="mt-1"
                />
                <span className="grid gap-0.5">
                  <span className="text-sm font-medium">{t(`override.${id}.label`)}</span>
                  <span className="text-xs text-muted-foreground">{t(`override.${id}.hint`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" disabled={choice === current || save.isPending}>
              {t("save")}
            </Button>
            {save.isSuccess && choice === current && (
              <span role="status" className="text-sm text-muted-foreground">
                {t("saved")}
              </span>
            )}
          </div>
          {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
        </form>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg tabular-nums">{value}</dd>
    </div>
  );
}
