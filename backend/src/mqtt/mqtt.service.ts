import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { connect, type MqttClient } from 'mqtt';
import { Subject } from 'rxjs';
import { AppConfig } from '../config.js';
import { errorMessage } from '../error-message.js';
import { NodesService } from '../nodes/nodes.service.js';
import { commandTopic, parseReply, parseStatus, type NodeReply } from './topics.js';

/** The broker connection: feeds node statuses and replies in, and sends commands out. */
@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MqttService.name);
  private client?: MqttClient;
  /** True from the broker's CONNACK until the connection closes. */
  private up = false;
  private readonly replies = new Subject<NodeReply>();
  /** Every valid reply from a node, as it arrives. */
  readonly replies$ = this.replies.asObservable();

  constructor(
    private readonly config: AppConfig,
    private readonly nodes: NodesService,
  ) {}

  /**
   * Whether the broker is reachable.
   *
   * @returns True while connected.
   */
  get connected(): boolean {
    return this.up;
  }

  /**
   * Publishes a command to a node at most once: it is never queued or retried.
   *
   * @param nodeId Target node.
   * @param payload JSON command.
   * @returns Resolves once written to the socket.
   * @throws If the broker is not connected, or the write fails.
   */
  async publishCommand(nodeId: string, payload: string): Promise<void> {
    if (!this.up || !this.client) throw new Error('Not connected to the MQTT broker');
    await this.client.publishAsync(commandTopic(nodeId), payload, { qos: 0, retain: false });
  }

  /** Starts connecting and listening. Losing the connection marks every node offline. */
  onModuleInit() {
    // Doesn't wait for the broker: the app starts anyway and mqtt.js keeps reconnecting.
    this.client = connect(this.config.mqttUrl, {
      username: this.config.mqttUsername,
      password: this.config.mqttPassword,
      // No clientId: Mosquitto sets it to the username (use_username_as_clientid, deploy/mosquitto).
      clean: true,
      reconnectPeriod: 2000,
      // A command held back while offline would reach the node late, after its job had ended.
      queueQoSZero: false,
    });
    this.client.on('connect', () => {
      this.up = true;
      void this.onConnect().catch((e: unknown) => this.fail('connect', e));
    });
    this.client.on('close', () => {
      // Also emitted by every failed reconnect attempt; only losing a connection matters.
      if (!this.up) return;
      this.up = false;
      void this.nodes.markAllOffline().catch((e: unknown) => this.fail('disconnect', e));
    });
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

  /**
   * Resets presence, then subscribes to replies and statuses.
   *
   * @throws If the database write or a subscription fails.
   */
  private async onConnect() {
    this.logger.log(`Connected to ${this.config.mqttUrl}`);
    // No broker persistence (issue #3): a node may have died while we were away, so start from
    // offline; the retained "online" of every live node arrives right after subscribing.
    await this.nodes.markAllOffline();
    // Replies first: a node's retained "online" can get a command sent to it at once.
    await this.client?.subscribeAsync('aura/+/evt', { qos: 0 });
    await this.client?.subscribeAsync('aura/+/status', { qos: 0 });
  }

  /**
   * Routes a message: a status updates the node, a reply goes to `replies$`, the rest is logged.
   *
   * @param topic Topic it arrived on.
   * @param payload Message body.
   * @throws If storing a status fails.
   */
  private async onMessage(topic: string, payload: string) {
    const status = parseStatus(topic, payload);
    if (status) {
      await this.nodes.setStatus(status.nodeId, status.online);
      return;
    }
    const reply = parseReply(topic, payload);
    if (reply) {
      this.replies.next(reply);
      return;
    }
    // A bad reply can still hold a learned signal, which stays out of the log.
    const body = topic.endsWith('/evt') ? `${payload.length} characters` : payload.slice(0, 100);
    this.logger.warn(`Ignored message on ${topic}: ${body}`);
  }

  /**
   * Logs an error from an event handler, which has no caller to throw to.
   *
   * @param context What was being handled.
   * @param e What was thrown.
   */
  private fail(context: string, e: unknown) {
    this.logger.error(`Failed handling ${context}: ${errorMessage(e)}`);
  }
}
