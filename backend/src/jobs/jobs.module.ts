import { Module } from '@nestjs/common';
import { MqttModule } from '../mqtt/mqtt.module.js';
import { NodesModule } from '../nodes/nodes.module.js';
import { JobInvalidationModule } from './job-invalidation.module.js';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';
import { SequencesService } from './sequences.service.js';

/** The command queue, the sequences run on it, and the REST endpoints of jobs. */
@Module({
  imports: [MqttModule, NodesModule, JobInvalidationModule],
  providers: [JobsService, SequencesService],
  controllers: [JobsController],
  exports: [JobsService, SequencesService],
})
export class JobsModule {}
