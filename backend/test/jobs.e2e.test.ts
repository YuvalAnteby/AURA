import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config.js';
import { JobsService, type SubmitRequest } from '../src/jobs/jobs.service.js';
import type { Command } from '../src/jobs/job.js';
import type { Job } from '../src/jobs/jobs.dto.js';
import { MqttService } from '../src/mqtt/mqtt.service.js';
import { NodesService } from '../src/nodes/nodes.service.js';
import {
  apiRequest,
  listNodes,
  openEvents,
  startBroker,
  startConnectedApp,
  startEsp,
  type EventStream,
  type ServerEvent,
  type SimulatedEsp,
} from './helpers.js';

const NODE = 'esp-a1b2c3';
const OTHER = 'esp-000001';
const UNKNOWN_ID = '3f0e1c2a-9b7d-4e55-8a11-0c6f2d9e4b10';
const CODE = { kind: 'code', protocol: 'NEC', value: '0x8E700FF', bits: 32 } as const;
const SEND: Command = { type: 'send', steps: [{ ir: CODE }] };
const LEARN: Command = { type: 'learn', timeout_ms: 15_000 };
const ISO = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

let broker: Awaited<ReturnType<typeof startBroker>>;
let app: INestApplication | undefined;
/** What the running test opened, closed in reverse order afterwards. */
let cleanups: (() => unknown)[] = [];

/**
 * Closes the current app, if it is still open.
 *
 * @returns Resolves once closed.
 */
async function stopApp(): Promise<void> {
  const current = app;
  app = undefined;
  await current?.close();
}

/**
 * Starts an app on the current broker.
 *
 * @param overrides Settings to replace.
 * @returns The connected app.
 */
async function start(overrides: Partial<AppConfig> = {}): Promise<INestApplication> {
  app = await startConnectedApp(broker.url, overrides);
  cleanups.push(stopApp);
  return app;
}

/**
 * Returns the running app.
 *
 * @returns The app.
 * @throws If none is running.
 */
function server(): INestApplication {
  if (!app) throw new Error('no app is running');
  return app;
}

/**
 * Waits until the backend sees a node online or offline.
 *
 * @param nodeId Node ID.
 * @param online Expected state.
 * @returns Resolves once it does.
 */
function nodeState(nodeId: string, online: boolean): Promise<void> {
  return vi.waitFor(() => expect(server().get(NodesService).isOnline(nodeId)).toBe(online), {
    timeout: 5000,
  });
}

/**
 * Connects a simulated node and waits until the backend sees it online.
 *
 * @param nodeId Node ID.
 * @param options Passed to `startEsp`.
 * @returns The node.
 */
async function onlineEsp(nodeId = NODE, options: { will?: boolean } = {}): Promise<SimulatedEsp> {
  const esp = await startEsp(broker.url, nodeId, options);
  cleanups.push(() => esp.end());
  await nodeState(nodeId, true);
  return esp;
}

/**
 * Opens an event stream to the running app.
 *
 * @returns The stream.
 */
async function events(): Promise<EventStream> {
  const stream = await openEvents(server());
  cleanups.push(() => stream.close());
  return stream;
}

/**
 * Submits a job, as the endpoints of #26 and #27 will; by default a one-code send to `NODE`.
 *
 * @param request Parts of the request to replace.
 * @returns The submitted job.
 */
function submit(request: Partial<SubmitRequest> = {}): Job {
  return server()
    .get(JobsService)
    .submit({ nodeId: NODE, command: SEND, ...request }).job;
}

/**
 * Calls `GET` or `DELETE /jobs/:id`.
 *
 * @param id Job ID.
 * @param method HTTP method.
 * @returns The status and body.
 */
const jobRequest = (id: string, method = 'GET') => apiRequest(server(), method, `/jobs/${id}`);

/**
 * Waits until `GET /jobs/:id` matches.
 *
 * @param id Job ID.
 * @param expected Fields the body must have.
 * @returns Resolves once it does.
 */
function jobBecomes(id: string, expected: Partial<Record<keyof Job, unknown>>): Promise<void> {
  return vi.waitFor(async () => expect((await jobRequest(id)).body).toMatchObject(expected), {
    timeout: 5000,
  });
}

/**
 * Waits until a node has received a number of commands.
 *
 * @param esp The node.
 * @param count How many.
 * @returns Resolves once it has.
 */
function commandsReach(esp: SimulatedEsp, count: number): Promise<void> {
  return vi.waitFor(() => expect(esp.commands).toHaveLength(count), { timeout: 5000 });
}

/**
 * Lists the job IDs of the commands a node received.
 *
 * @param esp The node.
 * @returns The IDs, in order.
 */
const receivedIds = (esp: SimulatedEsp) => esp.commands.map((command) => command.id);

