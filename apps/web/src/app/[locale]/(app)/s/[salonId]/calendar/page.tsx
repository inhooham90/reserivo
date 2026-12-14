"use client";

import {
  addDays,
  localToUtc,
  completableFrom,
  noShowMarkableFrom,
  NO_SHOW_GRACE_MIN,
  PAYMENT_METHODS,
  PRICE_NOTE_MAX,
  todayIn,
  utcToLocal,
  windowsForDate,
  type AvailabilityResponse,
  type PaymentMethod,
  type SalonHours,
  type Service,
  type StaffAppointment,
  type TimeBlock,
} from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, CircleDollarSign, Info, MousePointerClick, Plus, TriangleAlert, X } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FieldError } from "@/components/field-error";
import { NewAppointmentForm, resolveServiceId, type AppointmentDraft } from "@/components/staff/new-appointment-form";
import { DraftKindSwitch, TimeBlockForm, TimeBlockPanel, type DraftKind } from "@/components/staff/time-block-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Link } from "@/i18n/navigation";
import { api, ApiError } from "@/lib/api";
import { salonKeys, useSalon } from "@/lib/salon-context";
import { BillingNotice } from "@/components/billing-notice";
import { MemberLinkButton } from "@/components/member-link-button";
import { SetupGuide } from "@/components/setup/setup-guide";
import { useFormat } from "@/lib/use-format";
import { focusTarget } from "@/lib/use-focus-on-change";
import { ghostPillSm, pillButtonSm, pillSelectSm, textLink } from "@/lib/v3";
import { cn } from "cn";

/** Day view spans these local hours; appointments outside still render, clamped. */
const DAY_START = 7 * 60;
const DAY_END = 21 * 60;
const HOUR_PX = 56;
const PX_PER_MIN = HOUR_PX / 60;

/**
 * Rescheduling is a quarter-hour decision in practice, so the minute picker
 * offers only these. Anything finer stays reachable through the calendar grid,
 * which follows the salon's own slot interval.
 */
const RESCHEDULE_MINUTES = [0, 15, 30, 45];
const HOURS_OF_DAY = Array.from({ length: 24 }, (_, hour) => hour);
const isQuarter = (minutes: number) => RESCHEDULE_MINUTES.includes(minutes % 60);

/** Shortcuts on the tip field. Manual entry always wins. */
const TIP_PERCENTS = [15, 18, 20, 25];

/**
 * Reads a dollar field (tip, final price). Empty is null (nobody recorded one),
 * which is not the same as a recorded zero, so the two must stay
 * distinguishable all the way down to the column. Undefined means the text is
 * not a usable amount.
 */
function parseDollars(input: string): number | null | undefined {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 10_000) return undefined;
  return Math.round(value * 100);
}

type ScheduleView = "blocks" | "calendar";
/** Remembered per browser: a phone that switched to the grid keeps it. */
const VIEW_KEY = "reserivo:schedule-view";
/** How long a finger must rest on free time before moving it drags out a range. */
const HOLD_MS = 450;
/** Movement allowed during the hold before it counts as a scroll. */
const HOLD_SLOP_PX = 8;
const viewListeners = new Set<() => void>();
/** Read through useSyncExternalStore: the server (and first client) render says "blocks". */
const readView = (): ScheduleView => (window.localStorage.getItem(VIEW_KEY) === "calendar" ? "calendar" : "blocks");
const subscribeView = (onChange: () => void) => {
  viewListeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    viewListeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
};
const chooseView = (next: ScheduleView) => {
  window.localStorage.setItem(VIEW_KEY, next);
  viewListeners.forEach((fn) => fn());
};

const centsToInput =(cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2));
const yFor = (minutes: number) => (minutes - DAY_START) * PX_PER_MIN;
/** Blocked-out time: darker, denser stripes than the closed-hours hatch, so the two never read alike. */
const BLOCK_STRIPES = "repeating-linear-gradient(135deg, color-mix(in oklch, var(--foreground) 10%, transparent) 0 6px, transparent 6px 12px)";

/** An existing appointment reduced to the span it occupies on one designer's day. */
interface Busy {
  designerId: string;
  /** Local minutes: the service itself. */
  start: number;
  end: number;
  /** end + cleanup buffer: the range nothing else may touch. */
  blockEnd: number;
  /** The service has waiting time in it, so something else may sit on top. */
  sharable: boolean;
  /** Blocked-out time: the person is away, so nothing shares it, sharable or not. */
  block?: boolean;
}

/**
 * Side-by-side placement for a designer's day. Overlapping appointments are
 * split into clusters, each cluster into as many lanes as it is deep, so a
 * double booking reads as two columns rather than one block hiding another.
 *
 * A cluster where everything can be booked over gets one spare lane: the empty
 * strip is where a click lands, which is also what makes the room visible.
 */
