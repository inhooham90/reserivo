import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { addDays, localToUtc, todayIn } from '@reserivo/shared';
import cookieParser from 'cookie-parser';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AppointmentsService } from '../src/appointments/appointments.service.js';
import { StripeClient, StripeRequestError, type StripeCheckoutSession } from '../src/billing/stripe.client.js';
import { DepositsService } from '../src/deposits/deposits.service.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { approveBusiness } from './business.js';

const LA = 'America/Los_Angeles';
const WHSEC = 'whsec_deposits_test';

/**
 * Deposits through Stripe Connect, against an in-memory Stripe. The platform
 * key stays unset (setting it would also switch billing enforcement on for
 * every spec), so this app's DepositsService is told it is configured, and its
 * StripeClient is replaced method by method.
 */
class FakeStripe {
  n = 0;
  /** Ids are unique per run: the test database keeps earlier runs' rows, and these columns are unique. */
  readonly run = Date.now().toString(36);
  accounts = new Map<string, { charges_enabled: boolean; due?: string[] }>();
  sessions = new Map<string, StripeCheckoutSession & { params: Record<string, string>; account: string }>();
  refunds: { paymentIntent: string; account: string; key: string }[] = [];

  install(client: StripeClient) {
    vi.spyOn(client, 'createAccount').mockImplementation(async () => {
      const id = `acct_${this.run}_${++this.n}`;
      this.accounts.set(id, { charges_enabled: false });
      return { id, charges_enabled: false, details_submitted: false };
    });
    vi.spyOn(client, 'getAccount').mockImplementation(async (id) => {
      const a = this.accounts.get(id)!;
      // Not chargeable and nothing said: Stripe still wants a bank account, as after a half-finished onboarding.
      const due = a.due ?? (a.charges_enabled ? [] : ['external_account']);
      return { id, details_submitted: true, charges_enabled: a.charges_enabled, requirements: { currently_due: due } };
    });
    vi.spyOn(client, 'createAccountLink').mockImplementation(async (account) => ({ url: `https://connect.stripe.test/${account}` }));
    vi.spyOn(client, 'createCheckoutSession').mockImplementation(async (params, opts) => {
      const id = `cs_test_${this.run}_${++this.n}_abcdefghij`;
      const session = {
        id,
        url: `https://checkout.stripe.test/${id}`,
        status: 'open' as const,
        payment_status: 'unpaid' as const,
        amount_total: Number(params['line_items[0][price_data][unit_amount]']),
        payment_intent: null,
        metadata: { appointmentId: params['metadata[appointmentId]'] },
        params,
        account: opts!.account!,
      };
      this.sessions.set(id, session);
      return session;
    });
    vi.spyOn(client, 'getCheckoutSession').mockImplementation(async (id) => {
      const s = this.sessions.get(id);
      if (!s) throw new StripeRequestError(404, 'resource_missing', 'No such session');
      return s;
    });
    vi.spyOn(client, 'expireCheckoutSession').mockImplementation(async (id) => {
      const s = this.sessions.get(id)!;
      if (s.status !== 'open') throw new StripeRequestError(400, 'checkout_session_not_open', 'Not open');
      s.status = 'expired';
      return s;
    });
    vi.spyOn(client, 'createRefund').mockImplementation(async (paymentIntent, account, key) => {
      this.refunds.push({ paymentIntent, account, key });
      return { id: `re_${this.n}`, status: 'succeeded' };
    });
  }

  /** The client pays on Stripe's page. */
  pay(sessionId: string) {
    const s = this.sessions.get(sessionId)!;
    s.status = 'complete';
    s.payment_status = 'paid';
    s.payment_intent = `pi_${this.run}_${++this.n}`;
    return s.payment_intent;
  }

  sessionOf(checkoutUrl: string) {
    return checkoutUrl.split('/').pop()!;
  }
}

