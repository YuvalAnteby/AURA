import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module.js';
import { SendController } from './send.controller.js';
import { SendService } from './send.service.js';

/** Sending learned buttons, and its REST endpoints. */
@Module({
  imports: [JobsModule],
  providers: [SendService],
  controllers: [SendController],
  exports: [SendService],
})
export class SendModule {}
