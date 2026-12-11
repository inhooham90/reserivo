import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Env } from '../config/env.js';
import { ReviewRequestsService } from './review-requests.service.js';

/** Runs the review-request sweep. Same shape as the reminder scheduler, and off under test. */
@Injectable()
export class ReviewRequestsScheduler {
  private readonly logger = new Logger(ReviewRequestsScheduler.name);
  private running = false;

  constructor(
    private readonly reviews: ReviewRequestsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'review-requests' })
  async run(): Promise<void> {
    if (this.config.get('NODE_ENV') === 'test') return;
    if (this.running) return;
    this.running = true;
    try {
      await this.reviews.sweep();
    } catch (err) {
      this.logger.error('review request sweep failed', err instanceof Error ? err.stack : String(err));
    } finally {
      this.running = false;
    }
  }
}
