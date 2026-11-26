import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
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
  type PublicBookingInvite,
  type StaffAppointment,
  type StaffAppointmentsQuery,
  type StaffBookAppointmentInput,
  type UpdateAppointmentInput,
} from '@reserivo/shared';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { SlotsService } from '../availability/slots.service.js';
import type { Env } from '../config/env.js';
import { BookingGuard, type Admission } from './booking-guard.service.js';
import { BillingService } from '../billing/billing.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertCanManageMember, isManager } from '../tenancy/access.js';
import type { TenantContext } from '../tenancy/tenant.types.js';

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
  durationMinSnapshot: number;
  allowsDoubleBooking: boolean;
  paymentMethod: 'CARD' | 'CASH' | 'GIFT_CARD' | 'MOBILE_PAY' | 'OTHER' | null;
  tipCents: number | null;
  notes: string | null;
  internalNotes: string | null;
  cancelReason: string | null;
  confirmBy: Date | null;
  createdAt: Date;
  customer: { id: string; name: string; email: string | null; phone: string | null; userId: string | null };
  designer: { displayName: string };
  salon: { id: string; name: string; slug: string; timezone: string; cancelWindowHours: number; phone: string | null; addressLine: string | null; addressCity: string | null; addressState: string | null; addressZip: string | null };
};

