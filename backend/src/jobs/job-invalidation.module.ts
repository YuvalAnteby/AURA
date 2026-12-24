import { Module } from '@nestjs/common';
import { JobInvalidation } from './job-invalidation.service.js';

/** Imports nothing, so that any module can use it without a cycle. */
@Module({
  providers: [JobInvalidation],
  exports: [JobInvalidation],
})
export class JobInvalidationModule {}
