import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BLOCKING_STATUSES, SMS_PROGRAM_ENABLED, type CreateCustomerInput, type Customer, type CustomerDetail, type CustomersQuery, type UpdateCustomerInput } from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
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
    const smsConsentAt =
      details.smsConsent === undefined || (details.smsConsent && !SMS_PROGRAM_ENABLED) ? undefined : details.smsConsent ? new Date() : null;

    if (user) {
      return this.prisma.customer.upsert({
        where: { salonId_userId: { salonId, userId: user.id } },
        update: { name: details.name, email: user.email, phone: details.phone ?? undefined, smsConsentAt },
        create: { salonId, userId: user.id, name: details.name, email: user.email, phone: details.phone, smsConsentAt },
      });
    }

    const existing = await this.prisma.customer.findFirst({ where: { salonId, email: details.email, userId: null } });
    if (existing) {
      // A guest has proven nothing about owning this address yet (the booking
      // waits for its confirmation link), so they may fill in what is missing
      // but not overwrite the name and phone the business already holds.
      // Otherwise anyone could rename a real client by booking with their email.
      return this.prisma.customer.update({
        where: { id: existing.id },
        data: { name: existing.name || details.name, phone: existing.phone ?? details.phone ?? null, smsConsentAt },
      });
    }
    const { smsConsent: _consent, ...fields } = details;
    return this.prisma.customer.create({ data: { salonId, ...fields, smsConsentAt } });
  }

  async search(tenant: TenantContext, query: CustomersQuery): Promise<Customer[]> {
    const q = query.q?.trim();
    const manager = isManager(tenant);
    const rows = await this.prisma.customer.findMany({
      where: {
        salonId: tenant.salonId,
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

  /** The record plus the relationship: visit stats and history. Designers see names, not contact fields. */
  async detail(tenant: TenantContext, id: string): Promise<CustomerDetail> {
    const row = await this.findInSalon(tenant.salonId, id);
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
        designerId: true,
        designer: { select: { displayName: true } },
      },
    });

    const now = Date.now();
    const completed = appts.filter((a) => a.status === 'COMPLETED');
    // What a visit cost: the recorded final price, else the listed one.
    const charged = (a: { finalPriceCents: number | null; priceCentsSnapshot: number }) => a.finalPriceCents ?? a.priceCentsSnapshot;
    // A percentage needs both a recorded tip and something to be a percentage
    // *of*, so a comped visit is left out rather than counted as a 0% tip.
    const tipped = completed.filter((a) => a.tipCents !== null && charged(a) > 0);
    // The mean of each visit's percentage, not total tips over total spend —
    // otherwise one expensive color would drown out a year of haircuts.
    const avgTipPct = tipped.length
      ? Math.round((tipped.reduce((sum, a) => sum + (a.tipCents! / charged(a)) * 100, 0) / tipped.length) * 10) / 10
      : null;
    const past = appts.filter((a) => a.startAt.getTime() < now);
    return {
      ...this.toCustomer(row, isManager(tenant)),
      stats: {
        visits: completed.length,
        noShows: appts.filter((a) => a.status === 'NO_SHOW').length,
        cancellations: appts.filter((a) => a.status === 'CANCELLED').length,
        upcoming: appts.filter((a) => a.startAt.getTime() >= now && BLOCKING_STATUSES.includes(a.status)).length,
        spentCents: completed.reduce((sum, a) => sum + charged(a), 0),
        tipCents: completed.reduce((sum, a) => sum + (a.tipCents ?? 0), 0),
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
        priceCents: a.priceCentsSnapshot,
        priceFrom: a.priceFrom,
        finalPriceCents: a.finalPriceCents,
        tipCents: a.tipCents,
        designerId: a.designerId,
        designerName: a.designer.displayName,
      })),
    };
  }

  /** Managers may change anything; designers only notes and tags. */
  async update(tenant: TenantContext, id: string, input: UpdateCustomerInput): Promise<Customer> {
    await this.findInSalon(tenant.salonId, id);
    if (!isManager(tenant) && CONTACT_FIELDS.some((f) => input[f] !== undefined)) {
      throw new ForbiddenException('Only managers can edit a customer’s name or contact details');
    }
    const row = await this.prisma.customer.update({ where: { id }, data: input });
    return this.toCustomer(row, isManager(tenant));
  }

  /** Staff-created record. An exact email match returns the existing customer instead of a duplicate. */
  async create(tenant: TenantContext, input: CreateCustomerInput): Promise<Customer> {
    if (input.email) {
      const dup = await this.prisma.customer.findFirst({ where: { salonId: tenant.salonId, email: input.email } });
      if (dup) return this.toCustomer(dup, isManager(tenant));
    }
    const row = await this.prisma.customer.create({ data: { salonId: tenant.salonId, ...input } });
    return this.toCustomer(row, isManager(tenant));
  }

  async findInSalon(salonId: string, id: string): Promise<CustomerRow> {
    const row = await this.prisma.customer.findFirst({ where: { id, salonId } });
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
