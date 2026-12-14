import { Module } from '@nestjs/common';
import { SlotsService } from '../availability/slots.service.js';
import { BillingModule } from '../billing/billing.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { DepositsModule } from '../deposits/deposits.module.js';
import { RemindersModule } from '../reminders/reminders.module.js';
import {
  BookingConfirmController,
  MyAppointmentsController,
  PublicBookingController,
  StaffAppointmentsController,
} from './appointments.controller.js';
import { AppointmentsService } from './appointments.service.js';
import { ConnectWebhookController, PublicDepositsController, StaffDepositsController } from './deposits.controller.js';
import { BookingGuard } from './booking-guard.service.js';
import { PendingBookingsScheduler } from './pending-bookings.scheduler.js';
import { TimeBlocksController } from './time-blocks.controller.js';
import { TimeBlocksService } from './time-blocks.service.js';

@Module({
  imports: [CustomersModule, BillingModule, DepositsModule, RemindersModule],
  controllers: [
    PublicBookingController,
    BookingConfirmController,
    MyAppointmentsController,
    StaffAppointmentsController,
    PublicDepositsController,
    StaffDepositsController,
    ConnectWebhookController,
    TimeBlocksController,
  ],
  providers: [AppointmentsService, SlotsService, BookingGuard, PendingBookingsScheduler, TimeBlocksService],
  exports: [AppointmentsService, TimeBlocksService],
})
export class AppointmentsModule {}
