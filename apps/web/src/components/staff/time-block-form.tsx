"use client";

import { hhmmToMinutes, localToUtc, minutesToHHMM, TIME_BLOCK_NOTE_MAX, type CreateTimeBlockInput, type TimeBlock } from "@reserivo/shared";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { FieldError } from "@/components/field-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError } from "@/lib/api";
import { useSalon } from "@/lib/salon-context";
import { useFormat } from "@/lib/use-format";
import { pillInputSm, pillSelectSm } from "@/lib/v3";
import { cn } from "cn";

/** What the panel's two modes are: book a client, or block the time out. */
export type DraftKind = "appointment" | "block";

/** The block being placed. Owned by the calendar so a drag on the grid can drive it. */
export interface BlockDraft {
  designerId: string;
  date: string;
  /** Local minutes from midnight. */
  start: number;
  end: number;
  /** Optional, staff-only. */
  note: string;
}

/** The two-way switch at the top of the new-item panel. */
export function DraftKindSwitch({ value, onChange }: { value: DraftKind; onChange: (k: DraftKind) => void }) {
  const t = useTranslations("schedule.timeBlock");
  return (
    <div data-component="DraftKindSwitch" role="group" aria-label={t("switchLabel")} className="inline-flex rounded-full bg-surface-muted p-1">
      {(["appointment", "block"] as const).map((k) => (
        <button
          key={k}
          type="button"
          aria-pressed={value === k}
          onClick={() => onChange(k)}
          className={cn(
            "h-8 rounded-full px-4 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring",
            value === k ? "bg-foreground text-background" : "text-body hover:text-foreground",
          )}
        >
          {k === "appointment" ? t("kindAppointment") : t("kindBlock")}
        </button>
      ))}
    </div>
  );
}

/**
 * Block out time: a team member stepping out within a day they work. The
 * booking page stops offering it, and nothing can be booked into it until the
 * block is removed.
 */
export function TimeBlockForm({
  draft,
  onDraftChange,
  conflict,
  switcher,
  onCreated,
  onCancel,
}: {
  draft: BlockDraft;
  onDraftChange: (next: BlockDraft) => void;
  /** Set by the calendar when the range runs over an appointment. */
  conflict?: string;
  switcher: ReactNode;
  onCreated: () => void;
  onCancel: () => void;
}) {
  const f = useFormat();
  const t = useTranslations("schedule.timeBlock");
  const form = useTranslations("schedule.form");
  const common = useTranslations("common");
  const { salon, members, me, isManager } = useSalon();
  const choosable = members.filter((m) => m.roles.includes("DESIGNER") && (isManager || m.id === me?.id));
  const { designerId, date, start, end, note } = draft;

  const save = useMutation({
    mutationFn: (input: CreateTimeBlockInput) => api<TimeBlock>(`/salons/${salon.id}/time-blocks`, { method: "POST", json: input }),
    onSuccess: onCreated,
  });
  const backwards = end <= start;

  return (
    <Card data-component="TimeBlockForm" className="rounded-2xl bg-card ring-border">
      <CardHeader className="grid gap-3">
        {switcher}
        <CardTitle role="heading" aria-level={2} className="font-display text-[22px] leading-tight font-medium tracking-[-0.01em]">{t("title")}</CardTitle>
        <CardDescription>{t("hint")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          method="post"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (backwards || conflict) return;
            save.mutate({
              designerId,
              startAt: localToUtc(date, start, salon.timezone).toISOString(),
              endAt: localToUtc(date, end, salon.timezone).toISOString(),
              note: note.trim() || undefined,
            });
          }}
        >
          {choosable.length > 1 && (
            <div className="grid gap-1.5">
              <Label htmlFor="tb-designer">{form("designer")}</Label>
              <select id="tb-designer" className={pillSelectSm} value={designerId} onChange={(e) => onDraftChange({ ...draft, designerId: e.target.value })}>
                {choosable.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="tb-date">{form("date")}</Label>
            <Input className={pillInputSm} id="tb-date" type="date" value={date} onChange={(e) => e.target.value && onDraftChange({ ...draft, date: e.target.value })} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="tb-from">{t("from")}</Label>
              <Input
                id="tb-from"
                type="time"
                step={900}
                className={pillInputSm}
                value={minutesToHHMM(start)}
                onChange={(e) => e.target.value && onDraftChange({ ...draft, start: hhmmToMinutes(e.target.value) })}
                aria-invalid={Boolean(conflict) || backwards}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="tb-to">{t("to")}</Label>
              <Input
                id="tb-to"
                type="time"
                step={900}
                className={pillInputSm}
                value={minutesToHHMM(end)}
                onChange={(e) => e.target.value && onDraftChange({ ...draft, end: hhmmToMinutes(e.target.value) })}
                aria-invalid={Boolean(conflict) || backwards}
              />
            </div>
          </div>
          {backwards ? (
            <FieldError message={t("endAfterStart")} />
          ) : conflict ? (
            <FieldError message={conflict} />
          ) : (
            <p className="text-xs text-muted-foreground">{t("length", { duration: f.duration(end - start) })}</p>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="tb-note">{t("note")}</Label>
            <Input
              className={pillInputSm}
              id="tb-note"
              maxLength={TIME_BLOCK_NOTE_MAX}
              placeholder={t("notePlaceholder")}
              value={note}
              onChange={(e) => onDraftChange({ ...draft, note: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">{t("noteHint")}</p>
          </div>

          <FieldError message={save.error instanceof ApiError ? save.error.message : undefined} />
          <div className="flex gap-2">
            <Button type="submit" disabled={save.isPending || backwards || Boolean(conflict)}>
              {save.isPending ? t("saving") : t("save", { from: f.minutes(start), to: f.minutes(end) })}
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
              {common("cancel")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** A block already on the schedule: what it is, and a way to remove it. */
export function TimeBlockPanel({
  block,
  canEdit,
  onRemoved,
  onClose,
}: {
  block: TimeBlock;
  canEdit: boolean;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const f = useFormat();
  const t = useTranslations("schedule.timeBlock");
  const { salon, members } = useSalon();
  const who = members.find((m) => m.id === block.designerId)?.displayName ?? "";
  const remove = useMutation({
    mutationFn: () => api<void>(`/salons/${salon.id}/time-blocks/${block.id}`, { method: "DELETE" }),
    onSuccess: onRemoved,
  });

  return (
    <Card data-component="TimeBlockPanel" className="rounded-2xl bg-card ring-border">
      <CardHeader>
        <CardTitle role="heading" aria-level={2} className="font-display text-[22px] leading-tight font-medium tracking-[-0.01em]">{t("blocked")}</CardTitle>
        <CardDescription>
          {t("summary", {
            who,
            date: f.inTz(block.startAt, salon.timezone, "dayMonth"),
            from: f.inTz(block.startAt, salon.timezone, "time"),
            to: f.inTz(block.endAt, salon.timezone, "time"),
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {block.note && (
          <p>
            <span className="text-muted-foreground">{t("note")}:</span> {block.note}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{t("blockedHint")}</p>
        <FieldError message={remove.error instanceof ApiError ? remove.error.message : undefined} />
        <div className="flex gap-2">
          {canEdit && (
            <Button variant="outline" disabled={remove.isPending} onClick={() => remove.mutate()}>
              {remove.isPending ? t("removing") : t("remove")}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            {t("close")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
