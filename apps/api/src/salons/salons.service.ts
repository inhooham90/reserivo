import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  addressColumns,
  formatAddress,
  storedAddress,
  type CreateSalonInput,
  type MySalon,
  type PublicSalon,
  type Salon,
  type SalonRole,
  type UpdateSalonInput,
} from '@reserivo/shared';
import { BillingService } from '../billing/billing.service.js';
import { DepositsService } from '../deposits/deposits.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RatingsService } from '../ratings/ratings.service.js';
import { SalonHoursService } from '../salon-hours/salon-hours.service.js';
import { markSetupStep } from '../setup/mark-setup-step.js';
import { track } from '../observability/posthog.js';

@Injectable()
export class SalonsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly salonHours: SalonHoursService,
    private readonly ratings: RatingsService,
    private readonly billing: BillingService,
    private readonly deposits: DepositsService,
  ) {}

  /**
   * Creates the salon with default opening hours and makes the creator its
   * first MANAGER — and a DESIGNER too when they take appointments themselves
   * (solo operators, owner-stylists), seeded with the salon's hours.
   */
  async create(input: CreateSalonInput, creator: { id: string; name: string; canCreateBusiness: boolean }): Promise<MySalon> {
    // Business accounts are approved by a site admin (see auth/business-account.ts); the web hides the form too.
    if (!creator.canCreateBusiness) throw new ForbiddenException('This account is not approved to create a business yet');
    const taken = await this.prisma.salon.findUnique({ where: { slug: input.slug }, select: { id: true } });
    if (taken) throw new ConflictException('That URL is already taken');

    const roles: SalonRole[] = input.takesAppointments ? ['MANAGER', 'DESIGNER'] : ['MANAGER'];

    const salon = await this.prisma.$transaction(async (tx) => {
      const created = await tx.salon.create({
        data: {
          name: input.name,
          slug: input.slug,
          timezone: input.timezone,
          phone: input.phone ?? null,
          ...addressColumns(input.address ?? null),
        },
      });
      const membership = await tx.salonMembership.create({
        data: { salonId: created.id, userId: creator.id, roles, displayName: creator.name },
      });
      await this.salonHours.seedDefaults(tx, created.id);
      if (input.takesAppointments) await this.salonHours.seedMemberHours(tx, created.id, membership.id);
      return created;
    });
    track('business_created', creator.id, { salon_id: salon.id, takes_appointments: input.takesAppointments });
    return { ...this.toSalon(salon), roles };
  }

  /** Salons the user belongs to, with their roles in each — powers the salon switcher. */
  async listMine(userId: string): Promise<MySalon[]> {
    const memberships = await this.prisma.salonMembership.findMany({
      where: { userId, status: 'ACTIVE' },
      include: { salon: true },
      orderBy: { salon: { name: 'asc' } },
    });
    return memberships.map((m) => ({ ...this.toSalon(m.salon), roles: m.roles }));
  }

  async getById(id: string): Promise<Salon> {
    const salon = await this.prisma.salon.findUnique({ where: { id } });
    if (!salon) throw new NotFoundException();
    return this.toSalon(salon);
  }

  /**
   * Public lookup for the booking page at /{slug}: the salon, its opening
   * hours, its bookable members (DESIGNER role) and their active services.
   * Deliberately selects no user fields, so an email or phone can never ride along.
   */
  async getBySlug(slug: string): Promise<PublicSalon> {
    const salon = await this.prisma.salon.findUnique({
      where: { slug },
      include: {
        hours: { orderBy: [{ weekday: 'asc' }, { startMinutes: 'asc' }], select: { weekday: true, startMinutes: true, endMinutes: true } },
        memberships: {
          where: { status: 'ACTIVE', roles: { has: 'DESIGNER' } },
          orderBy: { displayName: 'asc' },
          select: {
            id: true,
            displayName: true,
            bio: true,
            photoUrl: true,
            services: {
              where: { active: true },
              orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
              select: { id: true, menuItemId: true, name: true, category: true, description: true, priceCents: true, priceFrom: true, durationMin: true, depositType: true, depositValue: true },
            },
          },
        },
      },
    });
    if (!salon) throw new NotFoundException();

    // One grouped query for the whole page. Every designer gets a score even
    // with no ratings, because the prior means one always exists.
    const scores = await this.ratings.forDesigners(salon.memberships.map((m) => m.id));
    // Each service's deposit in cents (null when none, or deposits are off); the rule itself stays server-side.
    const designers = salon.memberships.map((m) => ({
      ...m,
      rating: scores.get(m.id)!,
      services: m.services.map(({ depositType, depositValue, ...s }) => ({ ...s, depositCents: this.deposits.depositFor(salon, { priceCents: s.priceCents, depositType, depositValue }) })),
    }));
    const depositsActive = this.deposits.isActive(salon);

    return {
      ...this.toSalon(salon),
      acceptingBookings: this.billing.acceptsBookings(salon),
      depositsActive,
      depositPolicy: depositsActive ? salon.depositPolicy : null,
      hours: salon.hours,
      designers,
    };
  }

  /** Managers edit identity and booking policies. Saving counts as the setup guide's "business details" step. */
  async update(salonId: string, input: UpdateSalonInput, membershipId?: string): Promise<Salon> {
    const { address, reviewRequests, ...rest } = input;
    // Absent leaves the address alone; null clears all four parts.
    const data: Prisma.SalonUpdateInput = address === undefined ? rest : { ...rest, ...addressColumns(address) };
    // Review requests: off is null; switching on starts the clock now, so no
    // visit from before the switch is asked about. Already on stays as it was.
    if (reviewRequests === false) data.reviewRequestsFrom = null;
    if (reviewRequests === true) {
      const current = await this.prisma.salon.findUnique({ where: { id: salonId }, select: { reviewRequestsFrom: true } });
      if (!current?.reviewRequestsFrom) data.reviewRequestsFrom = new Date();
    }
    const salon = await this.prisma.salon.update({ where: { id: salonId }, data });
    await markSetupStep(this.prisma, membershipId, 'business');
    return this.toSalon(salon);
  }

  private toSalon(s: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    phone: string | null;
    addressLine: string | null;
    addressCity: string | null;
    addressState: string | null;
    addressZip: string | null;
    slotIntervalMin: number;
    leadTimeMin: number;
    maxAdvanceDays: number;
    cancelWindowHours: number;
    reminderHoursBefore: number[];
    bookingMode: 'PUBLIC' | 'INVITE_ONLY';
    maxUpcomingPerClient: number | null;
    reviewRequestsFrom: Date | null;
    createdAt: Date;
  }): Salon {
    return {
      id: s.id,
      name: s.name,
      slug: s.slug,
      timezone: s.timezone,
      phone: s.phone,
      address: formatAddress(storedAddress(s)),
      addressParts: storedAddress(s),
      slotIntervalMin: s.slotIntervalMin,
      leadTimeMin: s.leadTimeMin,
      maxAdvanceDays: s.maxAdvanceDays,
      cancelWindowHours: s.cancelWindowHours,
      reminderHoursBefore: s.reminderHoursBefore,
      bookingMode: s.bookingMode,
      maxUpcomingPerClient: s.maxUpcomingPerClient,
      reviewRequests: s.reviewRequestsFrom !== null,
      createdAt: s.createdAt.toISOString(),
    };
  }
}
