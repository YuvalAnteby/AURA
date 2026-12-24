import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Room } from '../rooms/room.entity.js';
import { Button } from './button.entity.js';
import { ButtonsController } from './buttons.controller.js';
import { ButtonsService } from './buttons.service.js';
import { Device } from './device.entity.js';
import { DevicesController } from './devices.controller.js';
import { DevicesService } from './devices.service.js';

/** Devices and their buttons, with their REST endpoints. */
@Module({
  imports: [TypeOrmModule.forFeature([Device, Button, Room])],
  controllers: [DevicesController, ButtonsController],
  providers: [DevicesService, ButtonsService],
})
export class DevicesModule {}
