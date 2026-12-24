import { STATUS_CODES } from 'node:http';
import { createServer, type Socket } from 'node:net';
import { HttpException, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Aedes } from 'aedes';
import { connect } from 'mqtt';
import { Subject } from 'rxjs';
import { DataSource } from 'typeorm';
import { expect, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AppConfig, loadConfig } from '../src/config.js';
// Type only: jobs.service does not have to exist for the other suites to load.
import type { CommandTransport, NodePresence } from '../src/jobs/jobs.service.js';
import { MqttService } from '../src/mqtt/mqtt.service.js';
import { parseReply, type NodeReply } from '../src/mqtt/topics.js';
import { Node } from '../src/nodes/node.entity.js';
import type { NodeStatus } from '../src/nodes/nodes.dto.js';
import { NodesService } from '../src/nodes/nodes.service.js';
import { setupSwagger } from '../src/swagger.js';

/**
 * Builds the configuration of a test app: the production defaults on a free port and an in-memory DB.
 *
 * @param overrides Settings to replace.
 * @returns The configuration.
 */
export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  // Port 1 refuses connections at once: no broker unless a test starts one.
  const defaults = loadConfig({});
  return new AppConfig(
    Object.assign(
      defaults,
      { port: 0, dbPath: ':memory:', mqttUrl: 'mqtt://127.0.0.1:1', swagger: true },
      overrides,
    ),
  );
}

/**
 * Starts the real app on a free port.
 *
 * @param config Its configuration.
 * @returns The listening app; the caller closes it.
 */
export async function startApp(config = testConfig()): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.register(config), { logger: false });
  if (config.swagger) setupSwagger(app); // same as main.ts
  await app.listen(0);
  return app;
}

/**
 * Starts an app and waits until its MQTT client is connected.
 *
 * @param brokerUrl Broker to connect to.
 * @param overrides Further settings to replace.
 * @returns The connected app; the caller closes it.
 * @throws If the app does not connect within 5 s (the app is closed first).
 */
export async function startConnectedApp(
  brokerUrl: string,
  overrides: Partial<AppConfig> = {},
): Promise<INestApplication> {
  const app = await startApp(testConfig({ mqttUrl: brokerUrl, ...overrides }));
  try {
    await vi.waitFor(
      () => {
        if (!app.get(MqttService).connected)
          throw new Error('backend not connected to the broker yet');
      },
      { timeout: 5000 },
    );
  } catch (e) {
    await app.close();
    throw e;
  }
  return app;
}

/**
 * Sends one JSON request to the app.
 *
 * @param app The listening app.
 * @param method HTTP method.
 * @param path Path, starting with a slash.
 * @param body JSON body, if any.
 * @returns The status and the parsed body (undefined for an empty one).
 */
export async function apiRequest(
  app: INestApplication,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${await app.getUrl()}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : undefined };
}

/**
 * Reads `GET /nodes`.
 *
 * @param app The listening app.
 * @returns The nodes, as the API returns them.
 */
export async function listNodes(
  app: INestApplication,
): Promise<{ id: string; online: boolean; lastSeenAt: string | null }[]> {
  const res = await fetch(`${await app.getUrl()}/nodes`);
  return JSON.parse(await res.text());
}

/**
 * Starts an in-process MQTT broker.
 *
 * @param port Port to listen on; 0 picks a free one.
 * @returns The broker: `published` records every message a client published to it (Last Wills
 *   included), and `close` drops all connections. Calling `close` twice is harmless.
 * @throws If the server has no TCP address.
 */
export async function startBroker(port = 0) {
  const broker = await Aedes.createBroker();
  const published: { topic: string; payload: string; qos: number; retain: boolean }[] = [];
  broker.on('publish', (packet, client) => {
    if (!client) return;
    const { topic, qos, retain } = packet;
    published.push({ topic, payload: packet.payload.toString(), qos, retain });
  });
  const server = createServer(broker.handle);
  const sockets = new Set<Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('broker has no TCP address');
  return {
    url: `mqtt://127.0.0.1:${address.port}`,
    port: address.port,
    published,
    close: () =>
      new Promise<void>((resolve) => {
        broker.close(() => {
          for (const socket of sockets) socket.destroy();
          server.close(() => resolve());
        });
      }),
  };
}

