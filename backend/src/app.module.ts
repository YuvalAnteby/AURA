import { Module, ValidationPipe, type DynamicModule } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { AppConfig } from './config.js';
import { DatabaseModule } from './db/database.module.js';
import { DevicesModule } from './devices/devices.module.js';
import { EventsModule } from './events/events.module.js';
import { HealthController } from './health.controller.js';
import { JobsModule } from './jobs/jobs.module.js';
import { LearningModule } from './learning/learning.module.js';
import { MqttModule } from './mqtt/mqtt.module.js';
import { NodesModule } from './nodes/nodes.module.js';
import { RoomsModule } from './rooms/rooms.module.js';
import { SendModule } from './send/send.module.js';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        DatabaseModule,
        MqttModule,
        NodesModule,
        RoomsModule,
        DevicesModule,
        JobsModule,
        LearningModule,
        SendModule,
        EventsModule,
      ],
      providers: [
        { provide: AppConfig, useValue: config },
        // Every request body is validated against its DTO; unknown fields are a 400.
        {
          provide: APP_PIPE,
          useValue: new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
            transform: true,
          }),
        },
      ],
      exports: [AppConfig],
      controllers: [HealthController],
    };
  }
}
