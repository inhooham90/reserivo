import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  createTimeBlockSchema,
  timeBlocksQuerySchema,
  type CreateTimeBlockInput,
  type TimeBlock,
  type TimeBlocksQuery,
} from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { SalonRoles, Tenant } from '../tenancy/salon-roles.decorator.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { TimeBlocksService } from './time-blocks.service.js';

/** Blocked-out time on the schedule. Who may touch whose is decided in the service. */
@Controller('salons/:salonId/time-blocks')
@SalonRoles('MANAGER', 'DESIGNER')
export class TimeBlocksController {
  constructor(private readonly blocks: TimeBlocksService) {}

  @Get()
  list(
    @Tenant() tenant: TenantContext,
    @Query(new ZodValidationPipe(timeBlocksQuerySchema)) query: TimeBlocksQuery,
  ): Promise<TimeBlock[]> {
    return this.blocks.list(tenant, query);
  }

  @Post()
  create(
    @Tenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(createTimeBlockSchema)) body: CreateTimeBlockInput,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<TimeBlock> {
    return this.blocks.create(tenant, body, user.id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Tenant() tenant: TenantContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.blocks.remove(tenant, id);
  }
}
