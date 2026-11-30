import createMiddleware from "next-intl/middleware";
import { NextResponse, type NextRequest } from "next/server";
import { routing } from "./i18n/routing";

const intl = createMiddleware(routing);

/**
 * The product was called Reserivo until September 2026 and renamed Morrri,
 * because the old name was too close to an existing business. The old domain
 * stays attached to this app so every link already out there keeps working:
 * booking links printed on salon cards (`reserivo.com/{slug}`), and the
 * confirmation, reset and unsubscribe links in emails already sent. Each is
 * sent to the same path on the new domain with a permanent redirect.
 *
 * The API keeps `api.reserivo.com` attached for the same reason, and must not
 * redirect: mail clients POST one-click unsubscribes there and do not follow a
 * redirect for a POST.
 */
const OLD_HOSTS = new Set(["reserivo.com", "www.reserivo.com"]);
const NEW_ORIGIN = "https://morrri.com";
const PUBLIC_HOSTS = new Set(["morrri.com", "www.morrri.com"]);

export default function middleware(request: NextRequest) {
  const host = request.headers.get("host")?.split(":")[0].toLowerCase();
  const { pathname, search } = request.nextUrl;
  if (host && OLD_HOSTS.has(host)) {
    return NextResponse.redirect(`${NEW_ORIGIN}${pathname}${search}`, 301);
  }
  /**
   * Heroku serves plain http as readily as https, and a page loaded over http
   * cannot reach the API: its origin is not in CORS_ORIGIN (and must never be),
   * so every POST dies at the preflight and the form says "something went
   * wrong". A client lost a sign-up to exactly that on 2026-11-29. The router
   * sets x-forwarded-proto. Next fills the header in from the connection when
   * it is absent, so it reads "http" on localhost too: the host list is what
   * keeps local dev and the compose smoke test on http. 308 keeps the method,
   * should anything POST here.
   */
  if (host && PUBLIC_HOSTS.has(host) && request.headers.get("x-forwarded-proto") === "http") {
    return NextResponse.redirect(`https://${host}${pathname}${search}`, 308);
  }
  return intl(request);
}

export const config = {
  /**
   * Everything except Next's internals and anything with a file extension.
   *
   * The public booking page is `/{slug}` at the root, so this deliberately
   * matches single-segment paths — the middleware is what decides whether a
   * first segment is a locale or a salon. It never sees `/api`, which belongs
   * to the separate API app, not to this one.
   */
  matcher: ["/((?!api|_next|_vercel|.*\\..*).*)"],
};