function layoutLanes(items: { start: number; end: number; sharable: boolean }[]): { lane: number; lanes: number }[] {
  const placed: { lane: number; lanes: number }[] = new Array(items.length);
  const order = items.map((it, i) => ({ ...it, i })).sort((a, b) => a.start - b.start || a.end - b.end);

  let cluster: typeof order = [];
  let clusterEnd = Number.NEGATIVE_INFINITY;
  const flush = () => {
    if (cluster.length === 0) return;
    const laneEnds: number[] = [];
    const lane = new Map<number, number>();
    for (const it of cluster) {
      let slot = laneEnds.findIndex((end) => end <= it.start);
      if (slot === -1) slot = laneEnds.push(0) - 1;
      laneEnds[slot] = it.end;
      lane.set(it.i, slot);
    }
    const lanes = laneEnds.length + (cluster.every((it) => it.sharable) ? 1 : 0);
    for (const it of cluster) placed[it.i] = { lane: lane.get(it.i) ?? 0, lanes };
    cluster = [];
    clusterEnd = Number.NEGATIVE_INFINITY;
  };

  for (const it of order) {
    if (it.start >= clusterEnd) flush();
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  flush();
  return placed;
}

/** The stretches of the grid outside opening hours, for the closed-hours hatch. */
function closedSpans(open: { startMinutes: number; endMinutes: number }[]): [number, number][] {
  const spans: [number, number][] = [];
  let cursor = DAY_START;
  for (const w of open) {
    if (w.startMinutes > cursor) spans.push([cursor, Math.min(w.startMinutes, DAY_END)]);
    cursor = Math.max(cursor, w.endMinutes);
  }
  if (cursor < DAY_END) spans.push([cursor, DAY_END]);
  return spans.filter(([a, b]) => b > a);
}

/** Up to two letters for a column avatar. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const picked = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return picked.map((w) => Array.from(w)[0] ?? "").join("").toUpperCase();
}

/**
 * Block color. Open appointments are colored by who booked them, the one
 * distinction staff read at a glance (lavender: the client online; butter:
 * staff, which is where walk-ins land). Final states override: completed
 * greys out, a no-show is red, a cancellation is a dashed outline (DESIGN.md
 * "Calendar blocks").
 */
function blockTone(a: StaffAppointment): string {
  switch (a.status) {
    case "COMPLETED":
      return "bg-surface-muted text-body";
    case "NO_SHOW":
      return "bg-destructive/10 text-destructive";
    case "CANCELLED":
      return "border border-dashed border-(--cancelled-edge) bg-card text-body [&_.who]:line-through [&_.what]:line-through";
    default:
      return cn(
        a.source === "ONLINE" ? "bg-lavender" : "bg-butter shadow-[inset_0_0_0_1px_var(--border)]",
        // Awaiting confirmation: the same color, with a dashed edge to say it is not settled.
        a.status === "PENDING" && "border border-dashed border-(--cancelled-edge)",
      );
  }
}

export default function CalendarPage() {
  const f = useFormat();
  const t = useTranslations("schedule");
  const { salon, members, me, isManager, headerSlot } = useSalon();
  const [date, setDate] = useState(() => todayIn(salon.timezone));
  const [selected, setSelected] = useState<StaffAppointment | null>(null);
  const [draft, setDraft] = useState<AppointmentDraft | null>(null);
  const [hover, setHover] = useState<{ designerId: string; minutes: number } | null>(null);
  /** What the new-item panel adds, and the end of the range when blocking time out. */
  const [kind, setKind] = useState<DraftKind>("appointment");
  const [blockEnd, setBlockEnd] = useState<number | null>(null);
  const [blockNote, setBlockNote] = useState("");
  const [selectedBlock, setSelectedBlock] = useState<TimeBlock | null>(null);
  /**
   * A range being dragged out on the grid with a mouse or pen. `anchor` is
   * where the press landed; the range runs from it to wherever the pointer is,
   * either way. A touch drags only after a press and hold (HOLD_MS without
   * moving), because an immediate drag would fight scrolling; a touch that
   * moves first is a scroll, and the panel's From/To fields still work.
   */
  const [drag, setDrag] = useState<{ designerId: string; anchor: number; from: number; to: number } | null>(null);
  /** Set once a press moves past one step, so the click that ends the drag places nothing. */
  const dragged = useRef(false);
  /** A touch press waiting out HOLD_MS before it becomes a drag. */
  const hold = useRef<{ timer: number; x: number; y: number } | null>(null);
  /** True while a touch drag is under way: the page must not scroll under it. */
  const touchDragging = useRef(false);
  const cancelHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => {
    // React's touch listeners are passive, so the scroll is stopped here.
    const stop = (e: TouchEvent) => {
      if (touchDragging.current && e.cancelable) e.preventDefault();
    };
    document.addEventListener("touchmove", stop, { passive: false });
    return () => {
      document.removeEventListener("touchmove", stop);
      if (hold.current) window.clearTimeout(hold.current.timer);
    };
  }, []);
  const [showCancelled, setShowCancelled] = useState(false);
  /** One designer's column only, or null for everyone. */
  const [only, setOnly] = useState<string | null>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  /**
   * How a single column reads on a phone. "blocks" is the default: one
   * person's day as a list of cards, readable at a glance where a 56px-an-hour
   * grid makes a 30-minute appointment a sliver. Only phones see the choice;
   * from md up, and with more than one column, the grid is always shown. The
   * switch is CSS (max-md:hidden / md:hidden), never a viewport read during
   * render, which would differ between server and client.
   */
  const view = useSyncExternalStore(subscribeView, readView, () => "blocks" as const);
  const aside = useRef<HTMLElement>(null);
  /** What had focus when the panel opened (usually the block clicked), so closing can hand it back. */
  const opener = useRef<HTMLElement | null>(null);
  // The empty-day tip can be closed; it stays closed until the page is reloaded.
  const [emptyHintClosed, setEmptyHintClosed] = useState(false);
  // Ticks so the now-line and the shading over past time keep up without a reload.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const queryClient = useQueryClient();

  const designers = members.filter((m) => m.roles.includes("DESIGNER"));
  const allowed = isManager ? designers : designers.filter((m) => m.id === me?.id);
  // A filter pointing at someone no longer bookable falls back to everyone.
  const columns = allowed.some((m) => m.id === only) ? allowed.filter((m) => m.id === only) : allowed;
  const canPlaceIn = (designerId: string) => isManager || designerId === me?.id;
  // Snap clicks to the salon's slot grid; 15 min at most so the grid stays usable.
  const snap = Math.min(salon.slotIntervalMin, 15);

  const appts = useQuery({
    queryKey: [...salonKeys.salon(salon.id), "appointments", date],
    queryFn: () => api<StaffAppointment[]>(`/salons/${salon.id}/appointments?from=${date}&to=${date}`),
    refetchInterval: 60_000,
  });
  const services = useQuery({
    queryKey: salonKeys.services(salon.id),
    queryFn: () => api<Service[]>(`/salons/${salon.id}/services`),
  });
  const hours = useQuery({
    queryKey: salonKeys.hours(salon.id),
    queryFn: () => api<SalonHours>(`/salons/${salon.id}/hours`),
  });
  const blocks = useQuery({
    queryKey: [...salonKeys.salon(salon.id), "time-blocks", date],
    queryFn: () => api<TimeBlock[]>(`/salons/${salon.id}/time-blocks?from=${date}&to=${date}`),
    refetchInterval: 60_000,
  });
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: [...salonKeys.salon(salon.id), "appointments"] }),
      queryClient.invalidateQueries({ queryKey: [...salonKeys.salon(salon.id), "time-blocks"] }),
    ]);

  const shownIds = new Set(columns.map((m) => m.id));
  const dayAppts = (appts.data ?? []).filter((a) => shownIds.has(a.designerId));
  const visible = dayAppts.filter((a) => showCancelled || a.status !== "CANCELLED");
  /** Blocked-out time in the shown columns, as local minutes (a block never crosses midnight). */
  const dayBlocks = (blocks.data ?? [])
    .filter((b) => shownIds.has(b.designerId))
    .map((b) => {
      const s = utcToLocal(new Date(b.startAt), salon.timezone);
      const e = utcToLocal(new Date(b.endAt), salon.timezone);
      return { block: b, start: s.date < date ? 0 : s.minutes, end: e.date > date ? 1440 : e.minutes };
    });
  const hourMarks = Array.from({ length: (DAY_END - DAY_START) / 60 }, (_, i) => DAY_START + i * 60);
  const nowLocal = utcToLocal(now, salon.timezone);
  const showNowLine = nowLocal.date === date && nowLocal.minutes >= DAY_START && nowLocal.minutes <= DAY_END;

  /** Time already gone: the whole day for a past date, everything before the clock for today. */
  const today = todayIn(salon.timezone);
  const pastCutoff = date < today ? DAY_END : date === today ? nowLocal.minutes : null;
  const isPast = (minutes: number) => pastCutoff !== null && minutes < pastCutoff;

  /** Opening hours for this date, by the same rule the booking engine uses. */
  const open = hours.data ? windowsForDate(date, hours.data.rules, hours.data.exceptions) : [];
  const closed = hours.data ? closedSpans(open) : [];

  /** What actually reserves time. Canceled appointments free their slot up again. */
  const busy: Busy[] = (appts.data ?? [])
    .filter((a) => a.status !== "CANCELLED")
    .map((a) => {
      const start = utcToLocal(new Date(a.startAt), salon.timezone).minutes;
      return {
        designerId: a.designerId,
        start,
        end: start + a.durationMin,
        blockEnd: start + a.durationMin + a.bufferMin,
        sharable: a.allowsDoubleBooking,
      };
    })
    .concat(dayBlocks.map((b) => ({ designerId: b.block.designerId, start: b.start, end: b.end, blockEnd: b.end, sharable: false, block: true })));

  /**
   * What the eye sees. Every rendered block captures its own click, so a ghost
   * drawn under one would lie about where clicking lands, including under a
   * canceled block, whose time is free but which is still on screen.
   */
  const drawn = visible.map((a) => {
    const start = utcToLocal(new Date(a.startAt), salon.timezone).minutes;
    return {
      designerId: a.designerId,
      start,
      end: start + a.durationMin + (a.status === "CANCELLED" ? 0 : a.bufferMin),
      sharable: a.allowsDoubleBooking,
    };
  }).concat(dayBlocks.map((b) => ({ designerId: b.block.designerId, start: b.start, end: b.end, sharable: false })));

  /** Lane geometry per appointment id, computed once per designer column. */
  const laneOf = new Map<string, { lane: number; lanes: number }>();
  for (const m of columns) {
    const mine = visible.filter((a) => a.designerId === m.id);
    const boxes = mine.map((a) => {
      const start = utcToLocal(new Date(a.startAt), salon.timezone).minutes;
      return { start, end: start + a.durationMin + a.bufferMin, sharable: a.allowsDoubleBooking };
    });
    layoutLanes(boxes).forEach((geom, i) => laneOf.set(mine[i].id, geom));
  }
  /** Horizontal placement for one block, leaving a 6px gutter on each side. */
  const laneStyle = (id: string) => {
    const { lane, lanes } = laneOf.get(id) ?? { lane: 0, lanes: 1 };
    return {
      left: "calc(" + (lane * 100) / lanes + "% + 6px)",
      width: "calc(" + 100 / lanes + "% - 12px)",
    };
  };

  /** The service the form would use for this designer: what a new booking there would cost in time. */
  const serviceFor = (designerId: string): Service | null => {
    const list = services.data ?? [];
    const id = resolveServiceId(list, designerId, draft?.serviceId ?? null);
    return list.find((s) => s.id === id) ?? null;
  };
  const blockOf = (svc: Service | null) => (svc ? svc.durationMin + svc.bufferMin : snap);

  /**
   * The first existing appointment a booking of `blockMin` starting at
   * `minutes` would run into.
   *
   * This mirrors the database, which refuses an overlap only when neither side
   * can be shared: a sharable booking never clashes, and nothing ever clashes
   * with a sharable appointment. Blocked-out time clashes with everything.
   */
  const clashAt = (designerId: string, minutes: number, blockMin: number, sharable = false): Busy | undefined =>
    busy.find(
      (b) =>
        b.designerId === designerId &&
        minutes < b.blockEnd &&
        minutes + blockMin > b.start &&
        (b.block || (!sharable && !b.sharable)),
    );

  /**
   * Only "free" cells are placeable, and only they get a hover preview.
   * Anywhere else the grid stays quiet rather than explaining itself.
   *  past     the time has gone.
   *  occupied the cursor is inside an appointment (or its cleanup buffer).
   *  nofit    the cell is free, but this service would run into the next appointment.
   */
  const cellState = (designerId: string, minutes: number): "past" | "occupied" | "nofit" | "free" => {
    if (isPast(minutes)) return "past";
    // Being inside a sharable block is not an obstacle: that spare lane is
    // exactly where a second booking goes.
    if (drawn.some((d) => !d.sharable && d.designerId === designerId && minutes >= d.start && minutes < d.end))
      return "occupied";
    const svc = serviceFor(designerId);
    return clashAt(designerId, minutes, blockOf(svc), svc?.allowsDoubleBooking ?? false) ? "nofit" : "free";
  };

  /** Where in the column the cursor is, snapped to the grid. */
  const minutesAt = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = DAY_START + (e.clientY - rect.top) / PX_PER_MIN;
    const snapped = Math.floor(raw / snap) * snap;
    return Math.min(DAY_END - snap, Math.max(DAY_START, snapped));
  };

  const openDraft = (designerId: string, minutes: number | null) => {
    setSelected(null);
    setSelectedBlock(null);
    // A tap books, as it always has; the panel switches to Block time.
    setKind("appointment");
    setBlockEnd(null);
    // Re-clicking while the form is open moves the time but keeps what was typed and the chosen service.
    setDraft((d) => ({ designerId, date, minutes, serviceId: d?.serviceId ?? null }));
  };

  /** The service, of this person's, whose length is closest to a dragged range. */
  const bestFit = (designerId: string, length: number): string | null => {
    const mine = (services.data ?? []).filter((s) => s.designerId === designerId && s.active);
    mine.sort((a, b) => Math.abs(a.durationMin + a.bufferMin - length) - Math.abs(b.durationMin + b.bufferMin - length));
    return mine[0]?.id ?? null;
  };

  /** Where a block would start when none was placed: the next quarter hour today, else 9:00. */
  const defaultStart = date === today ? Math.min(DAY_END - 60, Math.ceil(nowLocal.minutes / 15) * 15) : 9 * 60;
  const blockStart = draft?.minutes ?? defaultStart;
  const blockDraft = draft
    ? { designerId: draft.designerId, date: draft.date, start: blockStart, end: blockEnd ?? Math.min(1440, blockStart + 60), note: blockNote }
    : null;
  /** The first open appointment a block over this range would run over. */
  const blockOver =
    blockDraft && blockDraft.date === date
      ? busy.find((b) => !b.block && b.designerId === blockDraft.designerId && b.start < blockDraft.end && b.blockEnd > blockDraft.start)
      : undefined;
  const blockConflict = blockOver ? t("timeBlock.overAppointment", { time: f.minutes(blockOver.start) }) : undefined;
  /** The range drawn while dragging, or the block being placed. */
  const blockGhost = drag
    ? drag
    : kind === "block" && blockDraft && blockDraft.date === date && draft?.minutes !== null
      ? { designerId: blockDraft.designerId, from: blockDraft.start, to: blockDraft.end }
      : null;

  // The placed draft, plus why it cannot be booked (also handed to the form).
  const ghost = kind === "appointment" && draft && draft.date === date && draft.minutes !== null ? draft : null;
  const ghostService = ghost ? serviceFor(ghost.designerId) : null;
  const ghostClash = ghost
    ? clashAt(ghost.designerId, ghost.minutes!, blockOf(ghostService), ghostService?.allowsDoubleBooking ?? false)
    : undefined;
  const conflict =
    ghost && isPast(ghost.minutes!)
      ? t("conflict.past", { time: f.minutes(ghost.minutes!) })
      : ghostClash?.block
        ? t("conflict.blocked", { time: f.minutes(ghostClash.start) })
        : ghostClash && ghostService
        ? t("conflict.clash", {
            service: ghostService.name,
            duration: f.duration(ghostService.durationMin + ghostService.bufferMin),
            time: f.minutes(ghostClash.start),
          })
        : undefined;

  // The day in numbers, from the same appointments the grid shows.
  const live = dayAppts.filter((a) => a.status !== "CANCELLED");
  const cancelled = dayAppts.filter((a) => a.status === "CANCELLED");
  const bookedMin = live.reduce((sum, a) => sum + a.durationMin, 0);
  // Open time is what the shown people could take: opening hours, less what they blocked out.
  const blockedOpen = dayBlocks.reduce(
    (sum, b) => sum + open.reduce((s2, w) => s2 + Math.max(0, Math.min(w.endMinutes, b.end) - Math.max(w.startMinutes, b.start)), 0),
    0,
  );
  const openMin = open.reduce((sum, w) => sum + (w.endMinutes - w.startMinutes), 0) * columns.length - blockedOpen;
  const stillToCome = live.filter((a) => new Date(a.startAt) > now).length;
  const upNext = live
    .filter((a) => date !== today || new Date(a.endAt) > now)
    .sort((a, b) => a.startAt.localeCompare(b.startAt))
    .slice(0, 6);
  const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? "";
  const select = (a: StaffAppointment) => {
    setDraft(null);
    setSelectedBlock(null);
    setSelected(a);
  };
  const selectBlock = (b: TimeBlock) => {
    setDraft(null);
    setSelected(null);
    setSelectedBlock(b);
  };
  const newAppointment = () => openDraft(columns[0]?.id ?? "", null);
  /** The phone list instead of the grid: one column, and the list not switched off. */
  const blockView = columns.length === 1 && view === "blocks";
  // Below lg the panel stacks under the schedule, where a tap on a card would
  // open it out of sight. Bring it up; from lg it sits beside the grid already.
  const panelOpen = selected?.id ?? selectedBlock?.id ?? (draft ? "draft" : null);
  useEffect(() => {
    if (!panelOpen) {
      // Closed: focus went with the panel, so give it back to whatever opened it,
      // unless the person has already moved on to something else.
      const back = opener.current;
      opener.current = null;
      if (back?.isConnected && (!document.activeElement || document.activeElement === document.body)) back.focus({ preventScroll: true });
      return;
    }
    const active = document.activeElement;
    if (!opener.current && active instanceof HTMLElement && active !== document.body && !aside.current?.contains(active)) opener.current = active;
    if (window.matchMedia("(max-width: 1023.98px)").matches) aside.current?.scrollIntoView({
        block: "start",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      });
    // Opened, or switched to another appointment: start from its title (WCAG 2.4.3).
    if (aside.current) focusTarget(aside.current).focus({ preventScroll: true });
  }, [panelOpen]);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <BillingNotice />
      <SetupGuide />
      {/* The date pill lives in the business header, top right (see
          headerSlot); a page's own position in time belongs beside its title.
          Everything else is one row that wraps: the team filter, the phone's
          view switch, Show canceled and New appointment, which stays at the
          right end. */}
      {headerSlot &&
        createPortal(
          <div data-component="DatePill" role="group" aria-label={t("toolbar.dateLabel")} className="flex w-full items-center gap-0.5 rounded-full bg-muted p-1 shadow-[inset_0_0_0_1px_var(--border)] md:w-auto md:shrink-0 md:gap-1">
            <Button variant="ghost" size="icon" className="size-10 hover:bg-surface-muted" aria-label={t("toolbar.prevDay")} onClick={() => setDate((d) => addDays(d, -1))}>
              <ChevronLeft aria-hidden />
            </Button>
            <Button variant="ghost" size="sm" className={cn(ghostPillSm, "max-md:px-3")} disabled={date === today} onClick={() => setDate(today)}>
              {t("toolbar.today")}
            </Button>
            <Button variant="ghost" size="icon" className="size-10 hover:bg-surface-muted" aria-label={t("toolbar.nextDay")} onClick={() => setDate((d) => addDays(d, 1))}>
              <ChevronRight aria-hidden />
            </Button>
            <DateLabel date={date} />
            {/* Jump to any date. The native picker does the work; the input stays in the tab order.
                An input ignores left/right and keeps its own width, and Android's date
                field is ~180px: unsized and unclipped, the invisible field stuck out past
                the screen's right edge and made the schedule wider than a phone's
                screen (Mona's panel stretched with it). Hence size-full and overflow-hidden. */}
            <label className="relative mr-1 grid size-10 cursor-pointer place-items-center overflow-hidden rounded-full hover:bg-surface-muted focus-within:ring-3 focus-within:ring-ring">
              <CalendarDays aria-hidden className="size-4" />
              <input
                ref={dateInput}
                type="date"
                aria-label={t("toolbar.goToDate")}
                className="absolute inset-0 size-full min-w-0 cursor-pointer opacity-0"
                value={date}
                onClick={() => dateInput.current?.showPicker?.()}
                onChange={(e) => e.target.value && setDate(e.target.value)}
              />
            </label>
          </div>,
          headerSlot,
        )}

      {/* The hint and the toolbar share one row, which keeps the grid's top in
          the first screen. The toolbar fills what the hint leaves and spreads
          out: filters at its left, Show canceled and New appointment held
          together at the right edge (the label's ml-auto). They wrap onto two
          lines only when they do not fit. */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        {columns.length === 0 ? (
          <p className="min-w-0 flex-[1_1_20rem] text-sm text-body">
            {t.rich("noDesigners", {
              link: (chunks) => (
                <Link href={`/s/${salon.id}/settings/team`} className={textLink}>
                  {chunks}
                </Link>
              ),
            })}
          </p>
        ) : (
          !draft &&
          !selected && (
            // Phones skip it: it is about clicking the grid with a pointer, and every line above the day pushes the day down.
            <p className="flex min-w-0 flex-[1_1_20rem] flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-body max-md:hidden">
              <Info aria-hidden className="size-4 shrink-0" />
              {dayAppts.length ? t("hint.withAppointments") : t("hint.empty")}
              {isManager && (
                <Link href={`/s/${salon.id}/settings/hours`} className={textLink}>
                  {t("hint.editHours")}
                </Link>
              )}
            </p>
          )
        )}

        <div data-component="ScheduleToolbar" role="toolbar" aria-label={t("toolbar.label")} className="flex flex-auto flex-wrap items-center justify-between gap-3 max-md:w-full">
          {allowed.length > 1 && (
            <div data-component="TeamFilter" role="group" aria-label={t("toolbar.showDesigner")} className="inline-flex max-w-full gap-1 overflow-x-auto rounded-full bg-muted p-1 shadow-[inset_0_0_0_1px_var(--border)]">
              {[{ id: null, displayName: t("toolbar.everyone") }, ...allowed].map((m) => {
                const pressed = (only === null && m.id === null) || (m.id !== null && columns.length === 1 && columns[0].id === m.id);
                return (
                  <button
                    key={m.id ?? "all"}
                    type="button"
                    aria-pressed={pressed}
                    onClick={() => setOnly(m.id)}
                    className={cn(
                      "h-10 shrink-0 rounded-full px-4 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring",
                      pressed ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted",
                    )}
                  >
                    {m.displayName}
                  </button>
                );
              })}
            </div>
          )}
          {columns.length === 1 && (
            <div data-component="ScheduleViewToggle" role="group" aria-label={t("view.label")} className="inline-flex gap-1 rounded-full bg-muted p-1 shadow-[inset_0_0_0_1px_var(--border)] md:hidden">
              {(["blocks", "calendar"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => chooseView(v)}
                  className={cn(
                    "h-10 shrink-0 rounded-full px-4 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring",
                    view === v ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted",
                  )}
                >
                  {t(`view.${v}`)}
                </button>
              ))}
            </div>
          )}
          {/* A phone shows it only on a day that has cancellations, with the count. */}
          <label className={cn("ml-auto flex h-10 items-center gap-3 text-sm text-body", cancelled.length === 0 && "max-md:hidden")}>
            <input type="checkbox" className="size-5 accent-foreground" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />
            <span className="max-md:hidden">{t("toolbar.showCancelled")}</span>
            <span className="md:hidden">{t("summary.showCancelled", { count: cancelled.length })}</span>
          </label>
          {/* "New" on a phone, so it shares a row with the view switch. A
              floating button would sit on Mona's launcher. */}
          <Button className={cn(pillButtonSm, "shrink-0")} onClick={newAppointment} disabled={columns.length === 0}>
            <Plus aria-hidden />
            <span className="md:hidden">{t("toolbar.newShort")}</span>
            <span className="max-md:hidden">{t("toolbar.newAppointment")}</span>
          </Button>
        </div>
      </div>

      {/* The side column exists only while something is open in it, so an idle
          schedule gets the full width instead of a strip holding a hint. */}
      <div className={cn("grid gap-6", (draft || selected || selectedBlock) && "lg:grid-cols-[minmax(0,1fr)_380px]")}>
        {columns.length > 0 && (
          <section aria-label={t("grid.label")} className="min-w-0 self-start">
            {blockView && (
              <BlockList
                className="md:hidden"
                rows={visible}
                blocks={dayBlocks.map((b) => b.block)}
                loaded={appts.isSuccess}
                selectedId={selected?.id ?? selectedBlock?.id ?? null}
                onSelect={select}
                onSelectBlock={selectBlock}
                timezone={salon.timezone}
                nowAt={date === today ? now : null}
                past={date < today}
              />
            )}
            <div className={cn("relative overflow-x-auto rounded-lg bg-card shadow-[inset_0_0_0_1px_var(--border)]", blockView && "max-md:hidden")}>
              <div
                className="grid"
                style={{
                  gridTemplateColumns: `5rem repeat(${columns.length}, minmax(180px, 1fr))`,
                  minWidth: `calc(5rem + ${columns.length * 180}px)`,
                }}
              >
                <div className="border-b border-border" />
                {columns.map((m) => (
                  <div key={m.id} className="flex items-center gap-3 border-b border-border px-4 py-3 text-sm font-medium">
                    {/* Decoration; on a phone the name and the link icon need the column's width. */}
                    <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-lavender text-xs font-semibold shadow-[inset_0_0_0_1px_var(--border)] max-sm:hidden">
                      {initials(m.displayName)}
                    </span>
                    <span className="truncate">{m.displayName}</span>
                    <MemberLinkButton slug={salon.slug} memberId={m.id} name={m.displayName} mine={m.id === me?.id} className="-ml-1.5" />
                    <span className="ml-auto text-[13px] font-normal whitespace-nowrap text-muted-foreground tabular-nums">
                      {t("grid.bookedCount", { count: live.filter((a) => a.designerId === m.id).length })}
                    </span>
                  </div>
                ))}

                <div className="relative" style={{ height: yFor(DAY_END) }}>
                  {hourMarks.slice(1).map((h) => (
                    <span
                      key={h}
                      className="absolute right-2.5 -translate-y-1/2 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
                      style={{ top: yFor(h) }}
                    >
                      {f.hour(h)}
                    </span>
                  ))}
                </div>

                {columns.map((m, index) => {
                  const editable = canPlaceIn(m.id);
                  const svc = serviceFor(m.id);
                  return (
                    <div
                      key={m.id}
                      aria-label={m.displayName}
                      className={cn("relative border-l border-border", editable && "cursor-copy select-none [-webkit-touch-callout:none]")}
                      style={{
                        height: yFor(DAY_END),
                        backgroundImage: `repeating-linear-gradient(to bottom, transparent 0 ${HOUR_PX - 1}px, var(--hour-rule) ${HOUR_PX - 1}px ${HOUR_PX}px)`,
                      }}
                      onMouseMove={
                        editable
                          ? (e) => {
                              const minutes = minutesAt(e);
                              setHover(!drag && cellState(m.id, minutes) === "free" ? { designerId: m.id, minutes } : null);
                            }
                          : undefined
                      }
                      onMouseLeave={editable ? () => setHover(null) : undefined}
                      // Drag across free time to block it out, or to book from its top.
                      onPointerDown={
                        editable
                          ? (e: PointerEvent<HTMLDivElement>) => {
                              // Only presses on the column itself: blocks and cards are buttons of their own.
                              if (e.button !== 0 || e.target !== e.currentTarget) return;
                              const minutes = minutesAt(e);
                              dragged.current = false;
                              cancelHold();
                              if (cellState(m.id, minutes) !== "free") return;
                              if (e.pointerType === "touch") {
                                // Hold still to start a drag; moving first scrolls as usual.
                                const { clientX: x, clientY: y } = e;
                                hold.current = {
                                  x,
                                  y,
                                  timer: window.setTimeout(() => {
                                    hold.current = null;
                                    touchDragging.current = true;
                                    // A hold is a drag even before it moves: letting go opens Block time.
                                    dragged.current = true;
                                    navigator.vibrate?.(10);
                                    setHover(null);
                                    setDrag({ designerId: m.id, anchor: minutes, from: minutes, to: minutes + snap });
                                  }, HOLD_MS),
                                };
                                return;
                              }
                              e.currentTarget.setPointerCapture(e.pointerId);
                              setDrag({ designerId: m.id, anchor: minutes, from: minutes, to: minutes + snap });
                            }
                          : undefined
                      }
                      onPointerMove={
                        editable
                          ? (e: PointerEvent<HTMLDivElement>) => {
                              if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > HOLD_SLOP_PX) cancelHold();
                              if (!drag || drag.designerId !== m.id) return;
                              const at = minutesAt(e);
                              const from = Math.min(drag.anchor, at);
                              const to = Math.max(drag.anchor, at) + snap;
                              if (to - from > snap) dragged.current = true;
                              if (from !== drag.from || to !== drag.to) setDrag({ ...drag, from, to });
                            }
                          : undefined
                      }
                      onPointerUp={
                        editable
                          ? () => {
                              cancelHold();
                              touchDragging.current = false;
                              if (!drag) return;
                              setDrag(null);
                              if (!dragged.current) return; // a plain click: onClick places an appointment as before
                              setSelected(null);
                              setSelectedBlock(null);
                              setKind("block");
                              setBlockEnd(drag.to);
                              setDraft((d) => ({
                                designerId: m.id,
                                date,
                                minutes: drag.from,
                                serviceId: bestFit(m.id, drag.to - drag.from) ?? d?.serviceId ?? null,
                              }));
                            }
                          : undefined
                      }
                      onPointerCancel={
                        editable
                          ? () => {
                              cancelHold();
                              touchDragging.current = false;
                              dragged.current = false;
                              setDrag(null);
                            }
                          : undefined
                      }
                      // A long press would otherwise open the phone's own menu.
                      onContextMenu={editable ? (e) => (drag || hold.current) && e.preventDefault() : undefined}
                      onClick={
                        editable
                          ? (e) => {
                              // The click that ends a drag has already opened the panel.
                              if (dragged.current) {
                                dragged.current = false;
                                return;
                              }
                              const minutes = minutesAt(e);
                              // Occupied cells and gaps too small for this service are not placeable.
                              if (cellState(m.id, minutes) === "free") openDraft(m.id, minutes);
                            }
                          : undefined
                      }
                    >
                      {/* Outside opening hours: hatched, still bookable by staff (walk-ins, favours). */}
                      {closed.map(([from, to]) => (
                        <div
                          key={from}
                          className="pointer-events-none absolute inset-x-0"
                          style={{
                            top: yFor(from),
                            height: (to - from) * PX_PER_MIN,
                            backgroundImage: "repeating-linear-gradient(135deg, var(--closed-hatch) 0 6px, transparent 6px 12px)",
                          }}
                        />
                      ))}

                      {/* Time that has gone: shaded and not placeable. Sits under the blocks so past appointments stay readable. */}
                      {pastCutoff !== null && (
                        <div
                          className="pointer-events-none absolute inset-x-0 top-0 bg-surface-muted/50"
                          style={{ height: Math.max(0, yFor(Math.min(pastCutoff, DAY_END))) }}
                        />
                      )}

                      {showNowLine && (
                        <div aria-hidden className="pointer-events-none absolute inset-x-0 z-30 h-0.5 bg-foreground" style={{ top: yFor(nowLocal.minutes) }}>
                          {index === 0 && <span className="absolute -top-1 -left-[5px] size-2.5 rounded-full bg-foreground" />}
                        </div>
                      )}

                      {!drag && kind !== "block" && hover && hover.designerId === m.id && !(ghost && ghost.designerId === m.id && ghost.minutes === hover.minutes) && (
                        <div
                          className="pointer-events-none absolute inset-x-1.5 overflow-hidden rounded-sm px-1.5 text-xs leading-tight shadow-[inset_0_0_0_1.5px_var(--foreground)]"
                          style={{ top: yFor(hover.minutes), height: Math.max(18, blockOf(svc) * PX_PER_MIN - 2) }}
                        >
                          {f.minutes(hover.minutes)}
                        </div>
                      )}

                      {blockGhost && blockGhost.designerId === m.id && (
                        <div
                          data-component="BlockGhost"
                          className={cn(
                            "pointer-events-none absolute inset-x-1.5 z-10 flex items-start gap-1 overflow-hidden rounded-sm px-1.5 py-1 text-xs font-medium leading-tight",
                            !drag && blockConflict
                              ? "border-[1.5px] border-dashed border-destructive bg-card text-destructive"
                              : "text-foreground shadow-[inset_0_0_0_2px_var(--foreground)]",
                          )}
                          style={{
                            top: yFor(blockGhost.from),
                            height: Math.max(22, (blockGhost.to - blockGhost.from) * PX_PER_MIN - 2),
                            ...(!drag && blockConflict ? {} : { backgroundImage: BLOCK_STRIPES }),
                          }}
                        >
                          {!drag && blockConflict && <TriangleAlert aria-hidden className="size-3 shrink-0" />}
                          {t("timeBlock.blocked")} · {f.minutes(blockGhost.from)} – {f.minutes(blockGhost.to)}
                        </div>
                      )}

                      {dayBlocks
                        .filter((b) => b.block.designerId === m.id)
                        .map(({ block: b, start, end }) => (
                          <button
                            key={b.id}
                            type="button"
                            data-component="TimeBlockCard"
                            aria-label={t("timeBlock.gridLabel", { from: f.minutes(start), to: f.minutes(end), note: b.note ?? "" })}
                            onClick={(e) => {
                              e.stopPropagation();
                              selectBlock(b);
                            }}
                            className={cn(
                              "absolute inset-x-1.5 z-[15] flex cursor-pointer flex-col overflow-hidden rounded-sm px-2 py-1 text-left text-body transition-shadow outline-none shadow-[inset_0_0_0_1px_var(--input)] hover:shadow-[inset_0_0_0_1.5px_var(--foreground)] focus-visible:ring-3 focus-visible:ring-ring",
                              selectedBlock?.id === b.id && "shadow-[inset_0_0_0_2px_var(--foreground)]",
                            )}
                            style={{ top: Math.max(0, yFor(start)), height: Math.max(22, (end - start) * PX_PER_MIN - 2), backgroundImage: BLOCK_STRIPES, backgroundColor: "var(--card)" }}
                          >
                            <span className="flex min-w-0 items-baseline gap-1.5">
                              <span className="text-xs whitespace-nowrap tabular-nums">{f.minutes(start)}</span>
                              <span className="truncate text-sm leading-tight font-medium text-foreground">{t("timeBlock.blocked")}</span>
                            </span>
                            {b.note && end - start > 30 && <span className="truncate text-xs leading-tight">{b.note}</span>}
                          </button>
                        ))}

                      {ghost && ghost.designerId === m.id && (
                        <div
                          className={cn(
                            "pointer-events-none absolute inset-x-1.5 z-10 flex items-start gap-1 overflow-hidden rounded-sm px-1.5 py-1 text-xs font-medium leading-tight",
                            conflict
                              ? "border-[1.5px] border-dashed border-destructive bg-card text-destructive"
                              : "bg-lavender/60 shadow-[inset_0_0_0_2px_var(--foreground)]",
                          )}
                          style={{ top: yFor(ghost.minutes!), height: Math.max(22, blockOf(ghostService) * PX_PER_MIN - 2) }}
                        >
                          {conflict && <TriangleAlert aria-hidden className="size-3 shrink-0" />}
                          {ghostClash ? t("grid.ghostOverlaps") : conflict ? t("grid.ghostPast") : t("grid.ghostNew")} · {f.minutes(ghost.minutes!)}
                        </div>
                      )}

                      {visible
                        .filter((a) => a.designerId === m.id)
                        .map((a) => {
                          const start = utcToLocal(new Date(a.startAt), salon.timezone).minutes;
                          const top = Math.max(0, yFor(start));
                          const height = Math.max(22, a.durationMin * PX_PER_MIN - 2);
                          const blocking = a.status !== "CANCELLED";
                          const short = a.durationMin <= 30;
                          return (
                            <div key={a.id}>
                              {/* Cleanup time: nothing may be booked into it, so show it rather than leaving a deceptive gap. */}
                              {blocking && a.bufferMin > 0 && (
                                <div
                                  className="pointer-events-none absolute z-10 rounded-b-sm border-x border-b border-dashed border-(--cancelled-edge)"
                                  style={{ ...laneStyle(a.id), top: top + height, height: a.bufferMin * PX_PER_MIN }}
                                />
                              )}
                              <button
                                type="button"
                                aria-label={`${t("grid.block", {
                                  status: f.status(a.status),
                                  client: a.customer.name,
                                  service: a.serviceName,
                                  start: f.minutes(start),
                                  end: f.minutes(start + a.durationMin),
                                  source: a.source === "ONLINE" ? t("grid.sourceOnline") : t("grid.sourceStaff"),
                                })}${a.deposit?.status === "PAID" ? ` ${t("grid.depositPaid")}` : ""}`}
                                onClick={(e) => {
                                  e.stopPropagation(); // don't also place a draft under the block
                                  select(a);
                                }}
                                className={cn(
                                  "absolute z-20 flex cursor-pointer flex-col overflow-hidden rounded-sm px-2 text-left transition-shadow outline-none hover:shadow-[inset_0_0_0_1.5px_var(--foreground)] focus-visible:ring-3 focus-visible:ring-ring",
                                  short ? "justify-center" : "gap-px py-1",
                                  blockTone(a),
                                  selected?.id === a.id && "shadow-[inset_0_0_0_2px_var(--foreground)]",
                                )}
                                style={{ ...laneStyle(a.id), top, height }}
                              >
                                <span className="flex min-w-0 items-baseline gap-1.5">
                                  <span className="text-xs whitespace-nowrap text-body tabular-nums">{f.minutes(start)}</span>
                                  <span className="who truncate text-sm leading-tight font-medium">{a.customer.name}</span>
                                  {a.deposit?.status === "PAID" && <CircleDollarSign aria-hidden className="size-3 shrink-0 self-center" />}
                                </span>
                                {!short && <span className="what truncate text-xs leading-tight text-body">{a.serviceName}</span>}
                              </button>
                            </div>
                          );
                        })}
                    </div>
                  );
                })}
              </div>

              {appts.isSuccess && visible.length === 0 && dayBlocks.length === 0 && !emptyHintClosed && (
                <div className="pointer-events-none absolute inset-0 top-14 grid place-items-center p-4">
                  <div data-component="EmptyDayHint" className="relative grid justify-items-center gap-4 rounded-2xl bg-card px-8 py-6 shadow-[inset_0_0_0_1px_var(--border)]">
                    <button
                      type="button"
                      onClick={() => setEmptyHintClosed(true)}
                      aria-label={t("grid.dismissHint")}
                      title={t("grid.dismissHint")}
                      className="pointer-events-auto absolute top-2 right-2 grid size-8 place-items-center rounded-full text-muted-foreground hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X aria-hidden className="size-4" />
                    </button>
                    <Image src="/images/mona-binoculars.png" alt="" width={538} height={720} className="h-auto w-[120px] md:w-[150px]" />
                    <p className="flex items-center gap-2 rounded-full bg-butter px-6 py-3 text-sm font-medium">
                      <MousePointerClick aria-hidden className="size-4 shrink-0" />
                      {date < today ? t("grid.emptyPast") : t("grid.emptyFuture")}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <ul aria-label={t("legend.label")} className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-body">
              <LegendItem className="bg-lavender">{t("legend.online")}</LegendItem>
              <LegendItem className="bg-butter shadow-[inset_0_0_0_1px_var(--border)]">{t("legend.staff")}</LegendItem>
              {/* The final states read the same words as the status pills and the panel badge. */}
              <LegendItem className="bg-surface-muted">{f.status("COMPLETED")}</LegendItem>
              <LegendItem className="bg-destructive/10">{f.status("NO_SHOW")}</LegendItem>
              <LegendItem className="border border-dashed border-(--cancelled-edge) bg-card">{f.status("CANCELLED")}</LegendItem>
              <LegendItem className="bg-card bg-[repeating-linear-gradient(135deg,color-mix(in_oklch,var(--foreground)_10%,transparent)_0_3px,transparent_3px_6px)] shadow-[inset_0_0_0_1px_var(--input)]">
                {t("timeBlock.blocked")}
              </LegendItem>
              <LegendItem
                className="bg-[repeating-linear-gradient(135deg,var(--closed-hatch)_0_3px,transparent_3px_6px)] shadow-[inset_0_0_0_1px_var(--border)]"
                itemClassName={cn(blockView && "max-md:hidden")}
              >
                {t("legend.closed")}
              </LegendItem>
            </ul>
          </section>
        )}

        {(draft || selected || selectedBlock) && (
          <aside ref={aside} className="scroll-mt-4 self-start lg:sticky lg:top-4">
            {draft && kind === "block" && blockDraft && (
              <TimeBlockForm
                draft={blockDraft}
                onDraftChange={(next) => {
                  setDraft({ ...draft, designerId: next.designerId, date: next.date, minutes: next.start });
                  setBlockEnd(next.end);
                  setBlockNote(next.note);
                  if (next.date !== date) setDate(next.date);
                }}
                conflict={blockConflict}
                switcher={<DraftKindSwitch value={kind} onChange={setKind} />}
                onCreated={() => {
                  setDraft(null);
                  setBlockNote("");
                  void invalidate();
                }}
                onCancel={() => setDraft(null)}
              />
            )}
            {draft && kind === "appointment" && (
              <NewAppointmentForm
                switcher={<DraftKindSwitch value={kind} onChange={setKind} />}
                draft={draft}
                onDraftChange={(next) => {
                  setDraft(next);
                  if (next.date !== date) setDate(next.date);
                }}
                conflict={conflict}
                onCreated={() => {
                  setDraft(null);
                  void invalidate();
                }}
                onCancel={() => setDraft(null)}
              />
            )}
            {selected && !draft && (
              <AppointmentPanel
                // Remount per appointment: the confirm steps, the notes field and
                // the reschedule time are all per-appointment state, and reusing
                // the instance would carry a primed confirmation to the next one.
                key={selected.id}
                appt={selected}
                date={date}
                now={now}
                canEdit={isManager || selected.designerId === me?.id}
                onChanged={(a) => {
                  setSelected(a);
                  void invalidate();
                }}
                onClose={() => setSelected(null)}
              />
            )}
            {selectedBlock && !draft && !selected && (
              <TimeBlockPanel
                key={selectedBlock.id}
                block={selectedBlock}
                canEdit={isManager || selectedBlock.designerId === me?.id}
                onRemoved={() => {
                  setSelectedBlock(null);
                  void invalidate();
                }}
                onClose={() => setSelectedBlock(null)}
              />
            )}
          </aside>
        )}
      </div>

      {/* The day in numbers comes after the day itself: the schedule is what
          people open this page for. A phone gets one line instead of the four
          tiles, which were taller than a screen there. */}
      {columns.length > 0 && (
        <section data-component="DaySummaryLine" aria-label={t("tiles.label")} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-body md:hidden">
          <span className="font-semibold text-foreground">{t("summary.appointments", { count: live.length })}</span>
          {live.length > 0 && (
            <>
              <span aria-hidden>·</span>
              <span>
                {date < today
                  ? t("tiles.completedCount", { count: live.filter((a) => a.status === "COMPLETED").length })
                  : t("tiles.stillToCome", { count: stillToCome })}
              </span>
              <span aria-hidden>·</span>
              <span className="tabular-nums">{t("summary.booked", { duration: f.duration(bookedMin) })}</span>
            </>
          )}
          {openMin > 0 ? (
            <>
              <span aria-hidden>·</span>
              <span className="tabular-nums">{t("summary.free", { duration: f.duration(Math.max(0, openMin - bookedMin)) })}</span>
            </>
          ) : (
            hours.isSuccess && (
              <>
                <span aria-hidden>·</span>
                <span>{t("tiles.closedDay")}</span>
              </>
            )
          )}
          {cancelled.length > 0 && (
            <>
              <span aria-hidden>·</span>
              <span>{t("summary.cancelled", { count: cancelled.length })}</span>
            </>
          )}
        </section>
      )}

      <section aria-label={t("tiles.label")} className="grid grid-cols-2 gap-3 max-md:hidden md:gap-6 lg:grid-cols-4">
        <Tile accent label={t("tiles.appointments")} value={String(live.length)}>
          {live.length === 0
            ? t("tiles.nothingBooked")
            : date < today
              ? t("tiles.completedCount", { count: live.filter((a) => a.status === "COMPLETED").length })
              : t("tiles.stillToCome", { count: stillToCome })}
        </Tile>
        <Tile label={t("tiles.booked")} value={f.duration(bookedMin)}>
          {openMin > 0
            ? t("tiles.ofOpen", { open: f.duration(openMin), count: columns.length })
            : hours.isSuccess
              ? t("tiles.closedDay")
              : " "}
        </Tile>
        <Tile label={t("tiles.openTime")} value={f.duration(Math.max(0, openMin - bookedMin))}>
          {t("tiles.freeInside")}
        </Tile>
        <Tile label={t("tiles.cancelled")} value={String(cancelled.length)}>
          {cancelled.length === 0 ? t("tiles.noneCancelled") : showCancelled ? t("tiles.cancelledShown") : t("tiles.cancelledHidden")}
        </Tile>
      </section>

      {columns.length > 0 && (
        // The phone's block list already is this table, card for card.
        <section aria-labelledby="up-next" className={cn("overflow-x-auto rounded-lg bg-muted p-4 shadow-[inset_0_0_0_1px_var(--border)] md:p-6", blockView && "max-md:hidden")}>
          <h2 id="up-next" className="mb-4 text-[28px] leading-[1.3]">
            {date === today ? t("upNext.upNext") : t("upNext.thisDay")}
          </h2>
          {upNext.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("upNext.nothingElse")}</p>
          ) : (
            <UpNextTable rows={upNext} nameOf={nameOf} onSelect={select} timezone={salon.timezone} showDesigner={columns.length > 1} />
          )}
        </section>
      )}
    </div>
  );
}

