import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ADDRESS_COLUMNS,
  formatAddress,
  storedAddress,
  buildIcs,
  CALENDAR_FEED_FUTURE_DAYS,
  CALENDAR_FEED_PAST_DAYS,
  type CalendarFeed,
  type CalendarFeedKind,
  type CreateCalendarFeedInput,
  type IcsEvent,
  type IssuedCalendarFeed,
} from '@reserivo/shared';
import { createHash, randomBytes } from 'node:crypto';
import { ownedBy } from '../appointments/appointments.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** A feed calendar apps may read, with everything needed to build it. */
type FeedScope =
  | { kind: 'PERSONAL' }
  | { kind: 'MINE'; salonId: string; salonName: string; designerId: string }
  | { kind: 'BUSINESS'; salonId: string; salonName: string };

/** Enough to bound the result: a calendar app re-reads all of it every time. */
const MAX_EVENTS = 2000;
const DAY_MS = 86_400_000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Private iCalendar feeds. Read-only and one way: nothing a calendar app does
 * comes back here.
 *
 * What goes into a feed is deliberately less than the app shows. The link
 * leaves our hands (it sits in a Google account, maybe on a shared family
 * calendar), so no event carries a customer's phone or email, internal notes,
 * prices or tips, whoever the feed belongs to. Staff events name the client
 * and the service; that is what a schedule needs.
 */
