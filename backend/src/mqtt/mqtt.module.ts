import { Module } from '@nestjs/common';
import { NodesModule } from '../nodes/nodes.module.js';
import { MqttService } from './mqtt.service.js';

@Module({
  imports: [NodesModule],
  providers: [MqttService],
  exports: [MqttService],
})
export class MqttModule {}