/** A stat tile (DESIGN.md "Stat tiles"). The value is Geist, never the serif. */
function Tile({ label, value, accent, children }: { label: string; value: string; accent?: boolean; children: ReactNode }) {
  return (
    <div className={cn("grid content-start gap-2 rounded-lg p-4 md:p-6", accent ? "bg-lavender" : "bg-card shadow-[inset_0_0_0_1px_var(--border)]")}>
      <span className="text-sm font-medium">{label}</span>
      <span className="text-[28px] leading-[1.1] font-semibold tracking-[-0.02em] whitespace-nowrap tabular-nums md:text-4xl">{value}</span>
      <span className={cn("text-sm", accent ? "text-body" : "text-muted-foreground")}>{children}</span>
    </div>
  );
}

function LegendItem({ className, itemClassName, children }: { className: string; itemClassName?: string; children: ReactNode }) {
  return (
    <li className={cn("flex items-center gap-2", itemClassName)}>
      <span aria-hidden className={cn("size-3.5 rounded-xs", className)} />
      {children}
    </li>
  );
}

/**
 * One person's day as a column of cards (the phone's block view). Each card
 * carries the block colors of the grid, so the legend still applies, and opens
 * the same panel the grid does. On today a "Now" rule sits before the first
 * appointment still to start.
 */
