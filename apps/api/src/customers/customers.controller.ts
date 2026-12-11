import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import {
  createCustomerSchema,
  customersQuerySchema,
  updateCustomerSchema,
  type CreateCustomerInput,
  type Customer,
  type CustomerDetail,
  type CustomersQuery,
  type UpdateCustomerInput,
} from '@reserivo/shared';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { SalonRoles, Tenant } from '../tenancy/salon-roles.decorator.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { CustomersService } from './customers.service.js';

/**
 * The salon's CRM. Managers see every client. Other team members see only the
 * clients who have booked with them (`visibleCustomers`): names, notes and
 * tags, never contact fields.
 */
@Controller('salons/:salonId/customers')
@SalonRoles('MANAGER', 'DESIGNER')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  search(@Tenant() tenant: TenantContext, @Query(new ZodValidationPipe(customersQuerySchema)) query: CustomersQuery): Promise<Customer[]> {
    return this.customers.search(tenant, query);
  }

  @Post()
  create(@Tenant() tenant: TenantContext, @Body(new ZodValidationPipe(createCustomerSchema)) body: CreateCustomerInput): Promise<Customer> {
    return this.customers.create(tenant, body);
  }

  @Get(':id')
  detail(@Tenant() tenant: TenantContext, @Param('id') id: string): Promise<CustomerDetail> {
    return this.customers.detail(tenant, id);
  }

  /** Managers only (checked in the service): stops online booking and cancels upcoming bookings. */
  @HttpCode(200)
  @Post(':id/block')
  block(@Tenant() tenant: TenantContext, @Param('id') id: string, @CurrentUser() user: AuthenticatedUser): Promise<CustomerDetail> {
    return this.customers.block(tenant, id, user.id);
  }

  @Delete(':id/block')
  unblock(@Tenant() tenant: TenantContext, @Param('id') id: string): Promise<CustomerDetail> {
    return this.customers.unblock(tenant, id);
  }

  @Patch(':id')
  update(
    @Tenant() tenant: TenantContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateCustomerSchema)) body: UpdateCustomerInput,
  ): Promise<Customer> {
    return this.customers.update(tenant, id, body);
  }
}
