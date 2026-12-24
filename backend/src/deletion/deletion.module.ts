import { Module } from '@nestjs/common';
import { JobInvalidationModule } from '../jobs/job-invalidation.module.js';
import { DeletionService } from './deletion.service.js';

/** The one place that deletes rooms, devices and buttons. */
@Module({
  imports: [JobInvalidationModule],
  providers: [DeletionService],
  exports: [DeletionService],
})
export class DeletionModule {}
