"use client";

import {
  googleCalendarSubscribeUrl,
  webcalUrl,
  type CalendarFeed,
  type CalendarFeedKind,
  type IssuedCalendarFeed,
} from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { FieldError } from "@/components/field-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useFormat } from "@/lib/use-format";
import { outlinePillSm, pillButtonSm, pillInputSm } from "@/lib/v3";

export const calendarFeedsKey = ["me", "calendar-feeds"] as const;

export function useCalendarFeeds() {
  return useQuery({ queryKey: calendarFeedsKey, queryFn: () => api<CalendarFeed[]>("/me/calendar-feeds") });
}

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * One subscribe link: make it, add it to a calendar, replace it, turn it off.
 *
 * The URL exists only in the response that made it (the API keeps a hash), so
 * it is held in state here for as long as this panel is mounted. After that
 * the panel shows whether a calendar is reading it, which is what the owner
 * actually wants to know, and offers a new link if they need the URL again.
 */
export function CalendarFeedPanel({ kind, salonId }: { kind: CalendarFeedKind; salonId?: string }) {
  const t = useTranslations("calendar.feed");
  const f = useFormat();
  const queryClient = useQueryClient();
  const feeds = useCalendarFeeds();
  const [issued, setIssued] = useState<IssuedCalendarFeed | null>(null);
  const [copied, setCopied] = useState(false);

  const feed = feeds.data?.find((x) => x.kind === kind && x.salonId === (salonId ?? null));
  const refresh = () => queryClient.invalidateQueries({ queryKey: calendarFeedsKey });

  const issue = useMutation({
    mutationFn: () => api<IssuedCalendarFeed>("/me/calendar-feeds", { method: "POST", json: { kind, salonId } }),
    onSuccess: (res) => {
      setIssued(res);
      setCopied(false);
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api<void>(`/me/calendar-feeds/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setIssued(null);
      refresh();
    },
  });

  const url = issued && feed && issued.feed.id === feed.id ? issued.url : null;
  const fieldId = `calendar-feed-${kind}-${salonId ?? "me"}`;
  const busy = issue.isPending || revoke.isPending;

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // Clipboard refused (permissions, an old browser): the field is selectable by hand.
    }
  };

  if (feeds.isPending) return <p className="text-sm text-muted-foreground">{t("loading")}</p>;

  return (
    <div data-component="CalendarFeedPanel" className="grid gap-4">
      {url ? (
        <div className="grid gap-3 rounded-lg bg-lavender p-4">
          <label htmlFor={fieldId} className="text-sm font-medium">
            {t("urlLabel")}
          </label>
          <div className="flex flex-wrap gap-2">
            <Input
              id={fieldId}
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
              className={`${pillInputSm} min-w-0 flex-1 basis-64 font-mono text-xs md:text-xs`}
            />
            <Button type="button" variant="outline" className={outlinePillSm} onClick={copy}>
              {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
              {copied ? t("copied") : t("copy")}
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              className={pillButtonSm}
              nativeButton={false}
              render={<a href={googleCalendarSubscribeUrl(url)} target="_blank" rel="noopener noreferrer" />}
            >
              {t("subscribeGoogle")}
            </Button>
            <Button variant="outline" className={outlinePillSm} nativeButton={false} render={<a href={webcalUrl(url)} />}>
              {t("subscribeOther")}
            </Button>
          </div>
          <p className="text-sm text-body">{t("showOnce")}</p>
        </div>
      ) : (
        feed && (
          <p role="status" className="text-sm text-body">
            {feed.lastFetchedAt
              ? t("lastRead", { time: f.inTz(feed.lastFetchedAt, browserZone()) })
              : t("notReadYet", { time: f.inTz(feed.createdAt, browserZone()) })}
          </p>
        )
      )}

      <div className="flex flex-wrap items-center gap-2">
        {!feed ? (
          <Button type="button" className={pillButtonSm} disabled={busy} onClick={() => issue.mutate()}>
            {issue.isPending ? t("creating") : t("create")}
          </Button>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              className={outlinePillSm}
              disabled={busy}
              onClick={() => {
                if (confirm(t("newLinkConfirm"))) issue.mutate();
              }}
            >
              {t("newLink")}
            </Button>
            <Button
              type="button"
              variant="outline"
              className={outlinePillSm}
              disabled={busy}
              onClick={() => {
                if (confirm(t("turnOffConfirm"))) revoke.mutate(feed.id);
              }}
            >
              {t("turnOff")}
            </Button>
          </>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{t("delay")}</p>
      <FieldError message={(issue.error ?? revoke.error ?? feeds.error)?.message} />
    </div>
  );
}
