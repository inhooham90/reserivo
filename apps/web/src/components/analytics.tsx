"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "@/i18n/navigation";
import { loadPostHog, POSTHOG_KEY } from "@/lib/analytics";
import { useAuth } from "@/lib/auth";

/**
 * Where session replay runs: a business account's business pages (schedule,
 * clients, messages and settings under /s/, and /settings). Never a booking
 * page, a client's own bookings or inbox, a sign-in page or an emailed link,
 * which is what the Privacy Policy says. The locale prefix is already gone
 * here, because the pathname comes from @/i18n/navigation.
 */
const RECORDED = ["/s/", "/settings"];

/**
 * Tells PostHog who is signed in (by user id only, never an email) and
 * starts or stops replay as the page changes. Renders nothing.
 *
 * A site admin acting as someone is counted as the admin, with no replay:
 * their clicks are not the user's, and the screens are the user's data.
 */
export function Analytics() {
  const { status, user } = useAuth();
  const pathname = usePathname();
  const identified = useRef<string | null>(null);

  useEffect(() => {
    if (!POSTHOG_KEY || status === "loading") return;
    void loadPostHog().then((posthog) => {
      if (!posthog) return;
      const id = user ? (user.actorUserId ?? user.id) : null;
      if (id && identified.current !== id) {
        // Someone else was signed in on this browser: don't merge the two people.
        if (identified.current) posthog.reset();
        posthog.identify(
          id,
          // Who the person is, not what they did: lets reports leave out staff (site admins).
          user && !user.actorUserId
            ? { is_site_admin: user.isSiteAdmin, is_business_account: user.isBusinessAccount }
            : undefined,
        );
        identified.current = id;
      } else if (!id && identified.current) {
        // Signed out: the next person on this browser is someone new.
        posthog.reset();
        identified.current = null;
      }
      const record = Boolean(user?.isBusinessAccount && !user.actorUserId && RECORDED.some((p) => pathname.startsWith(p)));
      if (record) posthog.startSessionRecording();
      else posthog.stopSessionRecording();
    });
  }, [status, user, pathname]);

  return null;
}