@Injectable()
export class CalendarFeedsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async list(user: AuthenticatedUser): Promise<CalendarFeed[]> {
    const rows = await this.prisma.calendarFeed.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } });
    return rows.map(toView);
  }

  /** Makes the link, replacing any earlier one of the same kind. The URL is returned this once. */
  async issue(user: AuthenticatedUser, input: CreateCalendarFeedInput): Promise<IssuedCalendarFeed> {
    // A feed outlives the session that made it. An admin acting as someone must
    // not leave with a years-long read link to their appointments.
    if (user.actorUserId) throw new ForbiddenException('Stop acting as another user first');

    const salonId = input.salonId ?? null;
    if (salonId && !(await this.scopeFor(user.id, input.kind, salonId))) {
      throw new ForbiddenException(
        input.kind === 'BUSINESS'
          ? 'Only managers can sync the whole business'
          : 'Only team members who take appointments can sync their own',
      );
    }

    const token = randomBytes(32).toString('base64url');
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.calendarFeed.deleteMany({ where: { userId: user.id, kind: input.kind, salonId } });
      return tx.calendarFeed.create({ data: { userId: user.id, kind: input.kind, salonId, tokenHash: hashToken(token) } });
    });
    return { feed: toView(row), url: `${this.config.get('PUBLIC_API_URL')}/calendar/${token}.ics` };
  }

  async revoke(user: AuthenticatedUser, id: string): Promise<void> {
    const { count } = await this.prisma.calendarFeed.deleteMany({ where: { id, userId: user.id } });
    if (!count) throw new NotFoundException('Calendar link not found');
  }

  /**
   * The feed body, or null for a link that is unknown, turned off, or no
   * longer allowed. All three answer the same way, so the endpoint says
   * nothing about which links exist.
   */
  async render(token: string, now = new Date()): Promise<string | null> {
    const feed = await this.prisma.calendarFeed.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { select: { id: true, email: true, emailVerifiedAt: true } } },
    });
    if (!feed) return null;

    const scope: FeedScope | null =
      feed.kind === 'PERSONAL' ? { kind: 'PERSONAL' } : await this.scopeFor(feed.userId, feed.kind, feed.salonId!);
    if (!scope) return null;

    const window = {
      gte: new Date(now.getTime() - CALENDAR_FEED_PAST_DAYS * DAY_MS),
      lt: new Date(now.getTime() + CALENDAR_FEED_FUTURE_DAYS * DAY_MS),
    };
    const user = { id: feed.user.id, email: feed.user.email, emailVerified: !!feed.user.emailVerifiedAt };
    const rows = await this.prisma.appointment.findMany({
      where: {
        startAt: window,
        // A cancelled appointment is left out, which is how a subscribed
        // calendar learns to remove it.
        status: { not: 'CANCELLED' },
        ...(scope.kind === 'PERSONAL'
          ? { customer: ownedBy(user) }
          : scope.kind === 'MINE'
            ? { designerId: scope.designerId }
            : { salonId: scope.salonId }),
      },
      select: {
        id: true,
        salonId: true,
        status: true,
        startAt: true,
        endAt: true,
        updatedAt: true,
        serviceNameSnapshot: true,
        salon: { select: { name: true, phone: true, ...ADDRESS_COLUMNS } },
        designer: { select: { displayName: true } },
        customer: { select: { name: true } },
      },
      orderBy: { startAt: 'asc' },
      take: MAX_EVENTS,
    });

    // Awaited so the owner's "last read" is true the moment the read returns,
    // but a failed bookkeeping write must not cost the person their calendar.
    await this.prisma.calendarFeed.update({ where: { id: feed.id }, data: { lastFetchedAt: now } }).catch(() => undefined);

    const web = this.config.get('WEB_URL');
    const events: IcsEvent[] = rows.map((r) => {
      const base = {
        uid: `${r.id}@morrri.com`,
        start: r.startAt,
        end: r.endAt,
        updatedAt: r.updatedAt,
        status: r.status === 'PENDING' ? ('TENTATIVE' as const) : ('CONFIRMED' as const),
      };
      const flag = r.status === 'NO_SHOW' ? 'No-show: ' : '';
      if (scope.kind === 'PERSONAL') {
        return {
          ...base,
          summary: `${r.serviceNameSnapshot} at ${r.salon.name}`,
          location: formatAddress(storedAddress(r.salon)) ?? undefined,
          description: [`With ${r.designer.displayName}`, r.salon.phone && `Phone: ${r.salon.phone}`, `Manage: ${web}/appointments`]
            .filter(Boolean)
            .join('\n'),
          url: `${web}/appointments`,
        };
      }
      const who = scope.kind === 'BUSINESS' ? ` with ${r.designer.displayName}` : '';
      return {
        ...base,
        summary: `${flag}${r.customer.name} · ${r.serviceNameSnapshot}${who}`,
        description: `Open the schedule: ${web}/s/${r.salonId}/calendar`,
        url: `${web}/s/${r.salonId}/calendar`,
      };
    });

    const name =
      scope.kind === 'PERSONAL'
        ? 'Morrri: my bookings'
        : scope.kind === 'MINE'
          ? `${scope.salonName}: my appointments`
          : `${scope.salonName}: all appointments`;
    return buildIcs({ name, events });
  }

  /**
   * Whether this person may hold a business feed right now: an ACTIVE
   * membership with the role the kind needs. Site admins get no bypass here,
   * unlike the tenancy guard; a standing read link is not an admin tool.
   */
  private async scopeFor(userId: string, kind: CalendarFeedKind, salonId: string): Promise<FeedScope | null> {
    if (kind === 'PERSONAL') return null;
    const m = await this.prisma.salonMembership.findFirst({
      where: { salonId, userId, status: 'ACTIVE' },
      select: { id: true, roles: true, salon: { select: { name: true } } },
    });
    if (!m) return null;
    if (kind === 'MINE') {
      return m.roles.includes('DESIGNER') ? { kind, salonId, salonName: m.salon.name, designerId: m.id } : null;
    }
    return m.roles.includes('MANAGER') ? { kind, salonId, salonName: m.salon.name } : null;
  }
}

function toView(row: { id: string; kind: CalendarFeedKind; salonId: string | null; createdAt: Date; lastFetchedAt: Date | null }): CalendarFeed {
  return {
    id: row.id,
    kind: row.kind,
    salonId: row.salonId,
    createdAt: row.createdAt.toISOString(),
    lastFetchedAt: row.lastFetchedAt?.toISOString() ?? null,
  };
}
