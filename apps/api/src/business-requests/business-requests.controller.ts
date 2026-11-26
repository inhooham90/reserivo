import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  adminBusinessRequestQuerySchema,
  createBusinessRequestSchema,
  type AdminBusinessRequest,
  type AdminBusinessRequestQuery,
  type BusinessRequest,
  type CreateBusinessRequestInput,
} from '@reserivo/shared';
import { Throttle } from '@nestjs/throttler';
import { SiteAdminGuard } from '../admin/site-admin.guard.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { BusinessRequestsService } from './business-requests.service.js';

/** The account's own request. Any signed-in account may ask. */
@Controller('me/business-request')
export class MyBusinessRequestController {
  constructor(private readonly requests: BusinessRequestsService) {}

  /** Wrapped so "never asked" is a JSON null, not an empty body. */
  @Get()
  async mine(@CurrentUser() user: AuthenticatedUser): Promise<{ request: BusinessRequest | null }> {
    return { request: await this.requests.mine(user) };
  }

  @Throttle({ default: { ttl: 3_600_000, limit: 5 } })
  @Post()
  submit(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createBusinessRequestSchema)) body: CreateBusinessRequestInput,
  ): Promise<BusinessRequest> {
    return this.requests.submit(user, body);
  }
}

/** Site admins reviewing requests. Audited like the rest of /admin. */
@Controller('admin/business-requests')
@UseGuards(SiteAdminGuard)
export class AdminBusinessRequestsController {
  constructor(private readonly requests: BusinessRequestsService) {}

  @Get()
  list(@Query(new ZodValidationPipe(adminBusinessRequestQuerySchema)) query: AdminBusinessRequestQuery): Promise<AdminBusinessRequest[]> {
    return this.requests.list(query);
  }

  @HttpCode(200)
  @Post(':id/approve')
  approve(@CurrentUser() admin: AuthenticatedUser, @Param('id') id: string): Promise<BusinessRequest> {
    return this.requests.approve(admin, id);
  }

  @HttpCode(200)
  @Post(':id/decline')
  decline(@CurrentUser() admin: AuthenticatedUser, @Param('id') id: string): Promise<BusinessRequest> {
    return this.requests.decline(admin, id);
  }
}
