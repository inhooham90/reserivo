import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ADDRESS_COLUMNS, BLOCKING_STATUSES, SMS_BOOKING_TEXT_ENABLED, formatAddress, storedAddress } from '@reserivo/shared';
import type { Env } from '../config/env.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SMS_UNSUBSCRIBED, SmsPermanentError, SmsService } from '../notifications/sms.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ReminderChannel } from '../generated/prisma/enums.js';

export interface SweepResult {
  considered: number;
  sent: number;
  failed: number;
}

/**
 * What the A2P 10DLC filing, the consent checkbox, the terms and /sms promise:
 * "up to 3 messages per appointment", which is the booking text plus at most
 * two reminders worded "tomorrow" or "in 2h". A business may keep up to three
 * reminder times (48h is offered), so texts go only with the ones at most a
 * day out, and only the two nearest the appointment; the rest stay email-only.
 * Change this and the filing with it.
 */
export const SMS_MAX_LEAD_HOURS = 24;
export const SMS_MAX_PER_APPOINTMENT = 2;
/**
 * A text more than an hour past due is dropped, not sent late: "tomorrow" read
 * forty minutes before the appointment is wrong, and a late send can land at
 * night. It covers the backlog when texting is first switched on and retries
 * after an outage. Email keeps no such limit; it prints the actual date.
 */
export const SMS_STALE_AFTER_MS = 3_600_000;
/**
 * The booking text is claimed in `appointment_reminders` like a reminder,
 * under hoursBefore 0, which no reminder schedule can hold (the minimum is 1),
 * so the unique index makes it once per appointment and the sweep never sees it.
 */
export const BOOKING_TEXT_SLOT = 0;

/** The reminder times, out of a business's schedule, that also go by text. */
export function smsLeads(reminderHoursBefore: number[]): number[] {
  return reminderHoursBefore
    .filter((h) => h <= SMS_MAX_LEAD_HOURS)
    .sort((a, b) => a - b)
    .slice(0, SMS_MAX_PER_APPOINTMENT);
}