/** A node as the firmware behaves on MQTT, driven by the test. */
export interface SimulatedEsp {
  /** Node ID, also its MQTT client ID. */
  readonly nodeId: string;
  /** Every command received on `aura/<node>/cmd`, parsed, in order. */
  readonly commands: Record<string, unknown>[];
  /**
   * Publishes on `aura/<node>/evt`.
   *
   * @param body The reply; a string is sent as it is.
   * @returns Resolves once written.
   */
  reply(body: Record<string, unknown> | string): Promise<void>;
  /**
   * Publishes a retained status.
   *
   * @param status The status.
   * @returns Resolves once written.
   */
  publishStatus(status: 'online' | 'offline'): Promise<void>;
  /** Cuts the connection like a power cut, so the Last Will fires; the client then reconnects. */
  drop(): void;
  /**
   * Disconnects for good.
   *
   * @returns Resolves once closed.
   */
  end(): Promise<void>;
}

/**
 * Connects a simulated node: on every (re)connect it subscribes to its commands, then publishes a
 * retained `online`. Its Last Will is a retained `offline`.
 *
 * @param brokerUrl Broker to connect to.
 * @param nodeId Node ID.
 * @param options `will: false` connects without a Last Will, for tests that stop the broker (a
 *   closing broker publishes the wills, which would look like the node dying first).
 * @returns The node, once its first subscribe and `online` are sent; the caller ends it.
 * @throws If that first subscribe or publish fails.
 */
export async function startEsp(
  brokerUrl: string,
  nodeId = 'esp-a1b2c3',
  options: { will?: boolean } = {},
): Promise<SimulatedEsp> {
  const statusTopic = `aura/${nodeId}/status`;
  const commandsTopic = `aura/${nodeId}/cmd`;
  const commands: Record<string, unknown>[] = [];
  const client = connect(brokerUrl, {
    clientId: nodeId,
    will:
      options.will === false
        ? undefined
        : { topic: statusTopic, payload: Buffer.from('offline'), retain: true, qos: 0 },
  });
  // A stopped broker refuses the reconnect attempts; without a listener that would throw.
  client.on('error', () => undefined);
  client.on('message', (_topic, payload) => {
    const command: Record<string, unknown> = JSON.parse(payload.toString());
    commands.push(command);
  });
  const publishStatus = async (status: 'online' | 'offline') => {
    await client.publishAsync(statusTopic, status, { retain: true });
  };
  await new Promise<void>((resolve, reject) => {
    client.on('connect', () => {
      client
        .subscribeAsync(commandsTopic)
        .then(() => publishStatus('online'))
        .then(resolve, reject);
    });
  });
  return {
    nodeId,
    commands,
    reply: async (body) => {
      const payload = typeof body === 'string' ? body : JSON.stringify(body);
      await client.publishAsync(`aura/${nodeId}/evt`, payload);
    },
    publishStatus,
    drop: () => {
      client.stream.destroy();
    },
    end: async () => {
      await client.endAsync(!client.connected);
    },
  };
}

/** One frame of `GET /events`. */
export interface ServerEvent {
  /** The `event:` line. */
  event: string;
  /** The parsed `data:` line. */
  data: Record<string, unknown>;
}

/** An open `GET /events` connection. */
export interface EventStream {
  /** The events received so far, comment-only frames excluded. */
  readonly events: ServerEvent[];
  /**
   * The raw response body.
   *
   * @returns Everything received so far.
   */
  text(): string;
  /**
   * Waits for the events to satisfy a condition.
   *
   * @param predicate Checked against all events received so far.
   * @param timeoutMs How long to wait.
   * @returns Resolves once the predicate holds.
   * @throws If it does not hold in time.
   */
  waitFor(predicate: (events: ServerEvent[]) => boolean, timeoutMs?: number): Promise<void>;
  /** Resolves when the response ends or `close` is called; rejects if it breaks off. */
  readonly ended: Promise<void>;
  /** Aborts the connection from the client side. */
  close(): void;
}

