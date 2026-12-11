"use client";

import type { Member, MySalon, Salon } from "@reserivo/shared";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@/i18n/navigation";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState, type ReactNode } from "react";
import { MonaChat } from "@/components/assistant/mona-chat";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { writeCurrentSalon } from "@/lib/current-salon";
import { SalonContext, salonKeys } from "@/lib/salon-context";
import { pillSelectSm, textLink } from "@/lib/v3";

/**
 * `modal` is the @modal slot: salon settings, opened from any salon page,
 * render there as a dialog over the page instead of replacing it.
 */
export default function SalonLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  const { salonId } = useParams<{ salonId: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const t = useTranslations("nav.salon");
  const common = useTranslations("common");

  const salon = useQuery({ queryKey: salonKeys.salon(salonId), queryFn: () => api<Salon>(`/salons/${salonId}`) });
  const members = useQuery({
    queryKey: salonKeys.members(salonId),
    queryFn: () => api<Member[]>(`/salons/${salonId}/members`),
  });
  const mine = useQuery({ queryKey: ["salons", "mine"], queryFn: () => api<MySalon[]>("/salons/mine") });
  // Where a page puts its own header controls; see SalonContextValue.headerSlot.
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);

  // Remember where they were, so the next sign-in opens this schedule.
  const loaded = salon.isSuccess;
  useEffect(() => {
    if (loaded) writeCurrentSalon(salonId);
  }, [loaded, salonId]);

  if (salon.isPending || members.isPending) return <p className="text-muted-foreground">{common("loading")}</p>;
  if (salon.isError || members.isError) {
    return <p className="text-destructive">{t("noAccess")}</p>;
  }

  const me = members.data.find((m) => m.userId === user?.id) ?? null;
  const isManager = me ? me.roles.includes("MANAGER") : Boolean(user?.isSiteAdmin);
  const others = (mine.data ?? []).filter((s) => s.id !== salonId);

  return (
    <SalonContext.Provider value={{ salon: salon.data, members: members.data, me, isManager, headerSlot }}>
      {/* Passes the remaining height on to a page with data-fill-viewport (Messages); inert otherwise.
          The bottom padding is room for Mona's launcher (fixed, 48px tall, 16px up), so
          the last row of any page (Up next, a chat's composer) can scroll clear of it,
          plus the phone's home indicator where the browser reports one. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 pb-[calc(4rem+env(safe-area-inset-bottom))] lg:has-[[data-fill-viewport]]:min-h-0 lg:has-[[data-fill-viewport]]:flex-1 lg:has-[[data-fill-viewport]]:grid-rows-[auto_minmax(0,1fr)]">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div>
            <h1 className="text-[28px] leading-[1.3] md:text-4xl md:leading-[1.2]">{salon.data.name}</h1>
            <p className="mt-1 text-sm text-body">
              {t.rich("bookingPage", {
                slug: salon.data.slug,
                timezone: salon.data.timezone,
                link: (chunks) => (
                  <Link href={`/${salon.data.slug}`} className={textLink} target="_blank">
                    {chunks}
                  </Link>
                ),
              })}
            </p>
          </div>
          {/* Shown only when it holds something, or on a phone the empty box would still take a row. */}
          <div className="hidden max-w-full min-w-0 flex-wrap items-center gap-2 has-[select,[data-component=DatePill]]:flex max-md:w-full">
            {/* Only worth showing to someone who actually has somewhere to switch to. */}
            {others.length > 0 && (
              <select
                aria-label={t("switch")}
                className={pillSelectSm}
                value={salonId}
                onChange={(e) => router.push(`/s/${e.target.value}/calendar`)}
              >
                {(mine.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            {/* The page's own controls go here (the schedule's date pill).
                Schedule, Customers, Messages and Settings are the site
                header's, which already points at this business: the row of
                the same tabs that used to sit here only repeated it. */}
            <div ref={setHeaderSlot} className="contents" />
          </div>
        </div>
        {children}
      </div>
      {modal}
      <MonaChat salonId={salonId} />
    </SalonContext.Provider>
  );
}
