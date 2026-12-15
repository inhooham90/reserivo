import { describe, expect, it } from 'vitest';
import { render } from './templates.js';

const to = { email: 'client@example.com', name: 'Casey' };
const visit = {
  appointmentId: 'a1',
  salonName: 'Glow Studio',
  designerName: 'Mara Lee',
  serviceName: 'Cut',
  startAt: '2026-12-12T18:00:00Z',
  endAt: '2026-12-12T19:00:00Z',
  timezone: 'America/Los_Angeles',
};
const web = 'https://morrri.com';

describe('booked and reminder emails', () => {
  it('carry the visit with one-tap directions, call and calendar when the business has them', () => {
    const mail = render({ type: 'appointment.booked', to, data: { ...visit, salonPhone: '(213) 555-0100', salonAddress: '123 Main St, Los Angeles, CA 90012' } }, web);
    for (const part of [mail.html, mail.text]) {
      expect(part).toContain('https://www.google.com/maps/search/?api=1&');
      expect(part).toContain('tel:2135550100');
      expect(part).toContain('https://calendar.google.com/calendar/render?action=TEMPLATE');
    }
    expect(mail.text).toContain('When: Saturday, December 12 at 10:00 AM PST');
  });

  it('offer no directions or call button for what the business has not filled in', () => {
    const mail = render({ type: 'appointment.booked', to, data: { ...visit, salonPhone: null, salonAddress: null } }, web);
    expect(mail.html).not.toContain('Get directions');
    expect(mail.html).not.toContain('tel:');
    expect(mail.html).toContain('Add to Google Calendar');
  });

  it('word the reminder heading for how far ahead it goes out', () => {
    const heading = (hoursBefore: number) =>
      render({ type: 'appointment.reminder', to, data: { ...visit, hoursBefore, link: `${web}/appointments` } }, web).html.match(/<h1[^>]*>([^<]*)</)![1];
    expect(heading(24)).toBe('Your appointment is tomorrow');
    expect(heading(72)).toBe('Your appointment is in 3 days');
    expect(heading(2)).toBe('Your appointment is in 2 hours');
    expect(heading(1)).toBe('Your appointment is in an hour');
  });
});

describe('team invitation email', () => {
  it('names who invited them, the business and the expiry, with the join link, escaped', () => {
    const mail = render(
      {
        type: 'team.invite',
        to: { email: 'new@example.com', name: 'there' },
        data: { salonName: 'Glow & <Co>', inviterName: 'Mara Lee', link: `${web}/invite/abc`, expiresAt: '2026-12-19T18:00:00Z', timezone: 'America/Los_Angeles' },
      },
      web,
    );
    expect(mail.subject).toBe('Mara Lee invited you to join Glow & <Co> on Morrri');
    expect(mail.text).toContain(`${web}/invite/abc`);
    expect(mail.text).toContain('until December 19');
    expect(mail.html).toContain('Join Glow &amp; &lt;Co&gt;');
    expect(mail.html).not.toContain('<Co>');
  });
});

describe('rescheduled emails', () => {
  const body = (changes: { timeChanged?: boolean; designerChanged?: boolean }) => render({ type: 'appointment.rescheduled', to, data: { ...visit, ...changes } }, web);

  it('say what changed: the time, the team member, or both', () => {
    expect(body({ timeChanged: true, designerChanged: false }).text).toContain('has a new time. ');
    const who = body({ timeChanged: false, designerChanged: true });
    expect(who.text).toContain('is now with Mara Lee, at the same time');
    expect(who.subject).not.toContain('New time');
    expect(body({ timeChanged: true, designerChanged: true }).text).toContain('has a new time and is now with Mara Lee');
  });
});
