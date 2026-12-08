import { LOCALES, type Locale } from "@/i18n/routing";

/**
 * The one public origin. Canonical URLs, the sitemap, robots.txt and llms.txt
 * all print it, so search engines and AI crawlers index morrri.com and never a
 * herokuapp.com host or the old reserivo.com one (which 301s here anyway).
 */
export const SITE_ORIGIN = "https://morrri.com";

/** A path as it is served in a locale: English bare, the rest prefixed (`localePrefix: "as-needed"`). */
export function localePath(locale: Locale, path: string): string {
  const suffix = path === "/" ? "" : path;
  return locale === "en" ? path : `/${locale}${suffix}`;
}

/**
 * `alternates` for a page translated into every locale: a canonical URL for the
 * language being viewed, plus one hreflang link per language and `x-default`
 * on English. Search engines then index each language separately instead of
 * treating /ko/pricing as a duplicate of /pricing.
 *
 * Only for pages that really are translated. The legal pages are English prose
 * under translated chrome, so they keep the default (no alternates).
 */
export function localeAlternates(locale: Locale, path: string) {
  const languages: Record<string, string> = Object.fromEntries(
    LOCALES.map((l) => [l, `${SITE_ORIGIN}${localePath(l, path)}`]),
  );
  languages["x-default"] = `${SITE_ORIGIN}${localePath("en", path)}`;
  return { canonical: `${SITE_ORIGIN}${localePath(locale, path)}`, languages };
}
