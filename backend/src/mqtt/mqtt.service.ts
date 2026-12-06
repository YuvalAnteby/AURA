import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { connect, type MqttClient } from 'mqtt';
import { AppConfig } from '../config.js';
import { NodesService } from '../nodes/nodes.service.js';
import { parseStatus } from './topics.js';

@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MqttService.name);
  private client?: MqttClient;

  constructor(
    private readonly config: AppConfig,
    private readonly nodes: NodesService,
  ) {}

  get connected(): boolean {
    return this.client?.connected ?? false;
  }

  onModuleInit() {
    // Doesn't wait for the broker: the app starts anyway and mqtt.js keeps reconnecting.
    this.client = connect(this.config.mqttUrl, {
      username: this.config.mqttUsername,
      password: this.config.mqttPassword,
      // No clientId: Mosquitto sets it to the username (use_username_as_clientid, deploy/mosquitto).
      clean: true,
      reconnectPeriod: 2000,
    });
    this.client.on(
      'connect',
      () => void this.onConnect().catch((e: unknown) => this.fail('connect', e)),
    );
    this.client.on(
      'message',
      (topic, payload) =>
        void this.onMessage(topic, payload.toString()).catch((e: unknown) => this.fail(topic, e)),
    );
    this.client.on('offline', () => this.logger.warn(`Disconnected from ${this.config.mqttUrl}`));
    this.client.on('error', (e) => this.logger.warn(`MQTT error: ${e.message}`));
  }

  async onModuleDestroy() {
    await this.client?.endAsync();
  }

  private async onConnect() {
    this.logger.log(`Connected to ${this.config.mqttUrl}`);
    // No broker persistence (issue #3): a node may have died while we were away, so start from
    // offline; the retained "online" of every live node arrives right after subscribing.
    await this.nodes.markAllOffline();
    await this.client?.subscribeAsync('aura/+/status', { qos: 0 });
  }

  private async onMessage(topic: string, payload: string) {
    const status = parseStatus(topic, payload);
    if (!status) {
      this.logger.warn(`Ignored message on ${topic}: ${payload.slice(0, 100)}`);
      return;
    }
    await this.nodes.setStatus(status.nodeId, status.online);
  }

  private fail(context: string, e: unknown) {
    this.logger.error(`Failed handling ${context}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
