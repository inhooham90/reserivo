import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { AppointmentsModule } from '../appointments/appointments.module.js';
import { AvailabilityModule } from '../availability/availability.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { MembersModule } from '../members/members.module.js';
import { SalonHoursModule } from '../salon-hours/salon-hours.module.js';
import { SalonsModule } from '../salons/salons.module.js';
import { ServicesModule } from '../services/services.module.js';
import { AssistantRetentionScheduler } from './assistant-retention.scheduler.js';
import { AssistantActions } from './assistant.actions.js';
import { AssistantController } from './assistant.controller.js';
import { AssistantService } from './assistant.service.js';
import { AssistantTools } from './assistant.tools.js';

@Module({
  imports: [BillingModule, AppointmentsModule, AvailabilityModule, CustomersModule, MembersModule, SalonHoursModule, SalonsModule, ServicesModule],
  controllers: [AssistantController],
  providers: [AssistantService, AssistantTools, AssistantActions, AssistantRetentionScheduler],
})
export class AssistantModule {}