/**
 * Subscribes to `GET /events`.
 *
 * @param app The listening app.
 * @returns The stream, once the response headers arrived (the server is subscribed by then).
 * @throws If the response is not an event stream.
 */
export async function openEvents(app: INestApplication): Promise<EventStream> {
  const controller = new AbortController();
  const res = await fetch(`${await app.getUrl()}/events`, { signal: controller.signal });
  const type = res.headers.get('content-type') ?? '';
  const body = res.body;
  if (res.status !== 200 || !type.startsWith('text/event-stream') || !body) {
    controller.abort();
    throw new Error(`GET /events answered ${res.status} ${type}`);
  }

  const events: ServerEvent[] = [];
  let text = '';
  const read = async () => {
    const decoder = new TextDecoder();
    let pending = '';
    try {
      const chunks: AsyncIterable<Uint8Array> = body;
      for await (const chunk of chunks) {
        const piece = decoder.decode(chunk, { stream: true });
        text += piece;
        const frames = (pending + piece).split('\n\n');
        pending = frames.pop() ?? '';
        for (const frame of frames) {
          const lines = frame.split('\n');
          const event = lines.find((line) => line.startsWith('event: '))?.slice('event: '.length);
          const data = lines
            .filter((line) => line.startsWith('data: '))
            .map((line) => line.slice('data: '.length))
            .join('\n');
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
      }
    } catch (e) {
      if (!controller.signal.aborted) throw e;
    }
  };
  const ended = read();
  // Handled here so that a test that never awaits `ended` gets no unhandled rejection.
  ended.catch(() => undefined);

  return {
    events,
    text: () => text,
    waitFor: (predicate, timeoutMs = 5000) =>
      vi.waitFor(
        () => {
          if (!predicate(events)) throw new Error(`events so far: ${JSON.stringify(events)}`);
        },
        { timeout: timeoutMs },
      ),
    ended,
    close: () => controller.abort(),
  };
}

/** A command the job service handed to `FakeTransport`. */
export interface PublishedCommand {
  /** Target node. */
  nodeId: string;
  /** The parsed payload. */
  command: Record<string, unknown>;
  /**
   * Fails the publish; until then its promise stays pending.
   *
   * @param error The write error.
   */
  reject(error: Error): void;
}

/** The MQTT side of the job service, in memory: records publishes and injects node replies. */
export class FakeTransport implements CommandTransport {
  /** Whether the broker is reachable. */
  connected = true;
  /** Every publish, in order. */
  readonly published: PublishedCommand[] = [];
  private readonly incoming = new Subject<NodeReply>();
  /** Replies that passed the real parser. */
  readonly replies$ = this.incoming.asObservable();

  /**
   * Records a publish.
   *
   * @param nodeId Target node.
   * @param payload JSON command.
   * @returns A promise that stays pending unless the test rejects it.
   */
  publishCommand(nodeId: string, payload: string): Promise<void> {
    const { promise, reject } = Promise.withResolvers<void>();
    const command: Record<string, unknown> = JSON.parse(payload);
    this.published.push({ nodeId, command, reject });
    return promise;
  }

  /**
   * Delivers a message from `aura/<node>/evt` through the real `parseReply`; messages it rejects
   * are dropped, as in `MqttService`.
   *
   * @param nodeId Node the message comes from.
   * @param body The reply; a string is used as it is.
   */
  reply(nodeId: string, body: Record<string, unknown> | string): void {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const reply = parseReply(`aura/${nodeId}/evt`, payload);
    if (reply) this.incoming.next(reply);
  }
}

/** The presence side of the job service, in memory. */
export class FakePresence implements NodePresence {
  private readonly online = new Set<string>();
  private readonly changes = new Subject<NodeStatus>();
  /** One event per change of a node's state. */
  readonly status$ = this.changes.asObservable();

  /**
   * Tells whether a node is online.
   *
   * @param id Node ID.
   * @returns True if it is.
   */
  isOnline(id: string): boolean {
    return this.online.has(id);
  }

  /**
   * Sets a node's state and, if it changed, emits it synchronously.
   *
   * @param id Node ID.
   * @param online New state.
   */
  set(id: string, online: boolean): void {
    if (this.online.has(id) === online) return;
    if (online) this.online.add(id);
    else this.online.delete(id);
    this.changes.next({ id, online, lastSeenAt: new Date() });
  }
}

/** A learned signal whose value is easy to spot if it leaks. */
export const SIGNAL = '{"kind":"code","protocol":"NEC","value":"0xC0FFEE","bits":32}';

/** One captured signal of each kind, each easy to spot if it leaks; all differ from `SIGNAL`. */
export const SIGNALS = {
  code: { kind: 'code', protocol: 'SAMSUNG', value: '0xE0E040BF', bits: 32 },
  state: { kind: 'state', protocol: 'MITSUBISHI_AC', state: '0x23CB2601000058' },
  raw: { kind: 'raw', freq_khz: 38, timings: [48_271, 51_973, 62_819, 39_157] },
} as const;

/**
 * Waits until a node has received a number of commands.
 *
 * @param esp The node.
 * @param count How many.
 * @returns Resolves once it has.
 * @throws If it has not within 5 s.
 */
export function commandsReach(esp: SimulatedEsp, count: number): Promise<void> {
  return vi.waitFor(() => expect(esp.commands).toHaveLength(count), { timeout: 5000 });
}

/**
 * Waits until the backend sees a node online or offline.
 *
 * @param app The app.
 * @param nodeId Node ID.
 * @param online Expected state.
 * @returns Resolves once it does.
 * @throws If it does not within 5 s.
 */
export function waitForNode(app: INestApplication, nodeId: string, online: boolean): Promise<void> {
  return vi.waitFor(() => expect(app.get(NodesService).isOnline(nodeId)).toBe(online), {
    timeout: 5000,
  });
}

/**
 * Waits until `GET /jobs/:id` matches.
 *
 * @param app The listening app.
 * @param id Job ID.
 * @param expected Fields the body must have.
 * @returns Resolves once it does.
 * @throws If it does not within 5 s.
 */
export function waitForJob(
  app: INestApplication,
  id: string,
  expected: Record<string, unknown>,
): Promise<void> {
  return vi.waitFor(
    async () => expect((await apiRequest(app, 'GET', `/jobs/${id}`)).body).toMatchObject(expected),
    { timeout: 5000 },
  );
}

/** A broker, a connected app and an online node with one remote. */
export interface SimulatedRemote {
  broker: Awaited<ReturnType<typeof startBroker>>;
  /** The running app; a test that restarts it puts the new one here, so that it gets closed. */
  app: INestApplication;
  /** The node `esp-a1b2c3`, assigned to room 1. */
  esp: SimulatedEsp;
}

/**
 * Starts a broker, the app and a node, then creates through the API: room 1, TV 1 on the node, and
 * its unlearned button 1 "Power".
 *
 * @param cleanups Gets what closes everything again; the caller runs them in reverse order.
 * @param overrides Settings of the app to replace.
 * @returns What was started.
 * @throws If something does not start, or a request is refused.
 */
export async function startRemote(
  cleanups: (() => unknown)[],
  overrides: Partial<AppConfig> = {},
): Promise<SimulatedRemote> {
  const broker = await startBroker();
  cleanups.push(() => broker.close());
  const app = await startConnectedApp(broker.url, overrides);
  let remote: SimulatedRemote | undefined;
  cleanups.push(() => (remote?.app ?? app).close());
  const esp = await startEsp(broker.url);
  cleanups.push(() => esp.end());
  remote = { broker, app, esp };
  const { nodeId } = esp;
  await waitForNode(app, nodeId, true);
  await createRooms(app, 'Den');
  expect((await apiRequest(app, 'PATCH', `/nodes/${nodeId}`, { roomId: 1 })).status).toBe(200);
  const tv = { roomId: 1, name: 'TV', type: 'TV', nodeId };
  expect((await apiRequest(app, 'POST', '/devices', tv)).status).toBe(201);
  expect((await apiRequest(app, 'POST', '/devices/1/buttons', { name: 'Power' })).status).toBe(201);
  return remote;
}

/** Matches a timestamp as the API writes it. */
export const ISO = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

/** `learnedAt` of a button after `learnButton`, as the API writes it. */
export const LEARNED_AT = '2026-01-02T03:04:05.000Z';

/** `createdAt` and `updatedAt` of a row after `age`, as the API writes them. */
export const OLD = '2020-01-01T00:00:00.000Z';

/** Every row of the tables the REST API manages, each sorted by id. */
export type Dump = Record<'rooms' | 'nodes' | 'devices' | 'buttons', Record<string, unknown>[]>;

/**
 * Reads the four tables, to compare them before and after a request.
 *
 * @param app The app.
 * @returns The rows as SQLite stores them.
 */
export async function dumpTables(app: INestApplication): Promise<Dump> {
  const db = app.get(DataSource);
  const rows = (table: keyof Dump): Promise<Record<string, unknown>[]> =>
    db.query(`SELECT * FROM ${table} ORDER BY id`);
  return {
    rooms: await rows('rooms'),
    nodes: await rows('nodes'),
    devices: await rows('devices'),
    buttons: await rows('buttons'),
  };
}

/**
 * Creates rooms through the API; in an empty database their ids are 1, 2 and so on.
 *
 * @param app The listening app.
 * @param names One per room.
 * @returns Resolves once all are created.
 * @throws If one is not answered with 201.
 */
export async function createRooms(app: INestApplication, ...names: string[]): Promise<void> {
  for (const name of names) {
    expect((await apiRequest(app, 'POST', '/rooms', { name })).status).toBe(201);
  }
}

/**
 * Stores a node, offline, without MQTT.
 *
 * @param app The app.
 * @param id Node ID.
 * @param roomId Its room, or null.
 * @returns Resolves once stored.
 */
export async function insertNode(
  app: INestApplication,
  id: string,
  roomId: number | null = null,
): Promise<void> {
  await app.get(DataSource).getRepository(Node).insert({ id, roomId });
}

/**
 * Stores a TV by SQL, without the API.
 *
 * @param app The app.
 * @param roomId Its room.
 * @param name Its name.
 * @param nodeId Its node, which must be in that room, or null.
 * @returns The device ID.
 */
export function insertDevice(
  app: INestApplication,
  roomId: number,
  name: string,
  nodeId: string | null = null,
): Promise<number> {
  return app
    .get(DataSource)
    .query("INSERT INTO devices(roomId,nodeId,name,type) VALUES(?,?,?,'TV')", [
      roomId,
      nodeId,
      name,
    ]);
}

/**
 * Stores an unlearned button by SQL, without the API.
 *
 * @param app The app.
 * @param deviceId Its device.
 * @param name Its name.
 * @returns The button ID.
 */
export function insertButton(
  app: INestApplication,
  deviceId: number,
  name: string,
): Promise<number> {
  return app
    .get(DataSource)
    .query('INSERT INTO buttons(deviceId,name) VALUES(?,?)', [deviceId, name]);
}

/**
 * Gives a button `SIGNAL` by SQL, learned at `LEARNED_AT`; no endpoint can do that yet.
 *
 * @param app The app.
 * @param id Button ID.
 * @returns Resolves once stored.
 */
export async function learnButton(app: INestApplication, id: number): Promise<void> {
  await app
    .get(DataSource)
    .query("UPDATE buttons SET signal=?, learnedAt='2026-01-02 03:04:05' WHERE id=?", [SIGNAL, id]);
}

/**
 * Moves the timestamps of a row back to `OLD`, so that a later write shows.
 *
 * @param app The app.
 * @param table Its table.
 * @param id Its ID.
 * @returns Resolves once stored.
 */
export async function age(
  app: INestApplication,
  table: keyof Dump,
  id: number | string,
): Promise<void> {
  await app
    .get(DataSource)
    .query(
      `UPDATE ${table} SET createdAt='2020-01-01 00:00:00', updatedAt='2020-01-01 00:00:00' WHERE id=?`,
      [id],
    );
}

/**
 * The body of a button as the API returns it; by default the unlearned "Power" of device 1.
 *
 * @param fields Fields to replace.
 * @returns The expected body, for `toEqual`.
 */
export function buttonBody(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: expect.any(Number),
    deviceId: 1,
    name: 'Power',
    description: null,
    isLearned: false,
    learnedAt: null,
    createdAt: ISO,
    updatedAt: ISO,
    ...fields,
  };
}

