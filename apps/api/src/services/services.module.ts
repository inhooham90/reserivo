import { Module } from '@nestjs/common';
import { MembersModule } from '../members/members.module.js';
import { MenuController, ServicesController } from './services.controller.js';
import { ServicesService } from './services.service.js';

@Module({
  imports: [MembersModule],
  controllers: [ServicesController, MenuController],
  providers: [ServicesService],
  exports: [ServicesService],
})
export class ServicesModule {}
