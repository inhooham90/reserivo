import { afterEach, describe, expect, it, vi } from 'vitest';
import { scrubPersonal as scrub } from '@reserivo/shared';
import { configurePostHog, reportError, track } from './posthog.js';

describe('PostHog reporting', () => {
  afterEach(() => {
    configurePostHog(undefined, 'https://us.i.posthog.com', 'test');
    vi.unstubAllGlobals();
  });

  function capture() {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    return () => fetch.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));
  }

  it('scrubs email addresses and phone numbers out of error text', () => {
    expect(scrub('No customer jane.doe+x@example.co.uk for (201) 555-0134 or +1 212.555.0199')).toBe(
      'No customer [email] for [number] or [number]',
    );
    expect(scrub('timeout after 30000 ms on 2026-12-10')).toBe('timeout after 30000 ms on 2026-12-10');
  });

  it('sends nothing under NODE_ENV=test even with a key', () => {
    const sent = capture();
    configurePostHog('phc_x', 'https://us.i.posthog.com', 'test');
    track('signed_up', 'u1');
    reportError(new Error('boom'), { source: 'x' });
    expect(sent()).toEqual([]);
  });

  it('sends a guest event without creating a person', () => {
    const sent = capture();
    configurePostHog('phc_x', 'https://us.i.posthog.com/', 'production');
    track('appointment_booked', null, { source: 'ONLINE' });
    track('signed_up', 'u1');
    const [guest, user] = sent();
    expect(guest.properties.$process_person_profile).toBe(false);
    expect(guest.distinct_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(user.distinct_id).toBe('u1');
    expect(user.properties.$process_person_profile).toBeUndefined();
  });

  it('reports errors with scrubbed text and in-app frames, within a per-minute budget', () => {
    const sent = capture();
    configurePostHog('phc_x', 'https://us.i.posthog.com', 'production');
    for (let i = 0; i < 40; i++) reportError(new Error('no user a@b.com'), { source: 'api.request', userId: 'u1' });
    const events = sent();
    expect(events.length).toBeLessThanOrEqual(30);
    const [exc] = events[0].properties.$exception_list;
    expect(exc.value).toBe('no user [email]');
    expect(exc.stacktrace.frames.some((f: { in_app: boolean }) => f.in_app)).toBe(true);
  });
});
