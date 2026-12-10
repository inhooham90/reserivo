import type { Instrumentation } from "next";
import { scrubPersonal } from "@reserivo/shared";

/**
 * Errors the Next server hits while rendering, which the browser never sees
 * (it gets a 500 page). Sent to PostHog by route file (`/[locale]/[slug]`),
 * never the filled-in path, which can hold a token from an emailed link.
 * Off without the NEXT_PUBLIC_POSTHOG_KEY build arg, like the browser side.
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) return;
  const host = (process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com").replace(/\/$/, "");
  const error = err instanceof Error ? err : new Error(String(err));
  const digest = typeof err === "object" && err !== null && "digest" in err ? String(err.digest) : undefined;
  await fetch(`${host}/i/v0/e/`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      api_key: key,
      event: "$exception",
      distinct_id: crypto.randomUUID(),
      properties: {
        $lib: "morrri-web-server",
        $process_person_profile: false,
        source: "web.server",
        method: request.method,
        route: context.routePath,
        route_type: context.routeType,
        digest,
        $exception_list: [
          { type: error.name || "Error", value: scrubPersonal(error.message), mechanism: { handled: false } },
        ],
      },
    }),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined);
};
