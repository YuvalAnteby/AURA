import type { INestApplication } from '@nestjs/common';
import { connectAsync, type MqttClient } from 'mqtt';
import { DataSource, type Repository } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MqttService } from '../src/mqtt/mqtt.service.js';
import { Node } from '../src/nodes/node.entity.js';
import { startApp, startBroker, testConfig } from './helpers.js';

let broker: Awaited<ReturnType<typeof startBroker>>;
let app: INestApplication;
let esp: MqttClient;
let nodes: () => Repository<Node>;

async function mqttState(): Promise<unknown> {
  const body: unknown = await (await fetch(`${await app.getUrl()}/health`)).json();
  return typeof body === 'object' && body !== null && 'mqtt' in body ? body.mqtt : undefined;
}

beforeEach(async () => {
  broker = await startBroker();
  app = await startApp(testConfig({ mqttUrl: broker.url }));
  nodes = () => app.get(DataSource).getRepository(Node);
  await vi.waitFor(async () => {
    if ((await mqttState()) !== 'connected')
      throw new Error('backend not connected to the broker yet');
  });
  esp = await connectAsync(broker.url, { clientId: 'esp-a1b2c3' });
});

afterEach(async () => {
  await esp.endAsync();
  await app.close();
  await broker.close();
});

it('registers a node that comes online, and keeps it when it goes offline', async () => {
  await esp.publishAsync('aura/esp-a1b2c3/status', 'online', { retain: true });
  await vi.waitFor(async () =>
    expect(await nodes().findOneBy({ id: 'esp-a1b2c3' })).toMatchObject({ online: true }),
  );

  await esp.publishAsync('aura/esp-a1b2c3/status', 'offline', { retain: true });
  await vi.waitFor(async () =>
    expect(await nodes().findOneBy({ id: 'esp-a1b2c3' })).toMatchObject({ online: false }),
  );
});

it('marks a node offline when its Last Will fires', async () => {
  const dying = await connectAsync(broker.url, {
    clientId: 'esp-dddddd',
    will: {
      topic: 'aura/esp-dddddd/status',
      payload: Buffer.from('offline'),
      retain: true,
      qos: 0,
    },
  });
  await dying.publishAsync('aura/esp-dddddd/status', 'online', { retain: true });
  await vi.waitFor(async () =>
    expect(await nodes().findOneBy({ id: 'esp-dddddd' })).toMatchObject({ online: true }),
  );

  dying.stream.destroy(); // a power cut, not a clean disconnect
  await vi.waitFor(async () =>
    expect(await nodes().findOneBy({ id: 'esp-dddddd' })).toMatchObject({ online: false }),
  );
  dying.end(true);
});

it('ignores invalid topics and payloads', async () => {
  await esp.publishAsync('aura/room1/status', 'online');
  await esp.publishAsync('aura/esp-a1b2c3/status', 'maybe');
  await esp.publishAsync('aura/esp-a1b2c3/status', 'online'); // a valid one, to know the others were processed
  await vi.waitFor(async () => expect(await nodes().count()).toBe(1));
  expect(await nodes().findOneBy({ id: 'esp-a1b2c3' })).toMatchObject({ online: true });
});

it('resyncs from retained statuses after reconnecting: stale nodes go offline', async () => {
  await nodes().insert({ id: 'esp-5a1e00', online: true }); // went away while the backend was disconnected
  await esp.publishAsync('aura/esp-a1b2c3/status', 'online', { retain: true });
  await vi.waitFor(async () => expect(await nodes().countBy({ online: true })).toBe(2));

  // Reconnect the backend's MQTT client: the retained "online" survives, the stale node doesn't.
  const mqtt = app.get(MqttService);
  await mqtt.onModuleDestroy();
  mqtt.onModuleInit();

  await vi.waitFor(async () => {
    expect(await nodes().findOneBy({ id: 'esp-5a1e00' })).toMatchObject({ online: false });
    expect(await nodes().findOneBy({ id: 'esp-a1b2c3' })).toMatchObject({ online: true });
  });
});
