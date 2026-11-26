import { z } from 'zod';

/*
 * Calendar sync, one way: we publish, the calendar app reads.
 *
 * A feed is a private iCalendar (RFC 5545) URL that someone pastes into
 * Google Calendar, Apple Calendar or Outlook once. The calendar app re-reads it
 * on its own schedule (Google: every several hours, which we cannot change),
 * so it suits a schedule, not a last-minute change. The single-appointment
 * "Add to Google Calendar" link and the .ics download are built in the browser
 * from the same `buildIcs`, so the two can never disagree about an event.
 */

/**
 * PERSONAL: the person's own bookings as a client, across every business.
 * MINE: the appointments they take at one business (needs DESIGNER).
 * BUSINESS: every appointment at one business (needs MANAGER).
 */
export const CALENDAR_FEED_KINDS = ['PERSONAL', 'MINE', 'BUSINESS'] as const;
export type CalendarFeedKind = (typeof CALENDAR_FEED_KINDS)[number];

/** How far back and ahead a feed reaches. A calendar shows history, but not forever. */
export const CALENDAR_FEED_PAST_DAYS = 90;
export const CALENDAR_FEED_FUTURE_DAYS = 400;

export const createCalendarFeedSchema = z
  .object({
    kind: z.enum(CALENDAR_FEED_KINDS),
    salonId: z.uuid().optional(),
  })
  .refine((v) => (v.kind === 'PERSONAL') === (v.salonId === undefined), {
    message: 'A business feed needs a business; a personal feed takes none',
    path: ['salonId'],
  });
export type CreateCalendarFeedInput = z.infer<typeof createCalendarFeedSchema>;

/** A feed as its owner sees it. The URL is not here: only its hash is stored. */
export interface CalendarFeed {
  id: string;
  kind: CalendarFeedKind;
  salonId: string | null;
  createdAt: string;
  /** When a calendar app last read it; null until the first read. The owner's proof it is working. */
  lastFetchedAt: string | null;
}

/** Returned once, when the link is made. Issuing again replaces it and the old URL stops working. */
export interface IssuedCalendarFeed {
  feed: CalendarFeed;
  url: string;
}

// ---------- iCalendar ----------

export interface IcsEvent {
  /** Stable across re-reads, so a calendar updates the event instead of duplicating it. */
  uid: string;
  start: Date;
  end: Date;
  summary: string;
  description?: string;
  location?: string;
  url?: string;
  /** PENDING appointments go out as TENTATIVE. */
  status?: 'CONFIRMED' | 'TENTATIVE';
  /** When the event last changed: DTSTAMP and LAST-MODIFIED. */
  updatedAt: Date;
}

/** `20261125T140000Z`. Every time we write is UTC, so no VTIMEZONE is needed. */
export function icsDate(at: Date): string {
  return at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** TEXT values escape backslash, semicolon, comma and newline (RFC 5545 §3.3.11). */
export function icsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

const encoder = new TextEncoder();

/**
 * Lines longer than 75 octets are folded: CRLF plus one space (§3.1).
 * Counted in UTF-8 bytes and split only between code points, so a Korean or
 * Chinese name never lands half a character on each line.
 */
export function foldLine(line: string): string {
  const out: string[] = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    // Continuation lines start with a space, which counts toward their 75.
    const limit = out.length === 0 ? 75 : 74;
    if (bytes + size > limit) {
      out.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.join('\r\n ');
}

export function buildIcs({ name, events }: { name: string; events: IcsEvent[] }): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Morrri//Appointments//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(name)}`,
    // Honoured by Apple and Outlook. Google ignores both and keeps its own pace.
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${icsDate(e.updatedAt)}`,
      `LAST-MODIFIED:${icsDate(e.updatedAt)}`,
      `DTSTART:${icsDate(e.start)}`,
      `DTEND:${icsDate(e.end)}`,
      `SUMMARY:${icsText(e.summary)}`,
    );
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
    if (e.location) lines.push(`LOCATION:${icsText(e.location)}`);
    if (e.url) lines.push(`URL:${e.url}`);
    lines.push(`STATUS:${e.status ?? 'CONFIRMED'}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

/** Google Calendar's "create event" page, prefilled. Adds one event; it does not stay in sync. */
export function googleCalendarEventUrl(e: Pick<IcsEvent, 'start' | 'end' | 'summary' | 'description' | 'location'>): string {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: e.summary,
    dates: `${icsDate(e.start)}/${icsDate(e.end)}`,
  });
  if (e.description) params.set('details', e.description);
  if (e.location) params.set('location', e.location);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/**
 * Opens Google Calendar's "add by URL" for a feed. Google wants the webcal
 * scheme here; it reads the feed over https all the same.
 */
export function googleCalendarSubscribeUrl(feedUrl: string): string {
  const webcal = feedUrl.replace(/^https?:\/\//, 'webcal://');
  return `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`;
}

/** The same feed for Apple Calendar and Outlook desktop, which open webcal links directly. */
export function webcalUrl(feedUrl: string): string {
  return feedUrl.replace(/^https?:\/\//, 'webcal://');
}
