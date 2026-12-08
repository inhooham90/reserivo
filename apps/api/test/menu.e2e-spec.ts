import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { approveBusiness } from './business.js';

const LA = 'America/Los_Angeles';

/**
 * The business menu: managers decide what the business offers; each team
 * member adds the items they actually do, at their own price and duration.
 */
describe('Business menu (e2e)', () => {
  let app: INestApplication;
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const manager = { email: `menu-mgr-${stamp}@test.local`, password: pw, name: 'Mara Manager' };
  const designer = { email: `menu-dsg-${stamp}@test.local`, password: pw, name: 'Dee Designer' };

  let mgrToken = '';
  let dsgToken = '';
  let salonId = '';
  let slug = '';
  let mgrMemberId = '';
  let dsgMemberId = '';
  let cutItem = '';
  let mgrCut = '';
  let dsgCut = '';

  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const menu = async () => (await api().get(`/salons/${salonId}/menu`).set(auth(dsgToken)).expect(200)).body as { id: string; name: string; offeredBy: string[] }[];
  const service = async (id: string) =>
    ((await api().get(`/salons/${salonId}/services`).set(auth(mgrToken)).expect(200)).body as Record<string, unknown>[]).find((s) => s.id === id);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();

    mgrToken = (await api().post('/auth/register').send(manager).expect(201)).body.accessToken;
    dsgToken = (await api().post('/auth/register').send(designer).expect(201)).body.accessToken;
    await approveBusiness(app, manager.email);
    slug = `menu-${stamp}`;
    salonId = (await api().post('/salons').set(auth(mgrToken)).send({ name: 'Menu Salon', slug, timezone: LA }).expect(201)).body.id;
    mgrMemberId = (await api().get(`/salons/${salonId}/members`).set(auth(mgrToken)).expect(200)).body[0].id;
    const inv = await api().post(`/salons/${salonId}/invitations`).set(auth(mgrToken)).send({ email: designer.email, roles: ['DESIGNER'] }).expect(201);
    dsgMemberId = (await api().post(`/invitations/${inv.body.inviteUrl.split('/invite/')[1]}/accept`).set(auth(dsgToken)).expect(200)).body.membershipId;
  });

  afterAll(async () => {
    await app.close();
  });

  it('a manager adds items, offering them to themselves at the defaults', async () => {
    const res = await api()
      .post(`/salons/${salonId}/menu`)
      .set(auth(mgrToken))
      .send({
        offerTo: mgrMemberId,
        items: [
          { name: 'Haircut', category: 'Cuts', description: 'Wash, cut, style', defaultPriceCents: 5000, defaultDurationMin: 45, defaultBufferMin: 10 },
          { name: 'Perm', defaultPriceCents: 12000, defaultDurationMin: 120, allowsDoubleBooking: true },
        ],
      })
      .expect(201);
    expect(res.body).toHaveLength(2);
    cutItem = res.body[0].id;
    expect(res.body[0].offeredBy).toEqual([mgrMemberId]);
    mgrCut = ((await api().get(`/salons/${salonId}/services`).set(auth(mgrToken)).query({ designerId: mgrMemberId })).body as { id: string; name: string }[]).find(
      (s) => s.name === 'Haircut',
    )!.id;

    await api()
      .post(`/salons/${salonId}/menu`)
      .set(auth(mgrToken))
      .send({ items: [{ name: '  haircut ', defaultPriceCents: 1, defaultDurationMin: 30 }] })
      .expect(409);
  });

  it('team members read the menu but cannot change it', async () => {
    expect((await menu()).map((m) => m.name)).toEqual(['Haircut', 'Perm']);
    await api().post(`/salons/${salonId}/menu`).set(auth(dsgToken)).send({ items: [{ name: 'Mine', defaultPriceCents: 1000, defaultDurationMin: 30 }] }).expect(403);
    await api().patch(`/salons/${salonId}/menu/${cutItem}`).set(auth(dsgToken)).send({ description: 'x' }).expect(403);
    await api().delete(`/salons/${salonId}/menu/${cutItem}`).set(auth(dsgToken)).expect(403);
  });

  it('a team member adds an item by name at their own price, taking the item’s text, once', async () => {
    const res = await api()
      .post(`/salons/${salonId}/services`)
      .set(auth(dsgToken))
      .send({ name: 'HAIRCUT', category: 'Ignored', priceCents: 3500, durationMin: 30 })
      .expect(201);
    dsgCut = res.body.id;
    expect(res.body).toMatchObject({ designerId: dsgMemberId, menuItemId: cutItem, name: 'Haircut', category: 'Cuts', description: 'Wash, cut, style', priceCents: 3500, durationMin: 30, bufferMin: 10 });
    expect((await menu()).find((m) => m.id === cutItem)!.offeredBy.sort()).toEqual([mgrMemberId, dsgMemberId].sort());

    await api().post(`/salons/${salonId}/services`).set(auth(dsgToken)).send({ name: 'Haircut', priceCents: 3500, durationMin: 30 }).expect(409);
    await api().post(`/salons/${salonId}/services`).set(auth(dsgToken)).send({ name: 'Beard trim', priceCents: 2000, durationMin: 15 }).expect(403);
  });

  it('a team member changes only their own price and duration; the item’s text is the manager’s', async () => {
    await api().patch(`/salons/${salonId}/services/${dsgCut}`).set(auth(dsgToken)).send({ description: 'My way' }).expect(403);
    // A form posting back what it loaded is fine: unchanged item fields are ignored.
    const ok = await api()
      .patch(`/salons/${salonId}/services/${dsgCut}`)
      .set(auth(dsgToken))
      .send({ name: 'Haircut', description: 'Wash, cut, style', priceCents: 4000 })
      .expect(200);
    expect(ok.body.priceCents).toBe(4000);
    // Buffer is theirs too; whether the service is bookable at all is a manager's.
    expect((await api().patch(`/salons/${salonId}/services/${dsgCut}`).set(auth(dsgToken)).send({ bufferMin: 5 }).expect(200)).body.bufferMin).toBe(5);
    await api().patch(`/salons/${salonId}/services/${dsgCut}`).set(auth(dsgToken)).send({ active: false }).expect(403);
    await api().patch(`/salons/${salonId}/services/${dsgCut}`).set(auth(dsgToken)).send({ active: true }).expect(200);
    expect((await api().patch(`/salons/${salonId}/services/${dsgCut}`).set(auth(mgrToken)).send({ active: false }).expect(200)).body.active).toBe(false);
    await api().patch(`/salons/${salonId}/services/${dsgCut}`).set(auth(mgrToken)).send({ active: true }).expect(200);
    expect((await service(mgrCut))!.priceCents).toBe(5000);
  });

  it('a manager’s change to an item reaches every copy, and a deposit must fit everyone’s price', async () => {
    await api().patch(`/salons/${salonId}/menu/${cutItem}`).set(auth(mgrToken)).send({ depositType: 'FIXED', depositValue: 4500 }).expect(400);
    const res = await api()
      .patch(`/salons/${salonId}/menu/${cutItem}`)
      .set(auth(mgrToken))
      .send({ description: 'New text', depositType: 'FIXED', depositValue: 1000 })
      .expect(200);
    expect(res.body).toMatchObject({ description: 'New text', depositType: 'FIXED', depositValue: 1000 });
    for (const id of [mgrCut, dsgCut]) {
      expect(await service(id)).toMatchObject({ description: 'New text', depositType: 'FIXED', depositValue: 1000 });
    }
    // Now a team member cannot price below the deposit.
    await api().patch(`/salons/${salonId}/services/${dsgCut}`).set(auth(dsgToken)).send({ priceCents: 500 }).expect(400);
    // And a manager editing through a service changes the item too.
    await api().patch(`/salons/${salonId}/services/${mgrCut}`).set(auth(mgrToken)).send({ name: 'Cut & style' }).expect(200);
    expect((await service(dsgCut))!.name).toBe('Cut & style');
  });

  it('renaming onto another item’s name is refused', async () => {
    const res = await api().patch(`/salons/${salonId}/menu/${cutItem}`).set(auth(mgrToken)).send({ name: 'perm' }).expect(409);
    expect(res.body.message).toMatch(/already on the menu/);
  });

  it('double booking follows the item, but only on copies long enough for it', async () => {
    const perm = (await menu()).find((m) => m.name === 'Perm')!;
    const short = await api().post(`/salons/${salonId}/services`).set(auth(dsgToken)).send({ name: 'Perm', priceCents: 9000, durationMin: 30 }).expect(201);
    expect(short.body.allowsDoubleBooking).toBe(false);
    const mine = ((await api().get(`/salons/${salonId}/services`).set(auth(mgrToken)).query({ designerId: mgrMemberId })).body as { menuItemId: string; allowsDoubleBooking: boolean }[]).find(
      (s) => s.menuItemId === perm.id,
    )!;
    expect(mine.allowsDoubleBooking).toBe(true);
    await api().patch(`/salons/${salonId}/services/${short.body.id}`).set(auth(dsgToken)).send({ durationMin: 90 }).expect(200);
    expect((await service(short.body.id))!.allowsDoubleBooking).toBe(true);
  });

  it('the booking page carries each copy’s item, so the same service can be merged across team members', async () => {
    await api().put(`/salons/${salonId}/members/${dsgMemberId}/availability/rules`).set(auth(dsgToken)).send({ rules: [{ weekday: 2, startMinutes: 600, endMinutes: 900 }] });
    const pub = await api().get(`/salons/by-slug/${slug}`).expect(200);
    const items = (pub.body.designers as { services: { menuItemId: string }[] }[]).flatMap((d) => d.services.map((s) => s.menuItemId));
    expect(items.filter((i) => i === cutItem)).toHaveLength(2);
  });

  it('a "starting at" price reaches every copy, the booking page and the booking itself', async () => {
    const perm = (await menu()).find((m) => m.name === 'Perm')!;
    await api().patch(`/salons/${salonId}/menu/${perm.id}`).set(auth(mgrToken)).send({ priceFrom: true }).expect(200);
    // A team member cannot turn it off: it is the menu's.
    const mineToo = ((await api().get(`/salons/${salonId}/services`).set(auth(dsgToken)).query({ designerId: dsgMemberId })).body as { id: string; menuItemId: string; priceFrom: boolean }[]).find(
      (s) => s.menuItemId === perm.id,
    )!;
    expect(mineToo.priceFrom).toBe(true);
    await api().patch(`/salons/${salonId}/services/${mineToo.id}`).set(auth(dsgToken)).send({ priceFrom: false }).expect(403);

    const pub = await api().get(`/salons/by-slug/${slug}`).expect(200);
    const listed = (pub.body.designers as { services: { menuItemId: string; priceFrom: boolean }[] }[]).flatMap((d) => d.services).filter((s) => s.menuItemId === perm.id);
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((s) => s.priceFrom)).toBe(true);

    const startAt = new Date(Date.now() + 40 * 86_400_000);
    startAt.setUTCHours(18, 0, 0, 0);
    const appt = await api()
      .post(`/salons/${salonId}/appointments`)
      .set(auth(mgrToken))
      .send({ designerId: dsgMemberId, serviceId: mineToo.id, startAt: startAt.toISOString(), customer: { name: 'Long Hair' } })
      .expect(201);
    expect(appt.body).toMatchObject({ priceFrom: true, priceCents: 9000 });
  });

  it('removing an offering leaves the item; deleting the item removes every copy', async () => {
    await api().delete(`/salons/${salonId}/services/${dsgCut}`).set(auth(dsgToken)).expect(204);
    expect((await menu()).find((m) => m.id === cutItem)!.offeredBy).toEqual([mgrMemberId]);
    await api().delete(`/salons/${salonId}/menu/${cutItem}`).set(auth(mgrToken)).expect(204);
    expect(await service(mgrCut)).toBeUndefined();
    expect((await menu()).map((m) => m.name)).toEqual(['Perm']);
  });
});
