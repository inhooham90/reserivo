import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { approveBusiness } from './business.js';

/**
 * A site admin changes a business's booking address. The old one is released
 * on the spot: it stops working and nothing reserves it, so no business can
 * hoard addresses (a competitor's name, say) by changing theirs.
 */
describe('Booking address changes (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const admin = { email: `slugadm-${stamp}@test.local`, password: pw, name: 'Ada Admin' };
  const owner = { email: `slugown-${stamp}@test.local`, password: pw, name: 'Olga Owner' };
  const rival = { email: `slugriv-${stamp}@test.local`, password: pw, name: 'Rita Rival' };
  const first = `slug-a-${stamp}`;
  const second = `slug-b-${stamp}`;

  let adminToken = '';
  let ownerToken = '';
  let rivalToken = '';
  let salonId = '';
  let rivalSalonId = '';

  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const setSlug = (id: string, slug: string, token = adminToken) =>
    api().put(`/admin/salons/${id}/slug`).set(auth(token)).send({ slug });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    const tokens: string[] = [];
    for (const who of [admin, owner, rival]) {
      const res = await api().post('/auth/register').send(who).expect(201);
      tokens.push(res.body.accessToken);
      await approveBusiness(app, who.email);
    }
    [adminToken, ownerToken, rivalToken] = tokens;
    await prisma.user.update({ where: { email: admin.email }, data: { isSiteAdmin: true } });

    salonId = (
      await api().post('/salons').set(auth(ownerToken)).send({ name: 'Slug Salon', slug: first, timezone: 'America/New_York' }).expect(201)
    ).body.id;
    rivalSalonId = (
      await api()
        .post('/salons')
        .set(auth(rivalToken))
        .send({ name: 'Rival Salon', slug: `slug-r-${stamp}`, timezone: 'America/New_York' })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('is site-admin only, even for the business’s own manager', async () => {
    await setSlug(salonId, second, ownerToken).expect(403);
    await api().put(`/admin/salons/${salonId}/slug`).send({ slug: second }).expect(401);
  });

  it('refuses malformed and reserved addresses', async () => {
    await setSlug(salonId, 'Not A Slug').expect(400);
    await setSlug(salonId, 'login').expect(400);
  });

  it('refuses an address another business has', async () => {
    await setSlug(salonId, `slug-r-${stamp}`).expect(409);
  });

  it('moves the business, and the old address stops working at once', async () => {
    const res = await setSlug(salonId, second).expect(200);
    expect(res.body.slug).toBe(second);
    expect((await api().get(`/salons/by-slug/${second}`).expect(200)).body.id).toBe(salonId);
    await api().get(`/salons/by-slug/${first}`).expect(404);
    await api().get(`/public/salons/${first}/invites/not-a-real-token`).expect(404);
  });

  it('writes an audit row with both addresses', async () => {
    const row = await prisma.auditLog.findFirst({ where: { salonId, action: 'admin.salon.slug' }, orderBy: { createdAt: 'desc' } });
    expect(row?.before).toEqual({ slug: first });
    expect(row?.after).toEqual({ slug: second });
  });

  it('releases the old address: nothing reserves it, so another business can take it', async () => {
    const res = await setSlug(rivalSalonId, first).expect(200);
    expect(res.body.slug).toBe(first);
    expect((await api().get(`/salons/by-slug/${first}`).expect(200)).body.id).toBe(rivalSalonId);
  });

  it('setting the current address again changes nothing', async () => {
    expect((await setSlug(salonId, second).expect(200)).body.slug).toBe(second);
  });
});