function BlockList({
  className,
  rows,
  blocks,
  loaded,
  selectedId,
  onSelect,
  onSelectBlock,
  timezone,
  nowAt,
  past,
}: {
  className?: string;
  rows: StaffAppointment[];
  /** Blocked-out time, listed among the appointments in time order. */
  blocks: TimeBlock[];
  loaded: boolean;
  selectedId: string | null;
  onSelect: (a: StaffAppointment) => void;
  onSelectBlock: (b: TimeBlock) => void;
  timezone: string;
  /** The clock, on today only. */
  nowAt: Date | null;
  past: boolean;
}) {
  const f = useFormat();
  const t = useTranslations("schedule");
  const sorted: ({ kind: "appt"; a: StaffAppointment; startAt: string } | { kind: "block"; b: TimeBlock; startAt: string })[] = [
    ...rows.map((a) => ({ kind: "appt" as const, a, startAt: a.startAt })),
    ...blocks.map((b) => ({ kind: "block" as const, b, startAt: b.startAt })),
  ].sort((x, y) => x.startAt.localeCompare(y.startAt));
  const nowIndex = nowAt ? sorted.findIndex((x) => new Date(x.startAt) >= nowAt) : -1;

  if (loaded && sorted.length === 0) {
    return (
      <div data-component="BlockListEmpty" className={cn("grid justify-items-center gap-4 rounded-lg bg-card px-6 py-8 text-center shadow-[inset_0_0_0_1px_var(--border)]", className)}>
        <Image src="/images/mona-binoculars.png" alt="" width={538} height={720} className="h-auto w-[110px]" />
        <p className="rounded-2xl bg-butter px-5 py-3 text-sm font-medium">{past ? t("blocks.emptyPast") : t("blocks.emptyFuture")}</p>
      </div>
    );
  }

  const nowRule = (
    <li key="now" aria-hidden className="flex items-center gap-2 text-xs font-medium">
      <span className="size-2.5 rounded-full bg-foreground" />
      {t("blocks.now")}
      <span className="h-0.5 flex-1 bg-foreground" />
    </li>
  );

  return (
    <ol data-component="BlockList" aria-label={t("blocks.label")} className={cn("grid gap-2", className)}>
      {sorted.map((item, i) => {
        if (item.kind === "block") {
          const b = item.b;
          const from = utcToLocal(new Date(b.startAt), timezone).minutes;
          const to = utcToLocal(new Date(b.endAt), timezone).minutes;
          return [
            i === nowIndex && nowRule,
            <li key={b.id}>
              <button
                type="button"
                data-component="TimeBlockRow"
                aria-label={t("timeBlock.gridLabel", { from: f.minutes(from), to: f.minutes(to), note: b.note ?? "" })}
                onClick={() => onSelectBlock(b)}
                className={cn(
                  "grid w-full grid-cols-[4.5rem_minmax(0,1fr)] gap-3 rounded-lg bg-card p-3 text-left text-body transition-shadow outline-none shadow-[inset_0_0_0_1px_var(--input)] hover:shadow-[inset_0_0_0_1.5px_var(--foreground)] focus-visible:ring-3 focus-visible:ring-ring",
                  selectedId === b.id && "shadow-[inset_0_0_0_2px_var(--foreground)]",
                )}
                style={{ backgroundImage: BLOCK_STRIPES }}
              >
                <span className="grid content-start gap-0.5 tabular-nums">
                  <span className="text-sm font-semibold whitespace-nowrap text-foreground">{f.minutes(from)}</span>
                  <span className="text-xs whitespace-nowrap">{f.minutes(to)}</span>
                </span>
                <span className="grid min-w-0 content-start gap-1">
                  <span className="text-base leading-tight font-medium text-foreground">{t("timeBlock.blocked")}</span>
                  {b.note && <span className="truncate text-sm leading-tight">{b.note}</span>}
                </span>
              </button>
            </li>,
          ];
        }
        const a = item.a;
        const start = utcToLocal(new Date(a.startAt), timezone).minutes;
        const end = start + a.durationMin;
        return [
          i === nowIndex && nowRule,
          <li key={a.id}>
            <button
              type="button"
              aria-label={`${t("grid.block", {
                status: f.status(a.status),
                client: a.customer.name,
                service: a.serviceName,
                start: f.minutes(start),
                end: f.minutes(end),
                source: a.source === "ONLINE" ? t("grid.sourceOnline") : t("grid.sourceStaff"),
              })}${a.deposit?.status === "PAID" ? ` ${t("grid.depositPaid")}` : ""}`}
              onClick={() => onSelect(a)}
              className={cn(
                "grid w-full grid-cols-[4.5rem_minmax(0,1fr)] gap-3 rounded-lg p-3 text-left transition-shadow outline-none hover:shadow-[inset_0_0_0_1.5px_var(--foreground)] focus-visible:ring-3 focus-visible:ring-ring",
                blockTone(a),
                selectedId === a.id && "shadow-[inset_0_0_0_2px_var(--foreground)]",
              )}
            >
              <span className="grid content-start gap-0.5 tabular-nums">
                <span className="text-sm font-semibold whitespace-nowrap">{f.minutes(start)}</span>
                <span className="text-xs whitespace-nowrap text-body">{f.minutes(end)}</span>
              </span>
              <span className="grid min-w-0 content-start gap-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="who truncate text-base leading-tight font-medium">{a.customer.name}</span>
                  {a.deposit?.status === "PAID" && <CircleDollarSign aria-hidden className="size-3.5 shrink-0" />}
                </span>
                <span className="what truncate text-sm leading-tight text-body">{a.serviceName}</span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-body">
                  <span className="tabular-nums">
                    {f.duration(a.durationMin)}
                    {a.bufferMin > 0 && a.status !== "CANCELLED" ? ` ${t("panel.buffer", { duration: f.duration(a.bufferMin) })}` : ""}
                  </span>
                  <span className="inline-flex h-5 items-center rounded-full bg-card/70 px-2 font-medium shadow-[inset_0_0_0_1px_var(--border)]">
                    {f.status(a.status)}
                  </span>
                </span>
              </span>
            </button>
          </li>,
        ];
      })}
      {nowAt && nowIndex === -1 && sorted.length > 0 && nowRule}
    </ol>
  );
}

