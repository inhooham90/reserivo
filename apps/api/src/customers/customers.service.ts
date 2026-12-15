import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BLOCKING_STATUSES, SMS_PROGRAM_ENABLED, type CreateCustomerInput, type Customer, type CustomerDetail, type CustomersQuery, type UpdateCustomerInput } from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isManager } from '../tenancy/access.js';
import type { TenantContext } from '../tenancy/tenant.types.js';

type CustomerRow = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  tags: string[];
  userId: string | null;
  smsConsentAt: Date | null;
  blockedAt: Date | null;
  createdAt: Date;
};

const CONTACT_FIELDS = ['name', 'email', 'phone'] as const;

/** Digits only, without a US leading 1, so "(201) 708-5556" and "+12017085556" are one number. */
function phoneDigits(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  return phoneDigits(a) === phoneDigits(b);
}

/**
 * Text consent is consent for one number: whoever ticked the box agreed to
 * texts at the number they typed, not at whatever the record holds. So
 * consent is recorded only when the typed number is the one the record ends
 * up with, and any change of the stored number ends it until it is given
 * again. Without this, a guest booking with a known client's email could
 * switch texts on for that client's phone, and a manager correcting a number
 * would carry the old owner's consent onto a stranger (TCPA).
 *
 * `undefined` leaves the stored consent as it is; `null` withdraws it.
 */
export function consentAfter(
  asked: boolean | undefined,
  typedPhone: string | undefined,
  phoneBefore: string | null,
  phoneAfter: string | null,
): Date | null | undefined {
  if (asked === false) return null;
  const changed = !samePhone(phoneBefore, phoneAfter);
  if (asked === true && typedPhone && phoneAfter && samePhone(typedPhone, phoneAfter)) return new Date();
  return changed ? null : undefined;
}

/**
 * Which of a business's clients a person may see. Managers: all of them. A
 * team member who is not a manager: only clients who have booked with them
 * (any appointment, upcoming or past, in any state). Someone they have never
 * served is not theirs to look up, read notes on or message; the same rule
 * governs new message threads (see MessagingService).
 */
