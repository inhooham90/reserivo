import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { updatePaymentsSchema, type ConnectRedirect, type PaymentsStatus, type UpdatePaymentsInput } from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { SalonRoles, Tenant } from '../tenancy/salon-roles.decorator.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { DepositsService } from './deposits.service.js';

/**
 * Settings → Payments: connecting the business's Stripe account and the
 * deposit switch. Managers only, like billing: it is the business's money.
 * Each service's own deposit is set on the service, by whoever edits it.
 */
@Controller('salons/:salonId/payments')
export class PaymentsController {
  constructor(private readonly deposits: DepositsService) {}

  @SalonRoles('MANAGER')
  @Get()
  status(@Tenant() tenant: TenantContext): Promise<PaymentsStatus> {
    return this.deposits.status(tenant.salonId);
  }

  @SalonRoles('MANAGER')
  @Patch()
  update(@Tenant() tenant: TenantContext, @Body(new ZodValidationPipe(updatePaymentsSchema)) body: UpdatePaymentsInput): Promise<PaymentsStatus> {
    return this.deposits.update(tenant.salonId, body);
  }

  /** Stripe's hosted onboarding; creates the account on the first press and resumes it after. */
  @SalonRoles('MANAGER')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('connect')
  connect(@Tenant() tenant: TenantContext, @CurrentUser() user: AuthenticatedUser): Promise<ConnectRedirect> {
    return this.deposits.connectLink(tenant.salonId, user.email);
  }

  /** Back from onboarding: re-read the account rather than wait for the webhook. */
  @SalonRoles('MANAGER')
  @HttpCode(200)
  @Post('refresh')
  refresh(@Tenant() tenant: TenantContext): Promise<PaymentsStatus> {
    return this.deposits.refreshAccount(tenant.salonId);
  }
}
