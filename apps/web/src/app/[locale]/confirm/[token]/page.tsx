import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireLocale } from "@/i18n/require-locale";
import { LEGAL } from "@/lib/legal";
import { ConfirmBookingCard } from "./confirm-booking-card";

type Props = { params: Promise<{ locale: string; token: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = requireLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: "confirmBooking" });
  return {
    title: t("metaTitle", { product: LEGAL.product }),
    // A private, single-purpose link: nothing here belongs in an index.
    robots: { index: false, follow: false },
  };
}

/**
 * Where the "Confirm my booking" email lands. Confirming takes a press of a
 * button, not the page load: mail security scanners open every link in an
 * email, and a GET that confirmed would let a scanner confirm a booking made
 * with someone else's address. `confirm` is in RESERVED_SLUGS.
 */
export default async function ConfirmBookingPage({ params }: Props) {
  const { token } = await params;
  return (
    <main id="main" tabIndex={-1} className="theme-morrri mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-6 py-16 outline-none">
      <ConfirmBookingCard token={token} />
    </main>
  );
}
