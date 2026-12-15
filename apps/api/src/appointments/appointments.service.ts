import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  addDays,
  ADDRESS_COLUMNS,
  BOOKING_CONFIRM_MINUTES,
  formatAddress,
  storedAddress,
  BLOCKING_STATUSES,
  localToUtc,
  type AnyAvailabilityQuery,
  type BookAnyAppointmentInput,
  completableFrom,
  noShowMarkableFrom,
  NO_SHOW_GRACE_MIN,
  utcToLocal,
  type AvailabilityQuery,
  type AvailabilityResponse,
  type BookAppointmentInput,
  type CustomerAppointment,
  type DiscountReason,
  type FirstVisitCount,
  type RecordRefundInput,
  type TipMethod,
  type TipShare,
  tipSharesSchema,
  type PublicBookingInvite,
  type StaffAppointment,
  type StaffAppointmentsQuery,
  type StaffBookAppointmentInput,
  type UpdateAppointmentInput,
} from '@reserivo/shared';
import {
  DEPOSIT_HOLD_MINUTES,
  type AppointmentDeposit,
  type DepositPayment,
  type Locale,
  type RequestDepositInput,
} from '@reserivo/shared';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { SlotsService } from '../availability/slots.service.js';
import type { Env } from '../config/env.js';
import { TimeBlocksService } from './time-blocks.service.js';
import { BookingGuard, type Admission } from './booking-guard.service.js';
import { BillingService } from '../billing/billing.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { DEPOSIT_UNPAID_REASON, DepositsService } from '../deposits/deposits.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertCanManageMember, assertManager, isManager } from '../tenancy/access.js';
import { Prisma } from '../generated/prisma/client.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { track } from '../observability/posthog.js';

const DOUBLE_BOOKING_CONSTRAINT = 'appointments_no_double_booking';

/** cancelReason written by the release sweep, so the confirm page can say why. */
export const UNCONFIRMED_REASON = 'Not confirmed in time';
/** cancelReason when the confirmation click was refused by the block list or the per-client cap. */
export const REFUSED_REASON = 'Refused at confirmation (blocked or over the booking limit)';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Which customer records belong to this person. Matching by email requires a
 * confirmed address — otherwise signing up as someone@example.com would hand
 * over that person's guest bookings.
 */
/** Wall-clock time in the salon's zone, for messages staff will read. */
function formatLocalTime(at: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timezone }).format(at);
}

export function ownedBy(user: Pick<AuthenticatedUser, 'id' | 'email' | 'emailVerified'>) {
  return user.emailVerified ? { OR: [{ userId: user.id }, { email: user.email }] } : { userId: user.id };
}

/** The DB refused an overlapping PENDING/CONFIRMED appointment for the same designer. */
function isDoubleBooking(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes(DOUBLE_BOOKING_CONSTRAINT) || msg.includes('23P01');
}

type ApptRow = {
  id: string;
  salonId: string;
  designerId: string;
  serviceId: string | null;
  status: 'PENDING' | 'CONFIRMED' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  source: 'ONLINE' | 'STAFF';
  startAt: Date;
  endAt: Date;
  bufferMin: number;
  serviceNameSnapshot: string;
  priceCentsSnapshot: number;
  priceFrom: boolean;
  durationMinSnapshot: number;
  allowsDoubleBooking: boolean;
  paymentMethod: 'CARD' | 'CASH' | 'GIFT_CARD' | 'MOBILE_PAY' | 'PACKAGE' | 'OTHER' | null;
  tipCents: number | null;
  finalPriceCents: number | null;
  priceNote: string | null;
  discountCents: number | null;
  discountReason: DiscountReason | null;
  tipMethod: TipMethod | null;
  tipShares: unknown;
  refundCents: number | null;
  refundReason: string | null;
  refundedAt: Date | null;
  refundedBy: { name: string } | null;
  firstVisit: boolean;
  notes: string | null;
  internalNotes: string | null;
  cancelReason: string | null;
  confirmBy: Date | null;
  depositCents: number | null;
  depositStatus: 'AWAITING' | 'REQUESTED' | 'PAID' | 'REFUNDED' | null;
  depositPaidAt: Date | null;
  depositRefundedAt: Date | null;
  createdAt: Date;
  customer: { id: string; name: string; email: string | null; phone: string | null; userId: string | null };
  designer: { displayName: string };
  salon: { id: string; name: string; slug: string; timezone: string; cancelWindowHours: number; phone: string | null; addressLine: string | null; addressCity: string | null; addressState: string | null; addressZip: string | null };
};

const APPT_INCLUDE = {
  customer: { select: { id: true, name: true, email: true, phone: true, userId: true } },
  designer: { select: { displayName: true } },
  refundedBy: { select: { name: true } },
  salon: { select: { id: true, name: true, slug: true, timezone: true, cancelWindowHours: true, phone: true, ...ADDRESS_COLUMNS } },
} as const;

@Injectable()
export class AppointmentsService {
  private readonly logger = new Logger('Appointments');

  constructor(
    private readonly prisma: PrismaService,
    private readonly slots: SlotsService,
    private readonly customers: CustomersService,
    private readonly notifications: NotificationsService,
    private readonly billing: BillingService,
    private readonly guard: BookingGuard,
    private readonly config: ConfigService<Env, true>,
    private readonly deposits: DepositsService,
    private readonly blocks: TimeBlocksService,
  ) {}

  // ---------- Public ----------

  /** The booking page reads an invitation before showing the form, to pre-fill it or say it no longer works. */
  async publicInvite(slug: string, token: string): Promise<PublicBookingInvite> {
    const salon = await this.salonBySlug(slug);
    const invite = await this.guard.validInvite(salon.id, token);
    return { kind: invite.kind, email: invite.email, name: invite.name };
  }

  async publicAvailability(slug: string, query: AvailabilityQuery): Promise<AvailabilityResponse> {
    const salon = await this.salonBySlug(slug);
    await this.guard.assertCanView(salon, query.invite);
    const service = await this.bookableService(salon.id, query.serviceId, query.designerId);
    return this.slots.compute({ salon, designerId: query.designerId, service, from: query.from, days: query.days, mode: 'public' });
  }

