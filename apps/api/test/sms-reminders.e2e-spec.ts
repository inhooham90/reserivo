import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addDays, localToUtc, todayIn } from '@reserivo/shared';
import cookieParser from 'cookie-parser';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { CustomersService } from '../src/customers/customers.service.js';
import { SmsService } from '../src/notifications/sms.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RemindersService } from '../src/reminders/reminders.service.js';
import { approveBusiness } from './business.js';

const LA = 'America/Los_Angeles';
const HOUR = 3_600_000;
const MIN = 60_000;

/**
 * Text reminders and the consent behind them. SmsService is switched on and
 * its send stubbed, so nothing leaves the machine.
 *
 * The sweep covers the whole shared test database, so it always runs at the
 * real `now`; each test moves its own appointment into position instead.
 */
describe('SMS reminders (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let reminders: RemindersService;
  let customers: CustomersService;
  let send: { mock: { calls: [string, string][] } };
  const stamp = Date.now();
  const pw = 'correct horse battery';
  const owner = { email: `sms-own-${stamp}@test.local`, password: pw, name: 'Sam Owner' };

  let ownToken = '';
  let salonId = '';
  let slug = '';
  let memberId = '';
  let serviceId = '';
  let day = 3;

  const api = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  /** A distinct test number per case, so stubbed sends can be told apart. */
  const phoneFor = (n: number) => `+1201555${String(stamp % 1000).padStart(3, '0')}${n}`;

  /** A guest booking with consent, on a day of its own so none overlap. */
  const book = async (n: number) => {
    const startAt = localToUtc(addDays(todayIn(LA), day++), 600, LA);
    return (
      await api()
        .post(`/public/salons/${slug}/appointments`)
        .send({
          designerId: memberId,
          serviceId,
          startAt: startAt.toISOString(),
          customer: { name: `Texted ${n}`, email: `sms-cust-${n}-${stamp}@test.local`, phone: phoneFor(n), smsConsent: true },
        })
        .expect(201)
    ).body.id as string;
  };

  /** Places an appointment so its reminder `hours` before was due `overdueMs` ago, booked well before that. */
  const dueAgo = async (id: string, hours: number, overdueMs: number) => {
    const startAt = new Date(Date.now() + hours * HOUR - overdueMs);
    // Half an hour long, so cases placed a few minutes apart never overlap.
    const endAt = new Date(startAt.getTime() + 30 * MIN);
    await prisma.appointment.update({
      where: { id },
      data: { startAt, endAt, blockEndAt: endAt, createdAt: new Date(Date.now() - 3 * 24 * HOUR) },
    });
  };

  const rows = (id: string) =>
    prisma.appointmentReminder.findMany({ where: { appointmentId: id }, select: { hoursBefore: true, channel: true } });
  const textsTo = (phone: string) => send.mock.calls.filter(([to]) => to === phone).map(([, body]) => body);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    reminders = app.get(RemindersService);
    customers = app.get(CustomersService);

    const sms = app.get(SmsService);
    vi.spyOn(sms, 'enabled', 'get').mockReturnValue(true);
    send = vi.spyOn(sms, 'send').mockResolvedValue(undefined);

    ownToken = (await api().post('/auth/register').send(owner).expect(201)).body.accessToken;
    await approveBusiness(app, owner.email);
    slug = `sms-reminders-${stamp}`;
    salonId = (await api().post('/salons').set(auth(ownToken)).send({ name: 'Text Studio', slug, timezone: LA }).expect(201)).body.id;
    memberId = (await api().get(`/salons/${salonId}/members`).set(auth(ownToken)).expect(200)).body[0].id;

    const allDay = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinutes: 0, endMinutes: 1440 }));
    await api().put(`/salons/${salonId}/hours/rules`).set(auth(ownToken)).send({ rules: allDay }).expect(200);
    await api().put(`/salons/${salonId}/members/${memberId}/availability/rules`).set(auth(ownToken)).send({ rules: allDay }).expect(200);
    // All three offered times: the 48-hour one must stay email-only.
    await api()
      .patch(`/salons/${salonId}`)
      .set(auth(ownToken))
      .send({ slotIntervalMin: 60, reminderHoursBefore: [48, 24, 2] })
      .expect(200);
    serviceId = (
      await api().post(`/salons/${salonId}/services`).set(auth(ownToken)).send({ name: 'Trim', priceCents: 3000, durationMin: 60 }).expect(201)
    ).body.id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  it('texts the day-before reminder, never the 48-hour one', async () => {
    const id = await book(1);
    await dueAgo(id, 24, MIN);
    await reminders.sweep(new Date());

    const texts = textsTo(phoneFor(1));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatch(/^Text Studio \(via Morrri\): reminder, your Trim with .+ is tomorrow \(.+\)\. Reply STOP to opt out\.$/);
    const sent = await rows(id);
    expect(sent).toContainEqual({ hoursBefore: 48, channel: 'EMAIL' });
    expect(sent).toContainEqual({ hoursBefore: 24, channel: 'SMS' });
    expect(sent).not.toContainEqual({ hoursBefore: 48, channel: 'SMS' });
  });

  it('drops a text more than an hour late, and still sends the email', async () => {
    const id = await book(2);
    await dueAgo(id, 24, 61 * MIN);
    await reminders.sweep(new Date());

    expect(textsTo(phoneFor(2))).toEqual([]);
    const sent = await rows(id);
    expect(sent).toContainEqual({ hoursBefore: 24, channel: 'EMAIL' });
    expect(sent.some((r) => r.channel === 'SMS')).toBe(false);
  });

  it('a guest cannot switch texts on for a known client’s phone', async () => {
    const email = `sms-known-${stamp}@test.local`;
    const known = await customers.resolveForBooking(salonId, null, { name: 'Known Client', email, phone: '(201) 555-0100' });
    expect(known.smsConsentAt).toBeNull();

    // Someone else books with that email, a number of their own, and ticks the box.
    const after = await customers.resolveForBooking(salonId, null, { name: 'Stranger', email, phone: '(917) 555-0199', smsConsent: true });
    expect(after.phone).toBe('(201) 555-0100');
    expect(after.smsConsentAt).toBeNull();

    // The same number in another format is the same number.
    const own = await customers.resolveForBooking(salonId, null, { name: 'Known Client', email, phone: '+12015550100', smsConsent: true });
    expect(own.smsConsentAt).toBeInstanceOf(Date);
  });

  it('a manager changing the number ends consent; reformatting it does not', async () => {
    const row = await customers.resolveForBooking(salonId, null, {
      name: 'Moving Client',
      email: `sms-move-${stamp}@test.local`,
      phone: '(201) 555-0111',
      smsConsent: true,
    });
    expect(row.smsConsentAt).toBeInstanceOf(Date);
    const consentOf = async () => (await prisma.customer.findUniqueOrThrow({ where: { id: row.id } })).smsConsentAt;

    await api().patch(`/salons/${salonId}/customers/${row.id}`).set(auth(ownToken)).send({ phone: '+1 201 555 0111' }).expect(200);
    expect(await consentOf()).toBeInstanceOf(Date);

    await api().patch(`/salons/${salonId}/customers/${row.id}`).set(auth(ownToken)).send({ phone: '(201) 555-0222' }).expect(200);
    expect(await consentOf()).toBeNull();
  });

  /**
   * The text sent the moment an online booking is confirmed. Switched on here
   * only; in the product it waits for the amended campaign
   * (SMS_BOOKING_TEXT_ENABLED).
   */
  describe('booking text', () => {
    let enabled: { mockRestore: () => void };
    beforeAll(() => {
      enabled = vi.spyOn(reminders, 'bookingTextEnabled', 'get').mockReturnValue(true);
    });
    afterAll(() => enabled.mockRestore());

    /** Confirms a guest hold the way the emailed link does. */
    const confirm = async (id: string) => {
      const token = `sms-confirm-${id}`;
      await prisma.appointment.update({
        where: { id },
        data: { confirmTokenHash: createHash('sha256').update(token).digest('hex') },
      });
      await api().post('/public/appointments/confirm').send({ token }).expect(200);
    };
    /** The text is sent after the response, so wait for it rather than race it. */
    const settle = () => new Promise((r) => setTimeout(r, 500));

    it('texts once when the guest confirms, never for the unconfirmed hold', async () => {
      const id = await book(11);
      await settle();
      expect(textsTo(phoneFor(11))).toEqual([]);

      await confirm(id);
      await vi.waitFor(() => expect(textsTo(phoneFor(11))).toHaveLength(1));
      expect(textsTo(phoneFor(11))[0]).toMatch(
        /^Text Studio \(via Morrri\): Trim with .+ is booked for \w{3}, \w{3} \d{1,2}, \d{1,2}:\d{2} [AP]M\. Up to 3 msgs\/appt\. Msg&data rates may apply\. HELP for help, STOP to opt out\.$/,
      );

      // A second click on the link, or a direct call, sends nothing more.
      await api().post('/public/appointments/confirm').send({ token: `sms-confirm-${id}` }).expect(200);
      await reminders.sendBookingText(id);
      await settle();
      expect(textsTo(phoneFor(11))).toHaveLength(1);
      expect(await rows(id)).toContainEqual({ hoursBefore: 0, channel: 'SMS' });
    });

    it('sends nothing without consent', async () => {
      const startAt = localToUtc(addDays(todayIn(LA), day++), 600, LA);
      const id = (
        await api()
          .post(`/public/salons/${slug}/appointments`)
          .send({
            designerId: memberId,
            serviceId,
            startAt: startAt.toISOString(),
            customer: { name: 'No Texts', email: `sms-none-${stamp}@test.local`, phone: phoneFor(12) },
          })
          .expect(201)
      ).body.id as string;
      await confirm(id);
      await settle();
      expect(textsTo(phoneFor(12))).toEqual([]);
    });

    it('never texts a booking staff made', async () => {
      const id = await book(13);
      await prisma.appointment.update({ where: { id }, data: { source: 'STAFF', status: 'CONFIRMED' } });
      await reminders.sendBookingText(id);
      expect(textsTo(phoneFor(13))).toEqual([]);
    });
  });
});
