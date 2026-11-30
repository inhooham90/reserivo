import { Module } from '@nestjs/common';
import { SlotsService } from '../availability/slots.service.js';
import { BillingModule } from '../billing/billing.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import {
  BookingConfirmController,
  MyAppointmentsController,
  PublicBookingController,
  StaffAppointmentsController,
} from './appointments.controller.js';
import { AppointmentsService } from './appointments.service.js';
import { BookingGuard } from './booking-guard.service.js';
import { PendingBookingsScheduler } from './pending-bookings.scheduler.js';

@Module({
  imports: [CustomersModule, BillingModule],
  controllers: [PublicBookingController, BookingConfirmController, MyAppointmentsController, StaffAppointmentsController],
  providers: [AppointmentsService, SlotsService, BookingGuard, PendingBookingsScheduler],
  exports: [AppointmentsService],
})
export class AppointmentsModule {}
