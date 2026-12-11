import { Module } from '@nestjs/common';
import { RatingsController, ReviewLinkController, SalonRatingsController } from './ratings.controller.js';
import { RatingsService } from './ratings.service.js';
import { ReviewRequestsScheduler } from './review-requests.scheduler.js';
import { ReviewRequestsService } from './review-requests.service.js';

@Module({
  controllers: [RatingsController, SalonRatingsController, ReviewLinkController],
  providers: [RatingsService, ReviewRequestsService, ReviewRequestsScheduler],
  // SalonsService uses it to put a score on each designer in the public
  // booking payload.
  exports: [RatingsService, ReviewRequestsService],
})
export class RatingsModule {}
