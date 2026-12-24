import { Logger, type INestApplication } from '@nestjs/common';
import { connectAsync, type MqttClient } from 'mqtt';
import { DataSource, type Repository } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MqttService } from '../src/mqtt/mqtt.service.js';
import { Node } from '../src/nodes/node.entity.js';
import { listNodes, startApp, startBroker, testConfig } from './helpers.js';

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
  // A stopped broker refuses the reconnect attempts; without a listener that would throw.
  esp.on('error', () => undefined);
});

afterEach(async () => {
  await esp.endAsync(!esp.connected);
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

it(
  'marks every node offline as soon as the broker drops, keeping lastSeenAt',
  { timeout: 15_000 },
  async () => {
    await esp.publishAsync('aura/esp-a1b2c3/status', 'online', { retain: true });
    await vi.waitFor(async () => expect(await listNodes(app)).toMatchObject([{ online: true }]));
    const [before] = await listNodes(app);

    await broker.close();

    await vi.waitFor(
      async () =>
        expect(await listNodes(app)).toMatchObject([
          { id: 'esp-a1b2c3', online: false, lastSeenAt: before?.lastSeenAt },
        ]),
      { timeout: 3000 },
    );
  },
);

it(
  'refuses to publish while the broker is down and never delivers that command later',
  { timeout: 15_000 },
  async () => {
    const mqtt = app.get(MqttService);
    const received: string[] = [];
    esp.on('message', (_topic, payload) => received.push(payload.toString()));
    await esp.subscribeAsync('aura/esp-a1b2c3/cmd');
    const { port } = broker;
    await broker.close();
    await vi.waitFor(() => expect(mqtt.connected).toBe(false), { timeout: 5000 });

    await expect(mqtt.publishCommand('esp-a1b2c3', '{"id":"stale"}')).rejects.toThrow(
      new Error('Not connected to the MQTT broker'),
    );

    broker = await startBroker(port);
    await vi.waitFor(
      () => {
        expect(mqtt.connected).toBe(true);
        expect(esp.connected).toBe(true);
      },
      { timeout: 5000 },
    );
    // Once the backend sees this status, both sides have their subscriptions again.
    await esp.publishAsync('aura/esp-a1b2c3/status', 'online', { retain: true });
    await vi.waitFor(async () => expect(await listNodes(app)).toMatchObject([{ online: true }]), {
      timeout: 5000,
    });
    await mqtt.publishCommand('esp-a1b2c3', '{"id":"fresh"}');

    await vi.waitFor(() => expect(received).not.toHaveLength(0), { timeout: 5000 });
    expect(received).toEqual(['{"id":"fresh"}']);
    expect(broker.published.filter((message) => message.topic.endsWith('/cmd'))).toEqual([
      { topic: 'aura/esp-a1b2c3/cmd', payload: '{"id":"fresh"}', qos: 0, retain: false },
    ]);
  },
);

it(
  'never delivers a command again when the connection drops while it is being sent',
  { timeout: 15_000 },
  async () => {
    const mqtt = app.get(MqttService);
    const received: string[] = [];
    esp.on('message', (_topic, payload) => received.push(payload.toString()));
    await esp.subscribeAsync('aura/esp-a1b2c3/cmd');

    // The socket dies in the same tick, before the command is flushed to it. A client that keeps
    // unacknowledged commands (QoS 1) would send it again after reconnecting.
    const cut = mqtt.publishCommand('esp-a1b2c3', '{"id":"cut"}');
    cut.catch(() => undefined);
    mqtt['client']?.stream.destroy();
    await vi.waitFor(() => expect(mqtt.connected).toBe(false), { timeout: 5000 });
    await vi.waitFor(() => expect(mqtt.connected).toBe(true), { timeout: 5000 });
    // Once the backend sees this status, it is past everything it does on reconnecting.
    await esp.publishAsync('aura/esp-a1b2c3/status', 'online', { retain: true });
    await vi.waitFor(async () => expect(await listNodes(app)).toMatchObject([{ online: true }]), {
      timeout: 5000,
    });
    await mqtt.publishCommand('esp-a1b2c3', '{"id":"fresh"}');

    await vi.waitFor(() => expect(received).toContain('{"id":"fresh"}'), { timeout: 5000 });
    expect(received).toEqual(['{"id":"fresh"}']);
    expect(broker.published.filter((message) => message.topic.endsWith('/cmd'))).toEqual([
      { topic: 'aura/esp-a1b2c3/cmd', payload: '{"id":"fresh"}', qos: 0, retain: false },
    ]);
  },
);

it.each([
  [
    'truncated JSON',
    '{"id":"zz9","result":"learned","signal":{"kind":"code","protocol":"NEC","value":"0x8E700FF"',
  ],
  ['a signal that is not an object', '{"id":"zz9","result":"learned","signal":"NEC 0x8E700FF"}'],
])('logs a bad learned reply (%s) by topic and length, without its IR', async (_name, payload) => {
  const lines: unknown[][] = [];
  const record = (...line: unknown[]) => void lines.push(line);
  Logger.overrideLogger({ log: record, error: record, warn: record, debug: record });
  try {
    await esp.publishAsync('aura/esp-a1b2c3/evt', payload);
    // A status sent after it shows the backend has read the reply.
    await esp.publishAsync('aura/esp-a1b2c3/status', 'online');
    await vi.waitFor(async () => expect(await listNodes(app)).toMatchObject([{ online: true }]));
  } finally {
    Logger.overrideLogger(false); // as `startApp` leaves it
  }

  const logged = JSON.stringify(lines);
  for (const hidden of ['zz9', 'learned', 'NEC', '0x8E700FF']) expect(logged).not.toContain(hidden);
  const warning = lines.map(([message]) => String(message)).find((text) => text.includes('/evt'));
  expect(warning).toContain('aura/esp-a1b2c3/evt');
  expect(warning).toMatch(new RegExp(`\\b${payload.length}\\b`));
});
