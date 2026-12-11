import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  toDesignerRating,
  toRatingBreakdown,
  type DesignerRating,
  type DesignerRatingBreakdown,
  type MyRating,
  type RateDesignerInput,
  type RatingSums,
  type ReviewLink,
} from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hashReviewToken } from './review-token.js';

const RATING_FIELDS = { quality: true, friendliness: true, price: true, punctuality: true } as const;

/**
 * Client ratings of designers.
 *
 * Two rules hold this together, and both are enforced rather than trusted:
 *
 * 1. **You can only rate a designer who has actually finished a service for
 *    you.** Without that the score is a comment box anyone can stuff. The
 *    check is a COMPLETED appointment, which is the only record that says the
 *    service really happened.
 * 2. **One client, one rating per designer.** A unique index does this, so
 *    rating again overwrites instead of stacking. Per-visit ratings would let
 *    one regular with twenty appointments outvote twenty first-time clients.
 *
 * A rating has four parts (RATING_DIMENSIONS), all required; the master score
 * is their prior-weighted average. Nothing is denormalised onto the
 * membership: every score comes from an aggregate query on read, so it can
 * never drift out of step with the rows behind it.
 */
@Injectable()
export class RatingsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Count and per-dimension totals for each designer, in one grouped query. */
  private async sums(designerIds: string[]): Promise<Map<string, { count: number; sums: RatingSums }>> {
    const out = new Map<string, { count: number; sums: RatingSums }>();
    if (designerIds.length === 0) return out;
    const rows = await this.prisma.designerRating.groupBy({
      by: ['designerId'],
      where: { designerId: { in: designerIds } },
      _count: { _all: true },
      _sum: RATING_FIELDS,
    });
    for (const row of rows) {
      out.set(row.designerId, {
        count: row._count._all,
        sums: {
          quality: row._sum.quality ?? 0,
          friendliness: row._sum.friendliness ?? 0,
          price: row._sum.price ?? 0,
          punctuality: row._sum.punctuality ?? 0,
        },
      });
    }
    return out;
  }

  /**
   * Master scores for a set of designers, keyed by membership id, for the
   * public booking page. Every designer gets an entry, so callers never
   * special-case a missing key; below the visibility threshold it is nulls.
   */
  async forDesigners(designerIds: string[]): Promise<Map<string, DesignerRating>> {
    const totals = await this.sums(designerIds);
    return new Map(designerIds.map((id) => [id, toDesignerRating(totals.get(id)?.count ?? 0, totals.get(id)?.sums)]));
  }

  /**
   * The score with its four parts, for staff: a manager sees every bookable
   * member of the business, anyone else only themselves. Same threshold as
   * the public number; there is no client or comment in it, ever.
   */
  async breakdowns(tenant: TenantContext): Promise<DesignerRatingBreakdown[]> {
    const manager = tenant.membership === null || tenant.membership.roles.includes('MANAGER');
    const members = await this.prisma.salonMembership.findMany({
      where: {
        salonId: tenant.salonId,
        status: 'ACTIVE',
        roles: { has: 'DESIGNER' },
        ...(manager ? {} : { id: tenant.membership!.id }),
      },
      select: { id: true },
    });
    const ids = members.map((m) => m.id);
    const totals = await this.sums(ids);
    return ids.map((id) => toRatingBreakdown(id, totals.get(id)?.count ?? 0, totals.get(id)?.sums));
  }

  /** What this client has already said, so the UI can show it back to them. */
  async listMine(user: AuthenticatedUser): Promise<MyRating[]> {
    return this.prisma.designerRating.findMany({
      where: { customer: { userId: user.id } },
      select: { designerId: true, ...RATING_FIELDS },
    });
  }

  /**
   * Records or replaces this client's rating of one designer.
   *
   * The customer is resolved through `userId` only, never by matching an email
   * address: an unconfirmed address proves nothing about who owns it, and
   * letting it through here would let someone rate using a stranger's history.
   */
  async rate(user: AuthenticatedUser, designerId: string, input: RateDesignerInput): Promise<MyRating> {
    const designer = await this.prisma.salonMembership.findFirst({
      where: { id: designerId, status: 'ACTIVE', roles: { has: 'DESIGNER' } },
      select: { id: true, salonId: true },
    });
    if (!designer) throw new NotFoundException('That team member does not take appointments');

    const customer = await this.prisma.customer.findFirst({
      where: { salonId: designer.salonId, userId: user.id },
      select: { id: true },
    });
    if (!customer) throw new ForbiddenException('You can rate a team member once they have finished a service for you');

    const completed = await this.prisma.appointment.count({
      where: { customerId: customer.id, designerId: designer.id, status: 'COMPLETED' },
    });
    if (completed === 0) {
      throw new ForbiddenException('You can rate a team member once they have finished a service for you');
    }

    return this.save(designer.salonId, designer.id, customer.id, input);
  }

  /**
   * The emailed review link. The token was delivered to the client's inbox
   * about a COMPLETED visit, which is the same proof `rate` asks for, so a
   * guest without an account can rate through it. It keeps working after use:
   * clients may change their rating whenever they like.
   */
  async readLink(token: string): Promise<ReviewLink> {
    const req = await this.findLink(token);
    const rating = await this.prisma.designerRating.findUnique({
      where: { designerId_customerId: { designerId: req.designerId, customerId: req.customerId } },
      select: RATING_FIELDS,
    });
    return {
      salonName: req.salon.name,
      designerName: req.designer.displayName,
      serviceName: req.appointment.serviceNameSnapshot,
      visitAt: req.appointment.startAt.toISOString(),
      timezone: req.salon.timezone,
      rating,
    };
  }

  async rateByLink(token: string, input: RateDesignerInput): Promise<ReviewLink> {
    const req = await this.findLink(token);
    await this.save(req.salonId, req.designerId, req.customerId, input);
    return this.readLink(token);
  }

  /**
   * Unknown token, a team member who has left or no longer takes appointments,
   * and a visit no longer COMPLETED all answer the same 404.
   */
  private async findLink(token: string) {
    const req = await this.prisma.reviewRequest.findUnique({
      where: { tokenHash: hashReviewToken(token) },
      select: {
        salonId: true,
        designerId: true,
        customerId: true,
        salon: { select: { name: true, timezone: true } },
        designer: { select: { displayName: true, status: true, roles: true } },
        appointment: { select: { status: true, startAt: true, serviceNameSnapshot: true } },
      },
    });
    if (
      !req ||
      req.appointment.status !== 'COMPLETED' ||
      req.designer.status !== 'ACTIVE' ||
      !req.designer.roles.includes('DESIGNER')
    ) {
      throw new NotFoundException('This review link is not valid');
    }
    return req;
  }

  private async save(salonId: string, designerId: string, customerId: string, input: RateDesignerInput): Promise<MyRating> {
    const values = {
      quality: input.quality,
      friendliness: input.friendliness,
      price: input.price,
      punctuality: input.punctuality,
    };
    return this.prisma.designerRating.upsert({
      where: { designerId_customerId: { designerId, customerId } },
      create: { salonId, designerId, customerId, ...values },
      update: values,
      select: { designerId: true, ...RATING_FIELDS },
    });
  }
}
