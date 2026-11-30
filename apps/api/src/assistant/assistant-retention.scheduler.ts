import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Env } from '../config/env.js';
import { AssistantService } from './assistant.service.js';

/** Once a day, deletes Mona conversations past their retention period. */
@Injectable()
export class AssistantRetentionScheduler {
  private readonly logger = new Logger(AssistantRetentionScheduler.name);

  constructor(
    private readonly assistant: AssistantService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM, { name: 'assistant-retention' })
  async run(): Promise<void> {
    if (this.config.get('NODE_ENV') === 'test') return;
    try {
      const deleted = await this.assistant.sweepOldConversations();
      if (deleted) this.logger.log(`Deleted ${deleted} old Mona conversation(s)`);
    } catch (err) {
      this.logger.error('Mona retention sweep failed', err instanceof Error ? err.stack : String(err));
    }
  }
}
