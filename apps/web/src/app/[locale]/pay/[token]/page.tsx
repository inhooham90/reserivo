import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireLocale } from "@/i18n/require-locale";
import { LEGAL } from "@/lib/legal";
import { PayDepositCard } from "./pay-deposit-card";

type Props = { params: Promise<{ locale: string; token: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = requireLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: "payDeposit" });
  return {
    title: t("metaTitle", { product: LEGAL.product }),
    // A private, single-purpose link: nothing here belongs in an index.
    robots: { index: false, follow: false },
  };
}

/**
 * Where a deposit request email lands (staff asked for a deposit on a booking
 * they made). Paying takes a press, never the page load, and each press opens
 * a fresh Stripe Checkout session, because a session lasts at most a day and
 * this link may be opened a week later. `pay` is in RESERVED_SLUGS.
 */
export default async function PayDepositPage({ params }: Props) {
  const { token } = await params;
  return (
    <main id="main" tabIndex={-1} className="theme-morrri mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-6 py-16 outline-none">
      <PayDepositCard token={token} />
    </main>
  );
}
