import type { MetadataRoute } from "next";
import { LOCALES } from "@/i18n/routing";
import { localePath, SITE_ORIGIN } from "@/lib/site";

/**
 * Who may read what. Everything public is open to every crawler, AI ones
 * included: the home page, pricing, the legal pages and each business's
 * booking page (`/{slug}`, which a business shares precisely to be found).
 *
 * Kept out: the signed-in app, the admin console and every single-use link.
 * Those pages need a session or a token and render nothing useful to a bot,
 * and a token URL (confirm, invite, unsubscribe) must never end up in an
 * index or a training set. The token pages also send `noindex` themselves,
 * since robots.txt is advice and a link found elsewhere can still be listed.
 *
 * Paths are matched as prefixes, and the storefront lives at the root, so a
 * bare `/messages` would also hide a business whose slug starts with
 * "messages". Each private page is therefore listed as `/x$` (that page
 * exactly; Google, Bing and the AI crawlers honour `$`) and `/x/` (below it).
 */
const PRIVATE = [
  "s", // the salon-scoped app: schedule, customers, settings
  "admin",
  "dashboard",
  "settings",
  "appointments",
  "messages",
  "confirm",
  "invite",
  "u", // unsubscribe links
  "pay", // deposit payment links
  "reset-password",
  "verify-email",
];

/**
 * AI crawlers named on purpose. The `*` group already lets them in; a crawler
 * obeys only the most specific group that names it, so each named group must
 * repeat the same disallows. Naming them states the choice, and keeps it if a
 * blanket block on one of them is ever added above.
 */
const AI_CRAWLERS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-SearchBot",
  "Claude-User",
  "anthropic-ai",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot-Extended",
  "Meta-ExternalAgent",
  "Amazonbot",
  "CCBot",
  "cohere-ai",
  "DuckAssistBot",
  "MistralAI-User",
];

export default function robots(): MetadataRoute.Robots {
  const disallow = LOCALES.flatMap((locale) =>
    PRIVATE.flatMap((p) => {
      const path = localePath(locale, `/${p}`);
      return [`${path}$`, `${path}/`];
    }),
  );
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow },
      { userAgent: AI_CRAWLERS, allow: "/", disallow },
    ],
    sitemap: `${SITE_ORIGIN}/sitemap.xml`,
  };
}
