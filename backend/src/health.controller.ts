import { Controller, Get } from '@nestjs/common';
import { MqttService } from './mqtt/mqtt.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly mqtt: MqttService) {}

  // 200 even without the broker: the app itself is up, and Docker must not restart it for that.
  @Get()
  get() {
    return { status: 'ok', mqtt: this.mqtt.connected ? 'connected' : 'disconnected' };
  }
}