@Injectable()
export class RemindersService {
  private readonly logger = new Logger(RemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly sms: SmsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Finds appointments whose reminder time has arrived and sends what is still
   * owed. The database is the source of truth — there is no queue of scheduled
   * jobs to keep in step with reschedules, and nothing is lost if the process
   * restarts. Safe to run as often as you like.
   */
  async sweep(now: Date = new Date()): Promise<SweepResult> {
    // Only look as far ahead as the most generous salon needs.
    const leads = await this.prisma.salon.findMany({ select: { reminderHoursBefore: true } });
    const maxLead = Math.max(0, ...leads.flatMap((s) => s.reminderHoursBefore));
    if (maxLead === 0) return { considered: 0, sent: 0, failed: 0 };

    const appointments = await this.prisma.appointment.findMany({
      where: {
        status: { in: [...BLOCKING_STATUSES] },
        startAt: { gt: now, lte: new Date(now.getTime() + maxLead * 3_600_000) },
      },
      include: {
        salon: { select: { id: true, name: true, slug: true, timezone: true, reminderHoursBefore: true, phone: true, ...ADDRESS_COLUMNS } },
        designer: { select: { displayName: true } },
        customer: { select: { name: true, email: true, phone: true, smsConsentAt: true } },
        reminders: { select: { hoursBefore: true, channel: true } },
      },
    });

    const result: SweepResult = { considered: appointments.length, sent: 0, failed: 0 };

    for (const appt of appointments) {
      const texted = smsLeads(appt.salon.reminderHoursBefore);
      for (const hoursBefore of appt.salon.reminderHoursBefore) {
        const dueAt = new Date(appt.startAt.getTime() - hoursBefore * 3_600_000);
        if (dueAt > now) continue;
        // Booked after this reminder would have gone out — they already know.
        if (appt.createdAt >= dueAt) continue;

        for (const channel of ['EMAIL', 'SMS'] as const) {
          if (channel === 'SMS' && (!texted.includes(hoursBefore) || now.getTime() - dueAt.getTime() > SMS_STALE_AFTER_MS)) continue;
          if (appt.reminders.some((r) => r.hoursBefore === hoursBefore && r.channel === channel)) continue;
          if (!this.canSend(channel, appt.customer)) continue;

          const ok = await this.deliver(channel, hoursBefore, appt);
          if (ok) result.sent++;
          else result.failed++;
        }
      }
    }

    if (result.sent || result.failed) {
      this.logger.log(`reminders: ${result.sent} sent, ${result.failed} failed, ${result.considered} considered`);
    }
    return result;
  }

  /** SMS_BOOKING_TEXT_ENABLED, behind a getter so a spec can switch it on. */
  get bookingTextEnabled(): boolean {
    return SMS_BOOKING_TEXT_ENABLED;
  }

  private canSend(
    channel: ReminderChannel,
    customer: { email: string | null; phone: string | null; smsConsentAt: Date | null },
  ): boolean {
    if (channel === 'EMAIL') return Boolean(customer.email);
    // No consent, no number, or no provider configured — never text.
    return this.sms.enabled && Boolean(customer.phone) && customer.smsConsentAt !== null;
  }

  /**
   * Claims the reminder row first, then sends. The unique index makes the
   * claim the lock, so a second sweep — or a second instance — silently loses
   * the race instead of sending twice. A failed send releases the claim so the
   * next sweep can try again.
   */
  private async deliver(
    channel: ReminderChannel,
    hoursBefore: number,
    appt: {
      id: string;
      customerId: string;
      startAt: Date;
      endAt: Date;
      serviceNameSnapshot: string;
      salon: { id: string; name: string; slug: string; timezone: string; phone: string | null; addressLine: string | null; addressCity: string | null; addressState: string | null; addressZip: string | null };
      designer: { displayName: string };
      customer: { name: string; email: string | null; phone: string | null };
    },
  ): Promise<boolean> {
    let claimId: string;
    try {
      const claim = await this.prisma.appointmentReminder.create({
        data: { appointmentId: appt.id, hoursBefore, channel },
      });
      claimId = claim.id;
    } catch {
      return false; // Someone else already has it; not an error.
    }

    const link = `${this.config.get('WEB_URL')}/appointments`;
    try {
      if (channel === 'EMAIL') {
        this.notifications.emit({
          type: 'appointment.reminder',
          to: { email: appt.customer.email, name: appt.customer.name },
          data: {
            appointmentId: appt.id,
            salonName: appt.salon.name,
            designerName: appt.designer.displayName,
            serviceName: appt.serviceNameSnapshot,
            startAt: appt.startAt.toISOString(),
            endAt: appt.endAt.toISOString(),
            timezone: appt.salon.timezone,
            salonPhone: appt.salon.phone,
            salonAddress: formatAddress(storedAddress(appt.salon)),
            hoursBefore,
            link,
          },
        });
      } else {
        await this.sms.send(appt.customer.phone!, this.smsBody(appt, hoursBefore));
      }
      return true;
    } catch (err) {
      if (err instanceof SmsPermanentError) {
        // Keep the claim: this will never succeed, so stop asking. When they
        // replied STOP, drop the consent too — the carrier has already blocked
        // us, and our record should say the same thing.
        if (err.code === SMS_UNSUBSCRIBED) {
          await this.prisma.customer.update({ where: { id: appt.customerId }, data: { smsConsentAt: null } });
          this.logger.log(`customer ${appt.customerId} has opted out of texts; consent cleared`);
        } else {
          this.logger.warn(`sms for ${appt.id} rejected permanently (${err.code}): ${err.message}`);
        }
        return false;
      }
      // Transient: release the claim so the next sweep retries.
      await this.prisma.appointmentReminder.delete({ where: { id: claimId } }).catch(() => undefined);
      this.logger.error(
        `reminder ${channel} for ${appt.id} failed`,
        err instanceof Error ? err.message : String(err),
      );
      return false;
    }
  }

  /**
   * Kept short: one segment is 160 characters, and every segment is billed.
   *
   * "(via Morrri)" is not branding. The A2P 10DLC campaign is registered to
   * Morrri, while the message announces the salon, and a carrier comparing a
   * sample message against the registered brand has to find the brand in it.
   * Change this and change the samples filed with Twilio (deploy/A2P-10DLC.md).
   */
  private smsBody(
    appt: { startAt: Date; serviceNameSnapshot: string; salon: { name: string; timezone: string }; designer: { displayName: string } },
    hoursBefore: number,
  ): string {
    const what = `${appt.serviceNameSnapshot} with ${appt.designer.displayName}`;
    if (hoursBefore === BOOKING_TEXT_SLOT) {
      // The booking may be weeks out, so the date is spelled out.
      const when = new Intl.DateTimeFormat('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: appt.salon.timezone,
      }).format(appt.startAt);
      return gsmSafe(
        `${appt.salon.name} (via Morrri): ${what} is booked for ${when}. Up to 3 msgs/appt. Msg&data rates may apply. HELP for help, STOP to opt out.`,
      );
    }
    const at = new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: appt.salon.timezone,
    }).format(appt.startAt);
    const lead = hoursBefore >= 24 ? 'tomorrow' : `in ${hoursBefore}h`;
    return gsmSafe(`${appt.salon.name} (via Morrri): reminder, your ${what} is ${lead} (${at}). Reply STOP to opt out.`);
  }

  /**
   * The booking text: one per online booking, sent the moment it is confirmed
   * (the emailed link clicked, the deposit paid, or straight away for an
   * account or invitation that needs no link). A guest's unconfirmed hold is
   * never texted, so a made-up booking cannot be used to text someone else's
   * phone. It doubles as the opt-in confirmation carriers expect, which is why
   * it states the frequency, rates, HELP and STOP.
   *
   * Off until SMS_BOOKING_TEXT_ENABLED, which waits for the amended A2P 10DLC
   * campaign (deploy/A2P-10DLC.md). Never throws: a booking must not fail
   * because a text did not go out.
   */
  async sendBookingText(appointmentId: string): Promise<void> {
    if (!this.bookingTextEnabled) return;
    try {
      const appt = await this.prisma.appointment.findUnique({
        where: { id: appointmentId },
        include: {
          salon: { select: { id: true, name: true, slug: true, timezone: true, phone: true, ...ADDRESS_COLUMNS } },
          designer: { select: { displayName: true } },
          customer: { select: { name: true, email: true, phone: true, smsConsentAt: true } },
        },
      });
      if (!appt || appt.source !== 'ONLINE' || appt.status !== 'CONFIRMED' || appt.startAt <= new Date()) return;
      if (!this.canSend('SMS', appt.customer)) return;
      await this.deliver('SMS', BOOKING_TEXT_SLOT, appt);
    } catch (err) {
      this.logger.error(`booking text for ${appointmentId} failed`, err instanceof Error ? err.message : String(err));
    }
  }
}

/**
 * Texts are billed per segment: 160 characters in the GSM alphabet, but only
 * 70 once a single character falls outside it. Names typed with curly quotes
 * or dashes ("Mia’s Studio") would otherwise turn a one-segment reminder into
 * three, so the common ones become their plain equivalents.
 */
export function gsmSafe(text: string): string {
  return text
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[   ]/g, ' ');
}