  /**
   * Online booking. The requested start must be one of the slots the engine
   * would offer right now — that single check enforces hours, exceptions,
   * lead time, max advance, grid alignment and known conflicts. The DB
   * constraint then catches anything that slipped in concurrently.
   */
  async bookPublic(
    slug: string,
    input: BookAppointmentInput,
    user: AuthenticatedUser | null,
    ip?: string,
  ): Promise<CustomerAppointment> {
    const salon = await this.salonBySlug(slug);
    // Before anything is read or written for this person: see BookingGuard.
    const admission = await this.guard.admit(salon, input, user, ip);
    const service = await this.bookableService(salon.id, input.serviceId, input.designerId);
    const startAt = new Date(input.startAt);
    const local = utcToLocal(startAt, salon.timezone);

    const offered = await this.slots.compute({
      salon,
      designerId: input.designerId,
      service,
      from: local.date,
      days: 1,
      mode: 'public',
    });
    const iso = startAt.toISOString();
    if (!offered.days[0]?.slots.some((s) => s.startAt === iso)) {
      throw new ConflictException('That time is no longer available. Please pick another slot.');
    }

    const customer = await this.customers.resolveForBooking(salon.id, user, input.customer);
    return this.insertOnline(
      admission,
      {
        salonId: salon.id,
        designerId: input.designerId,
        customerId: customer.id,
        service,
        startAt,
        notes: input.notes ?? null,
        createdByUserId: user?.id ?? null,
      },
      this.depositPlan(salon, service, input.locale),
    );
  }

  /** The deposit an online booking of this service must pay, or null. Each person's own copy decides, so "anyone available" asks for whoever gets it. */
  private depositPlan(
    salon: { id: string; slug: string; stripeAccountId: string | null; stripeChargesEnabled: boolean; depositsEnabled: boolean },
    service: Parameters<DepositsService['depositFor']>[1],
    locale: Locale | undefined,
  ): DepositPlan | null {
    const cents = this.deposits.depositFor(salon, service);
    return cents && salon.stripeAccountId ? { cents, account: salon.stripeAccountId, slug: salon.slug, locale } : null;
  }

  /**
   * Writes an online booking that has passed the guard: uses up the
   * invitation, holds the slot PENDING with an emailed confirmation link when
   * the inbox is not yet proven, and otherwise confirms it outright.
   */
  private async insertOnline(
    admission: Admission,
    args: Omit<Parameters<AppointmentsService['insert']>[0], 'source' | 'status' | 'confirm' | 'bookingInviteId' | 'deposit'>,
    deposit: DepositPlan | null = null,
  ): Promise<CustomerAppointment> {
    if (deposit) return this.insertWithDeposit(admission, args, deposit);
    if (admission.invite) await this.guard.consume(admission.invite);
    const token = admission.needsConfirmation ? randomBytes(32).toString('base64url') : null;
    let row: ApptRow;
    try {
      row = await this.insert({
        ...args,
        source: 'ONLINE',
        status: token ? 'PENDING' : 'CONFIRMED',
        confirm: token
          ? { tokenHash: hashToken(token), by: new Date(Date.now() + BOOKING_CONFIRM_MINUTES * 60_000) }
          : undefined,
        bookingInviteId: admission.invite?.id ?? null,
      });
    } catch (err) {
      if (admission.invite) await this.guard.release(admission.invite);
      throw err;
    }

    if (token) {
      this.notifications.emit({
        type: 'appointment.confirm_request',
        to: { email: row.customer.email, name: row.customer.name },
        data: {
          salonName: row.salon.name,
          designerName: row.designer.displayName,
          serviceName: row.serviceNameSnapshot,
          startAt: row.startAt.toISOString(),
          timezone: row.salon.timezone,
          link: `${this.config.get('WEB_URL')}/confirm/${token}`,
          expiresInMinutes: BOOKING_CONFIRM_MINUTES,
        },
      });
    } else {
      this.notify('appointment.booked', row);
    }
    return this.toCustomerView(row);
  }