/**
 * Lists the job IDs of the commands published on a broker, whether or not a node got them.
 *
 * @param on The broker.
 * @returns The IDs, in order.
 */
const commandIds = (on: typeof broker) =>
  on.published
    .filter((message) => message.topic.endsWith('/cmd'))
    .map((message) => {
      const command: { id: string } = JSON.parse(message.payload);
      return command.id;
    });

/**
 * Picks the `job` events of one job.
 *
 * @param all Received events.
 * @param id Job ID.
 * @returns The event bodies, in order.
 */
const jobEvents = (all: ServerEvent[], id: string) =>
  all.filter(({ event, data }) => event === 'job' && data.id === id).map(({ data }) => data);

/**
 * Lists the statuses one job went through.
 *
 * @param all Received events.
 * @param id Job ID.
 * @returns The statuses, in order.
 */
const statuses = (all: ServerEvent[], id: string) => jobEvents(all, id).map((job) => job.status);

/**
 * Picks the `node` events.
 *
 * @param all Received events.
 * @returns The event bodies, in order.
 */
const nodeEvents = (all: ServerEvent[]) =>
  all.filter(({ event }) => event === 'node').map(({ data }) => data);

beforeEach(async () => {
  broker = await startBroker();
  const first = broker;
  cleanups.push(() => first.close());
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

it('fails the jobs of a node whose Last Will fires, and replays nothing when it returns', async () => {
  await start();
  const esp = await onlineEsp();
  const running = submit();
  const waiting = submit();
  await commandsReach(esp, 1);

  esp.drop();

  await jobBecomes(running.id, {
    status: 'failed',
    errorCode: 'CONNECTION_LOST',
    outcomeUnknown: true,
  });
  await jobBecomes(waiting.id, {
    status: 'failed',
    errorCode: 'NODE_OFFLINE',
    outcomeUnknown: false,
  });
  await nodeState(NODE, true);
  await esp.reply({ id: running.id, result: 'done' }); // late: ends the hold on the node
  const fresh = submit();
  await commandsReach(esp, 2);
  expect(receivedIds(esp)).toEqual([running.id, fresh.id]);
  expect(commandIds(broker)).toEqual([running.id, fresh.id]);
});

it(
  'fails every job and announces the node offline when the broker stops',
  { timeout: 15_000 },
  async () => {
    await start();
    const esp = await onlineEsp(NODE, { will: false });
    await vi.waitFor(async () =>
      expect(await listNodes(server())).toMatchObject([{ online: true }]),
    );
    const [node] = await listNodes(server());
    const stream = await events();
    const running = submit();
    const waiting = submit();
    await commandsReach(esp, 1);

    await broker.close();

    await jobBecomes(running.id, {
      status: 'failed',
      errorCode: 'CONNECTION_LOST',
      outcomeUnknown: true,
    });
    await jobBecomes(waiting.id, {
      status: 'failed',
      errorCode: 'MQTT_DISCONNECTED',
      outcomeUnknown: false,
    });
    await stream.waitFor((all) => nodeEvents(all).length > 0);
    expect(nodeEvents(stream.events)).toEqual([
      { id: NODE, online: false, lastSeenAt: node?.lastSeenAt },
    ]);
  },
);

it(
  'sends nothing old after the broker restarts, including a publish attempted while it was down',
  { timeout: 15_000 },
  async () => {
    await start();
    const esp = await onlineEsp(NODE, { will: false });
    const running = submit();
    const waiting = submit();
    await commandsReach(esp, 1);
    const { port } = broker;
    await broker.close();
    await jobBecomes(running.id, { status: 'failed' });
    await jobBecomes(waiting.id, { status: 'failed' });

    await expect(server().get(MqttService).publishCommand(NODE, '{"id":"stale"}')).rejects.toThrow(
      new Error('Not connected to the MQTT broker'),
    );

    const restarted = await startBroker(port);
    cleanups.push(() => restarted.close());
    await nodeState(NODE, true);
    await esp.reply({ id: running.id, result: 'done' }); // late: ends the hold on the node
    const fresh = submit();
    await commandsReach(esp, 2);
    expect(receivedIds(esp)).toEqual([running.id, fresh.id]);
    expect(commandIds(restarted)).toEqual([fresh.id]);
  },
);

it('ignores malformed replies and replies from another node', async () => {
  await start();
  const esp = await onlineEsp();
  const other = await onlineEsp(OTHER);
  const stream = await events();
  const job = submit();
  await commandsReach(esp, 1);

  await other.reply({ id: job.id, result: 'done' });
  // A job of the other node, completed after it, shows the backend has read that reply.
  const barrier = submit({ nodeId: OTHER });
  await commandsReach(other, 1);
  await other.reply({ id: barrier.id, result: 'done' });
  await jobBecomes(barrier.id, { status: 'completed' });
  expect((await jobRequest(job.id)).body).toMatchObject({ status: 'running' });

  await esp.reply(`{"id":"${job.id}","result":"done"`);
  await esp.reply({ id: job.id, result: 'failed', reason: 'send_failed' });
  await stream.waitFor((all) => statuses(all, job.id).includes('failed'));
  expect(statuses(stream.events, job.id)).toEqual(['queued', 'running', 'failed']);
});

it('cancels a queued job with 204, never sends it and keeps the order around it', async () => {
  await start();
  const esp = await onlineEsp();
  const a = submit();
  const b = submit();
  const c = submit();
  await commandsReach(esp, 1);

  expect(await jobRequest(b.id, 'DELETE')).toEqual({ status: 204, body: undefined });

  await esp.reply({ id: a.id, result: 'done' });
  await commandsReach(esp, 2);
  await esp.reply({ id: c.id, result: 'done' });
  await jobBecomes(c.id, { status: 'completed' });
  expect(receivedIds(esp)).toEqual([a.id, c.id]);
  expect((await jobRequest(b.id)).body).toMatchObject({
    status: 'cancelled',
    errorCode: 'CANCELLED',
  });
});

it('answers 409 to cancelling a running or finished job, and 404 to an unknown one', async () => {
  await start();
  const esp = await onlineEsp();
  const job = submit();
  await commandsReach(esp, 1);
  const conflict = (state: string) => ({
    status: 409,
    body: {
      statusCode: 409,
      message: `Job ${job.id} is ${state}; only queued jobs can be cancelled`,
      error: 'Conflict',
      code: 'JOB_NOT_CANCELLABLE',
    },
  });

  expect(await jobRequest(job.id, 'DELETE')).toEqual(conflict('running'));
  await esp.reply({ id: job.id, result: 'done' });
  await jobBecomes(job.id, { status: 'completed' });
  expect(await jobRequest(job.id, 'DELETE')).toEqual(conflict('completed'));

  for (const id of [UNKNOWN_ID, 'not-a-uuid']) {
    expect(await jobRequest(id, 'DELETE')).toEqual({
      status: 404,
      body: { statusCode: 404, message: `Job ${id} not found`, error: 'Not Found' },
    });
  }
});

it('streams every transition of completed, failed and cancelled jobs, as GET returns them', async () => {
  await start();
  const esp = await onlineEsp();
  const stream = await events();
  const a = submit();
  const b = submit();
  const c = submit();
  const get = async (job: Job) => {
    const body: Partial<Record<keyof Job, unknown>> = Object((await jobRequest(job.id)).body);
    return body;
  };
  const event = async (job: Job, status: string) => {
    await stream.waitFor((all) => statuses(all, job.id).includes(status));
    return jobEvents(stream.events, job.id).find((body) => body.status === status);
  };

  const runningA = await get(a);
  expect(await event(a, 'running')).toEqual(runningA);
  expect(await event(a, 'queued')).toEqual({ ...runningA, status: 'queued', startedAt: null });
  expect(await event(b, 'queued')).toEqual(await get(b));
  await event(c, 'queued');
  await jobRequest(c.id, 'DELETE');
  expect(await event(c, 'cancelled')).toEqual(await get(c));

  await commandsReach(esp, 1);
  await esp.reply({ id: a.id, result: 'done' });
  expect(await event(a, 'completed')).toEqual(await get(a));
  expect(await event(b, 'running')).toEqual(await get(b));
  await commandsReach(esp, 2);
  await esp.reply({ id: b.id, result: 'failed', reason: 'send_failed' });
  expect(await event(b, 'failed')).toEqual(await get(b));

  expect(statuses(stream.events, a.id)).toEqual(['queued', 'running', 'completed']);
  expect(statuses(stream.events, b.id)).toEqual(['queued', 'running', 'failed']);
  expect(statuses(stream.events, c.id)).toEqual(['queued', 'cancelled']);
});

it('streams an expired job as failed with EXPIRED, not as timed out', async () => {
  await start({ jobMaxWaitMs: 300 });
  const esp = await onlineEsp();
  const stream = await events();
  submit();
  const waiting = submit();

  await stream.waitFor((all) => statuses(all, waiting.id).includes('failed'));

  expect(statuses(stream.events, waiting.id)).toEqual(['queued', 'failed']);
  expect(jobEvents(stream.events, waiting.id).at(-1)).toMatchObject({
    status: 'failed',
    errorCode: 'EXPIRED',
    startedAt: null,
  });
  await commandsReach(esp, 1);
});

it('streams one node event per change of state and none for a repeated status', async () => {
  await start();
  const stream = await events();
  const esp = await onlineEsp();
  await stream.waitFor((all) => nodeEvents(all).length > 0);
  const online = { id: NODE, online: true, lastSeenAt: ISO };

  await esp.publishStatus('online');
  // A job completed after it shows the backend has read the repeated status.
  const barrier = submit();
  await commandsReach(esp, 1);
  await esp.reply({ id: barrier.id, result: 'done' });
  await stream.waitFor((all) => statuses(all, barrier.id).includes('completed'));
  expect(nodeEvents(stream.events)).toEqual([online]);

  esp.drop();
  await stream.waitFor((all) => nodeEvents(all).some((node) => !node.online));
  expect(nodeEvents(stream.events).slice(0, 2)).toEqual([
    online,
    { id: NODE, online: false, lastSeenAt: ISO },
  ]);
  expect(nodeEvents(stream.events).filter((node) => !node.online)).toHaveLength(1);
});

it('keeps executing and streaming to others when one SSE client disconnects', async () => {
  await start();
  const esp = await onlineEsp();
  const leaving = await events();
  const staying = await events();
  const job = submit();
  await commandsReach(esp, 1);

  leaving.close();
  await leaving.ended;
  expect((await jobRequest(job.id)).body).toMatchObject({ status: 'running' });
  await esp.reply({ id: job.id, result: 'done' });

  await staying.waitFor((all) => statuses(all, job.id).includes('completed'));
  expect((await jobRequest(job.id)).body).toMatchObject({ status: 'completed' });
});

it(
  'shuts down while an SSE client is connected, and ends its stream',
  { timeout: 15_000 },
  async () => {
    await start();
    const esp = await onlineEsp();
    const stream = await events();
    submit();
    await commandsReach(esp, 1);

    await expect(stopApp()).resolves.toBeUndefined();

    await expect(stream.ended).resolves.toBeUndefined();
  },
);

it('returns a job over REST while queued and once completed, with exactly the Job fields', async () => {
  await start();
  const esp = await onlineEsp();
  const first = submit();
  const job = submit();
  const body = {
    id: job.id,
    nodeId: NODE,
    type: 'send',
    status: 'queued',
    errorCode: null,
    reason: null,
    outcomeUnknown: false,
    createdAt: ISO,
    startedAt: null,
    finishedAt: null,
  };
  expect(await jobRequest(job.id)).toEqual({ status: 200, body });

  await commandsReach(esp, 1);
  await esp.reply({ id: first.id, result: 'done' });
  await commandsReach(esp, 2);
  await esp.reply({ id: job.id, result: 'done' });
  await jobBecomes(job.id, { status: 'completed' });

  expect(await jobRequest(job.id)).toEqual({
    status: 200,
    body: { ...body, status: 'completed', startedAt: ISO, finishedAt: ISO },
  });
});

it('never exposes signals or steps over REST or SSE', async () => {
  await start();
  const esp = await onlineEsp();
  const stream = await events();
  const sent = submit({
    command: {
      type: 'send',
      steps: [{ ir: CODE }, { ir: { kind: 'raw', freq_khz: 38, timings: [9000, 4500] } }],
    },
  });
  await commandsReach(esp, 1);
  await esp.reply({ id: sent.id, result: 'done' });
  const learned = submit({ command: LEARN });
  await commandsReach(esp, 2);
  await esp.reply({ id: learned.id, result: 'learned', signal: CODE });
  await stream.waitFor((all) => statuses(all, learned.id).includes('completed'));

  const texts = [stream.text()];
  for (const id of [sent.id, learned.id]) {
    const res = await jobRequest(id);
    expect(res).toMatchObject({ status: 200, body: { id, status: 'completed' } });
    texts.push(JSON.stringify(res.body));
  }

  for (const hidden of ['signal', 'steps', 'timings', '0x8E700FF', 'NEC']) {
    for (const text of texts) expect(text).not.toContain(hidden);
  }
});

it('starts with no jobs after a restart and ignores replies to the old ones', async () => {
  await start();
  const esp = await onlineEsp();
  const old = submit();
  await commandsReach(esp, 1);
  await stopApp();

  await start();
  await nodeState(NODE, true);
  const gone = {
    status: 404,
    body: { statusCode: 404, message: `Job ${old.id} not found`, error: 'Not Found' },
  };
  expect(await jobRequest(old.id)).toEqual(gone);
  await esp.reply({ id: old.id, result: 'done' });

  const fresh = submit();
  await commandsReach(esp, 2);
  await esp.reply({ id: fresh.id, result: 'done' });
  await jobBecomes(fresh.id, { status: 'completed' });
  expect(await jobRequest(old.id)).toEqual(gone);
  expect(receivedIds(esp)).toEqual([old.id, fresh.id]);
  expect(commandIds(broker)).toEqual([old.id, fresh.id]);
});
