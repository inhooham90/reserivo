import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BLOCKING_STATUSES } from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { Env } from '../config/env.js';
import type { BookingInvite, BookingMode } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Deliberately vague: a blocked person learns nothing they could route around. */
export const BLOCKED_MESSAGE = 'Online booking isn’t available for you here. Please contact the business.';
const INVITE_ONLY_MESSAGE = 'This business takes online bookings by invitation only.';
const BAD_INVITE_MESSAGE = 'This invitation link is no longer valid. Ask the business for a new one.';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

type GuardedSalon = { id: string; bookingMode: BookingMode; maxUpcomingPerClient: number | null };
/** One way of recognising a person among a business's customer records. */
type Identity = { userId: string } | { email: { equals: string; mode: 'insensitive' } };

export interface Admission {
  /** The invitation the booking uses, to be consumed when it is written. */
  invite: BookingInvite | null;
  /**
   * Whether the booking is held PENDING until the emailed link is clicked.
   * False only when the inbox is already proven: a signed-in account with a
   * confirmed address, or a personal invitation that was emailed to it.
   */
  needsConfirmation: boolean;
}

/**
 * Everything that decides whether a stranger may book online, in one place,
 * checked before a customer record is touched or a slot is held:
 *
 *   1. the bot check (Cloudflare Turnstile), when configured;
 *   2. the invitation, required when the business books by invitation only,
 *      and bound to its address when it is a personal one;
 *   3. the business's block list, matched by account or email;
 *   4. the cap on upcoming bookings one client may hold.
 *
 * 3 and 4 only ever run against an identity the caller has PROVEN: at submit
 * for a signed-in account, a confirmed address or a personal invitation, and
 * at the confirmation click for a guest. See `admit` for why.
 *
 * Staff bookings never come through here: staff are trusted to fill their own
 * calendar, and the cap would get in the way of a regular booked every week.
 */
