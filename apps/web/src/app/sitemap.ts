import { SMS_PROGRAM_ENABLED } from "@reserivo/shared";
import type { MetadataRoute } from "next";
import { LOCALES } from "@/i18n/routing";
import { localeAlternates, localePath, SITE_ORIGIN } from "@/lib/site";

/**
 * The public pages, for search engines and AI crawlers.
 *
 * Home and pricing are translated, so each language gets its own entry with
 * hreflang alternates. The legal pages are English prose (the translated
 * locales render the same English text), so only the English URL is listed,
 * rather than four copies of one document. `/sms` is listed only while the SMS
 * program is on; until then it is a one-line "not offered yet" note.
 *
 * Business booking pages are not listed: there is no public index of them, and
 * an invitation-only business would not want one. Crawlers still reach any
 * that are linked from elsewhere.
 */
const TRANSLATED = ["/", "/pricing"];
const ENGLISH_ONLY = ["/terms", "/privacy", "/accessibility", ...(SMS_PROGRAM_ENABLED ? ["/sms"] : [])];

export default function sitemap(): MetadataRoute.Sitemap {
  const translated = TRANSLATED.flatMap((path) =>
    LOCALES.map((locale) => ({
      url: `${SITE_ORIGIN}${localePath(locale, path)}`,
      changeFrequency: "weekly" as const,
      priority: path === "/" ? 1 : 0.8,
      alternates: { languages: localeAlternates(locale, path).languages },
    })),
  );
  const english = ENGLISH_ONLY.map((path) => ({
    url: `${SITE_ORIGIN}${path}`,
    changeFrequency: "monthly" as const,
    priority: 0.3,
  }));
  return [...translated, ...english];
}
