import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  rateDesignerSchema,
  type DesignerRatingBreakdown,
  type MyRating,
  type RateDesignerInput,
  type ReviewLink,
} from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { SalonRoles, Tenant } from '../tenancy/salon-roles.decorator.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { RatingsService } from './ratings.service.js';

/**
 * A client rating their own designers.
 *
 * Deliberately not under `/salons/:salonId` — that tree runs through the
 * tenancy guard, which answers "is this person staff here?". A client rating a
 * designer is never staff, so the route hangs off `me/` like their appointments
 * do, and the service works out which salon from the designer.
 *
 * `PUT` rather than `POST`: there is one rating per client per designer, and
 * sending it again replaces it.
 */
@Controller('me/ratings')
export class RatingsController {
  constructor(private readonly ratings: RatingsService) {}

  @Get()
  listMine(@CurrentUser() user: AuthenticatedUser): Promise<MyRating[]> {
    return this.ratings.listMine(user);
  }

  @Put(':designerId')
  rate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('designerId') designerId: string,
    @Body(new ZodValidationPipe(rateDesignerSchema)) body: RateDesignerInput,
  ): Promise<MyRating> {
    return this.ratings.rate(user, designerId, body);
  }
}

/** Staff reading their scores with the four parts: managers everyone's, others their own. */
@Controller('salons/:salonId/ratings')
@SalonRoles('MANAGER', 'DESIGNER')
export class SalonRatingsController {
  constructor(private readonly ratings: RatingsService) {}

  @Get()
  list(@Tenant() tenant: TenantContext): Promise<DesignerRatingBreakdown[]> {
    return this.ratings.breakdowns(tenant);
  }
}

/**
 * The emailed review link, for guests and account holders alike. The token
 * is the proof (it reached the inbox of someone with a completed visit), so
 * no sign-in. Throttled like the other token routes.
 */
@Controller('public/reviews')
@Public()
@Throttle({ default: { ttl: 60_000, limit: 20 } })
export class ReviewLinkController {
  constructor(private readonly ratings: RatingsService) {}

  @Get(':token')
  read(@Param('token') token: string): Promise<ReviewLink> {
    return this.ratings.readLink(token);
  }

  @Put(':token')
  rate(
    @Param('token') token: string,
    @Body(new ZodValidationPipe(rateDesignerSchema)) body: RateDesignerInput,
  ): Promise<ReviewLink> {
    return this.ratings.rateByLink(token, body);
  }
}