describe('Deposits (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stripe = new FakeStripe();
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const owner = { email: `dep-owner-${stamp}@test.local`, password: pw, name: 'Dee Owner' };

  let ownerToken = '';
  let stylistToken = '';
  let stylistMemberId = '';
  let salonId = '';
  let slug = '';
  let designerId = '';
  let serviceId = '';
  let account = '';
  let hour = 0;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  /** A fresh slot for every booking: hourly from 9:00, starting three days out. */
  const nextSlot = () => {
    const day = addDays(todayIn(LA), 3 + Math.floor(hour / 8));
    const at = localToUtc(day, (9 + (hour % 8)) * 60, LA).toISOString();
    hour += 1;
    return at;
  };
  const guest = (label: string) => ({ name: label, email: `dep-${label}-${stamp}@test.local` });
  const emails = () => {
    const spy = vi.spyOn(app.get(NotificationsService), 'emit');
    return {
      of: (type: string) => spy.mock.calls.map((c) => c[0]).filter((e) => e.type === type),
      done: () => spy.mockRestore(),
    };
  };
  const book = (customer: { name: string; email: string }, startAt = nextSlot(), token?: string) => {
    const req = api().post(`/public/salons/${slug}/appointments`);
    if (token) req.set(auth(token));
    return req.send({ designerId, serviceId, startAt, customer: { phone: '212-555-0100', ...customer }, locale: 'ko' });
  };
  const settle = (sessionId: string) => api().post(`/public/deposits/sessions/${sessionId}/settle`);
  /** A paid online booking. */
  const bookAndPay = async (who = guest(`paid${hour}`), token?: string) => {
    const res = await book(who, undefined, token).expect(201);
    const session = stripe.sessionOf(res.body.checkoutUrl);
    const pi = stripe.pay(session);
    const settled = await settle(session).expect(200);
    return { id: res.body.id as string, session, pi, body: settled.body };
  };
  const signed = (event: object) => {
    const payload = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', WHSEC).update(`${t}.${payload}`).digest('hex');
    return api().post('/billing/webhook/connect').set('stripe-signature', `t=${t},v1=${v1}`).set('content-type', 'application/json').send(payload);
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    stripe.install(app.get(StripeClient));
    Object.defineProperty(app.get(DepositsService), 'configured', { get: () => true });
    const config = app.get(ConfigService);
    const get = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation(((key: string, ...rest: unknown[]) =>
      key === 'STRIPE_CONNECT_WEBHOOK_SECRET' ? WHSEC : (get as (...a: unknown[]) => unknown)(key, ...rest)) as typeof config.get);

    ownerToken = (await api().post('/auth/register').send(owner).expect(201)).body.accessToken;
    await approveBusiness(app, owner.email);
    slug = `dep-${stamp}`;
    salonId = (await api().post('/salons').set(auth(ownerToken)).send({ name: 'Deposit Studio', slug, timezone: LA }).expect(201)).body.id;
    designerId = (await api().get(`/salons/${salonId}/members`).set(auth(ownerToken)).expect(200)).body[0].id;
    await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ slotIntervalMin: 60, maxUpcomingPerClient: null }).expect(200);
    const allWeek = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinutes: 540, endMinutes: 1020 }));
    await api().put(`/salons/${salonId}/hours/rules`).set(auth(ownerToken)).send({ rules: allWeek }).expect(200);
    await api().put(`/salons/${salonId}/members/${designerId}/availability/rules`).set(auth(ownerToken)).send({ rules: allWeek }).expect(200);
    serviceId = (
      await api()
        .post(`/salons/${salonId}/services`)
        .set(auth(ownerToken))
        .send({ designerId, name: 'Color', priceCents: 8000, durationMin: 60, depositType: 'FIXED', depositValue: 2000 })
        .expect(201)
    ).body.id;

    const stylist = await api().post('/auth/register').send({ email: `dep-stylist-${stamp}@test.local`, password: pw, name: 'Sid Stylist' }).expect(201);
    stylistToken = stylist.body.accessToken;
    stylistMemberId = (await prisma.salonMembership.create({ data: { salonId, userId: stylist.body.user.id, roles: ['DESIGNER'], displayName: 'Sid' } })).id;
  });

  afterAll(async () => {
    await app.close();
  });

  // ---------- Connecting ----------

  describe('Settings → Payments', () => {
    it('is for managers only', async () => {
      await api().get(`/salons/${salonId}/payments`).set(auth(stylistToken)).expect(403);
      await api().post(`/salons/${salonId}/payments/connect`).set(auth(stylistToken)).expect(403);
    });

    it('takes no deposit before Stripe is connected, whatever the service says', async () => {
      const status = await api().get(`/salons/${salonId}/payments`).set(auth(ownerToken)).expect(200);
      expect(status.body).toEqual({ connect: 'none', depositsEnabled: false, depositPolicy: null, active: false });
      const page = await api().get(`/salons/by-slug/${slug}`).expect(200);
      expect(page.body.depositsActive).toBe(false);
      expect(page.body.designers[0].services[0].depositCents).toBeNull();
    });

    it('connects once, resumes on a second press, and goes ready when Stripe says so', async () => {
      const first = await api().post(`/salons/${salonId}/payments/connect`).set(auth(ownerToken)).expect(200);
      account = (await prisma.salon.findUniqueOrThrow({ where: { id: salonId } })).stripeAccountId!;
      expect(first.body.url).toBe(`https://connect.stripe.test/${account}`);
      await api().post(`/salons/${salonId}/payments/connect`).set(auth(ownerToken)).expect(200);
      expect(stripe.accounts.size).toBe(1);

      expect((await api().post(`/salons/${salonId}/payments/refresh`).set(auth(ownerToken)).expect(200)).body.connect).toBe('pending');
      // Everything handed in, Stripe still checking: no onboarding to send the manager back to.
      stripe.accounts.get(account)!.due = [];
      expect((await api().post(`/salons/${salonId}/payments/refresh`).set(auth(ownerToken)).expect(200)).body.connect).toBe('verifying');
      stripe.accounts.get(account)!.due = undefined;
      stripe.accounts.get(account)!.charges_enabled = true;
      expect((await api().post(`/salons/${salonId}/payments/refresh`).set(auth(ownerToken)).expect(200)).body.connect).toBe('ready');
    });

    it('takes deposits once switched on, and shows the business’s own words', async () => {
      const on = await api()
        .patch(`/salons/${salonId}/payments`)
        .set(auth(ownerToken))
        .send({ depositsEnabled: true, depositPolicy: '  Color deposits go toward your service.  ' })
        .expect(200);
      expect(on.body).toMatchObject({ active: true, depositPolicy: 'Color deposits go toward your service.' });
      const page = await api().get(`/salons/by-slug/${slug}`).expect(200);
      expect(page.body).toMatchObject({ depositsActive: true, depositPolicy: 'Color deposits go toward your service.' });
      expect(page.body.designers[0].services[0].depositCents).toBe(2000);
    });
  });

  // ---------- Per service ----------

  describe('a service’s deposit', () => {
    const create = (body: object) =>
      api().post(`/salons/${salonId}/services`).set(auth(ownerToken)).send({ designerId, name: 'Trim', priceCents: 3000, durationMin: 30, ...body });

    it('refuses amounts that cannot be charged', async () => {
      await create({ depositType: 'FIXED', depositValue: 4000 }).expect(400); // more than the price
      await create({ depositType: 'FIXED', depositValue: 25 }).expect(400); // under Stripe's $0.50
      await create({ depositType: 'PERCENT', depositValue: 101 }).expect(400);
      await create({ depositType: 'PERCENT', depositValue: 1 }).expect(400); // 1% of $30 is 30 cents
      await create({ priceCents: 0, depositType: 'FIXED', depositValue: 100 }).expect(400);
      await create({ depositType: 'FIXED' }).expect(400);
    });

    it('works a percentage out against the price', async () => {
      const id = (await create({ name: 'Pct', depositType: 'PERCENT', depositValue: 25 }).expect(201)).body.id;
      const page = await api().get(`/salons/by-slug/${slug}`).expect(200);
      expect(page.body.designers[0].services.find((s: { id: string }) => s.id === id).depositCents).toBe(750);
    });

    it('re-checks the deposit against a new price, and clears the value when turned off', async () => {
      const id = (await create({ name: 'Fixed', depositType: 'FIXED', depositValue: 2500 }).expect(201)).body.id;
      await api().patch(`/salons/${salonId}/services/${id}`).set(auth(ownerToken)).send({ priceCents: 2000 }).expect(400);
      const off = await api().patch(`/salons/${salonId}/services/${id}`).set(auth(ownerToken)).send({ depositType: 'NONE' }).expect(200);
      expect(off.body).toMatchObject({ depositType: 'NONE', depositValue: null });
    });

    it('leaves every field a patch does not mention alone', async () => {
      // Zod 4 applies defaults inside .partial(): this patch used to reset the
      // buffer, double booking, active and (now) the deposit.
      const id = (
        await create({ name: 'Long', priceCents: 9000, durationMin: 90, bufferMin: 15, allowsDoubleBooking: true, active: false, depositType: 'FIXED', depositValue: 1000 }).expect(201)
      ).body.id;
      const res = await api().patch(`/salons/${salonId}/services/${id}`).set(auth(ownerToken)).send({ priceCents: 9500 }).expect(200);
      expect(res.body).toMatchObject({ priceCents: 9500, bufferMin: 15, allowsDoubleBooking: true, active: false, depositType: 'FIXED', depositValue: 1000 });
    });
  });

  // ---------- Booking online ----------

  describe('booking online', () => {
    it('holds the slot while the client pays, then confirms on payment, and emails once', async () => {
      const mail = emails();
      const who = guest('pay');
      const res = await book(who).expect(201);
      expect(res.body).toMatchObject({ status: 'PENDING', confirmBy: null, deposit: { cents: 2000, status: 'AWAITING' } });
      const session = stripe.sessionOf(res.body.checkoutUrl);
      const s = stripe.sessions.get(session)!;
      expect(s.account).toBe(account);
      expect(s.params.success_url).toBe(`http://localhost:3000/ko/${slug}?deposit={CHECKOUT_SESSION_ID}`);
      expect(s.params.customer_email).toBe(who.email);
      // Paying replaces the emailed confirmation link.
      expect(mail.of('appointment.confirm_request')).toHaveLength(0);

      expect((await settle(session).expect(200)).body.status).toBe('PENDING'); // not paid yet
      stripe.pay(session);
      const paid = await settle(session).expect(200);
      expect(paid.body).toMatchObject({ status: 'CONFIRMED', deposit: { cents: 2000, status: 'PAID' } });
      await settle(session).expect(200); // the webhook arriving after the return page
      const booked = mail.of('appointment.booked');
      expect(booked).toHaveLength(1);
      expect(booked[0].data).toMatchObject({ deposit: { cents: 2000, status: 'PAID' } });
      mail.done();
    });

    it('settles from a signed Connect webhook, and refuses an unsigned one', async () => {
      const res = await book(guest('hook')).expect(201);
      const session = stripe.sessionOf(res.body.checkoutUrl);
      stripe.pay(session);
      await api().post('/billing/webhook/connect').send({ type: 'checkout.session.completed' }).expect(401);
      await signed({ id: 'evt_1', type: 'checkout.session.completed', account, data: { object: { id: session, object: 'checkout.session' } } }).expect(200);
      const row = await prisma.appointment.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(row).toMatchObject({ status: 'CONFIRMED', depositStatus: 'PAID' });
    });

    it('gives the slot back at once when the client leaves Stripe’s page', async () => {
      const startAt = nextSlot();
      const res = await book(guest('leave'), startAt).expect(201);
      await api().post(`/public/deposits/holds/${res.body.id}/release`).expect(204);
      expect(stripe.sessions.get(stripe.sessionOf(res.body.checkoutUrl))!.status).toBe('expired');
      expect((await prisma.appointment.findUniqueOrThrow({ where: { id: res.body.id } })).status).toBe('CANCELLED');
      await book(guest('next'), startAt).expect(201);
    });

    it('refunds a payment that lands after its hold was released', async () => {
      const res = await book(guest('slow')).expect(201);
      const session = stripe.sessionOf(res.body.checkoutUrl);
      // Backdate this row's own hold rather than moving the sweep's clock.
      await prisma.appointment.update({ where: { id: res.body.id }, data: { confirmBy: new Date(Date.now() - 1000) } });
      await app.get(AppointmentsService).releaseUnconfirmed();
      const pi = stripe.pay(session);
      const late = await settle(session).expect(200);
      expect(late.body).toMatchObject({ status: 'CANCELLED', deposit: { status: 'REFUNDED' } });
      expect(stripe.refunds.some((r) => r.paymentIntent === pi)).toBe(true);
    });

    it('never releases a hold that has been paid', async () => {
      const res = await book(guest('swept')).expect(201);
      await prisma.appointment.update({
        where: { id: res.body.id },
        data: { confirmBy: new Date(Date.now() - 1000), depositStatus: 'PAID', depositPaymentIntentId: `pi_swept_${stamp}` },
      });
      await app.get(AppointmentsService).releaseUnconfirmed();
      expect((await prisma.appointment.findUniqueOrThrow({ where: { id: res.body.id } })).status).toBe('PENDING');
    });

    it('books the ordinary way when deposits are switched off', async () => {
      await api().patch(`/salons/${salonId}/payments`).set(auth(ownerToken)).send({ depositsEnabled: false }).expect(200);
      const mail = emails();
      const res = await book(guest('off')).expect(201);
      expect(res.body).toMatchObject({ status: 'PENDING', deposit: null });
      expect(res.body.checkoutUrl).toBeUndefined();
      expect(mail.of('appointment.confirm_request')).toHaveLength(1);
      mail.done();
      await api().patch(`/salons/${salonId}/payments`).set(auth(ownerToken)).send({ depositsEnabled: true }).expect(200);
    });
  });

  // ---------- Where the money goes ----------

  describe('canceling and refunds', () => {
    it('refunds a client who cancels online', async () => {
      const reg = await api().post('/auth/register').send({ email: `dep-client-${stamp}@test.local`, password: pw, name: 'Cleo Client' }).expect(201);
      await prisma.user.update({ where: { id: reg.body.user.id }, data: { emailVerifiedAt: new Date() } });
      const { id, pi } = await bookAndPay({ name: 'Cleo Client', email: `dep-client-${stamp}@test.local` }, reg.body.accessToken);
      const mail = emails();
      const res = await api().post(`/me/appointments/${id}/cancel`).set(auth(reg.body.accessToken)).expect(200);
      expect(res.body).toMatchObject({ status: 'CANCELLED', deposit: { status: 'REFUNDED' } });
      expect(stripe.refunds.find((r) => r.paymentIntent === pi)).toMatchObject({ account, key: `refund-${pi}` });
      expect(mail.of('appointment.cancelled')[0].data).toMatchObject({ deposit: { status: 'REFUNDED' } });
      mail.done();
    });

    it('refunds when the business cancels before the window, and will not keep it then', async () => {
      const { id, pi } = await bookAndPay();
      await api().patch(`/salons/${salonId}/appointments/${id}`).set(auth(ownerToken)).send({ status: 'CANCELLED', keepDeposit: true }).expect(409);
      const res = await api().patch(`/salons/${salonId}/appointments/${id}`).set(auth(ownerToken)).send({ status: 'CANCELLED' }).expect(200);
      expect(res.body.deposit).toMatchObject({ status: 'REFUNDED' });
      expect(stripe.refunds.some((r) => r.paymentIntent === pi)).toBe(true);
    });

    it('lets the business keep it on a late cancellation', async () => {
      const { id, pi } = await bookAndPay();
      // Two weeks' window puts a booking three days out inside it.
      await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ cancelWindowHours: 336 }).expect(200);
      try {
        const mail = emails();
        const res = await api().patch(`/salons/${salonId}/appointments/${id}`).set(auth(ownerToken)).send({ status: 'CANCELLED', keepDeposit: true }).expect(200);
        expect(res.body.deposit).toMatchObject({ status: 'PAID' });
        expect(stripe.refunds.some((r) => r.paymentIntent === pi)).toBe(false);
        expect(mail.of('appointment.cancelled')[0].data).toMatchObject({ deposit: { status: 'PAID' } });
        mail.done();
      } finally {
        await api().patch(`/salons/${salonId}`).set(auth(ownerToken)).send({ cancelWindowHours: 24 }).expect(200);
      }
    });

    it('refunds on a manager’s word only, and once', async () => {
      const { id } = await bookAndPay();
      await api().post(`/salons/${salonId}/appointments/${id}/deposit/refund`).set(auth(stylistToken)).expect(403);
      const res = await api().post(`/salons/${salonId}/appointments/${id}/deposit/refund`).set(auth(ownerToken)).expect(200);
      expect(res.body.deposit).toMatchObject({ status: 'REFUNDED', refundedAt: expect.any(String) });
      await api().post(`/salons/${salonId}/appointments/${id}/deposit/refund`).set(auth(ownerToken)).expect(409);
    });

    it('mirrors a full refund made in the business’s own Stripe dashboard', async () => {
      const { id, pi } = await bookAndPay();
      await signed({ id: 'evt_2', type: 'charge.refunded', account, data: { object: { id: 'ch_1', object: 'charge', payment_intent: pi, refunded: true } } }).expect(200);
      expect((await prisma.appointment.findUniqueOrThrow({ where: { id } })).depositStatus).toBe('REFUNDED');
    });

    it('syncs the account when Stripe says it changed', async () => {
      stripe.accounts.get(account)!.charges_enabled = false;
      await signed({ id: 'evt_3', type: 'account.updated', account, data: { object: { id: account, object: 'account' } } }).expect(200);
      expect((await api().get(`/salons/${salonId}/payments`).set(auth(ownerToken)).expect(200)).body.connect).toBe('pending');
      stripe.accounts.get(account)!.charges_enabled = true;
      await signed({ id: 'evt_4', type: 'account.updated', account, data: { object: { id: account, object: 'account' } } }).expect(200);
    });
  });

  // ---------- Requests for bookings staff made ----------

  describe('a deposit request', () => {
    const staffBook = async (customer: object, token = ownerToken, designer = designerId, service = serviceId) =>
      (await api().post(`/salons/${salonId}/appointments`).set(auth(token)).send({ designerId: designer, serviceId: service, startAt: nextSlot(), customer }).expect(201)).body
        .id as string;

    it('emails the client a link, which pays and then says so', async () => {
      const who = guest('phone');
      const id = await staffBook(who);
      const mail = emails();
      const res = await api().post(`/salons/${salonId}/appointments/${id}/deposit/request`).set(auth(ownerToken)).send({}).expect(200);
      expect(res.body).toMatchObject({ status: 'CONFIRMED', deposit: { cents: 2000, status: 'REQUESTED' } });
      const sent = mail.of('appointment.deposit_request');
      mail.done();
      expect(sent).toHaveLength(1);
      expect(sent[0].to.email).toBe(who.email);
      expect(sent[0].data).toMatchObject({ amountCents: 2000, cancelWindowHours: 24, depositPolicy: 'Color deposits go toward your service.' });
      const token = new URL((sent[0].data as { link: string }).link).pathname.split('/').pop()!;

      expect((await api().get(`/public/deposits/pay/${token}`).expect(200)).body).toMatchObject({ state: 'open', amountCents: 2000, serviceName: 'Color' });
      const checkout = await api().post(`/public/deposits/pay/${token}/checkout`).expect(200);
      const session = stripe.sessionOf(checkout.body.url);
      expect(stripe.sessions.get(session)!.params.success_url).toBe(`http://localhost:3000/pay/${token}?paid={CHECKOUT_SESSION_ID}`);
      stripe.pay(session);
      // Paying a request confirms nothing new: the booking already stood.
      expect((await settle(session).expect(200)).body).toMatchObject({ status: 'CONFIRMED', deposit: { status: 'PAID' } });
      expect((await api().get(`/public/deposits/pay/${token}`).expect(200)).body.state).toBe('paid');
      await api().post(`/public/deposits/pay/${token}/checkout`).expect(409);
      await api().post(`/salons/${salonId}/appointments/${id}/deposit/request`).set(auth(ownerToken)).send({}).expect(409);
    });

    it('replaces the link when sent again, and closes it when the booking is canceled', async () => {
      const id = await staffBook(guest('resend'));
      const tokens: string[] = [];
      for (let i = 0; i < 2; i++) {
        const mail = emails();
        await api().post(`/salons/${salonId}/appointments/${id}/deposit/request`).set(auth(ownerToken)).send({ amountCents: 1500 }).expect(200);
        tokens.push(new URL((mail.of('appointment.deposit_request')[0].data as { link: string }).link).pathname.split('/').pop()!);
        mail.done();
      }
      await api().get(`/public/deposits/pay/${tokens[0]}`).expect(404);
      expect((await api().get(`/public/deposits/pay/${tokens[1]}`).expect(200)).body).toMatchObject({ state: 'open', amountCents: 1500 });
      await api().patch(`/salons/${salonId}/appointments/${id}`).set(auth(ownerToken)).send({ status: 'CANCELLED' }).expect(200);
      await api().get(`/public/deposits/pay/${tokens[1]}`).expect(404);
    });

    it('refuses what cannot be charged or reached', async () => {
      const id = await staffBook(guest('limits'));
      await api().post(`/salons/${salonId}/appointments/${id}/deposit/request`).set(auth(ownerToken)).send({ amountCents: 9000 }).expect(400);
      const noEmail = await staffBook({ name: 'Walk In' });
      await api().post(`/salons/${salonId}/appointments/${noEmail}/deposit/request`).set(auth(ownerToken)).send({}).expect(409);
    });

    it('can be sent by the team member whose appointment it is, never by another', async () => {
      await api().post(`/salons/${salonId}/menu`).set(auth(ownerToken)).send({ items: [{ name: 'Sid cut', defaultPriceCents: 4000, defaultDurationMin: 60 }] }).expect(201);
      const own = (
        await api().post(`/salons/${salonId}/services`).set(auth(stylistToken)).send({ name: 'Sid cut', priceCents: 4000, durationMin: 60 }).expect(201)
      ).body.id;
      const allWeek = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinutes: 540, endMinutes: 1020 }));
      await api().put(`/salons/${salonId}/members/${stylistMemberId}/availability/rules`).set(auth(ownerToken)).send({ rules: allWeek }).expect(200);
      const mine = await staffBook(guest('sid'), stylistToken, stylistMemberId, own);
      // No deposit set on the service, so the sender names the amount.
      await api().post(`/salons/${salonId}/appointments/${mine}/deposit/request`).set(auth(stylistToken)).send({}).expect(400);
      await api().post(`/salons/${salonId}/appointments/${mine}/deposit/request`).set(auth(stylistToken)).send({ amountCents: 1000 }).expect(200);
      const someoneElses = await staffBook(guest('notsid'));
      await api().post(`/salons/${salonId}/appointments/${someoneElses}/deposit/request`).set(auth(stylistToken)).send({}).expect(403);
    });
  });
});
