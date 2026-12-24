import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module.js';
import { LearningModule } from '../learning/learning.module.js';
import { NodesModule } from '../nodes/nodes.module.js';
import { EventsController } from './events.controller.js';
import { EventsService } from './events.service.js';

/** Live updates over server-sent events. */
@Module({
  imports: [JobsModule, NodesModule, LearningModule],
  providers: [EventsService],
  controllers: [EventsController],
})
export class EventsModule {}
