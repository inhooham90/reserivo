import { Module } from '@nestjs/common';
import { SiteAdminGuard } from '../admin/site-admin.guard.js';
import { AdminBusinessRequestsController, MyBusinessRequestController } from './business-requests.controller.js';
import { BusinessRequestsService } from './business-requests.service.js';

@Module({
  controllers: [MyBusinessRequestController, AdminBusinessRequestsController],
  providers: [BusinessRequestsService, SiteAdminGuard],
})
export class BusinessRequestsModule {}
