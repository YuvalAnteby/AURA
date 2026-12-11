import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { MqttService } from './mqtt/mqtt.service.js';
import { VERSION } from './version.js';

class HealthResponse {
  @ApiProperty({ enum: ['ok'] })
  status!: 'ok';

  @ApiProperty({
    enum: ['connected', 'disconnected'],
    description: 'Connection to the MQTT broker',
  })
  mqtt!: 'connected' | 'disconnected';

  @ApiProperty({ example: '0.1.0', description: 'Backend release version (backend/package.json)' })
  version!: string;
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly mqtt: MqttService) {}

  // 200 even without the broker: the app itself is up, and Docker must not restart it for that.
  @Get()
  @ApiOkResponse({ type: HealthResponse })
  get(): HealthResponse {
    return {
      status: 'ok',
      mqtt: this.mqtt.connected ? 'connected' : 'disconnected',
      version: VERSION,
    };
  }
}
