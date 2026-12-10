import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  BLOCKING_STATUSES,
  isLiveSubscription,
  type AdminSalon,
  type AdminSalonDetail,
  type AdminSearch,
  type AdminUser,
  type AdminUserDetail,
  type AdminUserSearch,
  type AuditEntry,
  type AuditPage,
  type AuditQuery,
  type AuthResponse,
  type BillingOverride,
  type PlatformStats,
  type SubscriptionPlan,
} from '@reserivo/shared';
import { AuditService } from '../audit/audit.service.js';
import { AuthService, isUniqueViolation } from '../auth/auth.service.js';
import { billingState } from '../billing/billing-state.js';
import { BillingService } from '../billing/billing.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { businessAccountSelect, businessFlags } from '../auth/business-account.js';
import { PrismaService } from '../prisma/prisma.service.js';

const insensitive = { mode: 'insensitive' } as const;

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly billing: BillingService,
  ) {}

  async stats(): Promise<PlatformStats> {
    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
    const [users, salons, bookableMembers, customers, appointments, upcomingAppointments, bookedLast7Days] =
      await this.prisma.$transaction([
        this.prisma.user.count(),
        this.prisma.salon.count(),
        this.prisma.salonMembership.count({ where: { status: 'ACTIVE', roles: { has: 'DESIGNER' } } }),
        this.prisma.customer.count(),
        this.prisma.appointment.count(),
        this.prisma.appointment.count({ where: { status: { in: [...BLOCKING_STATUSES] }, startAt: { gte: now } } }),
        this.prisma.appointment.count({ where: { createdAt: { gte: weekAgo } } }),
      ]);
    return { users, salons, bookableMembers, customers, appointments, upcomingAppointments, bookedLast7Days };
  }

  // ---------- Users ----------

  async searchUsers({ q, limit, business }: AdminUserSearch): Promise<AdminUser[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        ...(q ? { OR: [{ email: { contains: q, ...insensitive } }, { name: { contains: q, ...insensitive } }] } : {}),
        ...(business ? { businessApprovedAt: business === 'approved' ? { not: null } : null } : {}),
      },
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        isSiteAdmin: true,
        createdAt: true,
        businessApprovedAt: true,
        _count: { select: { memberships: true } },
        // One ACTIVE row is enough to say "belongs to a business".
        memberships: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      name: r.name,
      phone: r.phone,
      isSiteAdmin: r.isSiteAdmin,
      createdAt: r.createdAt.toISOString(),
      salonCount: r._count.memberships,
      businessApprovedAt: r.businessApprovedAt?.toISOString() ?? null,
      isBusinessAccount: businessFlags({ ...r, _count: { memberships: r.memberships.length } }).isBusinessAccount,
    }));
  }

  /**
   * Approves an account to create businesses, or withdraws that. Idempotent.
   * Withdrawing never touches businesses the account already belongs to, so it
   * stays a business account while it has one; it only stops new ones.
   * The audit interceptor records the request.
   */
  async setBusinessApproval(admin: AuthenticatedUser, id: string, approved: boolean): Promise<AdminUserDetail> {
    const user = await this.prisma.user.findUnique({ where: { id }, select: { businessApprovedAt: true } });
    if (!user) throw new NotFoundException('User not found');
    if (approved !== (user.businessApprovedAt !== null)) {
      await this.prisma.user.update({ where: { id }, data: { businessApprovedAt: approved ? new Date() : null } });
    }
    return this.userDetail(admin, id);
  }

  async userDetail(admin: AuthenticatedUser, id: string): Promise<AdminUserDetail> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        memberships: {
          include: { salon: { select: { id: true, name: true, slug: true } } },
          orderBy: { createdAt: 'asc' },
        },
        customerOf: {
          include: { salon: { select: { id: true, name: true } }, _count: { select: { appointments: true } } },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      phone: user.phone,
      isSiteAdmin: user.isSiteAdmin,
      createdAt: user.createdAt.toISOString(),
      salonCount: user.memberships.length,
      businessApprovedAt: user.businessApprovedAt?.toISOString() ?? null,
      isBusinessAccount: businessFlags({
        ...user,
        _count: { memberships: user.memberships.filter((m) => m.status === 'ACTIVE').length },
      }).isBusinessAccount,
      memberships: user.memberships.map((m) => ({
        id: m.id,
        salonId: m.salonId,
        salonName: m.salon.name,
        salonSlug: m.salon.slug,
        roles: m.roles,
        status: m.status,
        displayName: m.displayName,
      })),
      customerOf: user.customerOf.map((c) => ({
        id: c.id,
        salonId: c.salonId,
        salonName: c.salon.name,
        appointments: c._count.appointments,
      })),
      canImpersonate: !user.isSiteAdmin && user.id !== admin.id,
    };
  }

  // ---------- Salons ----------

  async searchSalons({ q, limit }: AdminSearch): Promise<AdminSalon[]> {
    const rows = await this.prisma.salon.findMany({
      where: q ? { OR: [{ name: { contains: q, ...insensitive } }, { slug: { contains: q, ...insensitive } }] } : {},
      select: {
        id: true,
        name: true,
        slug: true,
        timezone: true,
        createdAt: true,
        billingOverride: true,
        _count: { select: { memberships: true, customers: true, appointments: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      timezone: r.timezone,
      createdAt: r.createdAt.toISOString(),
      memberCount: r._count.memberships,
      customerCount: r._count.customers,
      appointmentCount: r._count.appointments,
      billingOverride: r.billingOverride as BillingOverride | null,
    }));
  }

  /** FREE, TRIAL, or null to let Stripe decide. Audited by the interceptor like every admin mutation. */
  async setBillingOverride(id: string, override: BillingOverride | null): Promise<AdminSalonDetail> {
    const updated = await this.prisma.salon.updateMany({ where: { id }, data: { billingOverride: override } });
    if (updated.count === 0) throw new NotFoundException('Business not found');
    return this.salonDetail(id);
  }

  /**
   * Gives a business a new booking address. The old one stops working at once
   * and is free for any business to register: nothing forwards and nothing is
   * reserved, so nobody can collect addresses (a competitor's name, say) by
   * changing theirs. Site admins only (the controller's guard), and audited
   * with both addresses, since the interceptor's row would only show the new one.
   */
  async setSlug(admin: AuthenticatedUser, id: string, slug: string): Promise<AdminSalonDetail> {
    const salon = await this.prisma.salon.findUnique({ where: { id }, select: { slug: true } });
    if (!salon) throw new NotFoundException('Business not found');
    if (salon.slug === slug) return this.salonDetail(id);

    try {
      await this.prisma.salon.update({ where: { id }, data: { slug } });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Another business already has that address');
      throw err;
    }

    await this.audit.record({
      user: admin,
      salonId: id,
      action: 'admin.salon.slug',
      entityType: 'salons',
      entityId: id,
      before: { slug: salon.slug },
      after: { slug },
    });
    return this.salonDetail(id);
  }

  async salonDetail(id: string): Promise<AdminSalonDetail> {
    const salon = await this.prisma.salon.findUnique({
      where: { id },
      include: {
        memberships: { include: { user: { select: { email: true } } }, orderBy: { displayName: 'asc' } },
        _count: { select: { memberships: true, customers: true, appointments: true, services: true } },
      },
    });
    if (!salon) throw new NotFoundException('Business not found');

    const upcomingAppointments = await this.prisma.appointment.count({
      where: { salonId: id, status: { in: [...BLOCKING_STATUSES] }, startAt: { gte: new Date() } },
    });

    return {
      id: salon.id,
      name: salon.name,
      slug: salon.slug,
      timezone: salon.timezone,
      createdAt: salon.createdAt.toISOString(),
      memberCount: salon._count.memberships,
      customerCount: salon._count.customers,
      appointmentCount: salon._count.appointments,
      billingOverride: salon.billingOverride as BillingOverride | null,
      billing: {
        state: billingState(salon, new Date()),
        acceptingBookings: this.billing.acceptsBookings(salon),
        subscriptionStatus: salon.subscriptionStatus,
        plan: isLiveSubscription(salon.subscriptionStatus) ? ((salon.subscriptionPlan as SubscriptionPlan | null) ?? 'LEGACY') : null,
      },
      serviceCount: salon._count.services,
      upcomingAppointments,
      policies: {
        slotIntervalMin: salon.slotIntervalMin,
        leadTimeMin: salon.leadTimeMin,
        maxAdvanceDays: salon.maxAdvanceDays,
        cancelWindowHours: salon.cancelWindowHours,
      },
      members: salon.memberships.map((m) => ({
        id: m.id,
        userId: m.userId,
        displayName: m.displayName,
        email: m.user.email,
        roles: m.roles,
        status: m.status,
      })),
    };
  }

  // ---------- Acting as ----------

  /**
   * Hands back an access token that behaves as `userId`. The admin's own
   * refresh cookie is untouched, so refreshing ends the impersonation — it can
   * never outlive one access-token lifetime.
   */
  async impersonate(admin: AuthenticatedUser, userId: string, meta: { ip?: string; userAgent?: string }): Promise<AuthResponse> {
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, isSiteAdmin: true, emailVerifiedAt: true, ...businessAccountSelect },
    });
    if (!target) throw new NotFoundException('User not found');
    if (target.id === admin.id) throw new ConflictException('You are already yourself');
    if (target.isSiteAdmin) throw new ForbiddenException('Site admins cannot act as one another');

    const accessToken = await this.auth.impersonationToken(target.id, admin.id);

    // The most sensitive action in the product gets its own labelled row.
    await this.audit.record({
      user: admin,
      action: 'admin.impersonate.start',
      entityType: 'users',
      entityId: target.id,
      after: { email: target.email, name: target.name },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return {
      accessToken,
      user: {
        id: target.id,
        email: target.email,
        name: target.name,
        isSiteAdmin: false,
        emailVerified: target.emailVerifiedAt !== null,
        ...businessFlags(target),
        actorUserId: admin.id,
      },
    };
  }

  // ---------- Audit log ----------

  async audits(query: AuditQuery): Promise<AuditPage> {
    const rows = await this.prisma.auditLog.findMany({
      where: {
        ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
        ...(query.salonId ? { salonId: query.salonId } : {}),
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.impersonatedOnly ? { impersonatedUserId: { not: null } } : {}),
      },
      include: {
        actor: { select: { id: true, name: true, email: true } },
        impersonated: { select: { id: true, name: true, email: true } },
        salon: { select: { id: true, name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1, // one extra tells us whether another page exists
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });

    const page = rows.slice(0, query.limit);
    return {
      entries: page.map(
        (r): AuditEntry => ({
          id: r.id,
          action: r.action,
          entityType: r.entityType,
          entityId: r.entityId,
          createdAt: r.createdAt.toISOString(),
          ip: r.ip,
          actor: r.actor,
          impersonated: r.impersonated,
          salon: r.salon,
          after: r.after ?? null,
        }),
      ),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}
