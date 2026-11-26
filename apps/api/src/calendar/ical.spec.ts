import { buildIcs, foldLine, googleCalendarEventUrl, googleCalendarSubscribeUrl, icsDate, icsText } from '@reserivo/shared';
import { describe, expect, it } from 'vitest';

const bytes = (s: string) => new TextEncoder().encode(s).length;

describe('iCalendar output', () => {
  it('writes instants as UTC basic format', () => {
    expect(icsDate(new Date('2026-11-25T14:05:09.123Z'))).toBe('20261125T140509Z');
  });

  it('escapes the characters TEXT reserves', () => {
    expect(icsText('Cut, colour; a\\b\nnext')).toBe('Cut\\, colour\\; a\\\\b\\nnext');
  });

  it('folds at 75 octets without splitting a multi-byte character', () => {
    const line = `SUMMARY:${'미용실 예약 '.repeat(20)}`;
    const folded = foldLine(line);
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(bytes(part)).toBeLessThanOrEqual(75);
    // Unfolding (drop CRLF + one space) gives the original back.
    expect(folded.replace(/\r\n /g, '')).toBe(line);
  });

  it('leaves a short line alone', () => {
    expect(foldLine('VERSION:2.0')).toBe('VERSION:2.0');
  });

  it('builds a calendar with CRLF lines and one VEVENT per event', () => {
    const ics = buildIcs({
      name: 'Glow: my appointments',
      events: [
        {
          uid: 'a@morrri.com',
          start: new Date('2026-12-01T15:00:00Z'),
          end: new Date('2026-12-01T16:00:00Z'),
          updatedAt: new Date('2026-11-20T10:00:00Z'),
          summary: 'Ana · Cut',
          status: 'TENTATIVE',
        },
      ],
    });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).not.toMatch(/[^\r]\n/);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(ics).toContain('DTSTART:20261201T150000Z');
    expect(ics).toContain('STATUS:TENTATIVE');
    expect(ics).toContain('X-WR-CALNAME:Glow: my appointments');
  });

  it('prefills a Google event and subscribes over webcal', () => {
    const url = new URL(
      googleCalendarEventUrl({
        start: new Date('2026-12-01T15:00:00Z'),
        end: new Date('2026-12-01T16:00:00Z'),
        summary: 'Cut at Glow',
        location: '1 Main St',
      }),
    );
    expect(url.searchParams.get('dates')).toBe('20261201T150000Z/20261201T160000Z');
    expect(url.searchParams.get('location')).toBe('1 Main St');
    expect(googleCalendarSubscribeUrl('https://api.morrri.com/calendar/x.ics')).toBe(
      'https://calendar.google.com/calendar/render?cid=webcal%3A%2F%2Fapi.morrri.com%2Fcalendar%2Fx.ics',
    );
  });
});
