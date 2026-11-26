import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Asking to become a business account, and a site admin answering. Like
 * business-accounts.e2e-spec.ts, the admin is made by writing the flag
 * directly; there is no endpoint that grants it.
 */
describe('Business requests (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const details = {
    businessName: 'Lark Studio',
    address: { line: '12 Elm St', city: 'Portland', state: 'OR', zip: '97201' },
    phone: '(503) 555-0142',
  };

  let adminToken = '';
  let askerToken = '';
  let askerId = '';

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const register = async (label: string) => {
    const res = await api()
      .post('/auth/register')
      .send({ email: `breq-${label}-${stamp}@test.local`, password: pw, name: label })
      .expect(201);
    return { token: res.body.accessToken as string, id: res.body.user.id as string };
  };
  const pending = async () =>
    (await api().get('/admin/business-requests').set(auth(adminToken)).expect(200)).body as { id: string; user: { id: string } }[];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    const admin = await register('admin');
    await prisma.user.update({ where: { id: admin.id }, data: { isSiteAdmin: true } });
    adminToken = admin.token;
    ({ token: askerToken, id: askerId } = await register('asker'));
  });

  afterAll(async () => {
    await app.close();
  });

  it('starts with no request', async () => {
    const res = await api().get('/me/business-request').set(auth(askerToken)).expect(200);
    expect(res.body).toEqual({ request: null });
  });

  it('requires the name, address and phone', async () => {
    await api().post('/me/business-request').set(auth(askerToken)).send({ businessName: 'X' }).expect(400);
    await api()
      .post('/me/business-request')
      .set(auth(askerToken))
      .send({ ...details, phone: '12' })
      .expect(400);
  });

  it('takes one request at a time', async () => {
    const res = await api().post('/me/business-request').set(auth(askerToken)).send(details).expect(201);
    expect(res.body).toMatchObject({ ...details, status: 'PENDING', decidedAt: null });
    await api().post('/me/business-request').set(auth(askerToken)).send(details).expect(409);
    expect((await api().get('/me/business-request').set(auth(askerToken)).expect(200)).body.request.status).toBe('PENDING');
  });

  it('keeps the list away from anyone but a site admin', async () => {
    await api().get('/admin/business-requests').set(auth(askerToken)).expect(403);
  });

  it('can be declined, and then asked again', async () => {
    const declined = await register('declined');
    await api().post('/me/business-request').set(auth(declined.token)).send(details).expect(201);
    const req = (await pending()).find((r) => r.user.id === declined.id)!;
    await api().post(`/admin/business-requests/${req.id}/decline`).set(auth(adminToken)).expect(200);
    await api().post(`/admin/business-requests/${req.id}/approve`).set(auth(adminToken)).expect(409);

    const me = (await api().get('/auth/me').set(auth(declined.token)).expect(200)).body;
    expect(me.canCreateBusiness).toBe(false);
    await api().post('/me/business-request').set(auth(declined.token)).send(details).expect(201);
  });

  it('shows a pending request with its account and approves it', async () => {
    const req = (await pending()).find((r) => r.user.id === askerId);
    expect(req).toMatchObject({ businessName: details.businessName, phone: details.phone, user: { emailVerified: false } });

    const approved = await api().post(`/admin/business-requests/${req!.id}/approve`).set(auth(adminToken)).expect(200);
    expect(approved.body.status).toBe('APPROVED');
    expect((await pending()).some((r) => r.id === req!.id)).toBe(false);

    const me = (await api().get('/auth/me').set(auth(askerToken)).expect(200)).body;
    expect(me.canCreateBusiness).toBe(true);
    await api().post('/me/business-request').set(auth(askerToken)).send(details).expect(409);
  });

  it('lets the approved account create its business with the requested contact details', async () => {
    const salon = await api()
      .post('/salons')
      .set(auth(askerToken))
      .send({ name: details.businessName, slug: `lark-${stamp}`, timezone: 'America/Los_Angeles', phone: details.phone, address: details.address })
      .expect(201);
    expect(salon.body).toMatchObject({ phone: details.phone, address: '12 Elm St, Portland, OR 97201', addressParts: details.address });
  });
});
