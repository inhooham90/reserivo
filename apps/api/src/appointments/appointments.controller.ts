import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  confirmBookingSchema,
  type ConfirmBookingInput,
  type PublicBookingInvite,
  anyAvailabilityQuerySchema,
  availabilityQuerySchema,
  bookAnyAppointmentSchema,
  bookAppointmentSchema,
  firstVisitsQuerySchema,
  recordRefundSchema,
  type AnyAvailabilityQuery,
  type BookAnyAppointmentInput,
  staffAppointmentsQuerySchema,
  staffBookAppointmentSchema,
  updateAppointmentSchema,
  type AvailabilityQuery,
  type AvailabilityResponse,
  type BookAppointmentInput,
  type CustomerAppointment,
  type FirstVisitCount,
  type FirstVisitsQuery,
  type RecordRefundInput,
  type StaffAppointment,
  type StaffAppointmentsQuery,
  type StaffBookAppointmentInput,
  type UpdateAppointmentInput,
} from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { OptionalAuth } from '../common/decorators/optional-auth.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { SalonRoles, Tenant } from '../tenancy/salon-roles.decorator.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { AppointmentsService } from './appointments.service.js';

/**
 * Online bookings per IP. Ten an hour, not the five first proposed: a salon's
 * own wifi, an office or a family share one address, and the per-client cap
 * (BookingGuard) is what stops one person filling a calendar. This only slows
 * a script down.
 */
const BOOKING_LIMIT = { default: { ttl: 3_600_000, limit: 10 } };

/** Customer-facing booking on the salon's public page. */
@Controller('public/salons/:slug')
export class PublicBookingController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Public()
  @Get('availability')
  availability(
    @Param('slug') slug: string,
    @Query(new ZodValidationPipe(availabilityQuerySchema)) query: AvailabilityQuery,
  ): Promise<AvailabilityResponse> {
    return this.appointments.publicAvailability(slug, query);
  }

  /** "Anyone available": every slot at which at least one of these team members is free. */
  @Public()
  @Get('availability/any')
  availabilityAny(
    @Param('slug') slug: string,
    @Query(new ZodValidationPipe(anyAvailabilityQuerySchema)) query: AnyAvailabilityQuery,
  ): Promise<AvailabilityResponse> {
    return this.appointments.publicAvailabilityAny(slug, query);
  }

  /** "Anyone available": the business's side picks who; the response says who it was. */
  @OptionalAuth()
  @Throttle(BOOKING_LIMIT)
  @Post('appointments/any')
  bookAny(
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(bookAnyAppointmentSchema)) body: BookAnyAppointmentInput,
    @CurrentUser() user: AuthenticatedUser | null,
    @Req() req: Request,
  ): Promise<CustomerAppointment> {
    return this.appointments.bookPublicAny(slug, body, user, req.ip);
  }

  /** Guests may book; a signed-in customer's booking is linked to their account. */
  @OptionalAuth()
  @Throttle(BOOKING_LIMIT)
  @Post('appointments')
  book(
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(bookAppointmentSchema)) body: BookAppointmentInput,
    @CurrentUser() user: AuthenticatedUser | null,
    @Req() req: Request,
  ): Promise<CustomerAppointment> {
    return this.appointments.bookPublic(slug, body, user, req.ip);
  }

  /** What an invitation link pre-fills. 403 for one that is unknown, used up, expired or revoked. */
  @Public()
  @Get('invites/:token')
  invite(@Param('slug') slug: string, @Param('token') token: string): Promise<PublicBookingInvite> {
    return this.appointments.publicInvite(slug, token);
  }
}

/** The link in the confirmation email. A POST from a button, never a GET, so a mail scanner opening links cannot confirm. */
@Controller('public/appointments')
export class BookingConfirmController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  @HttpCode(200)
  @Post('confirm')
  confirm(@Body(new ZodValidationPipe(confirmBookingSchema)) body: ConfirmBookingInput): Promise<CustomerAppointment> {
    return this.appointments.confirmByToken(body.token);
  }
}

/** A signed-in customer's own bookings, across salons. */
@Controller('me/appointments')
export class MyAppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<CustomerAppointment[]> {
    return this.appointments.listMine(user);
  }

  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<CustomerAppointment> {
    return this.appointments.cancelMine(user, id);
  }
}

/** The salon's calendar. */
@Controller('salons/:salonId')
@SalonRoles('MANAGER', 'DESIGNER')
export class StaffAppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get('availability')
  availability(
    @Tenant() tenant: TenantContext,
    @Query(new ZodValidationPipe(availabilityQuerySchema)) query: AvailabilityQuery,
  ): Promise<AvailabilityResponse> {
    return this.appointments.staffAvailability(tenant, query);
  }

  @Get('appointments')
  list(
    @Tenant() tenant: TenantContext,
    @Query(new ZodValidationPipe(staffAppointmentsQuerySchema)) query: StaffAppointmentsQuery,
  ): Promise<StaffAppointment[]> {
    return this.appointments.listStaff(tenant, query);
  }

  @Post('appointments')
  book(
    @Tenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(staffBookAppointmentSchema)) body: StaffBookAppointmentInput,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StaffAppointment> {
    return this.appointments.bookStaff(tenant, body, user);
  }

  @Patch('appointments/:id')
  update(
    @Tenant() tenant: TenantContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateAppointmentSchema)) body: UpdateAppointmentInput,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StaffAppointment> {
    return this.appointments.updateStaff(tenant, id, body, user);
  }

  /** Writes down a refund the business gave; nothing is charged back here. Deposits have their own, real refund. */
  @SalonRoles('MANAGER')
  @HttpCode(200)
  @Post('appointments/:id/recorded-refund')
  recordRefund(
    @Tenant() tenant: TenantContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(recordRefundSchema)) body: RecordRefundInput,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StaffAppointment> {
    return this.appointments.recordRefund(tenant, id, body, user);
  }

  @SalonRoles('MANAGER')
  @Delete('appointments/:id/recorded-refund')
  removeRefund(@Tenant() tenant: TenantContext, @Param('id', new ParseUUIDPipe()) id: string): Promise<StaffAppointment> {
    return this.appointments.removeRefund(tenant, id);
  }

  @SalonRoles('MANAGER')
  @Get('first-visits')
  firstVisits(
    @Tenant() tenant: TenantContext,
    @Query(new ZodValidationPipe(firstVisitsQuerySchema)) query: FirstVisitsQuery,
  ): Promise<FirstVisitCount[]> {
    return this.appointments.firstVisits(tenant, query.month);
  }
}
