"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { outlinePillSm } from "@/lib/v3";

/**
 * Cloudflare Turnstile site key, baked in at build time like NEXT_PUBLIC_API_URL.
 * Unset (development, tests, until the business is set up with Cloudflare) the
 * booking form shows no widget, and the API skips the check when its own
 * TURNSTILE_SECRET_KEY is unset. Set both or neither.
 */
export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileApi {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  remove: (widgetId: string) => void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not load")));
    script.onerror = () => {
      loading = null;
      reject(new Error("Turnstile did not load"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * The "not a robot" check on the booking form. Usually invisible: Cloudflare
 * decides from the browser and only asks for a click when unsure. Each token
 * works once, so the form remounts this (a new `key`) after a failed booking.
 *
 * Until it has a token the booking button stays disabled, so a check that
 * cannot load (a blocker, a dropped connection, a Cloudflare error) must say
 * so in words and offer a retry; otherwise the form just looks broken, and a
 * screen reader user is never told why the button is dimmed (WCAG 3.3.1).
 */
export function Turnstile({ siteKey, onToken }: { siteKey: string; onToken: (token: string | null) => void }) {
  const t = useTranslations("booking.details");
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Kept in a ref so a parent re-render never tears the widget down.
  const report = useRef(onToken);
  useEffect(() => {
    report.current = onToken;
  });

  useEffect(() => {
    let id: string | null = null;
    let cancelled = false;
    const fail = () => {
      report.current(null);
      if (!cancelled) setFailed(true);
    };
    loadTurnstile()
      .then((api) => {
        if (cancelled || !box.current) return;
        id = api.render(box.current, {
          sitekey: siteKey,
          size: "flexible",
          appearance: "interaction-only",
          callback: (token: string) => {
            setFailed(false);
            report.current(token);
          },
          "expired-callback": () => report.current(null),
          "error-callback": fail,
        });
      })
      .catch(fail);
    return () => {
      cancelled = true;
      if (id && window.turnstile) window.turnstile.remove(id);
    };
  }, [siteKey, attempt]);

  return (
    <div role="group" aria-label={t("robotCheck")} data-component="Turnstile" className="grid gap-2">
      <div ref={box} />
      {failed && (
        <div role="alert" data-component="TurnstileFailed" className="grid justify-items-start gap-2 text-sm text-destructive">
          <p>{t("robotFailed")}</p>
          <Button
            type="button"
            variant="outline"
            className={outlinePillSm}
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            {t("robotRetry")}
          </Button>
        </div>
      )}
    </div>
  );
}
