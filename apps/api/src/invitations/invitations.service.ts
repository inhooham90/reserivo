import { ConflictException, ForbiddenException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  AcceptInvitationResponse,
  CreateInvitationInput,
  Invitation,
  InvitationPreview,
  SalonRole,
} from '@reserivo/shared';
import { createHash, randomBytes } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { Env } from '../config/env.js';
import { BillingService } from '../billing/billing.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SalonHoursService } from '../salon-hours/salon-hours.service.js';

const INVITE_TTL_DAYS = 7;

@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly salonHours: SalonHoursService,
    private readonly billing: BillingService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Issues an invite. Any earlier pending invite for the same email is revoked
   * so a resend simply replaces the old link. Returns the URL exactly once.
   */
  async create(salonId: string, input: CreateInvitationInput, inviter: AuthenticatedUser): Promise<Invitation> {
    const existingMember = await this.prisma.salonMembership.findFirst({
      where: { salonId, status: 'ACTIVE', user: { email: input.email } },
      select: { id: true },
    });
    if (existingMember) throw new ConflictException('That person is already a member of this business');
    if (input.roles.includes('DESIGNER')) {
      // Inviting someone who will take appointments uses a place on the plan.
      // Re-inviting the same address replaces its invitation, which is already counted.
      const replacing = await this.prisma.invitation.count({
        where: { salonId, email: input.email, roles: { has: 'DESIGNER' }, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      });
      await this.billing.assertRoomForBookable(salonId, 1, replacing);
    }

    // Read before the invite exists: a failure after it would lose the only copy of its link.
    const salon = await this.prisma.salon.findUniqueOrThrow({ where: { id: salonId }, select: { name: true, timezone: true } });
    const token = randomBytes(32).toString('base64url');
    const now = new Date();

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.invitation.updateMany({
        where: { salonId, email: input.email, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      return tx.invitation.create({
        data: {
          salonId,
          email: input.email,
          roles: input.roles,
          tokenHash: this.hash(token),
          invitedByUserId: inviter.id,
          expiresAt: new Date(now.getTime() + INVITE_TTL_DAYS * 86_400_000),
        },
      });
    });

    const inviteUrl = `${this.config.get('WEB_URL')}/invite/${token}`;
    // The invitee hears about it from us. The manager still gets the link once,
    // to share by hand if the email goes astray (or the address turned every
    // email off, which this respects: it is not in ALWAYS_SENT).
    this.notifications.emit({
      type: 'team.invite',
      to: { email: created.email, name: 'there' },
      data: {
        salonName: salon.name,
        inviterName: inviter.name,
        link: inviteUrl,
        expiresAt: created.expiresAt.toISOString(),
        timezone: salon.timezone,
      },
    });
    return { ...this.toInvitation(created), inviteUrl };
  }

  async listPending(salonId: string): Promise<Invitation[]> {
    const rows = await this.prisma.invitation.findMany({
      where: { salonId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.toInvitation(r));
  }

  async revoke(salonId: string, id: string): Promise<void> {
    const result = await this.prisma.invitation.updateMany({
      where: { id, salonId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new NotFoundException('Invitation not found');
  }

  /** Public: what the invitee sees before deciding. */
  async preview(token: string): Promise<InvitationPreview> {
    const inv = await this.findLive(token);
    return {
      salonName: inv.salon.name,
      salonSlug: inv.salon.slug,
      roles: inv.roles,
      email: inv.email,
      expiresAt: inv.expiresAt.toISOString(),
    };
  }

  /**
   * The link is the secret, but the invitee's account email must also match
   * so a forwarded link cannot enrol the wrong person. Re-joining merges roles
   * with any earlier (removed) membership.
   */
  async accept(token: string, user: AuthenticatedUser): Promise<AcceptInvitationResponse> {
    const inv = await this.findLive(token);
    if (inv.email !== user.email.toLowerCase()) {
      throw new ForbiddenException(`This invitation was sent to ${inv.email}. Sign in with that email to accept it.`);
    }

    // The plan may have shrunk since the invitation was sent. The invitation itself is in the count already.
    if (inv.roles.includes('DESIGNER')) {
      const current = await this.prisma.salonMembership.findUnique({ where: { salonId_userId: { salonId: inv.salonId, userId: user.id } } });
      const alreadyBookable = current?.status === 'ACTIVE' && current.roles.includes('DESIGNER');
      if (!alreadyBookable) await this.billing.assertRoomForBookable(inv.salonId, 1, 1);
    }

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.salonMembership.findUnique({
        where: { salonId_userId: { salonId: inv.salonId, userId: user.id } },
      });

      const roles: SalonRole[] = existing ? Array.from(new Set([...existing.roles, ...inv.roles])) : inv.roles;
      const membership = existing
        ? await tx.salonMembership.update({ where: { id: existing.id }, data: { status: 'ACTIVE', roles } })
        : await tx.salonMembership.create({
            data: { salonId: inv.salonId, userId: user.id, roles, displayName: user.name },
          });

      if (roles.includes('DESIGNER')) await this.salonHours.seedMemberHours(tx, inv.salonId, membership.id);
      await tx.invitation.update({ where: { id: inv.id }, data: { acceptedAt: new Date() } });
      return { salonId: inv.salonId, membershipId: membership.id, roles: membership.roles };
    });
  }

  private async findLive(token: string) {
    const inv = await this.prisma.invitation.findUnique({
      where: { tokenHash: this.hash(token) },
      include: { salon: { select: { name: true, slug: true } } },
    });
    if (!inv || inv.revokedAt) throw new NotFoundException('Invitation not found');
    if (inv.acceptedAt) throw new GoneException('This invitation has already been used');
    if (inv.expiresAt < new Date()) throw new GoneException('This invitation has expired');
    return inv;
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private toInvitation(r: { id: string; email: string; roles: SalonRole[]; expiresAt: Date; createdAt: Date }): Invitation {
    return {
      id: r.id,
      email: r.email,
      roles: r.roles,
      expiresAt: r.expiresAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
    };
  }
}
