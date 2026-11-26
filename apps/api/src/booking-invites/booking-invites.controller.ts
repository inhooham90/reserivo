import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { createBookingInviteSchema, type BookingInvite, type CreateBookingInviteInput } from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { SalonRoles, Tenant } from '../tenancy/salon-roles.decorator.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { BookingInvitesService } from './booking-invites.service.js';

/** Booking invitations. Everyone on the team may invite; see BookingInvitesService. */
@Controller('salons/:salonId/booking-invites')
@SalonRoles('MANAGER', 'DESIGNER')
export class BookingInvitesController {
  constructor(private readonly invites: BookingInvitesService) {}

  /** Managers: every invitation. Others: share links plus the personal invitations they sent themselves. */
  @Get()
  list(@Tenant() tenant: TenantContext, @CurrentUser() user: AuthenticatedUser): Promise<BookingInvite[]> {
    return this.invites.list(tenant, user.id);
  }

  /**
   * A personal invitation sends an email to an address the business typed, so
   * creation is throttled: an account must not become a way to mail strangers.
   */
  @Throttle({ default: { ttl: 3_600_000, limit: 60 } })
  @Post()
  create(
    @Tenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createBookingInviteSchema)) body: CreateBookingInviteInput,
  ): Promise<BookingInvite> {
    return this.invites.create(tenant, user.id, body);
  }

  @Delete(':id')
  revoke(@Tenant() tenant: TenantContext, @CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<BookingInvite> {
    return this.invites.revoke(tenant, user.id, id);
  }
}
