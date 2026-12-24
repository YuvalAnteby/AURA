import { Module } from '@nestjs/common';
import { DevicesModule } from '../devices/devices.module.js';
import { JobInvalidationModule } from '../jobs/job-invalidation.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { LearningController } from './learning.controller.js';
import { LearningService } from './learning.service.js';

/** Learning sessions and their REST endpoints. */
@Module({
  imports: [JobsModule, JobInvalidationModule, DevicesModule],
  providers: [LearningService],
  controllers: [LearningController],
  exports: [LearningService],
})
export class LearningModule {}
