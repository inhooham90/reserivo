import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addDays, localToUtc, todayIn } from '@reserivo/shared';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AppointmentsService } from '../src/appointments/appointments.service.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { approveBusiness } from './business.js';

const LA = 'America/Los_Angeles';

/**
 * Keeping strangers from filling a calendar: email confirmation with release,
 * the per-client cap, the block list, and invitation-only booking. The bot
 * check (Turnstile) is off here because TURNSTILE_SECRET_KEY is unset in
 * tests, the same way billing is.
 */
describe('Booking protection (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const owner = { email: `bp-owner-${stamp}@test.local`, password: pw, name: 'Bea Owner' };

  let ownerToken = '';
  let stylistToken = '';
  let salonId = '';
  let slug = '';
  let designerId = '';
  let serviceId = '';
  let hour = 9;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  /** A fresh slot for every booking: one an hour from 9:00, three days out, then the next day. */
  const nextSlot = () => {
    const day = addDays(todayIn(LA), 3 + Math.floor((hour - 9) / 8));
    const at = localToUtc(day, (9 + ((hour - 9) % 8)) * 60, LA).toISOString();
    hour += 1;
    return at;
  };
  const book = (customer: { name: string; email: string; phone?: string }, extra: object = {}, token?: string) => {
    const req = api().post(`/public/salons/${slug}/appointments`);
    if (token) req.set(auth(token));
    return req.send({ designerId, serviceId, startAt: nextSlot(), customer: { phone: '212-555-0100', ...customer }, ...extra });
  };
  const guest = (label: string, phone?: string) => ({ name: label, email: `bp-${label}-${stamp}@test.local`, ...(phone ? { phone } : {}) });
  /** The link a guest was emailed, read off the notification the API emitted. */
  const capture = () => {
    const spy = vi.spyOn(app.get(NotificationsService), 'emit');
    return {
      linkFor(type: string, email: string) {
        const ev = spy.mock.calls.map((c) => c[0]).find((e) => e.type === type && e.to.email === email);
        spy.mockRestore();
        if (!ev || !('link' in ev.data)) throw new Error(`no ${type} email to ${email}`);
        return ev.data.link;
      },
    };
  };
  const tokenOf = (link: string) => new URL(link).pathname.split('/').pop()!;
  /** A guest booking and the token from its confirmation email. `sentTo` when the stored address differs in case from the typed one. */
  const bookPending = async (who: { name: string; email: string; phone?: string }, sentTo = who.email) => {
    const mail = capture();
    const res = await book(who).expect(201);
    return { id: res.body.id as string, token: tokenOf(mail.linkFor('appointment.confirm_request', sentTo)) };
  };
  const confirm = (token: string) => api().post('/public/appointments/confirm').send({ token });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    ownerToken = (await api().post('/auth/register').send(owner).expect(201)).body.accessToken;
    await approveBusiness(app, owner.email);
    slug = `bp-${stamp}`;
    salonId = (await api().post('/salons').set(auth(ownerToken)).send({ name: 'Guarded Studio', slug, timezone: LA }).expect(201)).body.id;
    designerId = (await api().get(`/salons/${salonId}/members`).set(auth(ownerToken)).expect(200)).body[0].id;

    await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ slotIntervalMin: 60 }).expect(200);
    const allWeek = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinutes: 540, endMinutes: 1020 }));
    await api().put(`/salons/${salonId}/hours/rules`).set(auth(ownerToken)).send({ rules: allWeek }).expect(200);
    await api().put(`/salons/${salonId}/members/${designerId}/availability/rules`).set(auth(ownerToken)).send({ rules: allWeek }).expect(200);
    serviceId = (
      await api().post(`/salons/${salonId}/services`).set(auth(ownerToken)).send({ designerId, name: 'Cut', priceCents: 5000, durationMin: 60 }).expect(201)
    ).body.id;

    // A team member who takes appointments but does not manage, made directly: invitations are tested elsewhere.
    const stylist = await api().post('/auth/register').send({ email: `bp-stylist-${stamp}@test.local`, password: pw, name: 'Sol Stylist' }).expect(201);
    stylistToken = stylist.body.accessToken;
    await prisma.salonMembership.create({ data: { salonId, userId: stylist.body.user.id, roles: ['DESIGNER'], displayName: 'Sol' } });
  });

  afterAll(async () => {
    await app.close();
  });

  // ---------- Email confirmation ----------

  it('holds a guest booking until the emailed link is clicked', async () => {
    const who = guest('confirm');
    const mail = capture();
    const res = await book(who).expect(201);
    expect(res.body).toMatchObject({ status: 'PENDING', confirmBy: expect.any(String) });

    const confirmed = await api().post('/public/appointments/confirm').send({ token: tokenOf(mail.linkFor('appointment.confirm_request', who.email)) }).expect(200);
    expect(confirmed.body.status).toBe('CONFIRMED');
  });

  it('releases an unconfirmed booking, and the late click says why', async () => {
    const who = guest('late');
    const mail = capture();
    const res = await book(who).expect(201);
    const token = tokenOf(mail.linkFor('appointment.confirm_request', who.email));

    // Put this booking's deadline in the past instead of waiting 30 minutes.
    // Never move the sweep's own clock forward here: the sweep covers the whole
    // database, and other specs running in parallel hold pending bookings too.
    await prisma.appointment.update({ where: { id: res.body.id }, data: { confirmBy: new Date(Date.now() - 60_000) } });
    await app.get(AppointmentsService).releaseUnconfirmed();
    const row = await prisma.appointment.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.status).toBe('CANCELLED');

    const late = await api().post('/public/appointments/confirm').send({ token }).expect(409);
    expect(late.body.message).toMatch(/wasn’t confirmed in time/);
  });

  it('confirms straight away for a signed-in account with a confirmed email', async () => {
    const reg = await api().post('/auth/register').send({ email: `bp-verified-${stamp}@test.local`, password: pw, name: 'Vera' }).expect(201);
    await prisma.user.update({ where: { id: reg.body.user.id }, data: { emailVerifiedAt: new Date() } });
    const login = await api().post('/auth/login').send({ email: `bp-verified-${stamp}@test.local`, password: pw }).expect(200);
    const res = await book({ name: 'Vera', email: `bp-verified-${stamp}@test.local` }, {}, login.body.accessToken).expect(201);
    expect(res.body).toMatchObject({ status: 'CONFIRMED', confirmBy: null });
  });

  it('refuses an unknown confirmation link', async () => {
    await api().post('/public/appointments/confirm').send({ token: 'x'.repeat(43) }).expect(404);
  });

  // ---------- Per-client cap ----------

  it('caps one client at 2 upcoming bookings by default, applied when the guest proves the inbox', async () => {
    const who = guest('cap');
    await confirm((await bookPending(who)).token).expect(200);
    // The same address in another case is the same person.
    await confirm((await bookPending({ ...who, email: who.email.toUpperCase() }, who.email)).token).expect(200);

    // A third is accepted like any guest booking; the cap answers at the click.
    const third = await bookPending(who);
    const refused = await confirm(third.token).expect(409);
    expect(refused.body.message).toMatch(/already have 2 upcoming bookings/);
    // The held slot is given back at once, not after 30 minutes.
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: third.id } })).status).toBe('CANCELLED');
  });

  it('gives a stranger the same answer whoever the email belongs to', async () => {
    // 'cap' now holds 2 confirmed bookings. Someone typing that address learns
    // nothing: same status, same shape as for an address nobody has used.
    const probe = await book(guest('cap')).expect(201);
    const fresh = await book(guest('never-seen')).expect(201);
    expect(probe.body.status).toBe('PENDING');
    expect(Object.keys(probe.body).sort()).toEqual(Object.keys(fresh.body).sort());
    // A typed phone number is never matched either.
    await book(guest('phone-probe', '555-019-7777')).expect(201);
    await book(guest('phone-probe-2', '555-019-7777')).expect(201);
    await book(guest('phone-probe-3', '555-019-7777')).expect(201);
  });

  it('applies the cap at once to an account, counting its unconfirmed holds, and never to staff bookings', async () => {
    const email = `bp-account-${stamp}@test.local`;
    const token = (await api().post('/auth/register').send({ email, password: pw, name: 'Acct' }).expect(201)).body.accessToken;
    await book({ name: 'Acct', email }, {}, token).expect(201);
    await book({ name: 'Acct', email }, {}, token).expect(201);
    const third = await book({ name: 'Acct', email }, {}, token).expect(409);
    expect(third.body.message).toMatch(/already have 2 upcoming bookings/);

    const customerId = (await prisma.customer.findFirstOrThrow({ where: { salonId, email } })).id;
    await api().post(`/salons/${salonId}/appointments`).set(auth(ownerToken)).send({ designerId, serviceId, startAt: nextSlot(), customerId }).expect(201);
  });

  it('lets the business raise or remove the cap', async () => {
    await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ maxUpcomingPerClient: null }).expect(200);
    await confirm((await bookPending(guest('cap'))).token).expect(200);
    await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ maxUpcomingPerClient: 2 }).expect(200);
  });

  // ---------- Block list ----------

  it('blocking cancels upcoming bookings and stops new ones at the confirmation click; only managers may', async () => {
    const who = guest('troll');
    const first = await bookPending(who);
    await confirm(first.token).expect(200);
    const customerId = (await prisma.customer.findFirstOrThrow({ where: { salonId, email: who.email } })).id;

    await api().post(`/salons/${salonId}/customers/${customerId}/block`).set(auth(stylistToken)).expect(403);
    const blocked = await api().post(`/salons/${salonId}/customers/${customerId}/block`).set(auth(ownerToken)).expect(200);
    expect(blocked.body.blockedAt).toEqual(expect.any(String));
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: first.id } })).status).toBe('CANCELLED');

    // Submitting looks like any other guest booking (no oracle); the click is refused and the slot released.
    const again = await bookPending(who);
    const refused = await confirm(again.token).expect(403);
    expect(refused.body.message).toMatch(/isn’t available for you here/);
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: again.id } })).status).toBe('CANCELLED');
    // A second click on the refused link stays refused.
    await confirm(again.token).expect(409);

    await api().delete(`/salons/${salonId}/customers/${customerId}/block`).set(auth(ownerToken)).expect(200);
    await confirm((await bookPending(who)).token).expect(200);
  });

  it('refuses a blocked account at once: it is only being told about itself', async () => {
    const email = `bp-blocked-acct-${stamp}@test.local`;
    const token = (await api().post('/auth/register').send({ email, password: pw, name: 'Blocked Acct' }).expect(201)).body.accessToken;
    await book({ name: 'Blocked Acct', email }, {}, token).expect(201);
    const customerId = (await prisma.customer.findFirstOrThrow({ where: { salonId, email } })).id;
    await api().post(`/salons/${salonId}/customers/${customerId}/block`).set(auth(ownerToken)).expect(200);
    await book({ name: 'Blocked Acct', email }, {}, token).expect(403);
  });

  it('does not let a guest rename a client the business already has', async () => {
    const who = guest('renamed');
    await book(who).expect(201);
    await book({ ...who, name: 'Someone Else' }).expect(201);
    const row = await prisma.customer.findFirstOrThrow({ where: { salonId, email: who.email } });
    expect(row.name).toBe('renamed');
  });

  // ---------- Invitation only ----------

  it('invitation-only hides times and refuses bookings without an invitation', async () => {
    await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ bookingMode: 'INVITE_ONLY' }).expect(200);
    const page = await api().get(`/salons/by-slug/${slug}`).expect(200);
    expect(page.body.bookingMode).toBe('INVITE_ONLY');

    const q = { designerId, serviceId, from: addDays(todayIn(LA), 3) };
    const looked = await api().get(`/public/salons/${slug}/availability`).query(q).expect(403);
    expect(looked.body.message).toMatch(/by invitation only/);
    await book(guest('uninvited')).expect(403);
  });

  it('a share link opens booking for anyone holding it, as an ordinary guest booking', async () => {
    const link = await api().post(`/salons/${salonId}/booking-invites`).set(auth(stylistToken)).send({ kind: 'LINK', label: 'Instagram' }).expect(201);
    expect(link.body).toMatchObject({ kind: 'LINK', state: 'active', maxUses: null, label: 'Instagram' });
    const invite = new URL(link.body.url).searchParams.get('invite')!;

    await api().get(`/public/salons/${slug}/invites/${invite}`).expect(200);
    await api().get(`/public/salons/${slug}/availability`).query({ designerId, serviceId, from: addDays(todayIn(LA), 3), invite }).expect(200);
    const res = await book(guest('linked'), { invite }).expect(201);
    expect(res.body.status).toBe('PENDING');

    await api().delete(`/salons/${salonId}/booking-invites/${link.body.id}`).set(auth(ownerToken)).expect(200);
    await book(guest('linked-late'), { invite }).expect(403);
  });

  it('a personal invitation is emailed, bound to its address, confirmed on arrival and used once', async () => {
    const email = `bp-invited-${stamp}@test.local`;
    const mail = capture();
    const created = await api().post(`/salons/${salonId}/booking-invites`).set(auth(ownerToken)).send({ kind: 'PERSONAL', email, name: 'Ivy' }).expect(201);
    expect(created.body).toMatchObject({ kind: 'PERSONAL', maxUses: 1, state: 'active', expiresAt: expect.any(String) });
    const invite = new URL(mail.linkFor('booking.invite', email)).searchParams.get('invite')!;

    const prefill = await api().get(`/public/salons/${slug}/invites/${invite}`).expect(200);
    expect(prefill.body).toEqual({ kind: 'PERSONAL', email, name: 'Ivy' });

    const wrong = await book(guest('not-ivy'), { invite }).expect(403);
    expect(wrong.body.message).toMatch(/different email address/);
    const res = await book({ name: 'Ivy', email }, { invite }).expect(201);
    expect(res.body).toMatchObject({ status: 'CONFIRMED', confirmBy: null });

    await book({ name: 'Ivy', email }, { invite }).expect(403);
    const listed = await api().get(`/salons/${salonId}/booking-invites`).set(auth(ownerToken)).expect(200);
    expect(listed.body.find((i: { id: string }) => i.id === created.body.id)).toMatchObject({ state: 'used', useCount: 1 });
  });

  it('keeps invited clients’ emails from team members who are not managers', async () => {
    const theirs = `bp-managers-client-${stamp}@test.local`;
    const mine = `bp-stylists-client-${stamp}@test.local`;
    const byOwner = await api().post(`/salons/${salonId}/booking-invites`).set(auth(ownerToken)).send({ kind: 'PERSONAL', email: theirs, name: 'Mona Regular' }).expect(201);
    const byStylist = await api().post(`/salons/${salonId}/booking-invites`).set(auth(stylistToken)).send({ kind: 'PERSONAL', email: mine }).expect(201);
    const link = await api().post(`/salons/${salonId}/booking-invites`).set(auth(ownerToken)).send({ kind: 'LINK', label: 'Shared' }).expect(201);

    // The team member sees their own personal invitation and the share links, and nothing of the manager's client.
    const seen = await api().get(`/salons/${salonId}/booking-invites`).set(auth(stylistToken)).expect(200);
    const ids = seen.body.map((i: { id: string }) => i.id);
    expect(ids).toContain(byStylist.body.id);
    expect(ids).toContain(link.body.id);
    expect(ids).not.toContain(byOwner.body.id);
    expect(JSON.stringify(seen.body)).not.toContain(theirs);
    expect(JSON.stringify(seen.body)).not.toContain('Mona Regular');

    // Nor can they turn off (and so read back) an invitation that is not theirs.
    await api().delete(`/salons/${salonId}/booking-invites/${byOwner.body.id}`).set(auth(stylistToken)).expect(404);
    await api().delete(`/salons/${salonId}/booking-invites/${link.body.id}`).set(auth(stylistToken)).expect(404);
    await api().delete(`/salons/${salonId}/booking-invites/${byStylist.body.id}`).set(auth(stylistToken)).expect(200);

    // The manager still sees and controls all of them.
    const all = await api().get(`/salons/${salonId}/booking-invites`).set(auth(ownerToken)).expect(200);
    expect(all.body.map((i: { id: string }) => i.id)).toEqual(expect.arrayContaining([byOwner.body.id, byStylist.body.id, link.body.id]));
    await api().delete(`/salons/${salonId}/booking-invites/${byOwner.body.id}`).set(auth(ownerToken)).expect(200);
  });

  it('an invitation from another business does not open this one', async () => {
    const otherSlug = `bp-other-${stamp}`;
    const otherId = (await api().post('/salons').set(auth(ownerToken)).send({ name: 'Other', slug: otherSlug, timezone: LA }).expect(201)).body.id;
    const link = await api().post(`/salons/${otherId}/booking-invites`).set(auth(ownerToken)).send({ kind: 'LINK' }).expect(201);
    const invite = new URL(link.body.url).searchParams.get('invite')!;
    await book(guest('cross'), { invite }).expect(403);
    await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ bookingMode: 'PUBLIC' }).expect(200);
  });
});
