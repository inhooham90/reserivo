"use client";

import type { CustomerAppointment } from "@reserivo/shared";
import { useMutation } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { AddToCalendar } from "@/components/calendar/add-to-calendar";
import { BusinessContact } from "@/components/business-contact";
import { FieldError } from "@/components/field-error";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/api";
import { useFormat } from "@/lib/use-format";
import { useFocusOnChange } from "@/lib/use-focus-on-change";
import { pillButton, textLink } from "@/lib/v3";

export function ConfirmBookingCard({ token }: { token: string }) {
  const t = useTranslations("confirmBooking");
  const f = useFormat();
  const confirm = useMutation({
    mutationFn: () => api<CustomerAppointment>("/public/appointments/confirm", { method: "POST", json: { token } }),
  });
  const appt = confirm.data;
  // The button and its card are replaced by the result: focus follows to its heading.
  const ref = useFocusOnChange(Boolean(appt));

  if (appt) {
    return (
      <div ref={ref} data-component="BookingConfirmed" className="grid gap-5 rounded-lg bg-butter p-8">
        <span className="grid size-12 place-items-center rounded-full bg-foreground text-background">
          <Check aria-hidden className="size-6" />
        </span>
        <h1 className="text-4xl leading-[1.2]">{t("doneTitle")}</h1>
        <p className="text-lg text-body">{t("summary", { service: appt.serviceName, designer: appt.designerName, salon: appt.salon.name })}</p>
        <p className="text-2xl font-semibold tracking-[-0.02em]">{f.inTz(appt.startAt, appt.salon.timezone, "dateTimeLong")}</p>
        <AddToCalendar appt={appt} />
        {(appt.salon.phone || appt.salon.address) && <BusinessContact phone={appt.salon.phone} address={appt.salon.address} />}
        <p className="text-sm text-body">
          {t.rich("account", {
            link: (chunks) => (
              <Link href="/appointments" className={textLink}>
                {chunks}
              </Link>
            ),
          })}
        </p>
      </div>
    );
  }

  return (
    <div ref={ref} data-component="ConfirmBooking" className="grid gap-5 rounded-lg bg-card p-8">
      <h1 className="text-4xl leading-[1.2]">{t("title")}</h1>
      <p className="text-lg text-body">{t("body")}</p>
      <Button size="lg" className={pillButton} disabled={confirm.isPending} onClick={() => confirm.mutate()}>
        {confirm.isPending ? t("confirming") : t("confirm")}
      </Button>
      {/* The API's own message says which: unknown link, released for being late, or canceled. */}
      <FieldError message={confirm.error ? (confirm.error instanceof ApiError ? confirm.error.message : t("failed")) : undefined} />
    </div>
  );
}
