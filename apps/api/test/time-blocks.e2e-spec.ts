import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addDays, localToUtc, todayIn, type AvailabilityResponse } from '@reserivo/shared';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { approveBusiness } from './business.js';

const LA = 'America/Los_Angeles';

/**
 * Blocked-out time: busy to every booking path, never laid over booked
 * clients, and a team member's own business (others see only their own).
 */
describe('Time blocks (e2e)', () => {
  let app: INestApplication;
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const owner = { email: `tb-owner-${stamp}@test.local`, password: pw, name: 'Olive Owner' };
  const designer = { email: `tb-dsg-${stamp}@test.local`, password: pw, name: 'Dana Designer' };

  let ownToken = '';
  let dsgToken = '';
  let salonId = '';
  let slug = '';
  let ownMemberId = '';
  let dsgMemberId = '';
  let dsgCut = '';
  let D = '';

  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const at = (date: string, minutes: number) => localToUtc(date, minutes, LA).toISOString();
  const block = (tok: string, designerId: string, from: number, to: number, date = D, note?: string) =>
    api().post(`/salons/${salonId}/time-blocks`).set(auth(tok)).send({ designerId, startAt: at(date, from), endAt: at(date, to), note });
  const publicSlots = async (date = D): Promise<number[]> => {
    const res = await api()
      .get(`/public/salons/${slug}/availability`)
      .query({ designerId: dsgMemberId, serviceId: dsgCut, from: date, days: 1 })
      .expect(200);
    return (res.body as AvailabilityResponse).days[0]?.slots.map((s) => s.startMinutes) ?? [];
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();

    ownToken = (await api().post('/auth/register').send(owner).expect(201)).body.accessToken;
    dsgToken = (await api().post('/auth/register').send(designer).expect(201)).body.accessToken;
    await approveBusiness(app, owner.email);
    slug = `time-blocks-${stamp}`;
    salonId = (await api().post('/salons').set(auth(ownToken)).send({ name: 'Block Salon', slug, timezone: LA }).expect(201)).body.id;
    ownMemberId = (await api().get(`/salons/${salonId}/members`).set(auth(ownToken)).expect(200)).body[0].id;
    await api().patch(`/salons/${salonId}`).set(auth(ownToken)).send({ slotIntervalMin: 60 }).expect(200);
    const allWeek = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinutes: 540, endMinutes: 1020 }));
    await api().put(`/salons/${salonId}/hours/rules`).set(auth(ownToken)).send({ rules: allWeek }).expect(200);

    const inv = await api().post(`/salons/${salonId}/invitations`).set(auth(ownToken)).send({ email: designer.email, roles: ['DESIGNER'] }).expect(201);
    dsgMemberId = (await api().post(`/invitations/${inv.body.inviteUrl.split('/invite/')[1]}/accept`).set(auth(dsgToken)).expect(200)).body.membershipId;
    await api().put(`/salons/${salonId}/members/${dsgMemberId}/availability/rules`).set(auth(dsgToken)).send({ rules: allWeek }).expect(200);
    await api().post(`/salons/${salonId}/menu`).set(auth(ownToken)).send({ items: [{ name: 'Cut', defaultPriceCents: 6000, defaultDurationMin: 60 }] }).expect(201);
    dsgCut = (await api().post(`/salons/${salonId}/services`).set(auth(dsgToken)).send({ name: 'Cut', priceCents: 6000, durationMin: 60 }).expect(201)).body.id;

    D = addDays(todayIn(LA), 10);
  });

  afterAll(async () => {
    await app.close();
  });

  it('takes the blocked hours off the booking page, and gives them back when removed', async () => {
    expect(await publicSlots()).toEqual(expect.arrayContaining([600, 660, 720]));
    // Stepping out 10:00 to 13:00.
    const created = await block(dsgToken, dsgMemberId, 600, 780, D, 'Doctor').expect(201);
    expect(created.body).toMatchObject({ designerId: dsgMemberId, note: 'Doctor' });
    const slots = await publicSlots();
    expect(slots).not.toEqual(expect.arrayContaining([600]));
    expect(slots).not.toContain(660);
    expect(slots).not.toContain(720);
    expect(slots).toContain(540);
    expect(slots).toContain(780);

    await api().delete(`/salons/${salonId}/time-blocks/${created.body.id}`).set(auth(dsgToken)).expect(204);
    expect(await publicSlots()).toEqual(expect.arrayContaining([600, 660, 720]));
  });

  it('refuses a staff booking or a move into blocked time', async () => {
    const day = addDays(D, 1);
    await block(dsgToken, dsgMemberId, 720, 840, day).expect(201);
    const into = await api()
      .post(`/salons/${salonId}/appointments`)
      .set(auth(ownToken))
      .send({ designerId: dsgMemberId, serviceId: dsgCut, startAt: at(day, 690), customer: { name: 'Runs Into It' } })
      .expect(409);
    expect(into.body.message).toMatch(/blocked/i);

    const ok = await api()
      .post(`/salons/${salonId}/appointments`)
      .set(auth(ownToken))
      .send({ designerId: dsgMemberId, serviceId: dsgCut, startAt: at(day, 540), customer: { name: 'Before It' } })
      .expect(201);
    await api().patch(`/salons/${salonId}/appointments/${ok.body.id}`).set(auth(dsgToken)).send({ startAt: at(day, 780) }).expect(409);
  });

  it('will not lay a block over a booked client', async () => {
    const day = addDays(D, 2);
    await api()
      .post(`/salons/${salonId}/appointments`)
      .set(auth(dsgToken))
      .send({ designerId: dsgMemberId, serviceId: dsgCut, startAt: at(day, 600), customer: { name: 'Already Booked' } })
      .expect(201);
    const res = await block(dsgToken, dsgMemberId, 570, 690, day).expect(409);
    expect(res.body.message).toMatch(/has an appointment in that time/);
  });

  it('keeps a block inside one day and out of the past', async () => {
    await api()
      .post(`/salons/${salonId}/time-blocks`)
      .set(auth(dsgToken))
      .send({ designerId: dsgMemberId, startAt: at(D, 1200), endAt: at(addDays(D, 1), 600) })
      .expect(400);
    const yesterday = addDays(todayIn(LA), -1);
    await block(dsgToken, dsgMemberId, 600, 660, yesterday).expect(400);
    await block(dsgToken, dsgMemberId, 660, 600).expect(400);
  });

  it('lets a team member block only their own time, and shows them only their own blocks', async () => {
    const day = addDays(D, 3);
    await block(dsgToken, ownMemberId, 600, 660, day).expect(403);
    const owners = await block(ownToken, ownMemberId, 600, 660, day, 'Bank').expect(201);
    // A manager may block anyone's time.
    await block(ownToken, dsgMemberId, 900, 960, day).expect(201);

    const seenByDsg = await api().get(`/salons/${salonId}/time-blocks`).set(auth(dsgToken)).query({ from: day, to: day }).expect(200);
    expect(seenByDsg.body.map((b: { designerId: string }) => b.designerId)).toEqual([dsgMemberId]);
    await api().delete(`/salons/${salonId}/time-blocks/${owners.body.id}`).set(auth(dsgToken)).expect(404);

    const seenByOwner = await api().get(`/salons/${salonId}/time-blocks`).set(auth(ownToken)).query({ from: day, to: day }).expect(200);
    expect(seenByOwner.body).toHaveLength(2);
    expect(seenByOwner.body[0]).toMatchObject({ designerId: ownMemberId, note: 'Bank' });
  });
});
