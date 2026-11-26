import { Module } from '@nestjs/common';
import { BookingInvitesController } from './booking-invites.controller.js';
import { BookingInvitesService } from './booking-invites.service.js';

@Module({
  controllers: [BookingInvitesController],
  providers: [BookingInvitesService],
})
export class BookingInvitesModule {}