  /**
   * An online booking that takes a deposit: held PENDING while the client pays
   * on Stripe's page, and confirmed by the payment (settleDeposit), which takes
   * the place of the emailed confirmation link: paying is a stronger check
   * than an inbox. Nothing is emailed until it is paid. A failure to reach
   * Stripe gives the slot and the invitation back at once.
   */
  private async insertWithDeposit(
    admission: Admission,
    args: Omit<Parameters<AppointmentsService['insert']>[0], 'source' | 'status' | 'confirm' | 'bookingInviteId' | 'deposit'>,
    plan: DepositPlan,
  ): Promise<CustomerAppointment> {
    if (admission.invite) await this.guard.consume(admission.invite);
    let row: ApptRow;
    try {
      row = await this.insert({
        ...args,
        source: 'ONLINE',
        status: 'PENDING',
        deposit: { cents: plan.cents, holdUntil: new Date(Date.now() + DEPOSIT_HOLD_MINUTES * 60_000) },
        bookingInviteId: admission.invite?.id ?? null,
      });
    } catch (err) {
      if (admission.invite) await this.guard.release(admission.invite);
      throw err;
    }

    const page = `${this.config.get('WEB_URL')}${plan.locale && plan.locale !== 'en' ? `/${plan.locale}` : ''}/${plan.slug}`;
    let checkoutUrl: string;
    try {
      checkoutUrl = await this.deposits.createCheckout({
        appointmentId: row.id,
        salonId: row.salonId,
        account: plan.account,
        amountCents: plan.cents,
        ...this.checkoutText(row),
        customerEmail: row.customer.email,
        // Stripe fills in {CHECKOUT_SESSION_ID}; the page settles with it on return.
        successUrl: `${page}?deposit={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${page}?deposit_cancelled=${row.id}`,
      });
    } catch (err) {
      await this.prisma.appointment.updateMany({
        where: { id: row.id, status: 'PENDING' },
        data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: DEPOSIT_UNPAID_REASON },
      });
      if (admission.invite) await this.guard.release(admission.invite);
      throw err;
    }
    return { ...this.toCustomerView(row), checkoutUrl };
  }

  /** What the client sees on Stripe's page and their bank statement line. */
  private checkoutText(row: ApptRow) {
    const when = new Intl.DateTimeFormat('en-US', { timeZone: row.salon.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(row.startAt);
    return { productName: `Deposit: ${row.serviceNameSnapshot}`, productDescription: `${row.salon.name}, with ${row.designer.displayName}, ${when}` };
  }

  /**
   * Back from Stripe (the session id in the return URL), or a Connect webhook.
   * Reads the session from Stripe itself, so a forged id settles nothing. The
   * booking email goes out once, from whichever of the two gets here first.
   */
  async settleDeposit(sessionId: string, account?: string): Promise<CustomerAppointment> {
    const outcome = await this.deposits.settleSessionId(sessionId, account);
    if (!outcome) throw new NotFoundException('Payment not found');
    const row = await this.prisma.appointment.findUniqueOrThrow({ where: { id: outcome.appointmentId }, include: APPT_INCLUDE });
    if (outcome.kind === 'paid' && outcome.confirmed) this.notify('appointment.booked', row);
    return this.toCustomerView(row);
  }

  /** The client pressed back on Stripe's page: release the hold now rather than in 35 minutes. */
  async abandonDeposit(appointmentId: string): Promise<void> {
    const outcome = await this.deposits.abandon(appointmentId);
    if (outcome && typeof outcome === 'object' && outcome.kind === 'paid' && outcome.confirmed) {
      const row = await this.prisma.appointment.findUniqueOrThrow({ where: { id: outcome.appointmentId }, include: APPT_INCLUDE });
      this.notify('appointment.booked', row);
    }
  }

  /** A Connect webhook's checkout.session.completed: the same settling as the return page. */
  async settleDepositFromWebhook(sessionId: string, account: string): Promise<void> {
    try {
      await this.settleDeposit(sessionId, account);
    } catch (err) {
      if (!(err instanceof NotFoundException)) throw err;
    }
  }

  // ---------- Deposit requests (/pay/{token}) ----------

  /** The pay page. A replaced or unknown link is a 404; a settled or closed one says so. */
  async depositPayment(token: string): Promise<DepositPayment> {
    const { row, salon } = await this.byPayToken(token);
    return {
      state: this.payState(row, salon),
      amountCents: row.depositCents ?? 0,
      salon: { name: row.salon.name, slug: row.salon.slug, timezone: row.salon.timezone, cancelWindowHours: row.salon.cancelWindowHours },
      serviceName: row.serviceNameSnapshot,
      designerName: row.designer.displayName,
      startAt: row.startAt.toISOString(),
      priceCents: row.priceCentsSnapshot,
      priceFrom: row.priceFrom,
      depositPolicy: salon.depositPolicy,
    };
  }

  /** "Pay deposit" on the pay page: a fresh Checkout session each press, since a session lasts at most a day. */
  async depositPaymentCheckout(token: string): Promise<{ url: string }> {
    const { row, salon } = await this.byPayToken(token);
    if (this.payState(row, salon) !== 'open') throw new ConflictException('This deposit can’t be paid any more.');
    const page = `${this.config.get('WEB_URL')}/pay/${token}`;
    const url = await this.deposits.createCheckout({
      appointmentId: row.id,
      salonId: row.salonId,
      account: salon.stripeAccountId!,
      amountCents: row.depositCents!,
      ...this.checkoutText(row),
      customerEmail: row.customer.email,
      successUrl: `${page}?paid={CHECKOUT_SESSION_ID}`,
      cancelUrl: page,
    });
    return { url };
  }

  private async byPayToken(token: string) {
    const row = await this.prisma.appointment.findUnique({ where: { depositRequestTokenHash: hashToken(token) }, include: APPT_INCLUDE });
    if (!row) throw new NotFoundException('This payment link isn’t valid. The business may have sent a newer one.');
    const salon = await this.salonById(row.salonId);
    return { row, salon };
  }

  private payState(row: ApptRow, salon: Parameters<DepositsService['isActive']>[0]): DepositPayment['state'] {
    if (row.depositStatus === 'PAID') return 'paid';
    if (row.depositStatus === 'REFUNDED') return 'refunded';
    const open = row.depositStatus === 'REQUESTED' && BLOCKING_STATUSES.includes(row.status) && row.startAt > new Date();
    return open && this.deposits.isActive(salon) && row.depositCents ? 'open' : 'closed';
  }

  /**
   * The emailed link. Idempotent: a second click (or a mail scanner's) finds
   * the booking already confirmed. The status and the deadline are both in
   * the update's filter, so a click racing the release sweep cannot revive a
   * booking whose slot was already given up.
   */
  async confirmByToken(token: string): Promise<CustomerAppointment> {
    const found = await this.prisma.appointment.findUnique({ where: { confirmTokenHash: hashToken(token) }, include: APPT_INCLUDE });
    if (!found) throw new NotFoundException('This confirmation link isn’t valid.');
    if (found.status !== 'PENDING') {
      if (found.status === 'CANCELLED') {
        throw new ConflictException(
          found.cancelReason === UNCONFIRMED_REASON
            ? 'This booking was released because it wasn’t confirmed in time. Please book again.'
            : 'This booking was canceled.',
        );
      }
      return this.toCustomerView(found);
    }

    const now = new Date();
    // The click proves the inbox, so this is where a guest meets the block
    // list and the per-client cap (BookingGuard.admit explains why not sooner).
    // A refusal gives the held slot back at once rather than in 30 minutes.
    const salon = await this.salonById(found.salonId);
    try {
      await this.guard.assertConfirmable(salon, found);
    } catch (err) {
      await this.prisma.appointment.updateMany({
        where: { id: found.id, status: 'PENDING' },
        data: { status: 'CANCELLED', cancelledAt: now, cancelReason: REFUSED_REASON },
      });
      throw err;
    }

    const { count } = await this.prisma.appointment.updateMany({
      where: { id: found.id, status: 'PENDING', confirmBy: { gt: now } },
      data: { status: 'CONFIRMED', confirmBy: null },
    });
    if (!count) throw new ConflictException('This booking was released because it wasn’t confirmed in time. Please book again.');
    const row = await this.prisma.appointment.findUniqueOrThrow({ where: { id: found.id }, include: APPT_INCLUDE });
    this.notify('appointment.booked', row);
    return this.toCustomerView(row);
  }

  /**
   * Releases online bookings nobody confirmed in time. `now` is a parameter so
   * tests can move the clock. A single UPDATE, so two instances running the
   * sweep at once release each row exactly once.
   */
  async releaseUnconfirmed(now = new Date()): Promise<number> {
    const { count } = await this.prisma.appointment.updateMany({
      // A paid hold is about to be confirmed by settle(); never release it.
      where: {
        status: 'PENDING',
        source: 'ONLINE',
        confirmBy: { lte: now },
        OR: [{ depositStatus: null }, { depositStatus: { in: ['AWAITING', 'REQUESTED', 'REFUNDED'] } }],
      },
      data: { status: 'CANCELLED', cancelledAt: now, cancelReason: UNCONFIRMED_REASON },
    });
    return count;
  }

  /**
   * "Anyone available": the union of what each team member would offer for
   * their own copy of the service. Each person's slots come from the same
   * engine as a named booking, so the union can offer nothing that booking
   * one of them directly would refuse.
   */
  async publicAvailabilityAny(slug: string, query: AnyAvailabilityQuery): Promise<AvailabilityResponse> {
    const salon = await this.salonBySlug(slug);
    await this.guard.assertCanView(salon, query.invite);
    const services = await this.bookableServices(salon.id, query.serviceIds);
    const each = await Promise.all(
      services.map((service) =>
        this.slots.compute({ salon, designerId: service.designerId, service, from: query.from, days: query.days, mode: 'public' }),
      ),
    );

    const byDate = new Map<string, Map<string, AvailabilityResponse['days'][number]['slots'][number]>>();
    for (const res of each) {
      for (const day of res.days) {
        const slots = byDate.get(day.date) ?? new Map();
        for (const slot of day.slots) slots.set(slot.startAt, slot);
        byDate.set(day.date, slots);
      }
    }
    const days = [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, slots]) => ({ date, slots: [...slots.values()].sort((a, b) => a.startAt.localeCompare(b.startAt)) }));
    return { timezone: salon.timezone, durationMin: Math.min(...services.map((s) => s.durationMin)), days };
  }

  /**
   * "Anyone available", booked. Of the team members free at that time, the
   * one with the least already booked that day gets it, so walk-in style
   * bookings spread across the team instead of piling on whoever is listed
   * first; ties keep the page's order. If the chosen person is taken in the
   * instant between the check and the insert, the next one is tried.
   */
  async bookPublicAny(
    slug: string,
    input: BookAnyAppointmentInput,
    user: AuthenticatedUser | null,
    ip?: string,
  ): Promise<CustomerAppointment> {
    const salon = await this.salonBySlug(slug);
    const admission = await this.guard.admit(salon, input, user, ip);
    const services = await this.bookableServices(salon.id, input.serviceIds);
    const startAt = new Date(input.startAt);
    const iso = startAt.toISOString();
    const local = utcToLocal(startAt, salon.timezone);

    const offered = await Promise.all(
      services.map((service) =>
        this.slots.compute({ salon, designerId: service.designerId, service, from: local.date, days: 1, mode: 'public' }),
      ),
    );
    const free = services.filter((_, i) => offered[i].days[0]?.slots.some((s) => s.startAt === iso));
    if (free.length === 0) throw new ConflictException('That time is no longer available. Please pick another slot.');

    const dayStart = localToUtc(local.date, 0, salon.timezone);
    const dayEnd = localToUtc(addDays(local.date, 1), 0, salon.timezone);
    const booked = await this.prisma.appointment.findMany({
      where: {
        designerId: { in: free.map((s) => s.designerId) },
        status: { in: [...BLOCKING_STATUSES] },
        startAt: { gte: dayStart, lt: dayEnd },
      },
      select: { designerId: true, startAt: true, endAt: true },
    });
    const load = new Map<string, number>();
    for (const a of booked) load.set(a.designerId, (load.get(a.designerId) ?? 0) + (a.endAt.getTime() - a.startAt.getTime()));
    const ranked = free
      .map((service, order) => ({ service, order, load: load.get(service.designerId) ?? 0 }))
      .sort((a, b) => a.load - b.load || a.order - b.order);

    const customer = await this.customers.resolveForBooking(salon.id, user, input.customer);
    for (const { service } of ranked) {
      try {
        return await this.insertOnline(
          admission,
          {
            salonId: salon.id,
            designerId: service.designerId,
            customerId: customer.id,
            service,
            startAt,
            notes: input.notes ?? null,
            createdByUserId: user?.id ?? null,
          },
          this.depositPlan(salon, service, input.locale),
        );
      } catch (err) {
        // Taken a moment ago by someone else: try the next free person.
        if (!(err instanceof ConflictException)) throw err;
      }
    }
    throw new ConflictException('That time was just taken. Please pick another slot.');
  }

  // ---------- Customer (signed in) ----------

  /** Bookings made with this account, plus guest bookings on a *confirmed* address. */
  async listMine(user: AuthenticatedUser): Promise<CustomerAppointment[]> {
    const rows = await this.prisma.appointment.findMany({
      where: { customer: ownedBy(user) },
      include: APPT_INCLUDE,
      orderBy: { startAt: 'desc' },
      take: 100,
    });
    return rows.map((r) => this.toCustomerView(r));
  }

  async cancelMine(user: AuthenticatedUser, id: string): Promise<CustomerAppointment> {
    const row = await this.prisma.appointment.findFirst({
      where: { id, customer: ownedBy(user) },
      include: APPT_INCLUDE,
    });
    if (!row) throw new NotFoundException('Appointment not found');
    if (!BLOCKING_STATUSES.includes(row.status)) throw new ConflictException('This appointment cannot be canceled');

    const until = this.cancellableUntil(row);
    if (!until || until < new Date()) {
      throw new ConflictException(
        `Online cancellation closes ${row.salon.cancelWindowHours} hours before the appointment. Please contact the business.`,
      );
    }

    const updated = await this.prisma.appointment.update({
      where: { id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledByUserId: user.id, cancelReason: 'Canceled by customer' },
      include: APPT_INCLUDE,
    });
    // Online canceling is only open before the window closes, which is exactly
    // when the rule says a deposit comes back.
    const final = await this.refundAfterCancel(updated);
    this.notify('appointment.cancelled', final);
    return this.toCustomerView(final);
  }

  // ---------- Staff ----------

  async staffAvailability(tenant: TenantContext, query: AvailabilityQuery): Promise<AvailabilityResponse> {
    const salon = await this.salonById(tenant.salonId);
    const service = await this.serviceInSalon(salon.id, query.serviceId, query.designerId);
    return this.slots.compute({
      salon,
      designerId: query.designerId,
      service,
      from: query.from,
      days: query.days,
      mode: 'staff',
      excludeAppointmentId: query.excludeAppointmentId,
    });
  }

  /** Everyone on the team sees the calendar; only managers see contact fields. */
  async listStaff(tenant: TenantContext, query: StaffAppointmentsQuery): Promise<StaffAppointment[]> {
    const salon = await this.salonById(tenant.salonId);
    const rows = await this.prisma.appointment.findMany({
      where: {
        salonId: tenant.salonId,
        ...(query.designerId ? { designerId: query.designerId } : {}),
        startAt: { gte: localToUtc(query.from, 0, salon.timezone), lt: localToUtc(query.to, 1440, salon.timezone) },
      },
      include: APPT_INCLUDE,
      orderBy: { startAt: 'asc' },
    });
    return rows.map((r) => this.toStaffView(r, tenant));
  }

  /**
   * Book on behalf of a customer. Staff are trusted to book outside published
   * hours (walk-ins, favours), so only the double-booking constraint applies.
   */
  async bookStaff(tenant: TenantContext, input: StaffBookAppointmentInput, user: AuthenticatedUser): Promise<StaffAppointment> {
    assertCanManageMember(tenant, input.designerId);
    const service = await this.serviceInSalon(tenant.salonId, input.serviceId, input.designerId);

    // An id must be one of the clients this person can see. Typed details may
    // match someone already on record (by email); booking them is what makes
    // them this person's client, so that links without showing the record.
    const customer = input.customerId
      ? await this.customers.findVisible(tenant, input.customerId)
      : (await this.customers.findOrCreate(tenant, input.customer!)).row;

    const row = await this.insert({
      salonId: tenant.salonId,
      designerId: input.designerId,
      customerId: customer.id,
      service,
      startAt: new Date(input.startAt),
      source: 'STAFF',
      internalNotes: input.internalNotes ?? null,
      createdByUserId: user.id,
      firstVisit: input.firstVisit,
    });
    // Copying an old appointment book over should not email everyone in it.
    if (input.notifyClient !== false) this.notify('appointment.booked', row);
    return this.toStaffView(row, tenant);
  }

  async updateStaff(
    tenant: TenantContext,
    id: string,
    input: UpdateAppointmentInput,
    user: AuthenticatedUser,
  ): Promise<StaffAppointment> {
    const row = await this.prisma.appointment.findFirst({ where: { id, salonId: tenant.salonId }, include: APPT_INCLUDE });
    if (!row) throw new NotFoundException('Appointment not found');
    assertCanManageMember(tenant, row.designerId);

    const isOpen = BLOCKING_STATUSES.includes(row.status);
    // A no-show is a judgement call made minutes after the fact and staff get it
    // wrong, so it is the one final state that can be walked back. Reverting is
    // status-only; reschedule it afterwards if the time also needs to move.
    const undoingNoShow = row.status === 'NO_SHOW' && input.status === 'CONFIRMED' && !input.startAt;
    const reassigning = input.designerId !== undefined && input.designerId !== row.designerId;
    if (reassigning) {
      assertManager(tenant);
      if (input.status) throw new BadRequestException('Change the team member and the status separately');
    }
    if ((input.status || input.startAt || reassigning) && !isOpen && !undoingNoShow) {
      throw new ConflictException(`A ${row.status.toLowerCase().replace('_', '-')} appointment cannot be changed`);
    }
    if (input.status === 'CONFIRMED' && !undoingNoShow) {
      throw new ConflictException('An appointment can only be set back to confirmed to undo a no-show');
    }

    // You cannot have finished a haircut that has not started.
    if (input.status === 'COMPLETED') {
      const completeFrom = completableFrom(row.startAt);
      if (new Date() < completeFrom) {
        throw new ConflictException(
          `This appointment starts at ${formatLocalTime(completeFrom, row.salon.timezone)} — it cannot be completed before then.`,
        );
      }
    }

    // Someone ten minutes late has not missed their appointment.
    if (input.status === 'NO_SHOW') {
      const markableFrom = noShowMarkableFrom(row.startAt);
      if (new Date() < markableFrom) {
        const at = formatLocalTime(markableFrom, row.salon.timezone);
        throw new ConflictException(
          `Too early to call this a no-show — you can from ${at}, ${NO_SHOW_GRACE_MIN} minutes after the start time.`,
        );
      }
    }

    // Keeping a deposit is the late-cancellation case: only on a cancel, and
    // only once the client could no longer have canceled online themselves.
    if (input.keepDeposit) {
      if (input.status !== 'CANCELLED') throw new BadRequestException('A deposit can only be kept when canceling');
      if (new Date() < this.cancelWindowStart(row)) {
        throw new ConflictException(
          `The client could still cancel online and get their deposit back, so it is refunded until ${formatLocalTime(this.cancelWindowStart(row), row.salon.timezone)}.`,
        );
      }
    }

    // How they paid and what they tipped are notes on a finished appointment,
    // so they only make sense once it is one. Null clears a mistaken entry.
    const completed = input.status === 'COMPLETED' || (!input.status && row.status === 'COMPLETED');
    const tipTouched = input.tipCents !== undefined || input.tipMethod !== undefined || input.tipShares !== undefined;
    if ((input.paymentMethod !== undefined || tipTouched) && !completed) {
      const what = input.paymentMethod !== undefined ? 'A payment method' : 'A tip';
      throw new ConflictException(`${what} can only be recorded on a completed appointment`);
    }
    // The price can change while the work is under way (an added treatment,
    // longer hair), from the start time on, so the person doing it can write it
    // down for whoever takes the money. Not before it starts, and not on a
    // canceled or no-show appointment.
    if ((input.finalPriceCents !== undefined || input.priceNote !== undefined || input.discountReason !== undefined) && !completed) {
      const underway = !input.status && isOpen && new Date() >= completableFrom(row.startAt);
      if (!underway) throw new ConflictException('The price can only be changed once the appointment has started');
    }

    const data: Record<string, unknown> = {};
    if (input.internalNotes !== undefined) data.internalNotes = input.internalNotes;
    if (input.paymentMethod !== undefined) data.paymentMethod = input.paymentMethod;
    if (input.firstVisit !== undefined) data.firstVisit = input.firstVisit;
    if (tipTouched) {
      const tip = input.tipCents !== undefined ? input.tipCents : row.tipCents;
      data.tipCents = tip;
      if (!tip) {
        // No tip, so nothing to say about how it was paid or shared.
        if (input.tipMethod || input.tipShares?.length) throw new BadRequestException('Enter the tip first');
        data.tipMethod = null;
        data.tipShares = Prisma.DbNull;
      } else {
        const shares = input.tipShares !== undefined ? (input.tipShares ?? []) : tipSharesOf(row.tipShares);
        if (shares.reduce((sum, s) => sum + s.cents, 0) > tip) throw new BadRequestException('The shares add up to more than the tip');
        if (input.tipMethod !== undefined) data.tipMethod = input.tipMethod;
        if (input.tipShares !== undefined) data.tipShares = shares.length ? shares : Prisma.DbNull;
      }
    }
    if (input.priceNote !== undefined) data.priceNote = input.priceNote || null;
    if (input.finalPriceCents !== undefined) {
      const listed = row.priceCentsSnapshot;
      const charged = input.finalPriceCents ?? listed;
      if (row.refundCents !== null && charged < row.refundCents) {
        throw new ConflictException('The final price cannot be less than what was refunded. Change the refund first.');
      }
      // A caller that says nothing about the discount keeps it, except that
      // "the listed price was charged" means there was none.
      const discount = (input.discountCents !== undefined ? input.discountCents : charged === listed ? null : row.discountCents) || null;
      data.finalPriceCents = charged === listed ? null : charged;
      data.discountCents = discount;
      data.discountReason = discount ? (input.discountReason !== undefined ? input.discountReason : row.discountReason) : null;
      // When the price before any discount is the listed one, nothing about the
      // work changed, and a note saying why it did no longer applies: clear it,
      // or a note left from an earlier change would sit beside the listed price.
      if (charged + (discount ?? 0) === listed) data.priceNote = null;
    } else if (input.discountReason !== undefined && row.discountCents) {
      data.discountReason = input.discountReason;
    }
    if (input.startAt || reassigning) {
      let length = { durationMin: row.durationMinSnapshot, bufferMin: row.bufferMin };
      if (reassigning) {
        // Their own offering of the same menu item: it takes them their own
        // time, but the client keeps the price they booked at.
        const theirs = await this.offeringOf(tenant.salonId, row.serviceId, input.designerId!);
        length = theirs;
        data.designerId = input.designerId;
        data.serviceId = theirs.id;
        data.durationMinSnapshot = theirs.durationMin;
        data.bufferMin = theirs.bufferMin;
        data.allowsDoubleBooking = theirs.allowsDoubleBooking;
      }
      const startAt = input.startAt ? new Date(input.startAt) : row.startAt;
      const blockEndAt = new Date(startAt.getTime() + (length.durationMin + length.bufferMin) * 60_000);
      data.startAt = startAt;
      data.endAt = new Date(startAt.getTime() + length.durationMin * 60_000);
      data.blockEndAt = blockEndAt;
      await this.blocks.assertNotBlocked(reassigning ? input.designerId! : row.designerId, startAt, blockEndAt);
    }
    if (input.status) {
      data.status = input.status;
      if (input.status === 'CANCELLED') {
        data.cancelledAt = new Date();
        data.cancelledByUserId = user.id;
        data.cancelReason = input.cancelReason ?? 'Canceled by the business';
      }
    }

    let updated: ApptRow;
    try {
      updated = await this.prisma.appointment.update({ where: { id }, data, include: APPT_INCLUDE });
    } catch (err) {
      if (isDoubleBooking(err)) throw new ConflictException('That time overlaps another appointment');
      throw err;
    }

    if (input.status === 'CANCELLED') {
      if (updated.depositStatus === 'REQUESTED') {
        // The pay link stops working; settle() would refuse a canceled booking anyway.
        await this.prisma.appointment.update({ where: { id }, data: { depositRequestTokenHash: null } });
      }
      if (!input.keepDeposit) updated = await this.refundAfterCancel(updated);
      this.notify('appointment.cancelled', updated);
    } else if (input.startAt || reassigning) {
      this.notify('appointment.rescheduled', updated, {
        timeChanged: updated.startAt.getTime() !== row.startAt.getTime(),
        designerChanged: reassigning,
      });
    }
    return this.toStaffView(updated, tenant);
  }

  /**
   * Emails the client a link to pay a deposit on a booking staff made (by
   * phone, in person). The booking stands whether or not it is paid; staff
   * see "requested" until it is. Sending again replaces the link.
   *
   * Any staff member who manages the appointment may send it: the email goes
   * to the client without the address ever reaching the sender.
   */
  async requestDeposit(tenant: TenantContext, id: string, input: RequestDepositInput): Promise<StaffAppointment> {
    const row = await this.prisma.appointment.findFirst({ where: { id, salonId: tenant.salonId }, include: APPT_INCLUDE });
    if (!row) throw new NotFoundException('Appointment not found');
    assertCanManageMember(tenant, row.designerId);
    if (!BLOCKING_STATUSES.includes(row.status) || row.startAt <= new Date()) {
      throw new ConflictException('A deposit can only be requested for an upcoming appointment');
    }
    if (row.depositStatus === 'PAID') throw new ConflictException('The deposit for this appointment is already paid');
    if (row.depositStatus === 'AWAITING') throw new ConflictException('The client is paying for this booking online right now');
    const salon = await this.salonById(row.salonId);
    if (!this.deposits.isActive(salon)) throw new ConflictException('Turn on deposits in Settings → Payments first');
    if (!row.customer.email) throw new ConflictException('This client has no email address on record');

    const service = row.serviceId ? await this.prisma.service.findUnique({ where: { id: row.serviceId } }) : null;
    const suggested = service ? this.deposits.depositFor(salon, { ...service, priceCents: row.priceCentsSnapshot }) : null;
    const amount = input.amountCents ?? suggested;
    if (!amount) throw new BadRequestException('This service has no deposit set. Enter an amount.');
    if (row.priceCentsSnapshot > 0 && amount > row.priceCentsSnapshot) throw new BadRequestException('A deposit cannot be more than the price');

    const token = randomBytes(32).toString('base64url');
    const updated = await this.prisma.appointment.update({
      where: { id },
      data: { depositCents: amount, depositStatus: 'REQUESTED', depositRequestTokenHash: hashToken(token) },
      include: APPT_INCLUDE,
    });
    this.notifications.emit({
      type: 'appointment.deposit_request',
      to: { email: updated.customer.email, name: updated.customer.name },
      data: {
        ...this.notifyData(updated),
        amountCents: amount,
        priceCents: updated.priceCentsSnapshot,
        cancelWindowHours: updated.salon.cancelWindowHours,
        depositPolicy: salon.depositPolicy,
        link: `${this.config.get('WEB_URL')}/pay/${token}`,
      },
    });
    return this.toStaffView(updated, tenant);
  }

  /** A full refund, at any time. Managers only (the controller says so): it is the business's money. */
  async refundDeposit(tenant: TenantContext, id: string): Promise<StaffAppointment> {
    const row = await this.prisma.appointment.findFirst({ where: { id, salonId: tenant.salonId }, select: { depositStatus: true } });
    if (!row) throw new NotFoundException('Appointment not found');
    if (row.depositStatus !== 'PAID') throw new ConflictException('There is no paid deposit to refund');
    await this.deposits.refund(id);
    const updated = await this.prisma.appointment.findUniqueOrThrow({ where: { id }, include: APPT_INCLUDE });
    return this.toStaffView(updated, tenant);
  }

  /**
   * Writes down money the business gave back for a finished visit, or corrects
   * what was written. It moves nothing: unlike refundDeposit, which goes
   * through Stripe, this happens on the business's own terminal or till.
   * Managers only (the controller says so).
   */
  async recordRefund(tenant: TenantContext, id: string, input: RecordRefundInput, user: AuthenticatedUser): Promise<StaffAppointment> {
    const row = await this.prisma.appointment.findFirst({ where: { id, salonId: tenant.salonId } });
    if (!row) throw new NotFoundException('Appointment not found');
    if (row.status !== 'COMPLETED') throw new ConflictException('A refund can only be recorded on a completed appointment');
    const charged = row.finalPriceCents ?? row.priceCentsSnapshot;
    if (input.amountCents > charged) throw new BadRequestException('A refund cannot be more than what was charged');
    const updated = await this.prisma.appointment.update({
      where: { id },
      data: { refundCents: input.amountCents, refundReason: input.reason, refundedAt: row.refundedAt ?? new Date(), refundedByUserId: user.id },
      include: APPT_INCLUDE,
    });
    return this.toStaffView(updated, tenant);
  }

  /** Takes back a refund recorded by mistake. */
  async removeRefund(tenant: TenantContext, id: string): Promise<StaffAppointment> {
    const row = await this.prisma.appointment.findFirst({ where: { id, salonId: tenant.salonId }, select: { id: true } });
    if (!row) throw new NotFoundException('Appointment not found');
    const updated = await this.prisma.appointment.update({
      where: { id },
      data: { refundCents: null, refundReason: null, refundedAt: null, refundedByUserId: null },
      include: APPT_INCLUDE,
    });
    return this.toStaffView(updated, tenant);
  }

  /**
   * First visits per team member in one calendar month, so whoever seats
   * walk-ins can share new clients out. Canceled and missed ones never became
   * a visit. Managers only (the controller says so): it compares people.
   */
  async firstVisits(tenant: TenantContext, month: string): Promise<FirstVisitCount[]> {
    const { timezone } = await this.salonById(tenant.salonId);
    const [year, m] = month.split('-').map(Number);
    const next = m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, '0')}`;
    const rows = await this.prisma.appointment.groupBy({
      by: ['designerId', 'source'],
      where: {
        salonId: tenant.salonId,
        firstVisit: true,
        status: { in: ['PENDING', 'CONFIRMED', 'COMPLETED'] },
        startAt: { gte: localToUtc(`${month}-01`, 0, timezone), lt: localToUtc(`${next}-01`, 0, timezone) },
      },
      _count: { _all: true },
    });
    const counts = new Map<string, FirstVisitCount>();
    for (const r of rows) {
      const c = counts.get(r.designerId) ?? { designerId: r.designerId, total: 0, byStaff: 0 };
      c.total += r._count._all;
      if (r.source === 'STAFF') c.byStaff += r._count._all;
      counts.set(r.designerId, c);
    }
    return [...counts.values()];
  }

  // ---------- Internals ----------

  private async insert(args: {
    salonId: string;
    designerId: string;
    customerId: string;
    service: {
      id: string;
      name: string;
      priceCents: number;
      priceFrom: boolean;
      durationMin: number;
      bufferMin: number;
      allowsDoubleBooking: boolean;
    };
    startAt: Date;
    source: 'ONLINE' | 'STAFF';
    /** CONFIRMED unless an online booking is waiting on its email confirmation. */
    status?: 'PENDING' | 'CONFIRMED';
    confirm?: { tokenHash: string; by: Date };
    /** An online booking held while its deposit is paid on Stripe's page. */
    deposit?: { cents: number; holdUntil: Date };
    bookingInviteId?: string | null;
    notes?: string | null;
    internalNotes?: string | null;
    createdByUserId: string | null;
    /** Staff said so; otherwise worked out from the client's record. */
    firstVisit?: boolean;
  }): Promise<ApptRow> {
    // Every path checks blocked time here. Online ones were already held to the
    // engine, which counts blocks as busy; staff bookings meet it only here.
    const blockEndAt = new Date(args.startAt.getTime() + (args.service.durationMin + args.service.bufferMin) * 60_000);
    await this.blocks.assertNotBlocked(args.designerId, args.startAt, blockEndAt);
    // A canceled or missed booking was never a visit, so the next one still is the first.
    const firstVisit =
      args.firstVisit ??
      (await this.prisma.appointment.count({
        where: { customerId: args.customerId, status: { in: ['PENDING', 'CONFIRMED', 'COMPLETED'] } },
      })) === 0;
    try {
      const row = await this.prisma.appointment.create({
        data: {
          salonId: args.salonId,
          designerId: args.designerId,
          customerId: args.customerId,
          serviceId: args.service.id,
          startAt: args.startAt,
          endAt: new Date(args.startAt.getTime() + args.service.durationMin * 60_000),
          blockEndAt,
          bufferMin: args.service.bufferMin,
          status: args.status ?? 'CONFIRMED',
          confirmTokenHash: args.confirm?.tokenHash ?? null,
          confirmBy: args.confirm?.by ?? args.deposit?.holdUntil ?? null,
          depositCents: args.deposit?.cents ?? null,
          depositStatus: args.deposit ? 'AWAITING' : null,
          bookingInviteId: args.bookingInviteId ?? null,
          source: args.source,
          serviceNameSnapshot: args.service.name,
          priceCentsSnapshot: args.service.priceCents,
          priceFrom: args.service.priceFrom,
          durationMinSnapshot: args.service.durationMin,
          // Snapshotted like the price: changing the service later must not
          // silently move an existing appointment in or out of the constraint.
          allowsDoubleBooking: args.service.allowsDoubleBooking,
          notes: args.notes ?? null,
          internalNotes: args.internalNotes ?? null,
          createdByUserId: args.createdByUserId,
          firstVisit,
        },
        include: APPT_INCLUDE,
      });
      // Every booking path ends here, online, anyone-available and staff alike.
      // A guest is no one (null): bookings count, clients never become profiles.
      track('appointment_booked', args.createdByUserId, {
        salon_id: args.salonId,
        source: args.source,
        status: row.status,
        has_deposit: Boolean(args.deposit),
        by_invitation: Boolean(args.bookingInviteId),
      });
      return row;
    } catch (err) {
      if (isDoubleBooking(err)) throw new ConflictException('That time was just taken. Please pick another slot.');
      throw err;
    }
  }

  /** Public paths only, so this is also where an unpaid business stops taking online bookings. Staff bookings never pass here. */
  private async salonBySlug(slug: string) {
    const salon = await this.prisma.salon.findUnique({ where: { slug } });
    if (!salon) throw new NotFoundException('Business not found');
    if (!this.billing.acceptsBookings(salon)) throw new ConflictException('This business isn’t taking online bookings right now');
    return salon;
  }

  private async salonById(id: string) {
    const salon = await this.prisma.salon.findUnique({ where: { id } });
    if (!salon) throw new NotFoundException('Business not found');
    return salon;
  }

  /** Public path: the service must be live and its owner bookable. */
  private async bookableService(salonId: string, serviceId: string, designerId: string) {
    const service = await this.prisma.service.findFirst({
      where: { id: serviceId, salonId, designerId, active: true, designer: { status: 'ACTIVE', roles: { has: 'DESIGNER' } } },
    });
    if (!service) throw new NotFoundException('That service is not available for online booking');
    return service;
  }

  /**
   * "Anyone available": every id must be a live service of a bookable member,
   * in the order given (the page's order, which breaks ties). One service per
   * person, since the point is to choose between people.
   */
  private async bookableServices(salonId: string, serviceIds: string[]) {
    const ids = [...new Set(serviceIds)];
    const rows = await this.prisma.service.findMany({
      where: { id: { in: ids }, salonId, active: true, designer: { status: 'ACTIVE', roles: { has: 'DESIGNER' } } },
    });
    if (rows.length !== ids.length) throw new NotFoundException('That service is not available for online booking');
    if (new Set(rows.map((r) => r.designerId)).size !== rows.length) {
      throw new BadRequestException('Send one service per team member');
    }
    return ids.map((id) => rows.find((r) => r.id === id)!);
  }

  /** Staff path: any service of that designer in this salon, active or not. */
  private async serviceInSalon(salonId: string, serviceId: string, designerId: string) {
    const service = await this.prisma.service.findFirst({ where: { id: serviceId, salonId, designerId } });
    if (!service) throw new BadRequestException('That service does not belong to this team member');
    return service;
  }

  /** Another bookable member's copy of the menu item this service is a copy of. */
  private async offeringOf(salonId: string, serviceId: string | null, designerId: string) {
    const current = serviceId ? await this.prisma.service.findFirst({ where: { id: serviceId, salonId }, select: { menuItemId: true } }) : null;
    if (!current) throw new ConflictException('This service was removed, so the appointment cannot go to someone else. Cancel it and book again.');
    const theirs = await this.prisma.service.findFirst({
      where: { salonId, designerId, menuItemId: current.menuItemId, designer: { status: 'ACTIVE', roles: { has: 'DESIGNER' } } },
    });
    if (!theirs) throw new ConflictException('That team member does not offer this service');
    return theirs;
  }

  /** The last moment a client may cancel online. */
  private cancelWindowStart(row: ApptRow): Date {
    return new Date(row.startAt.getTime() - row.salon.cancelWindowHours * 3_600_000);
  }

  /**
   * Gives a paid deposit back after a cancellation. The cancellation stands if
   * Stripe fails: the deposit then stays PAID on a canceled booking, which
   * the panel shows with its Refund button, and the failure is logged.
   */
  private async refundAfterCancel(row: ApptRow): Promise<ApptRow> {
    if (row.depositStatus !== 'PAID') return row;
    try {
      await this.deposits.refund(row.id);
    } catch (err) {
      this.logger.error(`Refund failed for canceled appointment ${row.id}: ${err instanceof Error ? err.message : String(err)}`);
      return row;
    }
    return this.prisma.appointment.findUniqueOrThrow({ where: { id: row.id }, include: APPT_INCLUDE });
  }

  private cancellableUntil(row: ApptRow): Date | null {
    if (!BLOCKING_STATUSES.includes(row.status)) return null;
    return new Date(row.startAt.getTime() - row.salon.cancelWindowHours * 3_600_000);
  }

  private notify(
    type: 'appointment.booked' | 'appointment.cancelled' | 'appointment.rescheduled',
    row: ApptRow,
    changes: { timeChanged?: boolean; designerChanged?: boolean } = {},
  ) {
    const deposit = depositView(row);
    this.notifications.emit({
      type,
      to: { email: row.customer.email, name: row.customer.name },
      data: { ...this.notifyData(row), ...changes, deposit: deposit && { cents: deposit.cents, status: deposit.status } },
    });
  }

  private notifyData(row: ApptRow) {
    return {
      appointmentId: row.id,
      salonName: row.salon.name,
      designerName: row.designer.displayName,
      serviceName: row.serviceNameSnapshot,
      startAt: row.startAt.toISOString(),
      endAt: row.endAt.toISOString(),
      timezone: row.salon.timezone,
      salonPhone: row.salon.phone,
      salonAddress: formatAddress(storedAddress(row.salon)),
    };
  }

  private toCustomerView(r: ApptRow): CustomerAppointment {
    const until = this.cancellableUntil(r);
    return {
      id: r.id,
      status: r.status,
      startAt: r.startAt.toISOString(),
      endAt: r.endAt.toISOString(),
      serviceName: r.serviceNameSnapshot,
      priceCents: r.priceCentsSnapshot,
      priceFrom: r.priceFrom,
      designerId: r.designerId,
      designerName: r.designer.displayName,
      salon: { id: r.salon.id, name: r.salon.name, slug: r.salon.slug, timezone: r.salon.timezone, phone: r.salon.phone, address: formatAddress(storedAddress(r.salon)) },
      cancellableUntil: until && until > new Date() ? until.toISOString() : null,
      notes: r.notes,
      // A deposit hold also has a deadline, but it is not an emailed link to click.
      confirmBy: r.status === 'PENDING' && r.confirmBy && r.depositStatus !== 'AWAITING' ? r.confirmBy.toISOString() : null,
      deposit: depositView(r),
    };
  }

  /**
   * Everyone on staff sees the whole schedule; managers also see contact
   * fields. What a visit actually cost, the tip and the note on why the price
   * changed reach a non-manager only on their own appointments, the same split
   * as the client record (`CustomersService.detail`). The listed price stays:
   * it is on the public booking page anyway.
   */
  private toStaffView(r: ApptRow, tenant: TenantContext): StaffAppointment {
    const includeContact = isManager(tenant);
    const amountsShown = includeContact || r.designerId === tenant.membership?.id;
    return {
      id: r.id,
      designerId: r.designerId,
      status: r.status,
      source: r.source,
      startAt: r.startAt.toISOString(),
      endAt: r.endAt.toISOString(),
      bufferMin: r.bufferMin,
      serviceId: r.serviceId,
      serviceName: r.serviceNameSnapshot,
      priceCents: r.priceCentsSnapshot,
      priceFrom: r.priceFrom,
      durationMin: r.durationMinSnapshot,
      allowsDoubleBooking: r.allowsDoubleBooking,
      paymentMethod: r.paymentMethod,
      tipCents: amountsShown ? r.tipCents : null,
      finalPriceCents: amountsShown ? r.finalPriceCents : null,
      priceNote: amountsShown ? r.priceNote : null,
      discountCents: amountsShown ? r.discountCents : null,
      discountReason: amountsShown ? r.discountReason : null,
      tipMethod: amountsShown ? r.tipMethod : null,
      tipShares: amountsShown && r.tipShares ? tipSharesOf(r.tipShares) : null,
      refund: r.refundedAt && {
        at: r.refundedAt.toISOString(),
        amountCents: amountsShown ? r.refundCents : null,
        reason: amountsShown ? r.refundReason : null,
        by: amountsShown ? (r.refundedBy?.name ?? null) : null,
      },
      firstVisit: r.firstVisit,
      deposit: depositView(r),
      cancelWindowStartsAt: this.cancelWindowStart(r).toISOString(),
      customer: {
        id: r.customer.id,
        name: r.customer.name,
        ...(includeContact ? { email: r.customer.email, phone: r.customer.phone } : {}),
      },
      notes: r.notes,
      internalNotes: r.internalNotes,
      cancelReason: r.cancelReason,
      createdAt: r.createdAt.toISOString(),
    };
  }
}

/** A JSON column, so it is parsed rather than trusted; anything unreadable counts as no split. */
function tipSharesOf(stored: unknown): TipShare[] {
  return tipSharesSchema.safeParse(stored).data ?? [];
}

type DepositPlan = { cents: number; account: string; slug: string; locale: Locale | undefined };

/**
 * The deposit as the client and staff see it. A hold that was never paid, or
 * a request on a booking that was canceled, is no deposit at all.
 */
function depositView(r: ApptRow): AppointmentDeposit | null {
  if (!r.depositCents || !r.depositStatus) return null;
  if ((r.depositStatus === 'AWAITING' || r.depositStatus === 'REQUESTED') && !BLOCKING_STATUSES.includes(r.status)) return null;
  return {
    cents: r.depositCents,
    status: r.depositStatus,
    paidAt: r.depositPaidAt?.toISOString() ?? null,
    refundedAt: r.depositRefundedAt?.toISOString() ?? null,
  };
}

/** Re-exported for tests that need to assert on the exact refusal. */
export { ForbiddenException as _ForbiddenException };
