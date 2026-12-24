import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DeletionModule } from '../deletion/deletion.module.js';
import { JobInvalidationModule } from '../jobs/job-invalidation.module.js';
import { Room } from '../rooms/room.entity.js';
import { Button } from './button.entity.js';
import { ButtonsController } from './buttons.controller.js';
import { ButtonsService } from './buttons.service.js';
import { Device } from './device.entity.js';
import { DevicesController } from './devices.controller.js';
import { DevicesService } from './devices.service.js';

/** Devices and their buttons, with their REST endpoints. */
@Module({
  imports: [
    TypeOrmModule.forFeature([Device, Button, Room]),
    DeletionModule,
    JobInvalidationModule,
  ],
  controllers: [DevicesController, ButtonsController],
  providers: [DevicesService, ButtonsService],
  exports: [ButtonsService],
})
export class DevicesModule {}
