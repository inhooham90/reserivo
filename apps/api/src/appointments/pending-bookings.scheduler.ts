import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Env } from '../config/env.js';
import { AppointmentsService } from './appointments.service.js';

/**
 * Every minute, releases guest bookings whose confirmation link was never
 * clicked, so a made-up email address holds a slot for at most
 * BOOKING_CONFIRM_MINUTES plus a minute. Same shape as the reminder sweep: the
 * database decides, so a restart loses nothing and two instances are safe.
 */
@Injectable()
export class PendingBookingsScheduler {
  private readonly logger = new Logger(PendingBookingsScheduler.name);
  private running = false;

  constructor(
    private readonly appointments: AppointmentsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'release-unconfirmed-bookings' })
  async run(): Promise<void> {
    if (this.config.get('NODE_ENV') === 'test') return;
    if (this.running) return;
    this.running = true;
    try {
      const released = await this.appointments.releaseUnconfirmed();
      if (released) this.logger.log(`Released ${released} unconfirmed booking(s)`);
    } catch (err) {
      this.logger.error('Release sweep failed', err instanceof Error ? err.stack : String(err));
    } finally {
      this.running = false;
    }
  }
}
