import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { MqttService } from './mqtt/mqtt.service.js';

class HealthResponse {
  @ApiProperty({ enum: ['ok'] })
  status!: 'ok';

  @ApiProperty({
    enum: ['connected', 'disconnected'],
    description: 'Connection to the MQTT broker',
  })
  mqtt!: 'connected' | 'disconnected';
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly mqtt: MqttService) {}

  // 200 even without the broker: the app itself is up, and Docker must not restart it for that.
  @Get()
  @ApiOkResponse({ type: HealthResponse })
  get(): HealthResponse {
    return { status: 'ok', mqtt: this.mqtt.connected ? 'connected' : 'disconnected' };
  }
}