function UpNextTable({
  rows,
  nameOf,
  onSelect,
  timezone,
  showDesigner,
}: {
  rows: StaffAppointment[];
  nameOf: (designerId: string) => string;
  onSelect: (a: StaffAppointment) => void;
  timezone: string;
  showDesigner: boolean;
}) {
  const f = useFormat();
  const t = useTranslations("schedule.upNext");
  const th = "px-3 pb-3 text-left text-sm font-medium whitespace-nowrap text-muted-foreground";
  const td = "border-t border-border px-3 py-3 align-middle";
  return (
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr>
          <th className={th}>{t("time")}</th>
          <th className={th}>{t("client")}</th>
          <th className={th}>{t("service")}</th>
          {showDesigner && <th className={cn(th, "hidden sm:table-cell")}>{t("designer")}</th>}
          <th className={cn(th, "text-right")}>{t("length")}</th>
          <th className={th}>{t("status")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((a) => (
          <tr key={a.id}>
            <td className={cn(td, "font-medium whitespace-nowrap tabular-nums")}>{f.inTz(a.startAt, timezone, "time")}</td>
            <td className={td}>
              <button type="button" className={cn(textLink, "text-left")} onClick={() => onSelect(a)}>
                {a.customer.name}
              </button>
            </td>
            <td className={td}>{a.serviceName}</td>
            {showDesigner && <td className={cn(td, "hidden sm:table-cell")}>{nameOf(a.designerId)}</td>}
            <td className={cn(td, "text-right whitespace-nowrap tabular-nums")}>{f.duration(a.durationMin)}</td>
            <td className={td}>
              <span
                className={cn(
                  "inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium whitespace-nowrap",
                  a.status === "COMPLETED" ? "bg-surface-muted" : a.source === "ONLINE" ? "bg-lavender" : "bg-butter shadow-[inset_0_0_0_1px_var(--border)]",
                )}
              >
                {f.status(a.status)}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The price of one appointment and why it changed. Used while the service is
 * under way (from its start time), so whoever does the work can write down an
 * upsell or a longer service for whoever takes the money, and afterwards to
 * correct the record. Empty, or the listed price, stores null: "the listed
 * price". A different price needs a note saying what changed.
 */
function PriceEditor({
  appt,
  saving,
  during,
  onSave,
}: {
  appt: StaffAppointment;
  saving: boolean;
  /** The service is under way rather than completed: says so in the hint. */
  during: boolean;
  onSave: (cents: number | null, note: string | null) => void;
}) {
  const t = useTranslations("schedule.panel");
  const f = useFormat();
  const [value, setValue] = useState(() => centsToInput(appt.finalPriceCents ?? appt.priceCents));
  const [note, setNote] = useState(appt.priceNote ?? "");
  const parsed = parseDollars(value);
  const next = parsed === appt.priceCents ? null : parsed;
  // Back at the listed price there is nothing to explain, so no note is sent
  // (the API clears it too).
  const noteText = next === null ? null : note.trim() || null;
  const needsNote = next !== null && next !== undefined && noteText === null;
  const unchanged = next === appt.finalPriceCents && noteText === appt.priceNote;

  return (
    <div data-component="PriceEditor" className="grid gap-1.5">
      <Label htmlFor="appt-price">{during ? t("price.label") : t("finalPrice")}</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input id="appt-price" className="h-10 w-24" inputMode="decimal" placeholder={centsToInput(appt.priceCents)} value={value} onChange={(e) => setValue(e.target.value)} />
        <Input
          aria-label={t("price.noteLabel")}
          className="h-10 min-w-0 flex-1 basis-40"
          maxLength={PRICE_NOTE_MAX}
          placeholder={t("price.notePlaceholder")}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <Button size="sm" className="h-10 px-4" disabled={saving || parsed === undefined || needsNote || unchanged} onClick={() => next !== undefined && onSave(next, noteText)}>
          {t("save")}
        </Button>
      </div>
      <p className={cn("text-xs", parsed === undefined ? "text-destructive" : "text-muted-foreground")}>
        {parsed === undefined
          ? t("enterAmount")
          : needsNote
            ? t("price.noteRequired")
            : during
              ? t("price.duringHint", { price: f.servicePrice(appt.priceCents, appt.priceFrom) })
              : t(appt.priceFrom ? "finalPriceListedFrom" : "finalPriceListed", { price: f.cents(appt.priceCents) })}
      </p>
    </div>
  );
}

/** Records or corrects the tip on an appointment that is already complete. */
function TipEditor({
  tipCents,
  priceCents,
  saving,
  onSave,
}: {
  tipCents: number | null;
  priceCents: number;
  saving: boolean;
  onSave: (cents: number | null) => void;
}) {
  const t = useTranslations("schedule.panel");
  const [value, setValue] = useState(() => centsToInput(tipCents));
  const parsed = parseDollars(value);
  const pct = tipCents !== null && priceCents > 0 ? Math.round((tipCents / priceCents) * 1000) / 10 : null;

  return (
    <div className="grid gap-1.5">
      <Label htmlFor="appt-tip-saved">{t("tip")}</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          id="appt-tip-saved"
          className="h-8 w-24"
          inputMode="decimal"
          placeholder="$0.00"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        {TIP_PERCENTS.map((percent) => (
          <Button
            key={percent}
            size="xs"
            variant="outline"
            onClick={() => setValue(centsToInput(Math.round((priceCents * percent) / 100)))}
          >
            {percent}%
          </Button>
        ))}
        <Button
          size="xs"
          disabled={saving || parsed === undefined || parsed === tipCents}
          onClick={() => parsed !== undefined && onSave(parsed)}
        >
          {t("save")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {parsed === undefined ? t("tipInvalid") : pct !== null ? t("tipPct", { pct }) : t("tipNotRecorded")}
      </p>
    </div>
  );
}

function AppointmentPanel({
  appt,
  date,
  now,
  canEdit,
  onChanged,
  onClose,
}: {
  appt: StaffAppointment;
  date: string;
  /** Ticks with the calendar, so the timed gates open without a reload. */
  now: Date;
  canEdit: boolean;
  onChanged: (a: StaffAppointment) => void;
  onClose: () => void;
}) {
  const f = useFormat();
  const t = useTranslations("schedule.panel");
  const { salon, members, isManager } = useSalon();
  /** Late cancellation only: keep a paid deposit instead of refunding it. */
  const [keepDeposit, setKeepDeposit] = useState(false);
  const [confirmNoShow, setConfirmNoShow] = useState(false);
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  /**
   * While one of the three confirmation steps is open it is the whole panel's
   * business: notes, rescheduling and the other actions step aside, so the
   * only buttons on screen are that step's own pair.
   */
  const confirming = confirmComplete || confirmNoShow || confirmCancel;
  /** The open confirmation step, whose question takes focus, and the panel, which takes it back after Back. */
  const confirmStep = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const step = confirmComplete ? "complete" : confirmNoShow ? "noShow" : confirmCancel ? "cancel" : null;
  const lastStep = useRef(step);
  useEffect(() => {
    if (lastStep.current === step) return;
    lastStep.current = step;
    // The question, not the Yes button under it: a second Enter must not confirm a no-show or a cancellation.
    const question = step ? confirmStep.current?.querySelector<HTMLElement>("p") : panel.current && focusTarget(panel.current);
    if (!question) return;
    if (!question.hasAttribute("tabindex")) question.setAttribute("tabindex", "-1");
    question.focus();
  }, [step]);
  /** Chosen in the confirm step; null means nobody recorded how they paid. */
  const [payment, setPayment] = useState<PaymentMethod | null>(null);
  /**
   * What they were charged. Set when the complete step opens, from the price
   * changed during the service if there was one, else the listed price.
   */
  const [finalPrice, setFinalPrice] = useState(() => centsToInput(appt.finalPriceCents ?? appt.priceCents));
  /** Why the price differs from the listed one; required whenever it does. */
  const [finalNote, setFinalNote] = useState(appt.priceNote ?? "");
  // A proposed new time, not a readout of the current one — the header already
  // shows that — so snapping an off-grid appointment to the nearest quarter is
  // honest rather than misleading.
  const [moveMinutes, setMoveMinutes] = useState(() => {
    const m = utcToLocal(new Date(appt.startAt), salon.timezone).minutes;
    return Math.min(1425, Math.round(m / 15) * 15);
  });
  const [notes, setNotes] = useState(appt.internalNotes ?? "");

  const update = useMutation({
    mutationFn: (json: Record<string, unknown>) =>
      api<StaffAppointment>(`/salons/${salon.id}/appointments/${appt.id}`, { method: "PATCH", json }),
    onSuccess: onChanged,
  });

  const open = appt.status === "CONFIRMED" || appt.status === "PENDING";
  const designer = members.find((m) => m.id === appt.designerId)?.displayName;

  /**
   * Where this appointment could actually go on the shown day. Staff mode, so
   * no lead time — but still no past, no closed hours and no clashes. It
   * excludes itself, or it would always be its own obstacle.
   */
  const reschedule = useQuery({
    queryKey: [...salonKeys.salon(salon.id), "reschedule", appt.id, date],
    queryFn: () =>
      api<AvailabilityResponse>(
        `/salons/${salon.id}/availability?designerId=${appt.designerId}&serviceId=${appt.serviceId}&from=${date}&days=1&excludeAppointmentId=${appt.id}`,
      ),
    enabled: open && canEdit && Boolean(appt.serviceId),
  });
  /**
   * A deleted service leaves nothing to measure, so fall back to every hour
   * and say the times were not checked rather than offering none.
   */
  const timesChecked = Boolean(appt.serviceId);
  const openStarts = (reschedule.data?.days[0]?.slots ?? []).map((slot) => slot.startMinutes).filter(isQuarter);
  const openHours = timesChecked
    ? [...new Set(openStarts.map((m) => Math.floor(m / 60)))]
    : HOURS_OF_DAY;
  const minutesInHour = (hour: number) =>
    timesChecked ? openStarts.filter((m) => Math.floor(m / 60) === hour).map((m) => m % 60) : RESCHEDULE_MINUTES;
  /**
   * The stored choice only counts while it is still on offer — slots move as
   * the day fills up and the clock passes. Deriving it beats syncing state.
   */
  const chosen = !timesChecked || openStarts.includes(moveMinutes) ? moveMinutes : (openStarts[0] ?? null);
  const nothingOpen = timesChecked && reschedule.isSuccess && openStarts.length === 0;
  /** null or undefined (not an amount) fall back to the listed price wherever a number is needed. */
  const finalCents = parseDollars(finalPrice);
  const chargedCents = finalCents ?? appt.priceCents;
  /** null: the listed price (or an emptied field), which needs no note. */
  const chargedDiffers = finalCents !== undefined && finalCents !== null && finalCents !== appt.priceCents;
  const finalNoteText = chargedDiffers ? finalNote.trim() || null : null;
  const finalNeedsNote = chargedDiffers && finalNoteText === null;
  // Someone ten minutes late is late, not absent. The API enforces the same gate.
  const markableFrom = noShowMarkableFrom(appt.startAt);
  const canNoShow = now >= markableFrom;
  // Nor can a service be finished before it starts. Same gate in the API.
  const completeFrom = completableFrom(appt.startAt);
  const canComplete = now >= completeFrom;

  return (
    <Card ref={panel} className="rounded-2xl bg-card ring-border">
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div>
          <CardTitle role="heading" aria-level={2} className="flex flex-wrap items-center gap-2 font-display text-[22px] leading-tight font-medium tracking-[-0.01em]">
            {appt.customer.name}
            <Badge variant={open ? "default" : "outline"}>{f.status(appt.status)}</Badge>
          </CardTitle>
          <CardDescription>
            {t("summary", { service: appt.serviceName, price: appt.finalPriceCents !== null ? f.cents(appt.finalPriceCents) : f.servicePrice(appt.priceCents, appt.priceFrom), designer: designer ?? "" })}
            <br />
            {f.inTz(appt.startAt, salon.timezone)} – {f.inTz(appt.endAt, salon.timezone, "time")}
            {appt.bufferMin ? ` ${t("buffer", { duration: f.duration(appt.bufferMin) })}` : ""}
          </CardDescription>
        </div>
        <Button size="xs" variant="ghost" onClick={onClose}>
          {t("close")}
        </Button>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {(appt.customer.email || appt.customer.phone) && (
          <p className="text-muted-foreground">{[appt.customer.email, appt.customer.phone].filter(Boolean).join(" · ")}</p>
        )}
        {appt.notes && (
          <p>
            <span className="text-muted-foreground">{t("customerNote")}</span> {appt.notes}
          </p>
        )}
        {appt.priceNote && (
          <p data-component="PriceNote">
            <span className="text-muted-foreground">{t("price.noteShown", { price: f.cents(appt.finalPriceCents ?? appt.priceCents) })}</span> {appt.priceNote}
          </p>
        )}
        {appt.cancelReason && <p className="text-muted-foreground">{t("cancelledReason", { reason: appt.cancelReason })}</p>}
        <p className="text-xs text-muted-foreground">{appt.source === "ONLINE" ? t("bookedOnline") : t("bookedStaff")}</p>
        <DepositSection appt={appt} now={now} canEdit={canEdit} isManager={isManager} onChanged={onChanged} />

        {canEdit && (
          <>
            <div className={cn("grid gap-1.5", confirming && "hidden")}>
              <Label htmlFor="appt-notes">{t("internalNotes")}</Label>
              <Input id="appt-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
              <Button
                size="xs"
                variant="outline"
                className="justify-self-start"
                disabled={update.isPending}
                onClick={() => update.mutate({ internalNotes: notes || null })}
              >
                {t("saveNotes")}
              </Button>
            </div>

            {open && (
              <>
                <div className={cn("grid gap-1.5 border-t pt-4", confirming && "hidden")}>
                  <Label htmlFor="appt-move-hour">{t("moveTo")}</Label>
                  {reschedule.isPending && timesChecked && (
                    <p className="text-xs text-muted-foreground">{t("findingTimes")}</p>
                  )}
                  {nothingOpen && (
                    <p className="text-xs text-muted-foreground">{t("nothingFits", { service: appt.serviceName })}</p>
                  )}
                  {chosen !== null && !nothingOpen && !(reschedule.isPending && timesChecked) && (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          id="appt-move-hour"
                          className={pillSelectSm}
                          value={Math.floor(chosen / 60)}
                          onChange={(e) => {
                            const hour = Number(e.target.value);
                            const options = minutesInHour(hour);
                            const keep = options.includes(chosen % 60) ? chosen % 60 : (options[0] ?? 0);
                            setMoveMinutes(hour * 60 + keep);
                          }}
                        >
                          {openHours.map((hour) => (
                            <option key={hour} value={hour}>
                              {f.hour(hour * 60)}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={t("minutesPast")}
                          className={pillSelectSm}
                          value={chosen % 60}
                          onChange={(e) => setMoveMinutes(Math.floor(chosen / 60) * 60 + Number(e.target.value))}
                        >
                          {minutesInHour(Math.floor(chosen / 60)).map((minute) => (
                            <option key={minute} value={minute}>
                              {String(minute).padStart(2, "0")}
                            </option>
                          ))}
                        </select>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-10 px-4"
                          disabled={update.isPending}
                          onClick={() =>
                            update.mutate({ startAt: localToUtc(date, chosen, salon.timezone).toISOString() })
                          }
                        >
                          {t("reschedule")}
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {timesChecked ? t("onlyOpen") : t("serviceRemoved")}
                      </p>
                    </>
                  )}
                </div>
                {/* Once the service has started, whoever is doing it can change the price
                    (an added treatment, longer hair) with a note for whoever takes payment. */}
                {canComplete && !confirming && (
                  <div className="border-t pt-4">
                    <PriceEditor
                      key={`during-${appt.finalPriceCents}-${appt.priceNote}`}
                      appt={appt}
                      during
                      saving={update.isPending}
                      onSave={(cents, note) => update.mutate({ finalPriceCents: cents, priceNote: note })}
                    />
                  </div>
                )}
                <div className="grid gap-2 border-t pt-4">
                  {/* The three final actions, one under the other at the height of
                      the reschedule controls. Each opens its own confirmation step. */}
                  {!confirming && (
                    <div data-component="AppointmentActions" className="grid gap-2">
                      <Button size="sm" className="h-10 w-full" disabled={!canComplete || update.isPending}
                        onClick={() => {
                          setFinalPrice(centsToInput(appt.finalPriceCents ?? appt.priceCents));
                          setFinalNote(appt.priceNote ?? "");
                          setConfirmComplete(true);
                        }}
                      >
                        {t("complete")}
                      </Button>
                      {!canComplete && (
                        <p className="text-xs text-muted-foreground">
                          {t("completeFrom", { time: f.inTz(completeFrom, salon.timezone, "time") })}
                        </p>
                      )}
                      <Button size="sm" variant="outline" className="h-10 w-full" disabled={!canNoShow || update.isPending} onClick={() => setConfirmNoShow(true)}>
                        {t("noShow")}
                      </Button>
                      {!canNoShow && (
                        <p className="text-xs text-muted-foreground">
                          {t("noShowFrom", { time: f.inTz(markableFrom, salon.timezone, "time"), grace: NO_SHOW_GRACE_MIN })}
                        </p>
                      )}
                      <Button size="sm" variant="destructive" className="h-10 w-full" disabled={update.isPending} onClick={() => setConfirmCancel(true)}>
                        {t("cancel")}
                      </Button>
                    </div>
                  )}
                  {confirmComplete && (
                    <div ref={confirmStep} data-component="ConfirmComplete" className="grid gap-3 rounded-lg bg-lavender p-3">
                      <p className="text-xs">{t("confirmComplete", { client: appt.customer.name, service: appt.serviceName })}</p>
                      {appt.deposit?.status === "PAID" && (
                        <p className="text-xs font-medium">
                          {t("deposit.toCollect", { deposit: f.cents(appt.deposit.cents), rest: f.cents(Math.max(0, chargedCents - appt.deposit.cents)) })}
                        </p>
                      )}
                      <div className="grid gap-1.5">
                        <Label htmlFor="appt-final" className="text-xs font-normal text-muted-foreground">
                          {t("finalPrice")}
                        </Label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Input id="appt-final" className="h-8 w-24 bg-card" inputMode="decimal" value={finalPrice} onChange={(e) => setFinalPrice(e.target.value)} />
                          {chargedDiffers && (
                            <Input
                              aria-label={t("price.noteLabel")}
                              className="h-8 min-w-0 flex-1 basis-40 bg-card"
                              maxLength={PRICE_NOTE_MAX}
                              placeholder={t("price.notePlaceholder")}
                              value={finalNote}
                              onChange={(e) => setFinalNote(e.target.value)}
                            />
                          )}
                        </div>
                        <p className={cn("text-xs", finalCents === undefined ? "text-destructive" : "text-muted-foreground")}>
                          {finalCents === undefined
                            ? t("enterAmount")
                            : finalNeedsNote
                              ? t("price.noteRequired")
                              : t(appt.priceFrom ? "finalPriceListedFrom" : "finalPriceListed", { price: f.cents(appt.priceCents) })}
                        </p>
                      </div>
                      <div className="grid gap-1.5">
                        <p className="text-xs text-muted-foreground">{t("howPaid")}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {PAYMENT_METHODS.map((method) => (
                            <Button
                              key={method}
                              size="xs"
                              variant={payment === method ? "default" : "outline"}
                              aria-pressed={payment === method}
                              onClick={() => setPayment(payment === method ? null : method)}
                            >
                              {f.payment(method)}
                            </Button>
                          ))}
                        </div>
                      </div>
                      {/* No tip here: whoever does the work is usually not who takes the
                          money, and asking them about their own tip is awkward. It is
                          recorded once the appointment is complete (TipEditor). */}
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          className="h-10 px-4"
                          disabled={update.isPending || finalCents === undefined || finalNeedsNote}
                          onClick={() => {
                            setConfirmComplete(false);
                            // The listed price, or an emptied field, is "nothing different was charged",
                            // and then a note from an earlier change no longer applies.
                            const charged = chargedDiffers ? finalCents : null;
                            update.mutate({ status: "COMPLETED", paymentMethod: payment, finalPriceCents: charged, priceNote: finalNoteText });
                          }}
                        >
                          {t("yesComplete")}
                        </Button>
                        <Button size="sm" variant="ghost" className="h-10 px-4" onClick={() => setConfirmComplete(false)}>
                          {t("notYet")}
                        </Button>
                      </div>
                    </div>
                  )}
                  {confirmNoShow && (
                    <div ref={confirmStep} data-component="ConfirmNoShow" className="grid gap-2 rounded-lg bg-destructive/10 p-3">
                      <p className="text-xs">{t("confirmNoShow", { client: appt.customer.name })}</p>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          className="h-10 px-4"
                          disabled={update.isPending}
                          onClick={() => {
                            setConfirmNoShow(false);
                            update.mutate({ status: "NO_SHOW" });
                          }}
                        >
                          {t("yesNoShow")}
                        </Button>
                        <Button size="sm" variant="ghost" className="h-10 px-4" onClick={() => setConfirmNoShow(false)}>
                          {t("back")}
                        </Button>
                      </div>
                    </div>
                  )}
                  {confirmCancel && (
                    <div ref={confirmStep} data-component="ConfirmCancel" className="grid gap-3 rounded-lg bg-destructive/10 p-3">
                      {/* The question names what happens to a paid deposit, so it follows the keep box below. */}
                      <p className="text-xs">
                        {appt.deposit?.status !== "PAID"
                          ? t("cancelConfirm")
                          : keepDeposit
                            ? t("deposit.cancelKeepConfirm", { amount: f.cents(appt.deposit.cents) })
                            : t("deposit.cancelRefundConfirm", { amount: f.cents(appt.deposit.cents) })}
                      </p>
                      {appt.deposit?.status === "PAID" &&
                        (now >= new Date(appt.cancelWindowStartsAt) ? (
                          <label className="flex items-start gap-2 text-xs">
                            <input type="checkbox" className="mt-0.5" checked={keepDeposit} onChange={(e) => setKeepDeposit(e.target.checked)} />
                            <span>{t("deposit.keepLate", { amount: f.cents(appt.deposit.cents) })}</span>
                          </label>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            {t("deposit.refundOnCancel", { amount: f.cents(appt.deposit.cents), time: f.inTz(appt.cancelWindowStartsAt, salon.timezone) })}
                          </p>
                        ))}
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          className="h-10 px-4"
                          disabled={update.isPending}
                          onClick={() => {
                            setConfirmCancel(false);
                            const keep = appt.deposit?.status === "PAID" && keepDeposit;
                            update.mutate({ status: "CANCELLED", ...(keep ? { keepDeposit: true } : {}) });
                          }}
                        >
                          {t("yesCancel")}
                        </Button>
                        <Button size="sm" variant="ghost" className="h-10 px-4" onClick={() => setConfirmCancel(false)}>
                          {t("back")}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {appt.status === "COMPLETED" && (
              <div className="grid gap-3 border-t pt-4">
                <div className="grid gap-1.5">
                  <Label>{t("payment")}</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {PAYMENT_METHODS.map((method) => (
                      <Button
                        key={method}
                        size="xs"
                        variant={appt.paymentMethod === method ? "default" : "outline"}
                        aria-pressed={appt.paymentMethod === method}
                        disabled={update.isPending}
                        onClick={() => update.mutate({ paymentMethod: appt.paymentMethod === method ? null : method })}
                      >
                        {f.payment(method)}
                      </Button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {appt.paymentMethod ? t("tapToClear") : t("paymentNotRecorded")}
                  </p>
                </div>
                <PriceEditor
                  // Remount on the saved values so the fields show what was stored.
                  key={`final-${appt.finalPriceCents}-${appt.priceNote}`}
                  appt={appt}
                  during={false}
                  saving={update.isPending}
                  onSave={(cents, note) => update.mutate({ finalPriceCents: cents, priceNote: note })}
                />
                <TipEditor
                  // Remount on the saved value so the field shows what was stored.
                  key={String(appt.tipCents)}
                  tipCents={appt.tipCents}
                  priceCents={appt.finalPriceCents ?? appt.priceCents}
                  saving={update.isPending}
                  onSave={(cents) => update.mutate({ tipCents: cents })}
                />
              </div>
            )}
            {appt.status === "NO_SHOW" && (
              <div className="grid gap-1.5 border-t pt-4">
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-self-start"
                  disabled={update.isPending}
                  onClick={() => update.mutate({ status: "CONFIRMED" })}
                >
                  {t("undoNoShow")}
                </Button>
                <p className="text-xs text-muted-foreground">{t("undoHint")}</p>
              </div>
            )}
            <FieldError message={update.error instanceof ApiError ? update.error.message : undefined} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The toolbar's date, in a box as wide as the widest date this language can
 * produce, so the DatePill around it keeps one size as the days go by and the
 * date picker beside it never moves. The candidates are stacked invisibly in
 * the same grid cell: for each month, the longest of days 22-28 (every
 * weekday, always two digits). Only the visible one is announced.
 */
function DateLabel({ date }: { date: string }) {
  const f = useFormat();
  const widest = useMemo(
    () =>
      Array.from({ length: 12 }, (_, m) =>
        Array.from({ length: 7 }, (_, i) => f.localDate(`2026-${String(m + 1).padStart(2, "0")}-${22 + i}`, "dayLong")).reduce((a, b) =>
          b.length > a.length ? b : a,
        ),
      ),
    [f],
  );
  // Phones get the short weekday and no reserved width: the long form's widest
  // date does not fit beside the arrows at 360-390px, and the pill spans the row there anyway.
  return (
    <span data-component="DateLabel" className="mx-1 grid min-w-0 flex-1 text-base md:mx-2 font-semibold whitespace-nowrap md:flex-none">
      <span aria-live="polite" className="truncate text-center [grid-area:1/1] md:hidden">
        {f.localDate(date, "dayMonth")}
      </span>
      <span aria-live="polite" className="text-center [grid-area:1/1] max-md:hidden">
        {f.localDate(date, "dayLong")}
      </span>
      {widest.map((text) => (
        <span key={text} aria-hidden className="invisible [grid-area:1/1] max-md:hidden">
          {text}
        </span>
      ))}
    </span>
  );
}

/**
 * The deposit on an appointment, for every staff member (it is not contact
 * data). Whoever can edit the appointment may email a request for one on an
 * upcoming booking; only a manager may refund, in two presses, because it is
 * the business's money. A deposit on a canceled or no-show booking that was
 * not refunded reads as kept.
 */
function DepositSection({
  appt,
  now,
  canEdit,
  isManager,
  onChanged,
}: {
  appt: StaffAppointment;
  now: Date;
  canEdit: boolean;
  isManager: boolean;
  onChanged: (a: StaffAppointment) => void;
}) {
  const f = useFormat();
  const t = useTranslations("schedule.panel.deposit");
  const { salon } = useSalon();
  const [amount, setAmount] = useState("");
  const [armed, setArmed] = useState(false);
  const [asking, setAsking] = useState(false);
  const dep = appt.deposit;
  const open = appt.status === "CONFIRMED" || appt.status === "PENDING";
  const upcoming = new Date(appt.startAt) > now;

  const request = useMutation({
    mutationFn: () => {
      const cents = amount.trim() ? Math.round(Number(amount) * 100) : undefined;
      return api<StaffAppointment>(`/salons/${salon.id}/appointments/${appt.id}/deposit/request`, {
        method: "POST",
        json: cents === undefined ? {} : { amountCents: cents },
      });
    },
    onSuccess: (a) => {
      setAsking(false);
      setAmount("");
      onChanged(a);
    },
  });
  const refund = useMutation({
    mutationFn: () => api<StaffAppointment>(`/salons/${salon.id}/appointments/${appt.id}/deposit/refund`, { method: "POST" }),
    onSuccess: (a) => {
      setArmed(false);
      onChanged(a);
    },
  });

  const kept = dep?.status === "PAID" && (appt.status === "CANCELLED" || appt.status === "NO_SHOW");
  const status = !dep
    ? null
    : kept
      ? t("kept", { amount: f.cents(dep.cents) })
      : dep.status === "PAID"
        ? t("paid", { amount: f.cents(dep.cents), date: dep.paidAt ? f.inTz(dep.paidAt, salon.timezone, "monthDay") : "" })
        : dep.status === "REFUNDED"
          ? t("refunded", { amount: f.cents(dep.cents) })
          : dep.status === "REQUESTED"
            ? t("requested", { amount: f.cents(dep.cents) })
            : t("awaiting", { amount: f.cents(dep.cents) });
  const canRequest = canEdit && open && upcoming && (!dep || dep.status === "REQUESTED" || dep.status === "REFUNDED");
  const canRefund = isManager && dep?.status === "PAID";
  if (!status && !canRequest) return null;

  return (
    <div data-component="DepositSection" className="grid gap-2 rounded-lg bg-muted p-3">
      {status && <p className="text-xs font-medium">{status}</p>}
      {canRefund &&
        (armed ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs">{t("refundConfirm", { amount: f.cents(dep!.cents), client: appt.customer.name })}</span>
            <Button size="xs" variant="destructive" disabled={refund.isPending} onClick={() => refund.mutate()}>
              {t("yesRefund")}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setArmed(false)}>
              {t("notNow")}
            </Button>
          </div>
        ) : (
          <Button size="xs" variant="outline" className="justify-self-start" onClick={() => setArmed(true)}>
            {t("refund")}
          </Button>
        ))}
      {canRequest &&
        (asking ? (
          <div className="grid gap-1.5">
            <Label htmlFor="deposit-amount" className="text-xs font-normal text-muted-foreground">
              {t("amountLabel")}
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id="deposit-amount"
                className="h-8 w-28"
                inputMode="decimal"
                placeholder={t("amountPlaceholder")}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              <Button size="xs" disabled={request.isPending || (amount.trim() !== "" && !(Number(amount) > 0))} onClick={() => request.mutate()}>
                {request.isPending ? t("sending") : t("send")}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setAsking(false)}>
                {t("notNow")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("requestHint")}</p>
          </div>
        ) : (
          <Button size="xs" variant="outline" className="justify-self-start" onClick={() => setAsking(true)}>
            {dep?.status === "REQUESTED" ? t("resend") : t("request")}
          </Button>
        ))}
      <FieldError message={(request.error ?? refund.error) instanceof ApiError ? (request.error ?? refund.error)!.message : undefined} />
    </div>
  );
}