const APPT_INCLUDE = {
  customer: { select: { id: true, name: true, email: true, phone: true, userId: true } },
  designer: { select: { displayName: true } },
  salon: { select: { id: true, name: true, slug: true, timezone: true, cancelWindowHours: true, phone: true, ...ADDRESS_COLUMNS } },
} as const;

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly slots: SlotsService,
    private readonly customers: CustomersService,
    private readonly notifications: NotificationsService,
    private readonly billing: BillingService,
    private readonly guard: BookingGuard,
    private readonly config: ConfigService<Env, true>,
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
    return this.insertOnline(admission, {
      salonId: salon.id,
      designerId: input.designerId,
      customerId: customer.id,
      service,
      startAt,
      notes: input.notes ?? null,
      createdByUserId: user?.id ?? null,
    });
  }

  /**
   * Writes an online booking that has passed the guard: uses up the
   * invitation, holds the slot PENDING with an emailed confirmation link when
   * the inbox is not yet proven, and otherwise confirms it outright.
   */
  private async insertOnline(
    admission: Admission,
    args: Omit<Parameters<AppointmentsService['insert']>[0], 'source' | 'status' | 'confirm' | 'bookingInviteId'>,
  ): Promise<CustomerAppointment> {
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
            : 'This booking was cancelled.',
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
      where: { status: 'PENDING', source: 'ONLINE', confirmBy: { lte: now } },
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
        return await this.insertOnline(admission, {
          salonId: salon.id,
          designerId: service.designerId,
          customerId: customer.id,
          service,
          startAt,
          notes: input.notes ?? null,
          createdByUserId: user?.id ?? null,
        });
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
    if (!BLOCKING_STATUSES.includes(row.status)) throw new ConflictException('This appointment cannot be cancelled');

    const until = this.cancellableUntil(row);
    if (!until || until < new Date()) {
      throw new ConflictException(
        `Online cancellation closes ${row.salon.cancelWindowHours} hours before the appointment. Please contact the business.`,
      );
    }

    const updated = await this.prisma.appointment.update({
      where: { id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledByUserId: user.id, cancelReason: 'Cancelled by customer' },
      include: APPT_INCLUDE,
    });
    this.notify('appointment.cancelled', updated);
    return this.toCustomerView(updated);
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
    return rows.map((r) => this.toStaffView(r, isManager(tenant)));
  }

  /**
   * Book on behalf of a customer. Staff are trusted to book outside published
   * hours (walk-ins, favours), so only the double-booking constraint applies.
   */
  async bookStaff(tenant: TenantContext, input: StaffBookAppointmentInput, user: AuthenticatedUser): Promise<StaffAppointment> {
    assertCanManageMember(tenant, input.designerId);
    const service = await this.serviceInSalon(tenant.salonId, input.serviceId, input.designerId);

    const customer = input.customerId
      ? await this.customers.findInSalon(tenant.salonId, input.customerId)
      : await this.customers.create(tenant, input.customer!).then((c) => this.customers.findInSalon(tenant.salonId, c.id));

    const row = await this.insert({
      salonId: tenant.salonId,
      designerId: input.designerId,
      customerId: customer.id,
      service,
      startAt: new Date(input.startAt),
      source: 'STAFF',
      internalNotes: input.internalNotes ?? null,
      createdByUserId: user.id,
    });
    this.notify('appointment.booked', row);
    return this.toStaffView(row, isManager(tenant));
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
    if ((input.status || input.startAt) && !isOpen && !undoingNoShow) {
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

    // What they paid and tipped are notes on a finished appointment, so they
    // only make sense once it is one. Null clears a mistaken entry.
    if (input.paymentMethod !== undefined || input.tipCents !== undefined) {
      const completed = input.status === 'COMPLETED' || (!input.status && row.status === 'COMPLETED');
      if (!completed) {
        const what = input.paymentMethod !== undefined ? 'A payment method' : 'A tip';
        throw new ConflictException(`${what} can only be recorded on a completed appointment`);
      }
    }

    const data: Record<string, unknown> = {};
    if (input.internalNotes !== undefined) data.internalNotes = input.internalNotes;
    if (input.paymentMethod !== undefined) data.paymentMethod = input.paymentMethod;
    if (input.tipCents !== undefined) data.tipCents = input.tipCents;
    if (input.startAt) {
      const startAt = new Date(input.startAt);
      data.startAt = startAt;
      data.endAt = new Date(startAt.getTime() + row.durationMinSnapshot * 60_000);
      data.blockEndAt = new Date(startAt.getTime() + (row.durationMinSnapshot + row.bufferMin) * 60_000);
    }
    if (input.status) {
      data.status = input.status;
      if (input.status === 'CANCELLED') {
        data.cancelledAt = new Date();
        data.cancelledByUserId = user.id;
        data.cancelReason = input.cancelReason ?? 'Cancelled by the business';
      }
    }

    let updated: ApptRow;
    try {
      updated = await this.prisma.appointment.update({ where: { id }, data, include: APPT_INCLUDE });
    } catch (err) {
      if (isDoubleBooking(err)) throw new ConflictException('That time overlaps another appointment');
      throw err;
    }

    if (input.status === 'CANCELLED') this.notify('appointment.cancelled', updated);
    else if (input.startAt) this.notify('appointment.rescheduled', updated);
    return this.toStaffView(updated, isManager(tenant));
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
      durationMin: number;
      bufferMin: number;
      allowsDoubleBooking: boolean;
    };
    startAt: Date;
    source: 'ONLINE' | 'STAFF';
    /** CONFIRMED unless an online booking is waiting on its email confirmation. */
    status?: 'PENDING' | 'CONFIRMED';
    confirm?: { tokenHash: string; by: Date };
    bookingInviteId?: string | null;
    notes?: string | null;
    internalNotes?: string | null;
    createdByUserId: string | null;
  }): Promise<ApptRow> {
    try {
      return await this.prisma.appointment.create({
        data: {
          salonId: args.salonId,
          designerId: args.designerId,
          customerId: args.customerId,
          serviceId: args.service.id,
          startAt: args.startAt,
          endAt: new Date(args.startAt.getTime() + args.service.durationMin * 60_000),
          blockEndAt: new Date(args.startAt.getTime() + (args.service.durationMin + args.service.bufferMin) * 60_000),
          bufferMin: args.service.bufferMin,
          status: args.status ?? 'CONFIRMED',
          confirmTokenHash: args.confirm?.tokenHash ?? null,
          confirmBy: args.confirm?.by ?? null,
          bookingInviteId: args.bookingInviteId ?? null,
          source: args.source,
          serviceNameSnapshot: args.service.name,
          priceCentsSnapshot: args.service.priceCents,
          durationMinSnapshot: args.service.durationMin,
          // Snapshotted like the price: changing the service later must not
          // silently move an existing appointment in or out of the constraint.
          allowsDoubleBooking: args.service.allowsDoubleBooking,
          notes: args.notes ?? null,
          internalNotes: args.internalNotes ?? null,
          createdByUserId: args.createdByUserId,
        },
        include: APPT_INCLUDE,
      });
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

  private cancellableUntil(row: ApptRow): Date | null {
    if (!BLOCKING_STATUSES.includes(row.status)) return null;
    return new Date(row.startAt.getTime() - row.salon.cancelWindowHours * 3_600_000);
  }

  private notify(type: 'appointment.booked' | 'appointment.cancelled' | 'appointment.rescheduled', row: ApptRow) {
    this.notifications.emit({
      type,
      to: { email: row.customer.email, name: row.customer.name },
      data: {
        appointmentId: row.id,
        salonName: row.salon.name,
        designerName: row.designer.displayName,
        serviceName: row.serviceNameSnapshot,
        startAt: row.startAt.toISOString(),
        timezone: row.salon.timezone,
        salonPhone: row.salon.phone,
        salonAddress: formatAddress(storedAddress(row.salon)),
      },
    });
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
      designerId: r.designerId,
      designerName: r.designer.displayName,
      salon: { id: r.salon.id, name: r.salon.name, slug: r.salon.slug, timezone: r.salon.timezone, phone: r.salon.phone, address: formatAddress(storedAddress(r.salon)) },
      cancellableUntil: until && until > new Date() ? until.toISOString() : null,
      notes: r.notes,
      confirmBy: r.status === 'PENDING' && r.confirmBy ? r.confirmBy.toISOString() : null,
    };
  }

  private toStaffView(r: ApptRow, includeContact: boolean): StaffAppointment {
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
      durationMin: r.durationMinSnapshot,
      allowsDoubleBooking: r.allowsDoubleBooking,
      paymentMethod: r.paymentMethod,
      tipCents: r.tipCents,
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

/** Re-exported for tests that need to assert on the exact refusal. */
export { ForbiddenException as _ForbiddenException };
