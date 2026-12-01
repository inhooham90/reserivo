import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { InviteTokenController, SalonInvitationsController } from './invitations.controller.js';
import { InvitationsService } from './invitations.service.js';

@Module({
  imports: [BillingModule],
  controllers: [SalonInvitationsController, InviteTokenController],
  providers: [InvitationsService],
})
export class InvitationsModule {}
