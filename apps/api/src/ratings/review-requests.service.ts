import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  REVIEW_REQUEST_DELAY_MIN,
  REVIEW_REQUEST_GAP_DAYS,
  REVIEW_REQUEST_LOOKBACK_DAYS,
  REVIEW_REQUEST_MAX_ATTEMPTS,
} from '@reserivo/shared';
import type { Env } from '../config/env.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hashReviewToken, newReviewToken } from './review-token.js';

const DAY_MS = 86_400_000;

export interface ReviewSweepResult {
  considered: number;
  sent: number;
}

/**
 * Asks clients to rate the team member who did their visit.
 *
 * The rules (decided 2026-12-10), per client and team member:
 * - the first email goes REVIEW_REQUEST_DELAY_MIN after a completed visit ends;
 * - once they have rated, never again (the rating is theirs to change from
 *   My appointments or any link they were sent);
 * - if they haven't, a later completed visit with the same person may ask
 *   again, but not within REVIEW_REQUEST_GAP_DAYS of the last email, and at
 *   most REVIEW_REQUEST_MAX_ATTEMPTS emails in all.
 *
 * Nothing nags on a timer: every retry needs a new visit. A business that has
 * turned review requests off (`Salon.reviewRequestsFrom` null) sends none, and
 * only visits ending after it was switched on count, so switching on never
 * emails a backlog. Clients who unsubscribed from this business, or from
 * every business's promotions or every email, are not asked: a review request
 * is the business asking a favor, closer to marketing than to a receipt.
 *
 * Like the reminder sweep, it asks the database what is owed and takes its
 * clock as an argument. The ReviewRequest row is the claim: written before the
 * email, unique per visit and per attempt number, so two sweeps cannot both
 * send.
 */
@Injectable()
export class ReviewRequestsService {
  private readonly logger = new Logger(ReviewRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async sweep(now: Date = new Date()): Promise<ReviewSweepResult> {
    const appointments = await this.prisma.appointment.findMany({
      where: {
        status: 'COMPLETED',
        endAt: {
          gte: new Date(now.getTime() - REVIEW_REQUEST_LOOKBACK_DAYS * DAY_MS),
          lte: new Date(now.getTime() - REVIEW_REQUEST_DELAY_MIN * 60_000),
        },
        reviewRequest: null,
        // Someone who got their money back is not asked for a favor.
        refundedAt: null,
        salon: { reviewRequestsFrom: { not: null } },
        customer: { email: { not: null }, emailOptOutAt: null, blockedAt: null },
        designer: { status: 'ACTIVE', roles: { has: 'DESIGNER' } },
      },
      // Newest first: of several unasked visits with the same person, ask about the latest.
      orderBy: { endAt: 'desc' },
      select: {
        id: true,
        salonId: true,
        customerId: true,
        designerId: true,
        startAt: true,
        endAt: true,
        serviceNameSnapshot: true,
        salon: { select: { name: true, timezone: true, reviewRequestsFrom: true } },
        designer: { select: { displayName: true } },
        customer: { select: { name: true, email: true, unsubscribeToken: true } },
      },
    });
    const result: ReviewSweepResult = { considered: appointments.length, sent: 0 };
    if (appointments.length === 0) return result;

    const customerIds = [...new Set(appointments.map((a) => a.customerId))];
    const [ratings, requests, suppressed] = await Promise.all([
      this.prisma.designerRating.findMany({
        where: { customerId: { in: customerIds } },
        select: { customerId: true, designerId: true },
      }),
      this.prisma.reviewRequest.findMany({
        where: { customerId: { in: customerIds } },
        select: { customerId: true, designerId: true, attempt: true, sentAt: true },
      }),
      this.prisma.emailSuppression.findMany({
        where: { email: { in: appointments.map((a) => a.customer.email!.trim().toLowerCase()) } },
        select: { email: true },
      }),
    ]);
    const pair = (customerId: string, designerId: string) => `${customerId}:${designerId}`;
    const rated = new Set(ratings.map((r) => pair(r.customerId, r.designerId)));
    // Any suppression row is MARKETING or ALL; both rule out a review request.
    const noMail = new Set(suppressed.map((s) => s.email));
    const asked = new Map<string, { attempts: number; last: Date }>();
    for (const r of requests) {
      const key = pair(r.customerId, r.designerId);
      const prev = asked.get(key);
      asked.set(key, {
        attempts: Math.max(prev?.attempts ?? 0, r.attempt),
        last: prev && prev.last > r.sentAt ? prev.last : r.sentAt,
      });
    }

    const seen = new Set<string>();
    for (const appt of appointments) {
      const key = pair(appt.customerId, appt.designerId);
      if (seen.has(key)) continue;
      seen.add(key);

      if (appt.endAt < appt.salon.reviewRequestsFrom!) continue;
      if (rated.has(key)) continue;
      if (noMail.has(appt.customer.email!.trim().toLowerCase())) continue;
      const history = asked.get(key);
      if (history && history.attempts >= REVIEW_REQUEST_MAX_ATTEMPTS) continue;
      if (history && now.getTime() - history.last.getTime() < REVIEW_REQUEST_GAP_DAYS * DAY_MS) continue;

      const token = newReviewToken();
      try {
        await this.prisma.reviewRequest.create({
          data: {
            salonId: appt.salonId,
            customerId: appt.customerId,
            designerId: appt.designerId,
            appointmentId: appt.id,
            attempt: (history?.attempts ?? 0) + 1,
            tokenHash: hashReviewToken(token),
            sentAt: now,
          },
        });
      } catch {
        continue; // Another sweep claimed this visit or this attempt; not an error.
      }

      const web = this.config.get('WEB_URL');
      this.notifications.emit({
        type: 'appointment.review_request',
        to: { email: appt.customer.email, name: appt.customer.name },
        data: {
          appointmentId: appt.id,
          salonName: appt.salon.name,
          designerName: appt.designer.displayName,
          serviceName: appt.serviceNameSnapshot,
          startAt: appt.startAt.toISOString(),
          timezone: appt.salon.timezone,
          link: `${web}/review/${token}`,
          unsubscribeLink: `${web}/u/${appt.customer.unsubscribeToken}`,
        },
      });
      result.sent++;
    }

    if (result.sent) this.logger.log(`review requests: ${result.sent} sent, ${result.considered} considered`);
    return result;
  }
}
