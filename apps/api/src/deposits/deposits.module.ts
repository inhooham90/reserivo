import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { DepositsService } from './deposits.service.js';
import { PaymentsController } from './payments.controller.js';

/**
 * Deposits through Stripe Connect. The routes that need appointments (the
 * booking checkout, the pay page, refunds and the Connect webhook) live in
 * AppointmentsModule, which imports this one.
 */
@Module({
  imports: [BillingModule],
  controllers: [PaymentsController],
  providers: [DepositsService],
  exports: [DepositsService],
})
export class DepositsModule {}
