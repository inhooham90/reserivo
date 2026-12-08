import { hasLocale } from "next-intl";
import { notFound } from "next/navigation";
import { LOCALES, type Locale } from "./routing";

/**
 * 404s a `[locale]` segment that is not one of ours, and must run before any
 * `getTranslations({ locale })`.
 *
 * The middleware skips every path with a dot in it, so `/robots.txt`,
 * `/xmlrpc.php` and every other scanner probe land on `app/[locale]` with the
 * filename as the locale. Handed to `getTranslations`, that reaches `Intl`,
 * which throws `RangeError: Incorrect locale information provided`: a 500.
 * `generateMetadata` runs before the layout's own check, so each one that
 * translates needs this first. A 5xx on robots.txt was making crawlers back
 * off the whole site (CODEMAP security register, 2026-11-26).
 */
export function requireLocale(locale: string): Locale {
  if (!hasLocale(LOCALES, locale)) notFound();
  return locale;
}
