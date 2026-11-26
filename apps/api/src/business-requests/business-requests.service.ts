import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  AdminBusinessRequest,
  AdminBusinessRequestQuery,
  BusinessRequest,
  CreateBusinessRequestInput,
  UsStateCode,
} from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { Env } from '../config/env.js';
import type { BusinessRequest as Row, Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Asking to become a business account, and a site admin answering.
 *
 * Approving is the same act as the admin page's "Approve" button
 * (User.businessApprovedAt), so an account approved either way behaves the
 * same; this only adds the paper trail and the details to start from.
 */
@Injectable()
export class BusinessRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Their most recent request, whatever its status; null if they never asked. */
  async mine(user: AuthenticatedUser): Promise<BusinessRequest | null> {
    const row = await this.prisma.businessRequest.findFirst({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } });
    return row ? toView(row) : null;
  }

  async submit(user: AuthenticatedUser, input: CreateBusinessRequestInput): Promise<BusinessRequest> {
    if (user.canCreateBusiness) throw new ConflictException('This account can already create a business');
    // Checked and written in one transaction so a double-click cannot leave two pending requests.
    const row = await this.prisma.$transaction(async (tx) => {
      const pending = await tx.businessRequest.count({ where: { userId: user.id, status: 'PENDING' } });
      if (pending) throw new ConflictException('Your request is already waiting for review');
      const { line, city, state, zip } = input.address;
      return tx.businessRequest.create({
        data: {
          userId: user.id,
          businessName: input.businessName,
          phone: input.phone,
          addressLine: line,
          addressCity: city,
          addressState: state,
          addressZip: zip,
        },
      });
    });
    return toView(row);
  }

  async list({ status }: AdminBusinessRequestQuery): Promise<AdminBusinessRequest[]> {
    const rows = await this.prisma.businessRequest.findMany({
      where: { status },
      include: {
        user: { select: { id: true, name: true, email: true, emailVerifiedAt: true, createdAt: true } },
        decidedBy: { select: { name: true } },
      },
      // Oldest first while waiting, so nobody is skipped; newest first once decided.
      orderBy: { createdAt: status === 'PENDING' ? 'asc' : 'desc' },
      take: 200,
    });
    return rows.map((r) => ({
      ...toView(r),
      user: {
        id: r.user.id,
        name: r.user.name,
        email: r.user.email,
        emailVerified: r.user.emailVerifiedAt !== null,
        createdAt: r.user.createdAt.toISOString(),
      },
      decidedByName: r.decidedBy?.name ?? null,
    }));
  }

  /** Approves the account and tells them. The audit interceptor records the request. */
  async approve(admin: AuthenticatedUser, id: string): Promise<BusinessRequest> {
    const now = new Date();
    const { row, user } = await this.prisma.$transaction(async (tx) => {
      const row = await this.decide(tx, admin, id, 'APPROVED', now);
      // Keep an earlier approval's date if there is one: it is when they became able to create.
      const user = await tx.user.findUniqueOrThrow({ where: { id: row.userId }, select: { name: true, email: true, businessApprovedAt: true } });
      if (!user.businessApprovedAt) await tx.user.update({ where: { id: row.userId }, data: { businessApprovedAt: now } });
      return { row, user };
    });
    this.notifications.emit({
      type: 'business.approved',
      to: { email: user.email, name: user.name },
      data: { businessName: row.businessName, link: `${this.config.get('WEB_URL')}/settings` },
    });
    return toView(row);
  }

  /** No email: what to tell someone who was turned down is better written by a person. */
  async decline(admin: AuthenticatedUser, id: string): Promise<BusinessRequest> {
    const row = await this.prisma.$transaction((tx) => this.decide(tx, admin, id, 'DECLINED', new Date()));
    return toView(row);
  }

  /**
   * Moves a PENDING request to its final status. The status is part of the
   * update's filter, so two admins deciding at once cannot both succeed.
   */
  private async decide(
    tx: Prisma.TransactionClient,
    admin: AuthenticatedUser,
    id: string,
    status: 'APPROVED' | 'DECLINED',
    now: Date,
  ): Promise<Row> {
    const { count } = await tx.businessRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: { status, decidedAt: now, decidedByUserId: admin.id },
    });
    if (!count) {
      const exists = await tx.businessRequest.count({ where: { id } });
      if (!exists) throw new NotFoundException('Request not found');
      throw new ConflictException('This request was already decided');
    }
    return tx.businessRequest.findUniqueOrThrow({ where: { id } });
  }
}

function toView(r: Row): BusinessRequest {
  return {
    id: r.id,
    status: r.status,
    businessName: r.businessName,
    // Validated by createBusinessRequestSchema on the way in, so the state is a known code.
    address: { line: r.addressLine, city: r.addressCity, state: r.addressState as UsStateCode, zip: r.addressZip },
    phone: r.phone,
    createdAt: r.createdAt.toISOString(),
    decidedAt: r.decidedAt?.toISOString() ?? null,
  };
}
