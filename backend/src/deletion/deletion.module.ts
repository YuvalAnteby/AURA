import { Module } from '@nestjs/common';
import { DeletionService } from './deletion.service.js';

/** The one place that deletes rooms, devices and buttons. */
@Module({
  providers: [DeletionService],
  exports: [DeletionService],
})
export class DeletionModule {}
