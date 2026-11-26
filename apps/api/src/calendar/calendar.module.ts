import { Module } from '@nestjs/common';
import { CalendarFeedController, MyCalendarFeedsController } from './calendar-feeds.controller.js';
import { CalendarFeedsService } from './calendar-feeds.service.js';

@Module({
  controllers: [MyCalendarFeedsController, CalendarFeedController],
  providers: [CalendarFeedsService],
})
export class CalendarModule {}
