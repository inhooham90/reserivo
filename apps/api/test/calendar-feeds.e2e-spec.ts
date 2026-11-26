import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addDays, localToUtc, todayIn } from '@reserivo/shared';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { approveBusiness } from './business.js';

const LA = 'America/Los_Angeles';

/**
 * Calendar subscribe links. The format is pinned in src/calendar/ical.spec.ts;
 * this is about who can make a link, what it reveals, and that it stops
 * working the moment it should.
 */
describe('Calendar feeds (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const owner = { email: `cal-owner-${stamp}@test.local`, password: pw, name: 'Cal Owner' };
  const client = { email: `cal-client-${stamp}@test.local`, password: pw, name: 'Cara Client' };
  const clientPhone = '+1 555 010 4477';

  let ownerToken = '';
  let clientToken = '';
  let salonId = '';
  let slug = '';
  let designerId = '';
  let serviceId = '';
  let appointmentId = '';

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const pathOf = (url: string) => new URL(url).pathname;
  const issue = (token: string, body: object) => api().post('/me/calendar-feeds').set(auth(token)).send(body);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    ownerToken = (await api().post('/auth/register').send(owner).expect(201)).body.accessToken;
    clientToken = (await api().post('/auth/register').send(client).expect(201)).body.accessToken;
    await approveBusiness(app, owner.email);
    slug = `cal-${stamp}`;
    salonId = (
      await api().post('/salons').set(auth(ownerToken)).send({ name: 'Calendar Studio', slug, timezone: LA }).expect(201)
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
        .send({ designerId, name: 'Gloss', priceCents: 5000, durationMin: 60 })
        .expect(201)
    ).body.id;

    appointmentId = (
      await api()
        .post(`/public/salons/${slug}/appointments`)
        .set(auth(clientToken))
        .send({
          designerId,
          serviceId,
          startAt: localToUtc(addDays(todayIn(LA), 3), 600, LA).toISOString(),
          customer: { name: client.name, email: client.email, phone: clientPhone },
        })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it("puts a client's own booking in their personal feed", async () => {
    const res = await issue(clientToken, { kind: 'PERSONAL' }).expect(201);
    expect(res.body.feed).toMatchObject({ kind: 'PERSONAL', salonId: null, lastFetchedAt: null });

    const ics = await api().get(pathOf(res.body.url)).expect(200);
    expect(ics.headers['content-type']).toMatch(/^text\/calendar/);
    expect(ics.text).toContain(`UID:${appointmentId}@morrri.com`);
    expect(ics.text).toContain('SUMMARY:Gloss at Calendar Studio');
  });

  it('records when a calendar app last read the link', async () => {
    const list = await api().get('/me/calendar-feeds').set(auth(clientToken)).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].lastFetchedAt).not.toBeNull();
  });

  it('retires the old link when a new one is made', async () => {
    const first = (await issue(clientToken, { kind: 'PERSONAL' }).expect(201)).body.url as string;
    const second = (await issue(clientToken, { kind: 'PERSONAL' }).expect(201)).body.url as string;
    await api().get(pathOf(first)).expect(404);
    await api().get(pathOf(second)).expect(200);
    expect((await api().get('/me/calendar-feeds').set(auth(clientToken)).expect(200)).body).toHaveLength(1);
  });

  it('names the client but never their contact details on a staff feed', async () => {
    for (const kind of ['MINE', 'BUSINESS']) {
      const res = await issue(ownerToken, { kind, salonId }).expect(201);
      const ics = (await api().get(pathOf(res.body.url)).expect(200)).text;
      expect(ics).toContain(`${client.name} · Gloss`);
      expect(ics).not.toContain(client.email);
      expect(ics).not.toContain('555');
    }
  });

  it('refuses a business feed to someone outside the business', async () => {
    await issue(clientToken, { kind: 'MINE', salonId }).expect(403);
    await issue(clientToken, { kind: 'BUSINESS', salonId }).expect(403);
  });

  it('refuses a personal feed with a business, and a business feed without one', async () => {
    await issue(clientToken, { kind: 'PERSONAL', salonId }).expect(400);
    await issue(ownerToken, { kind: 'MINE' }).expect(400);
  });

  it('stops the whole-business feed when the manager role goes', async () => {
    const all = (await issue(ownerToken, { kind: 'BUSINESS', salonId }).expect(201)).body.url as string;
    const mine = (await issue(ownerToken, { kind: 'MINE', salonId }).expect(201)).body.url as string;
    await prisma.salonMembership.update({ where: { id: designerId }, data: { roles: ['DESIGNER'] } });
    try {
      await api().get(pathOf(all)).expect(404);
      await api().get(pathOf(mine)).expect(200);
    } finally {
      await prisma.salonMembership.update({ where: { id: designerId }, data: { roles: ['MANAGER', 'DESIGNER'] } });
    }
  });

  it('drops a cancelled appointment so the calendar removes it', async () => {
    const url = (await issue(clientToken, { kind: 'PERSONAL' }).expect(201)).body.url as string;
    await api().post(`/me/appointments/${appointmentId}/cancel`).set(auth(clientToken)).expect(200);
    const ics = (await api().get(pathOf(url)).expect(200)).text;
    expect(ics).not.toContain(appointmentId);
  });

  it('turns a link off', async () => {
    const res = await issue(clientToken, { kind: 'PERSONAL' }).expect(201);
    await api().delete(`/me/calendar-feeds/${res.body.feed.id}`).set(auth(ownerToken)).expect(404);
    await api().delete(`/me/calendar-feeds/${res.body.feed.id}`).set(auth(clientToken)).expect(204);
    await api().get(pathOf(res.body.url)).expect(404);
  });

  it('answers an unknown token like a revoked one', async () => {
    await api().get('/calendar/not-a-real-token.ics').expect(404);
  });
});
