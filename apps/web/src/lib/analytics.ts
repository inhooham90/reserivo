import { scrubPersonal } from "@reserivo/shared";

/**
 * PostHog in the browser: page views, clicks, errors, and session replay on
 * the signed-in app. Off until the NEXT_PUBLIC_POSTHOG_KEY build arg is set,
 * and never loaded for a browser that sends Do Not Track or Global Privacy
 * Control, which is what the Privacy Policy promises.
 *
 * Loaded as PostHog's own script rather than the npm package (the host npm
 * cannot install packages), on first use after the page is interactive, so it
 * never delays a booking page.
 */
export const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY ?? "";
const POSTHOG_HOST = (process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com").replace(/\/$/, "");

/** The part of posthog-js this app calls. */
export interface PostHog {
  init(key: string, options: Record<string, unknown>): void;
  identify(distinctId: string, set?: Record<string, unknown>): void;
  reset(): void;
  startSessionRecording(): void;
  stopSessionRecording(): void;
}

declare global {
  interface Window {
    posthog?: PostHog;
    doNotTrack?: string;
  }
  interface Navigator {
    globalPrivacyControl?: boolean;
  }
}

/** Do Not Track or Global Privacy Control: we load nothing at all. */
function declined(): boolean {
  return navigator.doNotTrack === "1" || window.doNotTrack === "1" || navigator.globalPrivacyControl === true;
}

let loading: Promise<PostHog | null> | null = null;

/** Resolves to PostHog once loaded, or null when it is off, declined or blocked. */
export function loadPostHog(): Promise<PostHog | null> {
  if (loading) return loading;
  if (!POSTHOG_KEY || typeof window === "undefined" || declined()) return (loading = Promise.resolve(null));
  loading = new Promise((resolve) => {
    const script = document.createElement("script");
    // us.i.posthog.com serves events; its scripts live on us-assets.i.posthog.com.
    script.src = `${POSTHOG_HOST.replace(".i.posthog.com", "-assets.i.posthog.com")}/static/array.js`;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      const posthog = window.posthog;
      if (!posthog) return resolve(null);
      posthog.init(POSTHOG_KEY, {
        api_host: POSTHOG_HOST,
        // Anonymous visitors (every client on a booking page) stay events, never profiles.
        person_profiles: "identified_only",
        // Browser storage, not a cookie: nothing about this is sent with our own requests.
        persistence: "localStorage",
        capture_pageview: "history_change",
        capture_pageleave: true,
        capture_exceptions: true,
        // Clicks are recorded by element, never by what it says: a schedule
        // block's text is a client's name.
        autocapture: true,
        mask_all_text: true,
        mask_all_element_attributes: true,
        // Replay starts only where <Analytics /> says (the signed-in app), and
        // shows layout and clicks, never text or what is typed.
        disable_session_recording: true,
        session_recording: { maskAllInputs: true, maskTextSelector: "*" },
        disable_surveys: true,
        respect_dnt: true,
        before_send: clean,
      });
      resolve(posthog);
    };
    // An ad blocker refusing the script is the visitor's choice.
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
  return loading;
}

/** Path segments that are secrets: links emailed to one person. */
const TOKEN_ROUTES = new Set(["confirm", "pay", "invite", "review", "u"]);
/** The only query parameters worth keeping; the rest can carry tokens (reset, verify, Stripe session). */
const KEPT_PARAMS = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "guide", "to"]);

/** A URL or path with its secrets taken out. Another site's URL keeps only its origin. */
export function cleanUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value, window.location.origin);
  } catch {
    return value;
  }
  if (url.origin !== window.location.origin) return url.origin;
  const parts = url.pathname.split("/");
  for (let i = 0; i < parts.length - 1; i++) if (TOKEN_ROUTES.has(parts[i])) parts[i + 1] = ":token";
  const kept = new URLSearchParams();
  url.searchParams.forEach((v, k) => KEPT_PARAMS.has(k) && kept.set(k, v));
  const query = kept.size ? `?${kept}` : "";
  const isPath = value.startsWith("/");
  return `${isPath ? "" : url.origin}${parts.join("/")}${query}`;
}

const URL_KEY = /(url|pathname|referrer)$/i;

function cleanProps(props: Record<string, unknown> | undefined) {
  if (!props) return;
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === "string" && URL_KEY.test(key)) props[key] = cleanUrl(value);
  }
}

interface CaptureEvent {
  properties?: Record<string, unknown> & { $exception_list?: { value?: string }[] };
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

/** before_send: runs on every event, including the ones PostHog makes itself. */
function clean<E extends CaptureEvent | null>(event: E): E {
  if (!event) return event;
  cleanProps(event.properties);
  cleanProps(event.$set);
  cleanProps(event.$set_once);
  for (const exception of event.properties?.$exception_list ?? []) {
    if (exception.value) exception.value = scrubPersonal(exception.value);
  }
  return event;
}
