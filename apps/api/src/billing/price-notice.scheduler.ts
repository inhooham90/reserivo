import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Env } from '../config/env.js';
import { BillingService } from './billing.service.js';

/**
 * Once an hour, emails businesses whose discounted price ends within a week.
 * Same shape as the other sweeps: the database decides who is owed a notice
 * and the claim is atomic, so a restart loses nothing and two instances are
 * safe. Hourly rather than daily so a dyno that restarts overnight still
 * sends on the right day.
 */
@Injectable()
export class PriceNoticeScheduler {
  private readonly logger = new Logger(PriceNoticeScheduler.name);
  private running = false;

  constructor(
    private readonly billing: BillingService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, { name: 'price-change-notices' })
  async run(): Promise<void> {
    if (this.config.get('NODE_ENV') === 'test') return;
    if (this.running) return;
    this.running = true;
    try {
      const sent = await this.billing.sweepPriceNotices();
      if (sent) this.logger.log(`Sent ${sent} price-change notice(s)`);
      const { notified, moved } = await this.billing.sweepPlanMigrations();
      if (notified || moved) this.logger.log(`Old-plan subscriptions: ${notified} notified, ${moved} moved to a plan`);
    } catch (err) {
      this.logger.error('Price notice sweep failed', err instanceof Error ? err.stack : String(err));
    } finally {
      this.running = false;
    }
  }
}
