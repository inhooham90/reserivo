"use client";

import { buildIcs, googleCalendarEventUrl, type CustomerAppointment, type IcsEvent } from "@reserivo/shared";
import { CalendarPlus, Download } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { outlinePillSm } from "@/lib/v3";

/**
 * One booking into the client's own calendar: a prefilled Google Calendar
 * event, or an .ics file that Apple Calendar and Outlook open. Built in the
 * browser from data the client already has, so no link or token is involved.
 * A copy, not a sync: if the business moves the time, the feed in My
 * appointments follows and this event does not.
 */
export function AddToCalendar({ appt }: { appt: CustomerAppointment }) {
  const t = useTranslations("calendar.add");
  const event: IcsEvent = {
    uid: `${appt.id}@morrri.com`,
    start: new Date(appt.startAt),
    end: new Date(appt.endAt),
    // The time the file is made, which is what DTSTAMP means for a one-off export.
    updatedAt: new Date(),
    summary: t("eventTitle", { service: appt.serviceName, salon: appt.salon.name }),
    description: [t("eventDetails", { designer: appt.designerName }), appt.salon.phone].filter(Boolean).join("\n"),
    location: appt.salon.address ?? undefined,
  };

  const download = () => {
    const blob = new Blob([buildIcs({ name: appt.salon.name, events: [event] })], { type: "text/calendar;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = "appointment.ics";
    a.click();
    URL.revokeObjectURL(href);
  };

  return (
    <div data-component="AddToCalendar" className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        className={outlinePillSm}
        nativeButton={false}
        render={<a href={googleCalendarEventUrl(event)} target="_blank" rel="noopener noreferrer" />}
      >
        <CalendarPlus aria-hidden className="size-4" />
        {t("google")}
      </Button>
      <Button type="button" variant="outline" className={outlinePillSm} onClick={download}>
        <Download aria-hidden className="size-4" />
        {t("ics")}
      </Button>
    </div>
  );
}
