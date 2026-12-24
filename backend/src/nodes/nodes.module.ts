import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobInvalidationModule } from '../jobs/job-invalidation.module.js';
import { Node } from './node.entity.js';
import { NodesController } from './nodes.controller.js';
import { NodesService } from './nodes.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Node]), JobInvalidationModule],
  controllers: [NodesController],
  providers: [NodesService],
  exports: [NodesService],
})
export class NodesModule {}
