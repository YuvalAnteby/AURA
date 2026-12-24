import { Module } from '@nestjs/common';
import { MqttModule } from '../mqtt/mqtt.module.js';
import { NodesModule } from '../nodes/nodes.module.js';
import { JobInvalidationModule } from './job-invalidation.module.js';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';

/** The command queue and its REST endpoints. */
@Module({
  imports: [MqttModule, NodesModule, JobInvalidationModule],
  providers: [JobsService],
  controllers: [JobsController],
  exports: [JobsService],
})
export class JobsModule {}