@Injectable()
export class BookingGuard {
  private readonly logger = new Logger(BookingGuard.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Looking at open times. An invitation-only business shows them to invitation holders only. */
  async assertCanView(salon: GuardedSalon, inviteToken: string | undefined): Promise<BookingInvite | null> {
    if (inviteToken) return this.validInvite(salon.id, inviteToken);
    if (salon.bookingMode === 'INVITE_ONLY') throw new ForbiddenException(INVITE_ONLY_MESSAGE);
    return null;
  }

  async admit(
    salon: GuardedSalon,
    input: { customer: { email: string }; invite?: string; turnstileToken?: string },
    user: AuthenticatedUser | null,
    ip: string | undefined,
  ): Promise<Admission> {
    await this.verifyTurnstile(input.turnstileToken, ip);

    const invite = await this.assertCanView(salon, input.invite);
    // A signed-in booking is recorded under the account's address (see
    // CustomersService.resolveForBooking), so that is the one that counts.
    const email = (user?.email ?? input.customer.email).trim();
    if (invite?.kind === 'PERSONAL' && invite.email?.toLowerCase() !== email.toLowerCase()) {
      throw new ForbiddenException('This invitation was sent to a different email address. Use that address to book.');
    }

    // The inbox is proven by a confirmed account, or by a personal invitation
    // that was emailed to it.
    const emailProven = (user !== null && user.emailVerified) || invite?.kind === 'PERSONAL';

    // Block list and cap, on PROVEN identities only. An address someone merely
    // typed must not change the answer: otherwise this public endpoint would
    // tell anyone whether a given person is blocked here, or how many
    // bookings they hold (the same reason /auth/forgot-password always says
    // 204). A guest's turn comes in assertConfirmable, once the emailed link
    // proves the inbox. A typed phone number is never proven, so it is never
    // matched at all.
    const proven: Identity[] = [
      ...(user ? [{ userId: user.id }] : []),
      ...(emailProven ? [{ email: { equals: email, mode: 'insensitive' as const } }] : []),
    ];
    // Pending holds count here: an account cannot stack unconfirmed bookings.
    if (proven.length) await this.assertAllowed(salon, proven, { countPending: true });

    return { invite, needsConfirmation: !emailProven };
  }

  /**
   * A guest clicked the emailed link, which proves the inbox: now the block
   * list and the cap apply to them. Only confirmed bookings count toward the
   * cap here, so someone who submitted twice by mistake can still confirm one.
   */
  async assertConfirmable(
    salon: GuardedSalon,
    booking: { id: string; customer: { email: string | null; userId: string | null } },
  ): Promise<void> {
    const proven: Identity[] = [
      ...(booking.customer.userId ? [{ userId: booking.customer.userId }] : []),
      ...(booking.customer.email ? [{ email: { equals: booking.customer.email, mode: 'insensitive' as const } }] : []),
    ];
    if (proven.length) await this.assertAllowed(salon, proven, { countPending: false, excludeAppointmentId: booking.id });
  }

  private async assertAllowed(
    salon: GuardedSalon,
    identities: Identity[],
    opts: { countPending: boolean; excludeAppointmentId?: string },
  ): Promise<void> {
    const blocked = await this.prisma.customer.count({
      where: { salonId: salon.id, blockedAt: { not: null }, OR: identities },
    });
    if (blocked) throw new ForbiddenException(BLOCKED_MESSAGE);

    if (salon.maxUpcomingPerClient === null) return;
    const upcoming = await this.prisma.appointment.count({
      where: {
        salonId: salon.id,
        status: opts.countPending ? { in: [...BLOCKING_STATUSES] } : 'CONFIRMED',
        startAt: { gte: new Date() },
        customer: { OR: identities },
        ...(opts.excludeAppointmentId ? { id: { not: opts.excludeAppointmentId } } : {}),
      },
    });
    if (upcoming >= salon.maxUpcomingPerClient) {
      // The count is safe to state: this only ever answers the person it is about.
      throw new ConflictException(
        upcoming === 1
          ? 'You already have an upcoming booking here. To book another, contact the business or wait until after your visit.'
          : `You already have ${upcoming} upcoming bookings here. To book another, contact the business or wait until after a visit.`,
      );
    }
  }

  /**
   * Counts a use. The limit is part of the update's filter, so two people
   * racing for a single-use invitation cannot both get it.
   */
  async consume(invite: BookingInvite): Promise<void> {
    const { count } = await this.prisma.bookingInvite.updateMany({
      where: {
        id: invite.id,
        revokedAt: null,
        ...(invite.maxUses !== null ? { useCount: { lt: invite.maxUses } } : {}),
      },
      data: { useCount: { increment: 1 } },
    });
    if (!count) throw new ForbiddenException(BAD_INVITE_MESSAGE);
  }

  /** Gives the use back when the booking itself failed (the slot was taken a moment ago). */
  async release(invite: BookingInvite): Promise<void> {
    await this.prisma.bookingInvite.updateMany({ where: { id: invite.id, useCount: { gt: 0 } }, data: { useCount: { decrement: 1 } } });
  }

  async validInvite(salonId: string, token: string): Promise<BookingInvite> {
    const invite = await this.prisma.bookingInvite.findUnique({ where: { token } });
    const now = new Date();
    if (
      !invite ||
      invite.salonId !== salonId ||
      invite.revokedAt ||
      (invite.expiresAt && invite.expiresAt <= now) ||
      (invite.maxUses !== null && invite.useCount >= invite.maxUses)
    ) {
      throw new ForbiddenException(BAD_INVITE_MESSAGE);
    }
    return invite;
  }

  /**
   * Cloudflare Turnstile, server side. Off without TURNSTILE_SECRET_KEY, like
   * billing without Stripe. When on, a failed or missing check is a 400 the
   * page answers by showing the widget again; an outage at Cloudflare is
   * logged and lets the booking through, because a bot check that blocks every
   * real client when Cloudflare is down does more harm than the bots.
   */
  private async verifyTurnstile(token: string | undefined, ip: string | undefined): Promise<void> {
    const secret = this.config.get('TURNSTILE_SECRET_KEY');
    if (!secret) return;
    if (!token) throw new BadRequestException('Please complete the check that you’re not a robot.');

    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set('remoteip', ip);
    let result: { success?: boolean; 'error-codes'?: string[] };
    try {
      const res = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(5_000) });
      result = (await res.json()) as typeof result;
    } catch (err) {
      this.logger.error(`Turnstile unreachable, letting the booking through: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (!result.success) {
      // Our own misconfiguration should be loud in the logs, not look like a bot.
      const codes = result['error-codes'] ?? [];
      if (codes.some((c) => c.startsWith('invalid-input-secret') || c === 'missing-input-secret')) {
        this.logger.error(`Turnstile secret rejected: ${codes.join(', ')}`);
      }
      throw new BadRequestException('The check that you’re not a robot didn’t go through. Please try again.');
    }
  }
}
