import { Module, type DynamicModule } from '@nestjs/common';
import { AppConfig } from './config.js';
import { DatabaseModule } from './db/database.module.js';
import { HealthController } from './health.controller.js';
import { MqttModule } from './mqtt/mqtt.module.js';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [DatabaseModule, MqttModule],
      providers: [{ provide: AppConfig, useValue: config }],
      exports: [AppConfig],
      controllers: [HealthController],
    };
  }
}