/**
 * Asserts that a response is exactly the given error.
 *
 * @param res The response.
 * @param status HTTP status.
 * @param message Its message.
 * @param code Its `code`; leave it out if the body must not have one.
 * @throws If the response differs; a wrong or missing `code` is reported first.
 */
export function expectError(
  res: { status: number; body: unknown },
  status: number,
  message: string,
  code?: string,
): void {
  expect(Object(res.body).code).toBe(code);
  const error = STATUS_CODES[status];
  expect(res).toEqual({
    status,
    body: { statusCode: status, message, error, ...(code && { code }) },
  });
}

/**
 * Captures the HTTP error a call throws.
 *
 * @param call The call.
 * @returns Its status and response body, as `expectError` takes them.
 * @throws If the call returns, or throws something else.
 */
export function httpError(call: () => unknown): { status: number; body: unknown } {
  try {
    call();
  } catch (e) {
    if (e instanceof HttpException) return { status: e.getStatus(), body: e.getResponse() };
    throw e;
  }
  throw new Error('expected an HttpException');
}

/**
 * Starts two operations in the same tick, in either order.
 *
 * @param reversed Whether the second one starts first.
 * @param first Starts the first.
 * @param second Starts the second.
 * @returns What each returned, always in the order of the parameters.
 */
export function together<A, B>(reversed: boolean, first: () => A, second: () => B): [A, B] {
  if (!reversed) return [first(), second()];
  const started = second();
  return [first(), started];
}

