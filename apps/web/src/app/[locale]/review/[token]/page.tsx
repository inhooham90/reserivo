import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireLocale } from "@/i18n/require-locale";
import { LinkPageFrame } from "@/components/link-page-frame";
import { LEGAL } from "@/lib/legal";
import { ReviewCard } from "./review-card";

type Props = { params: Promise<{ locale: string; token: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = requireLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: "review" });
  return {
    title: t("metaTitle", { product: LEGAL.product }),
    // A private link: nothing here belongs in an index.
    robots: { index: false, follow: false },
  };
}

/**
 * Where the "How was your visit?" email lands. Opening it only reads (mail
 * scanners open every link); the rating is saved on a button press. The link
 * keeps working, so a client can come back and change their rating. `review`
 * is in RESERVED_SLUGS and in the analytics TOKEN_ROUTES.
 */
export default async function ReviewPage({ params }: Props) {
  const { token } = await params;
  return (
    <LinkPageFrame>
      <ReviewCard token={token} />
    </LinkPageFrame>
  );
}
