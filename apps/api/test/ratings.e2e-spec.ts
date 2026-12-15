import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  addDays,
  masterStars,
  localToUtc,
  RATING_COUNT_VISIBLE_FROM,
  todayIn,
} from '@reserivo/shared';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ReviewRequestsService } from '../src/ratings/review-requests.service.js';
import { approveBusiness } from './business.js';

const LA = 'America/Los_Angeles';

/** The same stars on all four parts. */
const four = (n: number) => ({ quality: n, friendliness: n, price: n, punctuality: n });

/**
 * Client ratings of designers.
 *
 * The scoring maths is pinned in src/ratings/rating.spec.ts; what matters here
 * is who is allowed to rate at all. A rating is a public number on someone's
 * livelihood, so the rule — you may rate a designer once they have finished a
 * service for you, and you get one voice — is checked end to end rather than
 * trusted to the service layer.
 */
describe('Designer ratings (e2e)', () => {
  let app: INestApplication;
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const owner = { email: `rate-owner-${stamp}@test.local`, password: pw, name: 'Ora Owner' };

  let ownerToken = '';
  let salonId = '';
  let slug = '';
  let designerId = '';
  let serviceId = '';

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const at = (date: string, minutes: number) => localToUtc(date, minutes, LA).toISOString();

  /** A signed-in client booking themselves, which is what links them to the salon's customer record. */
  const bookAsClient = async (token: string, name: string, email: string, date: string, minutes: number) => {
    const res = await api()
      .post(`/public/salons/${slug}/appointments`)
      .set(auth(token))
      .send({ designerId, serviceId, startAt: at(date, minutes), customer: { name, email, phone: '212-555-0100' } })
      .expect(201);
    return res.body.id as string;
  };

  /**
   * Walks an appointment into the past and marks it done. Public booking will
   * not create a past appointment and an appointment cannot be completed before
   * it starts, so this is the only honest way to produce a finished visit.
   */
  const completeIt = async (appointmentId: string) => {
    const yesterday = addDays(todayIn(LA), -1);
    await api()
      .patch(`/salons/${salonId}/appointments/${appointmentId}`)
      .set(auth(ownerToken))
      .send({ startAt: at(yesterday, 600) })
      .expect(200);
    await api()
      .patch(`/salons/${salonId}/appointments/${appointmentId}`)
      .set(auth(ownerToken))
      .send({ status: 'COMPLETED' })
      .expect(200);
  };

  /** Registers a client, books them a visit and completes it. Returns their token. */
  const clientWhoHasVisited = async (label: string, date: string, minutes: number) => {
    const email = `rate-${label}-${stamp}@test.local`;
    const token = (await api().post('/auth/register').send({ email, password: pw, name: label }).expect(201)).body
      .accessToken as string;
    const appointmentId = await bookAsClient(token, label, email, date, minutes);
    await completeIt(appointmentId);
    return token;
  };

  const publicDesigner = async () => {
    const res = await api().get(`/salons/by-slug/${slug}`).expect(200);
    return res.body.designers.find((d: { id: string }) => d.id === designerId) as {
      rating: { stars: number | null; count: number | null };
    };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();

    ownerToken = (await api().post('/auth/register').send(owner).expect(201)).body.accessToken;
    await approveBusiness(app, owner.email);
    slug = `ratings-${stamp}`;
    salonId = (
      await api().post('/salons').set(auth(ownerToken)).send({ name: 'Rated Salon', slug, timezone: LA }).expect(201)
    ).body.id;
    designerId = (await api().get(`/salons/${salonId}/members`).set(auth(ownerToken)).expect(200)).body[0].id;

    await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ slotIntervalMin: 60 }).expect(200);
    const allWeek = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinutes: 540, endMinutes: 1020 }));
    await api().put(`/salons/${salonId}/hours/rules`).set(auth(ownerToken)).send({ rules: allWeek }).expect(200);
    await api()
      .put(`/salons/${salonId}/members/${designerId}/availability/rules`)
      .set(auth(ownerToken))
      .send({ rules: allWeek })
      .expect(200);

    serviceId = (
      await api()
        .post(`/salons/${salonId}/services`)
        .set(auth(ownerToken))
        .send({ designerId, name: 'Cut', priceCents: 5000, durationMin: 60 })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  // ---------- Before anyone has rated ----------

  it('shows no score and no count before anyone has rated', async () => {
    const designer = await publicDesigner();
    expect(designer.rating).toEqual({ stars: null, count: null });
  });

  // ---------- Who may rate ----------

  it('refuses a client who has never booked with the designer', async () => {
    const stranger = (
      await api()
        .post('/auth/register')
        .send({ email: `rate-stranger-${stamp}@test.local`, password: pw, name: 'Stranger' })
        .expect(201)
    ).body.accessToken;

    const res = await api().put(`/me/ratings/${designerId}`).set(auth(stranger)).send(four(5)).expect(403);
    expect(res.body.message).toMatch(/finished a service for you/i);
  });

  it('refuses a client whose appointment has not been completed yet', async () => {
    const email = `rate-pending-${stamp}@test.local`;
    const token = (
      await api().post('/auth/register').send({ email, password: pw, name: 'Pending' }).expect(201)
    ).body.accessToken;
    // Booked, but the visit has not happened.
    await bookAsClient(token, 'Pending', email, addDays(todayIn(LA), 3), 600);

    await api().put(`/me/ratings/${designerId}`).set(auth(token)).send(four(5)).expect(403);
  });

  it('refuses an unknown designer', async () => {
    await api()
      .put(`/me/ratings/11111111-1111-4111-8111-111111111111`)
      .set(auth(ownerToken))
      .send(four(5))
      .expect(404);
  });

  it('requires a signed-in client', async () => {
    await api().put(`/me/ratings/${designerId}`).send(four(5)).expect(401);
  });

  // ---------- Rating ----------

  it('accepts a rating once the visit is finished, and still shows no score from one client', async () => {
    const token = await clientWhoHasVisited('first', addDays(todayIn(LA), 4), 600);

    const res = await api().put(`/me/ratings/${designerId}`).set(auth(token)).send(four(5)).expect(200);
    expect(res.body).toEqual({ designerId, ...four(5) });

    const designer = await publicDesigner();
    expect(designer.rating).toEqual({ stars: null, count: null });
  });

  it('replaces rather than stacks when the same client rates again', async () => {
    const token = await clientWhoHasVisited('repeat', addDays(todayIn(LA), 5), 600);

    await api().put(`/me/ratings/${designerId}`).set(auth(token)).send(four(1)).expect(200);
    await api().put(`/me/ratings/${designerId}`).set(auth(token)).send(four(5)).expect(200);

    // Two clients have rated: the first a 5, this one now a 5 as well. If the
    // second rating had stacked instead of replacing, there would be three, and
    // a score would already show (the next test counts exactly to the threshold).
    expect((await publicDesigner()).rating).toEqual({ stars: null, count: null });

    const mine = await api().get('/me/ratings').set(auth(token)).expect(200);
    expect(mine.body.filter((r: { designerId: string }) => r.designerId === designerId)).toHaveLength(1);
  });

  it('rejects stars outside one to five, and a rating missing a part', async () => {
    const token = await clientWhoHasVisited('range', addDays(todayIn(LA), 6), 600);
    for (const stars of [0, 6, 2.5, -1]) {
      await api().put(`/me/ratings/${designerId}`).set(auth(token)).send({ ...four(5), price: stars }).expect(400);
    }
    await api().put(`/me/ratings/${designerId}`).set(auth(token)).send({ quality: 5, friendliness: 5, price: 5 }).expect(400);
    await api().put(`/me/ratings/${designerId}`).set(auth(token)).send({ stars: 5 }).expect(400);
  });

  // ---------- What the booking page shows ----------

  it('reveals the count once enough clients have rated', async () => {
    // Two have rated already; top up to the threshold.
    const before = await publicDesigner();
    expect(before.rating.count).toBeNull();

    for (let i = 0; i < RATING_COUNT_VISIBLE_FROM - 2; i++) {
      const token = await clientWhoHasVisited(`bulk${i}`, addDays(todayIn(LA), 7 + i), 600);
      await api().put(`/me/ratings/${designerId}`).set(auth(token)).send(four(5)).expect(200);
    }

    const after = await publicDesigner();
    expect(after.rating.count).toBe(RATING_COUNT_VISIBLE_FROM);
    const n = RATING_COUNT_VISIBLE_FROM;
    expect(after.rating.stars).toBe(masterStars(n, { quality: n * 5, friendliness: n * 5, price: n * 5, punctuality: n * 5 }));
  });

  it('never exposes who rated what', async () => {
    const res = await api().get(`/salons/by-slug/${slug}`).expect(200);
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('customerId');
    expect(body).not.toContain('@test.local');
  });

  // ---------- What staff see ----------

  it('shows staff the score in four parts, with no client in it', async () => {
    const res = await api().get(`/salons/${salonId}/ratings`).set(auth(ownerToken)).expect(200);
    const mine = res.body.find((r: { designerId: string }) => r.designerId === designerId);
    expect(mine).toMatchObject({ count: RATING_COUNT_VISIBLE_FROM, quality: expect.any(Number), price: expect.any(Number) });
    expect(JSON.stringify(res.body)).not.toContain('customerId');
  });

  // ---------- Review request emails ----------

  /**
   * The sweep covers the whole test database, so it runs at the real "now"
   * (never a clock moved forward; see CLAUDE.md) and these tests backdate
   * their own rows instead: the business's switch-on date and the time of
   * an earlier email. Emails are caught on their way into NotificationsService.
   */
  const sweepFor = async (email: string) => {
    const notifications = app.get(NotificationsService);
    const spy = vi.spyOn(notifications, 'emit').mockImplementation(() => undefined);
    try {
      await app.get(ReviewRequestsService).sweep();
      return spy.mock.calls
        .map(([event]) => event)
        .filter((e) => e.type === 'appointment.review_request' && e.to.email === email);
    } finally {
      spy.mockRestore();
    }
  };
  const tokenOf = (event: { data: unknown }) => (event.data as { link: string }).link.split('/review/')[1]!;
  const backdateSwitch = () =>
    app.get(PrismaService).salon.update({ where: { id: salonId }, data: { reviewRequestsFrom: new Date(Date.now() - 30 * 86_400_000) } });

  const visit = async (label: string, dayOffset: number) => {
    const email = `rate-${label}-${stamp}@test.local`;
    const token = (await api().post('/auth/register').send({ email, password: pw, name: label }).expect(201)).body
      .accessToken as string;
    await completeIt(await bookAsClient(token, label, email, addDays(todayIn(LA), dayOffset), 600));
    return { email, token };
  };

  it('does not ask about visits from before review requests were switched on', async () => {
    const { email } = await visit('before-switch', 20);
    // The business was created today, after the visit (moved to yesterday) ended.
    expect(await sweepFor(email)).toHaveLength(0);
  });

  it('asks once after a visit, and the emailed link rates without signing in', async () => {
    await backdateSwitch();
    const { email, token } = await visit('asked', 21);

    const sent = await sweepFor(email);
    expect(sent).toHaveLength(1);
    const link = tokenOf(sent[0]!);

    const page = await api().get(`/public/reviews/${link}`).expect(200);
    expect(page.body).toMatchObject({ salonName: 'Rated Salon', serviceName: 'Cut', rating: null });

    const rated = await api().put(`/public/reviews/${link}`).send({ quality: 5, friendliness: 4, price: 3, punctuality: 5 }).expect(200);
    expect(rated.body.rating).toEqual({ quality: 5, friendliness: 4, price: 3, punctuality: 5 });

    // The link keeps working, and it is the same rating the app shows.
    await api().put(`/public/reviews/${link}`).send(four(4)).expect(200);
    const mine = await api().get('/me/ratings').set(auth(token)).expect(200);
    expect(mine.body.find((r: { designerId: string }) => r.designerId === designerId)).toEqual({ designerId, ...four(4) });

    // Rated: never asked again, even after another visit.
    await completeIt(await bookAsClient(token, 'asked', email, addDays(todayIn(LA), 22), 600));
    expect(await sweepFor(email)).toHaveLength(0);
  });

  it('asks again only after another visit, 30 days on, and three times at most', async () => {
    await backdateSwitch();
    const prisma = app.get(PrismaService);
    const { email, token } = await visit('unrated', 23);
    expect(await sweepFor(email)).toHaveLength(1);

    // Nothing new to ask about: no second email.
    expect(await sweepFor(email)).toHaveLength(0);

    // A second visit, but inside 30 days of the first email.
    await completeIt(await bookAsClient(token, 'unrated', email, addDays(todayIn(LA), 24), 600));
    expect(await sweepFor(email)).toHaveLength(0);

    const customer = await prisma.customer.findFirstOrThrow({ where: { salonId, email } });
    const age = () =>
      prisma.reviewRequest.updateMany({ where: { customerId: customer.id }, data: { sentAt: new Date(Date.now() - 31 * 86_400_000) } });

    await age();
    expect(await sweepFor(email)).toHaveLength(1); // the second visit, now 30 days on

    await completeIt(await bookAsClient(token, 'unrated', email, addDays(todayIn(LA), 25), 600));
    await age();
    expect(await sweepFor(email)).toHaveLength(1); // third and last

    await completeIt(await bookAsClient(token, 'unrated', email, addDays(todayIn(LA), 26), 600));
    await age();
    expect(await sweepFor(email)).toHaveLength(0);
    expect(await prisma.reviewRequest.count({ where: { customerId: customer.id } })).toBe(3);
  });

  it('sends nothing while the business has review requests off', async () => {
    const off = await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ reviewRequests: false }).expect(200);
    expect(off.body.reviewRequests).toBe(false);
    const { email } = await visit('switched-off', 27);
    expect(await sweepFor(email)).toHaveLength(0);

    // Back on: the clock restarts, so the visit from while it was off is not asked about either.
    const on = await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ reviewRequests: true }).expect(200);
    expect(on.body.reviewRequests).toBe(true);
    expect(await sweepFor(email)).toHaveLength(0);
  });

  it('answers an unknown review link with 404', async () => {
    await api().get('/public/reviews/not-a-real-token').expect(404);
    await api().put('/public/reviews/not-a-real-token').send(four(5)).expect(404);
  });
});
