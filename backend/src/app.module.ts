import { Module, type DynamicModule } from '@nestjs/common';
import { AppConfig } from './config.js';
import { HealthController } from './health.controller.js';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      global: true,
      providers: [{ provide: AppConfig, useValue: config }],
      exports: [AppConfig],
      controllers: [HealthController],
    };
  }
}