export function visibleCustomers(tenant: TenantContext): Prisma.CustomerWhereInput {
  return isManager(tenant) ? {} : { appointments: { some: { designerId: tenant.membership!.id } } };
}

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Finds or creates the salon's record for whoever is booking online.
   * Signed-in users are matched by account; guests by email within the salon.
   * Details supplied at booking time refresh the record.
   */
  async resolveForBooking(
    salonId: string,
    user: AuthenticatedUser | null,
    details: { name: string; email: string; phone?: string; smsConsent?: boolean },
  ): Promise<CustomerRow> {
    // Consent is only recorded when explicitly given, and withdrawing it here
    // takes effect immediately — the TCPA treats an opt-out as binding.
    // While the program is off nobody is shown the checkbox, so a `true` (only
    // possible through the raw API) is not consent to anything; a withdrawal still is.
    const asked = details.smsConsent && !SMS_PROGRAM_ENABLED ? undefined : details.smsConsent;
    const typed = details.phone;

    if (user) {
      const current = await this.prisma.customer.findUnique({
        where: { salonId_userId: { salonId, userId: user.id } },
        select: { phone: true },
      });
      const phoneAfter = typed ?? current?.phone ?? null;
      return this.prisma.customer.upsert({
        where: { salonId_userId: { salonId, userId: user.id } },
        update: {
          name: details.name,
          email: user.email,
          phone: typed ?? undefined,
          smsConsentAt: consentAfter(asked, typed, current?.phone ?? null, phoneAfter),
        },
        create: {
          salonId,
          userId: user.id,
          name: details.name,
          email: user.email,
          phone: typed,
          smsConsentAt: consentAfter(asked, typed, phoneAfter, phoneAfter),
        },
      });
    }

    const existing = await this.prisma.customer.findFirst({ where: { salonId, email: details.email, userId: null } });
    if (existing) {
      // A guest has proven nothing about owning this address yet (the booking
      // waits for its confirmation link), so they may fill in what is missing
      // but not overwrite the name and phone the business already holds.
      // Otherwise anyone could rename a real client by booking with their email.
      const phoneAfter = existing.phone ?? typed ?? null;
      return this.prisma.customer.update({
        where: { id: existing.id },
        data: {
          name: existing.name || details.name,
          phone: phoneAfter,
          smsConsentAt: consentAfter(asked, typed, existing.phone, phoneAfter),
        },
      });
    }
    const { smsConsent: _consent, ...fields } = details;
    return this.prisma.customer.create({
      data: { salonId, ...fields, smsConsentAt: consentAfter(asked, typed, typed ?? null, typed ?? null) },
    });
  }

  async search(tenant: TenantContext, query: CustomersQuery): Promise<Customer[]> {
    const q = query.q?.trim();
    const manager = isManager(tenant);
    const rows = await this.prisma.customer.findMany({
      where: {
        salonId: tenant.salonId,
        ...visibleCustomers(tenant),
        ...(query.tag ? { tags: { has: query.tag } } : {}),
        ...(q
          ? {
              // Only someone who can read email and phone may search by them:
              // otherwise a list that narrows as digits are typed would spell
              // out a number the person is not allowed to see.
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                ...(manager
                  ? [{ email: { contains: q, mode: 'insensitive' as const } }, { phone: { contains: q } }]
                  : []),
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: query.limit,
    });
    return rows.map((r) => this.toCustomer(r, manager));
  }

  /**
   * The record plus the relationship: visit stats and history. Designers see
   * names, not contact fields.
   *
   * Split view for anyone who is not a manager: every visit is listed (when,
   * what, with whom, how it ended), because a client's color last month or
   * their no-shows matter to whoever sees them next. Amounts appear only on
   * their own visits, and the money stats are computed from those alone, so
   * nothing a colleague charged or was tipped reaches them, not even through
   * an average. Managers see every amount.
   */
  async detail(tenant: TenantContext, id: string): Promise<CustomerDetail> {
    const row = await this.findVisible(tenant, id);
    const appts = await this.prisma.appointment.findMany({
      where: { customerId: id },
      orderBy: { startAt: 'desc' },
      take: 100,
      select: {
        id: true,
        startAt: true,
        status: true,
        serviceNameSnapshot: true,
        priceCentsSnapshot: true,
        priceFrom: true,
        tipCents: true,
        finalPriceCents: true,
        refundCents: true,
        designerId: true,
        designer: { select: { displayName: true } },
      },
    });

    const now = Date.now();
    const manager = isManager(tenant);
    const amountsShown = (a: { designerId: string }) => manager || a.designerId === tenant.membership?.id;
    const completed = appts.filter((a) => a.status === 'COMPLETED');
    // The completed visits whose amounts this person may see: what the money stats are made of.
    const paid = completed.filter(amountsShown);
    // What a visit cost: the recorded final price, else the listed one.
    const charged = (a: { finalPriceCents: number | null; priceCentsSnapshot: number }) => a.finalPriceCents ?? a.priceCentsSnapshot;
    // A percentage needs both a recorded tip and something to be a percentage
    // *of*, so a comped visit is left out rather than counted as a 0% tip.
    const tipped = paid.filter((a) => a.tipCents !== null && charged(a) > 0);
    // The mean of each visit's percentage, not total tips over total spend —
    // otherwise one expensive color would drown out a year of haircuts.
    const avgTipPct = tipped.length
      ? Math.round((tipped.reduce((sum, a) => sum + (a.tipCents! / charged(a)) * 100, 0) / tipped.length) * 10) / 10
      : null;
    const past = appts.filter((a) => a.startAt.getTime() < now);
    return {
      ...this.toCustomer(row, manager),
      stats: {
        visits: completed.length,
        noShows: appts.filter((a) => a.status === 'NO_SHOW').length,
        cancellations: appts.filter((a) => a.status === 'CANCELLED').length,
        upcoming: appts.filter((a) => a.startAt.getTime() >= now && BLOCKING_STATUSES.includes(a.status)).length,
        spentCents: paid.reduce((sum, a) => sum + charged(a) - (a.refundCents ?? 0), 0),
        tipCents: paid.reduce((sum, a) => sum + (a.tipCents ?? 0), 0),
        tippedVisits: tipped.length,
        avgTipPct,
        firstVisitAt: completed.at(-1)?.startAt.toISOString() ?? null,
        lastVisitAt: past.find((a) => a.status === 'COMPLETED')?.startAt.toISOString() ?? null,
      },
      history: appts.map((a) => ({
        id: a.id,
        startAt: a.startAt.toISOString(),
        status: a.status,
        serviceName: a.serviceNameSnapshot,
        priceCents: amountsShown(a) ? a.priceCentsSnapshot : null,
        priceFrom: a.priceFrom,
        finalPriceCents: amountsShown(a) ? a.finalPriceCents : null,
        tipCents: amountsShown(a) ? a.tipCents : null,
        refundCents: amountsShown(a) ? a.refundCents : null,
        designerId: a.designerId,
        designerName: a.designer.displayName,
      })),
    };
  }

  /** Managers may change anything; designers only notes and tags. */
  async update(tenant: TenantContext, id: string, input: UpdateCustomerInput): Promise<Customer> {
    const before = await this.findVisible(tenant, id);
    if (!isManager(tenant) && CONTACT_FIELDS.some((f) => input[f] !== undefined)) {
      throw new ForbiddenException('Only managers can edit a customer’s name or contact details');
    }
    // A new number belongs to whoever owns it, who has agreed to nothing (see consentAfter).
    const phoneChanged = input.phone !== undefined && !samePhone(before.phone, input.phone);
    const row = await this.prisma.customer.update({
      where: { id },
      data: phoneChanged ? { ...input, smsConsentAt: null } : input,
    });
    return this.toCustomer(row, isManager(tenant));
  }

  /**
   * Staff-created record. An exact email match returns the existing customer
   * instead of a duplicate, except to a team member who could not see that
   * record: they are told it exists rather than handed its notes. Booking the
   * person is how they become theirs (bookStaff uses findOrCreate, which
   * links to the record without showing it).
   */
  async create(tenant: TenantContext, input: CreateCustomerInput): Promise<Customer> {
    const { row, existed } = await this.findOrCreate(tenant, input);
    if (existed && !isManager(tenant) && !(await this.prisma.customer.count({ where: { id: row.id, ...visibleCustomers(tenant) } }))) {
      throw new ConflictException('This client is already on record. Book them an appointment and they will appear in your list.');
    }
    return this.toCustomer(row, isManager(tenant));
  }

  /** The record for a staff booking: matched by exact email, else new. Returns rows, so nothing is shown to the caller. */
  async findOrCreate(tenant: TenantContext, input: CreateCustomerInput): Promise<{ row: CustomerRow; existed: boolean }> {
    if (input.email) {
      const dup = await this.prisma.customer.findFirst({ where: { salonId: tenant.salonId, email: input.email } });
      if (dup) return { row: dup, existed: true };
    }
    const row = await this.prisma.customer.create({ data: { salonId: tenant.salonId, ...input } });
    return { row, existed: false };
  }

  async findInSalon(salonId: string, id: string): Promise<CustomerRow> {
    const row = await this.prisma.customer.findFirst({ where: { id, salonId } });
    if (!row) throw new NotFoundException('Customer not found');
    return row;
  }

  /** findInSalon, narrowed to the clients this person may see. Anyone else is a 404, the same as a record that does not exist. */
  async findVisible(tenant: TenantContext, id: string): Promise<CustomerRow> {
    const row = await this.prisma.customer.findFirst({ where: { id, salonId: tenant.salonId, ...visibleCustomers(tenant) } });
    if (!row) throw new NotFoundException('Customer not found');
    return row;
  }

  /** Notes and tags are the salon's shared knowledge and every staff member sees them; contact fields are managers-only. */
  toCustomer(r: CustomerRow, includeContact: boolean): Customer {
    return {
      id: r.id,
      name: r.name,
      hasAccount: r.userId !== null,
      notes: r.notes,
      tags: r.tags,
      blockedAt: r.blockedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      ...(includeContact ? { email: r.email, phone: r.phone } : {}),
    };
  }

  /**
   * Stops this person booking online (BookingGuard matches the record's
   * account and email, and only once the person has proven them) and cancels
   * their upcoming bookings in the same transaction, which is what a business dealing with someone filling its
   * calendar needs in one tap. No email goes out: someone abusing the booking
   * page does not need telling, and for anyone else the business decides what
   * to say. Managers only, like the contact fields the match relies on.
   */
  async block(tenant: TenantContext, id: string, actorUserId: string): Promise<CustomerDetail> {
    if (!isManager(tenant)) throw new ForbiddenException('Only managers can block a client');
    await this.findInSalon(tenant.salonId, id);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.customer.update({ where: { id }, data: { blockedAt: now } }),
      this.prisma.appointment.updateMany({
        where: { customerId: id, status: { in: [...BLOCKING_STATUSES] }, startAt: { gte: now } },
        data: { status: 'CANCELLED', cancelledAt: now, cancelledByUserId: actorUserId, cancelReason: 'Client blocked' },
      }),
    ]);
    return this.detail(tenant, id);
  }

  /** Online booking works again. Bookings canceled by the block stay canceled. */
  async unblock(tenant: TenantContext, id: string): Promise<CustomerDetail> {
    if (!isManager(tenant)) throw new ForbiddenException('Only managers can unblock a client');
    await this.findInSalon(tenant.salonId, id);
    await this.prisma.customer.update({ where: { id }, data: { blockedAt: null } });
    return this.detail(tenant, id);
  }
}
