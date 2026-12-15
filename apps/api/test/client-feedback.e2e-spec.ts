import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addDays, localToUtc, todayIn, type FirstVisitCount, type StaffAppointment } from '@reserivo/shared';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { approveBusiness } from './business.js';

const LA = 'America/Los_Angeles';

/**
 * What a working front desk asked for: discounts, split tips, recorded
 * refunds, prepaid packages, moving a booking to a colleague, first visits,
 * and copying an old appointment book over without emailing everyone in it.
 */
describe('Front desk (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const owner = { email: `fd-owner-${stamp}@test.local`, password: pw, name: 'Olive Owner' };
  const designer = { email: `fd-dsg-${stamp}@test.local`, password: pw, name: 'Dana Designer' };

  let own = '';
  let dsg = '';
  let salonId = '';
  let slug = '';
  let ownId = '';
  let dsgId = '';
  let ownCut = '';
  let dsgCut = '';
  let ownOnly = '';
  let n = 0;

  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const at = (date: string, minutes: number) => localToUtc(date, minutes, LA).toISOString();
  /** A fresh day per call, so nothing here collides. */
  const day = () => addDays(todayIn(LA), 5 + n++);
  const book = async (extra: object = {}, token = own): Promise<StaffAppointment> =>
    (
      await api()
        .post(`/salons/${salonId}/appointments`)
        .set(auth(token))
        .send({ designerId: ownId, serviceId: ownCut, startAt: at(day(), 600), customer: { name: `Client ${n}` }, ...extra })
        .expect(201)
    ).body;
  const patch = (id: string, body: object, token = own) => api().patch(`/salons/${salonId}/appointments/${id}`).set(auth(token)).send(body);
  /** A finished visit. Backdated in the database, because a service cannot be completed before it starts. */
  const finished = async (extra: object = {}, body: object = {}): Promise<StaffAppointment> => {
    const a = await book(extra);
    const start = new Date(Date.now() - (n + 2) * 86_400_000);
    await prisma.appointment.update({
      where: { id: a.id },
      data: { startAt: start, endAt: new Date(start.getTime() + 3_600_000), blockEndAt: new Date(start.getTime() + 3_600_000) },
    });
    return (await patch(a.id, { status: 'COMPLETED', ...body }).expect(200)).body;
  };
  const emitted = () => {
    const spy = vi.spyOn(app.get(NotificationsService), 'emit');
    return { types: () => spy.mock.calls.map((c) => c[0]), done: () => spy.mockRestore() };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    own = (await api().post('/auth/register').send(owner).expect(201)).body.accessToken;
    dsg = (await api().post('/auth/register').send(designer).expect(201)).body.accessToken;
    await approveBusiness(app, owner.email);
    slug = `front-desk-${stamp}`;
    salonId = (await api().post('/salons').set(auth(own)).send({ name: 'Desk Salon', slug, timezone: LA }).expect(201)).body.id;
    ownId = (await api().get(`/salons/${salonId}/members`).set(auth(own)).expect(200)).body[0].id;
    await api().patch(`/salons/${salonId}/members/${ownId}`).set(auth(own)).send({ roles: ['MANAGER', 'DESIGNER'] }).expect(200);
    const inv = await api().post(`/salons/${salonId}/invitations`).set(auth(own)).send({ email: designer.email, roles: ['DESIGNER'] }).expect(201);
    dsgId = (await api().post(`/invitations/${inv.body.inviteUrl.split('/invite/')[1]}/accept`).set(auth(dsg)).expect(200)).body.membershipId;
    const service = async (token: string, body: object) =>
      (await api().post(`/salons/${salonId}/services`).set(auth(token)).send(body).expect(201)).body.id as string;
    ownCut = await service(own, { name: 'Cut', priceCents: 12_000, durationMin: 60 });
    ownOnly = await service(own, { name: 'Perm', priceCents: 20_000, durationMin: 60 });
    // Dana is cheaper and slower.
    dsgCut = await service(dsg, { name: 'Cut', priceCents: 9_000, durationMin: 90, bufferMin: 15 });
  });

  afterAll(async () => {
    await app.close();
  });

  it('requires a phone number online, and not from staff', async () => {
    const body = (customer: object) => ({ designerId: ownId, serviceId: ownCut, startAt: at(day(), 600), customer });
    const email = `fd-guest-${stamp}@test.local`;
    const missing = await api().post(`/public/salons/${slug}/appointments`).send(body({ name: 'No Phone', email })).expect(400);
    expect(JSON.stringify(missing.body)).toContain('Enter your phone number');
    await api().post(`/public/salons/${slug}/appointments`).send(body({ name: 'No Phone', email, phone: '  ' })).expect(400);
    await api().post(`/public/salons/${slug}/appointments`).send(body({ name: 'Phone', email, phone: '(212) 555-0100' })).expect(201);
    await book();
  });

  it('books without emailing the client when asked', async () => {
    const mail = emitted();
    await book({ customer: { name: 'Quiet', email: `fd-quiet-${stamp}@test.local` }, notifyClient: false });
    expect(mail.types()).toEqual([]);
    await book({ customer: { name: 'Loud', email: `fd-loud-${stamp}@test.local` } });
    expect(mail.types().map((e) => e.type)).toEqual(['appointment.booked']);
    mail.done();
  });

  describe('discounts', () => {
    it('records what came off, with the final price what was charged', async () => {
      const a = await finished({}, { paymentMethod: 'CASH', finalPriceCents: 10_000, discountCents: 2_000, discountReason: 'CASH' });
      expect(a).toMatchObject({ priceCents: 12_000, finalPriceCents: 10_000, discountCents: 2_000, discountReason: 'CASH', priceNote: null });
    });

    it('keeps an upsell and its note apart from the discount, even when they cancel out', async () => {
      const a = await finished({}, { finalPriceCents: 12_000, discountCents: 3_000, discountReason: 'PROMOTION', priceNote: 'added a toner' });
      // 120 listed, 150 with the toner, 30 off: charged the listed price, but neither fact is lost.
      expect(a).toMatchObject({ finalPriceCents: null, discountCents: 3_000, priceNote: 'added a toner' });
    });

    it('clears the reason with the discount, and needs the final price beside it', async () => {
      const a = await finished({}, { finalPriceCents: 10_000, discountCents: 2_000, discountReason: 'OTHER' });
      await patch(a.id, { discountCents: 500 }).expect(400);
      const back = await patch(a.id, { finalPriceCents: null, discountCents: null }).expect(200);
      expect(back.body).toMatchObject({ finalPriceCents: null, discountCents: null, discountReason: null });
    });

    it('is refused before the appointment starts', async () => {
      const a = await book();
      await patch(a.id, { finalPriceCents: 10_000, discountCents: 2_000 }).expect(409);
    });
  });

  it('records a visit paid from a prepaid package', async () => {
    expect((await finished({}, { paymentMethod: 'PACKAGE' })).paymentMethod).toBe('PACKAGE');
  });

  describe('tips', () => {
    it('splits a tip and says how it was paid', async () => {
      const a = await finished();
      await patch(a.id, { tipMethod: 'CASH' }).expect(400);
      const split = await patch(a.id, { tipCents: 2_000, tipMethod: 'CASH', tipShares: [{ name: 'Sam', cents: 500 }] }).expect(200);
      expect(split.body).toMatchObject({ tipCents: 2_000, tipMethod: 'CASH', tipShares: [{ name: 'Sam', cents: 500 }] });
      // More than the tip, either by raising a share or lowering the tip under it.
      await patch(a.id, { tipShares: [{ name: 'Sam', cents: 2_500 }] }).expect(400);
      await patch(a.id, { tipCents: 400 }).expect(400);
      const none = await patch(a.id, { tipCents: null }).expect(200);
      expect(none.body).toMatchObject({ tipCents: null, tipMethod: null, tipShares: null });
    });
  });

  describe('recorded refunds', () => {
    const refund = (id: string, body: object, token = own) =>
      api().post(`/salons/${salonId}/appointments/${id}/recorded-refund`).set(auth(token)).send(body);

    it('are for managers, on a finished visit, up to what was charged', async () => {
      const a = await finished({ designerId: dsgId, serviceId: dsgCut });
      await refund(a.id, { amountCents: 1_000, reason: 'Uneven' }, dsg).expect(403);
      await refund(a.id, { amountCents: 9_001, reason: 'Uneven' }).expect(400);
      await refund(a.id, { amountCents: 1_000, reason: ' ' }).expect(400);
      await refund((await book()).id, { amountCents: 1_000, reason: 'Uneven' }).expect(409);
      const ok = await refund(a.id, { amountCents: 4_000, reason: 'Uneven' }).expect(200);
      expect(ok.body.refund).toMatchObject({ amountCents: 4_000, reason: 'Uneven', by: owner.name });
      // The price cannot drop below it.
      await patch(a.id, { finalPriceCents: 3_000 }).expect(409);

      const client = await api().get(`/salons/${salonId}/customers/${a.customer.id}`).set(auth(own)).expect(200);
      expect(client.body.stats.spentCents).toBe(5_000);
      expect(client.body.history[0].refundCents).toBe(4_000);

      await api().delete(`/salons/${salonId}/appointments/${a.id}/recorded-refund`).set(auth(dsg)).expect(403);
      const undone = await api().delete(`/salons/${salonId}/appointments/${a.id}/recorded-refund`).set(auth(own)).expect(200);
      expect(undone.body.refund).toBeNull();
    });

    it('show a colleague that there was one, but not the amount', async () => {
      const a = await finished({}, { finalPriceCents: 10_000, discountCents: 2_000, tipCents: 1_000, tipShares: [{ name: 'Sam', cents: 500 }] });
      await refund(a.id, { amountCents: 1_000, reason: 'Color faded' }).expect(200);
      const date = new Date(a.startAt).toLocaleDateString('en-CA', { timeZone: LA });
      const list = await api().get(`/salons/${salonId}/appointments`).query({ from: date, to: date }).set(auth(dsg)).expect(200);
      const seen = (list.body as StaffAppointment[]).find((x) => x.id === a.id)!;
      expect(seen.refund).toEqual({ at: expect.any(String), amountCents: null, reason: null, by: null });
      expect(seen).toMatchObject({ discountCents: null, discountReason: null, tipShares: null, tipMethod: null });
      expect(JSON.stringify(seen)).not.toContain('Color faded');
    });
  });

  describe('moving a booking to a colleague', () => {
    it('keeps the price, takes the colleague’s own time, and tells the client', async () => {
      const a = await book({ customer: { name: 'Mover', email: `fd-move-${stamp}@test.local` } });
      const mail = emitted();
      const moved = (await patch(a.id, { designerId: dsgId }).expect(200)).body as StaffAppointment;
      expect(moved).toMatchObject({ designerId: dsgId, serviceId: dsgCut, priceCents: 12_000, durationMin: 90, bufferMin: 15, startAt: a.startAt });
      expect(new Date(moved.endAt).getTime() - new Date(moved.startAt).getTime()).toBe(90 * 60_000);
      expect(mail.types()).toHaveLength(1);
      expect(mail.types()[0]).toMatchObject({ type: 'appointment.rescheduled', data: { designerChanged: true, timeChanged: false, designerName: designer.name } });
      mail.done();
    });

    it('is for managers only, for someone who offers it and is free', async () => {
      const a = await book({ designerId: dsgId, serviceId: dsgCut });
      await patch(a.id, { designerId: ownId }, dsg).expect(403);
      const perm = await book({ serviceId: ownOnly });
      expect((await patch(perm.id, { designerId: dsgId }).expect(409)).body.message).toMatch(/does not offer/);

      const when = at(day(), 600);
      const mine = await book({ startAt: when });
      await book({ designerId: dsgId, serviceId: dsgCut, startAt: when });
      expect((await patch(mine.id, { designerId: dsgId }).expect(409)).body.message).toMatch(/overlaps/);
      // Free later the same day, so both can change at once.
      const later = new Date(new Date(when).getTime() + 3 * 3_600_000).toISOString();
      expect((await patch(mine.id, { designerId: dsgId, startAt: later }).expect(200)).body).toMatchObject({ designerId: dsgId, startAt: later });
      await patch((await finished()).id, { designerId: dsgId }).expect(409);
    });
  });

  describe('first visits', () => {
    it('are worked out from the client’s record, and staff can correct them', async () => {
      const first = await book();
      expect(first.firstVisit).toBe(true);
      const second = await book({ customer: undefined, customerId: first.customer.id });
      expect(second.firstVisit).toBe(false);
      // A regular who is new only to Morrri.
      expect((await book({ firstVisit: false })).firstVisit).toBe(false);
      expect((await patch(second.id, { firstVisit: true }).expect(200)).body.firstVisit).toBe(true);
    });

    it('do not count a canceled booking as a visit', async () => {
      const a = await book();
      await patch(a.id, { status: 'CANCELLED' }).expect(200);
      expect((await book({ customer: undefined, customerId: a.customer.id })).firstVisit).toBe(true);
    });

    it('are counted per person and month, for managers only', async () => {
      const month = '2031-12';
      await book({ designerId: dsgId, serviceId: dsgCut, startAt: at(`${month}-31`, 1_380) }); // 11pm on the last day, next month in UTC
      await book({ designerId: dsgId, serviceId: dsgCut, startAt: at('2032-01-01', 600) });
      const online = await book({ designerId: dsgId, serviceId: dsgCut, startAt: at(`${month}-10`, 600) });
      await prisma.appointment.update({ where: { id: online.id }, data: { source: 'ONLINE' } });
      const url = `/salons/${salonId}/first-visits?month=${month}`;
      const res = await api().get(url).set(auth(own)).expect(200);
      expect(res.body as FirstVisitCount[]).toEqual([{ designerId: dsgId, total: 2, byStaff: 1 }]);
      await api().get(url).set(auth(dsg)).expect(403);
      await api().get(`/salons/${salonId}/first-visits?month=2031-13`).set(auth(own)).expect(400);
    });
  });
});
