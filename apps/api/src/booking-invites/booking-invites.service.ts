import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PERSONAL_INVITE_DAYS,
  type BookingInvite as BookingInviteView,
  type BookingInviteState,
  type CreateBookingInviteInput,
} from '@reserivo/shared';
import { randomBytes } from 'node:crypto';
import type { Env } from '../config/env.js';
import type { BookingInvite } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isManager } from '../tenancy/access.js';
import type { TenantContext } from '../tenancy/tenant.types.js';

const DAY_MS = 86_400_000;

type Row = BookingInvite & { createdBy: { name: string } | null };

/**
 * Booking invitations, staff side. Anyone on the team may invite: a team
 * member inviting their own regulars is the everyday case. What each person
 * may see and turn off is narrower, see `visibleTo`. The booking page
 * validates and consumes them through BookingGuard.
 */
@Injectable()
export class BookingInvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * What this person may see of the business's invitations. A personal
   * invitation carries a client's name and email, and its link hands the
   * address back through the public pre-fill, so the rule that non-managers
   * never receive client contact details applies: they get the ones they sent
   * themselves (they typed that address) and the share links, which hold no
   * personal details. Managers see everything.
   */
  private visibleTo(tenant: TenantContext, userId: string) {
    return isManager(tenant)
      ? { salonId: tenant.salonId }
      : { salonId: tenant.salonId, OR: [{ kind: 'LINK' as const }, { createdByUserId: userId }] };
  }

  async list(tenant: TenantContext, userId: string): Promise<BookingInviteView[]> {
    const [salon, rows] = await Promise.all([
      this.salon(tenant.salonId),
      this.prisma.bookingInvite.findMany({
        where: this.visibleTo(tenant, userId),
        include: { createdBy: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
    ]);
    return rows.map((r) => this.toView(r, salon.slug));
  }

  async create(tenant: TenantContext, actorUserId: string, input: CreateBookingInviteInput): Promise<BookingInviteView> {
    const salon = await this.salon(tenant.salonId);
    const token = randomBytes(24).toString('base64url');
    const now = Date.now();

    const row = await this.prisma.bookingInvite.create({
      data:
        input.kind === 'PERSONAL'
          ? {
              salonId: salon.id,
              kind: 'PERSONAL',
              token,
              email: input.email,
              name: input.name ?? null,
              maxUses: 1,
              expiresAt: new Date(now + PERSONAL_INVITE_DAYS * DAY_MS),
              createdByUserId: actorUserId,
            }
          : {
              salonId: salon.id,
              kind: 'LINK',
              token,
              label: input.label ?? null,
              maxUses: null,
              expiresAt: input.expiresInDays ? new Date(now + input.expiresInDays * DAY_MS) : null,
              createdByUserId: actorUserId,
            },
      include: { createdBy: { select: { name: true } } },
    });

    const view = this.toView(row, salon.slug);
    if (row.kind === 'PERSONAL' && row.email) {
      this.notifications.emit({
        type: 'booking.invite',
        to: { email: row.email, name: row.name ?? 'there' },
        data: { salonName: salon.name, link: view.url, expiresAt: view.expiresAt, timezone: salon.timezone },
      });
    }
    return view;
  }

  /**
   * Stops the link working. Bookings already made through it are untouched.
   * Managers may turn off any invitation; anyone else only one they created.
   * Someone else's is a 404 either way, so nothing is learned about it.
   */
  async revoke(tenant: TenantContext, userId: string, id: string): Promise<BookingInviteView> {
    const salon = await this.salon(tenant.salonId);
    const mine = isManager(tenant) ? { id, salonId: tenant.salonId } : { id, salonId: tenant.salonId, createdByUserId: userId };
    await this.prisma.bookingInvite.updateMany({ where: { ...mine, revokedAt: null }, data: { revokedAt: new Date() } });
    const row = await this.prisma.bookingInvite.findFirst({ where: mine, include: { createdBy: { select: { name: true } } } });
    if (!row) throw new NotFoundException('Invitation not found');
    return this.toView(row, salon.slug);
  }

  private async salon(id: string) {
    return this.prisma.salon.findUniqueOrThrow({ where: { id }, select: { id: true, slug: true, name: true, timezone: true } });
  }

  private toView(r: Row, slug: string): BookingInviteView {
    return {
      id: r.id,
      kind: r.kind,
      url: `${this.config.get('WEB_URL')}/${slug}?invite=${r.token}`,
      label: r.label,
      email: r.email,
      name: r.name,
      useCount: r.useCount,
      maxUses: r.maxUses,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      revokedAt: r.revokedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      createdByName: r.createdBy?.name ?? null,
      state: stateOf(r),
    };
  }
}

function stateOf(r: BookingInvite, now = new Date()): BookingInviteState {
  if (r.revokedAt) return 'revoked';
  if (r.maxUses !== null && r.useCount >= r.maxUses) return 'used';
  if (r.expiresAt && r.expiresAt <= now) return 'expired';
  return 'active';
}