/** How the operations of `reportWhileRetrying` went. */
export interface ConcurrentRun {
  /** Every run of the failing operation. */
  attempts: PromiseSettledResult<unknown>[];
  /** The 30 presence writes. */
  writes: PromiseSettledResult<void>[];
}

/**
 * Reports 30 different nodes online at once, as retained statuses arrive after a reconnect, and
 * meanwhile runs an operation again and again until those writes have settled. One run alone can
 * miss every write; repeated, its statements are sure to interleave with them. No timers involved.
 *
 * @param nodes The service that stores them.
 * @param operationFirst Whether the operation starts before the writes.
 * @param operation The operation; it is expected to reject.
 * @returns How every call went.
 */
export async function reportWhileRetrying(
  nodes: NodesService,
  operationFirst: boolean,
  operation: () => Promise<unknown>,
): Promise<ConcurrentRun> {
  let writing = true;
  const report = () =>
    Promise.allSettled(
      Array.from({ length: 30 }, (_, i) =>
        nodes.setStatus(`esp-${String(i).padStart(6, '0')}`, true),
      ),
    ).finally(() => (writing = false));
  let [attempt, writes] = together(!operationFirst, operation, report);
  const attempts: PromiseSettledResult<unknown>[] = [];
  for (;;) {
    attempts.push(...(await Promise.allSettled([attempt])));
    if (!writing) return { attempts, writes: await writes };
    attempt = operation();
  }
}
