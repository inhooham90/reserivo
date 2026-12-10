import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import {
  adminSearchSchema,
  adminUserSearchSchema,
  auditQuerySchema,
  setBillingOverrideSchema,
  setSalonSlugSchema,
  type SetBillingOverrideInput,
  type SetSalonSlugInput,
  type AdminSalon,
  type AdminSalonDetail,
  type AdminSearch,
  type AdminUser,
  type AdminUserDetail,
  type AdminUserSearch,
  type AuditPage,
  type AuditQuery,
  type AuthResponse,
  type PlatformStats,
} from '@reserivo/shared';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { AdminService } from './admin.service.js';
import { SiteAdminGuard } from './site-admin.guard.js';

/** Everything here is site-admin only and audited. */
@Controller('admin')
@UseGuards(SiteAdminGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('stats')
  stats(): Promise<PlatformStats> {
    return this.admin.stats();
  }

  @Get('users')
  users(@Query(new ZodValidationPipe(adminUserSearchSchema)) query: AdminUserSearch): Promise<AdminUser[]> {
    return this.admin.searchUsers(query);
  }

  @Get('users/:id')
  user(@CurrentUser() admin: AuthenticatedUser, @Param('id') id: string): Promise<AdminUserDetail> {
    return this.admin.userDetail(admin, id);
  }

  /** Approve this account to create businesses. Idempotent. */
  @HttpCode(200)
  @Post('users/:id/business-approval')
  approveBusiness(@CurrentUser() admin: AuthenticatedUser, @Param('id') id: string): Promise<AdminUserDetail> {
    return this.admin.setBusinessApproval(admin, id, true);
  }

  /** Withdraw it. Businesses the account already belongs to are untouched. */
  @Delete('users/:id/business-approval')
  revokeBusiness(@CurrentUser() admin: AuthenticatedUser, @Param('id') id: string): Promise<AdminUserDetail> {
    return this.admin.setBusinessApproval(admin, id, false);
  }

  @Get('salons')
  salons(@Query(new ZodValidationPipe(adminSearchSchema)) query: AdminSearch): Promise<AdminSalon[]> {
    return this.admin.searchSalons(query);
  }

  @Get('salons/:id')
  salon(@Param('id') id: string): Promise<AdminSalonDetail> {
    return this.admin.salonDetail(id);
  }

  /** FREE (never charged, always bookable), TRIAL (booking page off until it subscribes) or null (Stripe decides). */
  @Put('salons/:id/billing-override')
  setBillingOverride(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(setBillingOverrideSchema)) body: SetBillingOverrideInput,
  ): Promise<AdminSalonDetail> {
    return this.admin.setBillingOverride(id, body.override);
  }

  /** A new booking address. The old one stops working and is released; nothing forwards. */
  @Put('salons/:id/slug')
  setSlug(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(setSalonSlugSchema)) body: SetSalonSlugInput,
  ): Promise<AdminSalonDetail> {
    return this.admin.setSlug(admin, id, body.slug);
  }

  @Get('audit')
  audit(@Query(new ZodValidationPipe(auditQuerySchema)) query: AuditQuery): Promise<AuditPage> {
    return this.admin.audits(query);
  }

  /**
   * Returns an access token that acts as this user. No refresh cookie is set,
   * so the admin's own session is still underneath and `POST /auth/refresh`
   * ends the impersonation.
   */
  @HttpCode(200)
  @Post('impersonate/:id')
  impersonate(@CurrentUser() admin: AuthenticatedUser, @Param('id') id: string, @Req() req: Request): Promise<AuthResponse> {
    return this.admin.impersonate(admin, id, { ip: req.ip, userAgent: req.headers['user-agent'] });
  }
}
