import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { JobsService } from '../src/jobs/jobs.service.js';
import type { Command } from '../src/jobs/job.js';
import type { Job } from '../src/jobs/jobs.dto.js';
import {
  age,
  apiRequest,
  createRooms,
  dumpTables,
  insertButton,
  insertDevice,
  insertNode,
  learnButton,
  listNodes,
  OLD,
  startBroker,
  startConnectedApp,
  startEsp,
  type SimulatedEsp,
} from './helpers.js';

/** The simulated node, in room 1. */
const NODE = 'esp-a1b2c3';
/** A second node of room 1, never online. */
const SPARE = 'esp-000001';
const SEND: Command = {
  type: 'send',
  steps: [{ ir: { kind: 'code', protocol: 'NEC', value: '0x8E700FF', bits: 32 } }],
};
/** What a job built from button 1 of device 1 uses. */
const FIRST_BUTTON = ['button:1', 'device:1'];
const CANCELLED = { status: 'cancelled', errorCode: 'INVALIDATED' };
const QUEUED = { status: 'queued', errorCode: null };

let app: INestApplication;
let esp: SimulatedEsp;
/** What the running test opened, closed in reverse order afterwards. */
const cleanups: (() => unknown)[] = [];

/**
 * Sends one request to the app under test.
 *
 * @param method HTTP method.
 * @param path Path, starting with a slash.
 * @param body JSON body, if any.
 * @returns The status and the parsed body.
 */
const api = (method: string, path: string, body?: unknown) => apiRequest(app, method, path, body);

/**
 * Submits a one-code send to `NODE`, as #26 and #27 will.
 *
 * @param resources Keys of what it was built from.
 * @returns The submitted job.
 */
const submit = (resources: string[] = []): Job =>
  app.get(JobsService).submit({ nodeId: NODE, command: SEND, resources }).job;

/**
 * Reads a job.
 *
 * @param job The job.
 * @returns It as `GET /jobs/:id` shows it now.
 */
const current = async (job: Job) => (await api('GET', `/jobs/${job.id}`)).body;

/**
 * Waits until the node has received a number of commands.
 *
 * @param count How many.
 * @returns Resolves once it has.
 */
const commandsReach = (count: number) =>
  vi.waitFor(() => expect(esp.commands).toHaveLength(count), { timeout: 5000 });

/**
 * Lists the job IDs of the commands the node received.
 *
 * @returns The IDs, in order.
 */
const receivedIds = () => esp.commands.map((command) => command.id);

/**
 * Waits until a job has completed.
 *
 * @param job The job.
 * @returns Resolves once it has.
 */
const completes = (job: Job) =>
  vi.waitFor(async () => expect(await current(job)).toMatchObject({ status: 'completed' }), {
    timeout: 5000,
  });

/**
 * Starts a broker, the app and the node, then stores: in room 1, TV 1 (buttons 1 and 2) and
 * device 2 (button 3), both on `NODE`; in room 2, device 3 (button 4).
 *
 * @returns Resolves once everything is ready.
 * @throws If the node does not show up in time.
 */
async function setUp(): Promise<void> {
  const broker = await startBroker();
  cleanups.push(() => broker.close());
  app = await startConnectedApp(broker.url);
  cleanups.push(() => app.close());
  esp = await startEsp(broker.url, NODE);
  cleanups.push(() => esp.end());
  await vi.waitFor(
    async () => expect(await listNodes(app)).toMatchObject([{ id: NODE, online: true }]),
    { timeout: 5000 },
  );
  await createRooms(app, 'Den', 'Kitchen');
  expect((await api('PATCH', `/nodes/${NODE}`, { roomId: 1 })).status).toBe(200);
  await insertNode(app, SPARE, 1);
  const tv = await insertDevice(app, 1, 'TV', NODE);
  await insertButton(app, tv, 'Power');
  await insertButton(app, tv, 'Mute');
  await insertButton(app, await insertDevice(app, 1, 'Radio', NODE), 'Power');
  await insertButton(app, await insertDevice(app, 2, 'Amp'), 'Power');
}

beforeEach(setUp);
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

it.each([
  ['button', '/buttons/1', ['button:2', 'device:1']],
  ['device', '/devices/1', ['button:3', 'device:2']],
  ['room', '/rooms/1', ['button:4', 'device:3']],
])(
  'cancels the waiting job of a deleted %s without sending it, and runs the sibling job',
  async (_what, path, siblingResources) => {
    const running = submit(FIRST_BUTTON);
    const waiting = submit(FIRST_BUTTON);
    const sibling = submit(siblingResources);
    await commandsReach(1);

    expect((await api('DELETE', `${path}?confirm=true`)).status).toBe(204);

    expect(await current(waiting)).toMatchObject(CANCELLED);
    expect(await current(running)).toMatchObject({ status: 'running' });
    expect(await current(sibling)).toMatchObject(QUEUED);
    await esp.reply({ id: running.id, result: 'done' });
    await commandsReach(2);
    await esp.reply({ id: sibling.id, result: 'done' });
    await completes(sibling);
    expect(receivedIds()).toEqual([running.id, sibling.id]);
  },
);

it.each(['/rooms/1', '/devices/1', '/buttons/1'])(
  'leaves the waiting job queued when deleting %s is refused for lack of confirmation',
  async (path) => {
    await learnButton(app, 1);
    submit();
    const waiting = submit(FIRST_BUTTON);

    const res = await api('DELETE', path);

    expect(Object(res.body).code).toBe('CONFIRMATION_REQUIRED');
    expect(res.status).toBe(409);
    expect(await current(waiting)).toMatchObject(QUEUED);
  },
);

it.each([
  ['rooms', '/rooms/1'],
  ['devices', '/devices/1'],
  ['buttons', '/buttons/1'],
])(
  'leaves the waiting job queued when a confirmed deletion from %s fails in the database',
  async (table, path) => {
    submit();
    const waiting = submit(FIRST_BUTTON);
    await app
      .get(DataSource)
      .query(
        `CREATE TEMP TRIGGER fail_delete BEFORE DELETE ON ${table} ` +
          "BEGIN SELECT RAISE(ABORT, 'forced'); END",
      );
    const before = await dumpTables(app);

    expect((await api('DELETE', `${path}?confirm=true`)).status).toBe(500);

    expect(await current(waiting)).toMatchObject(QUEUED);
    expect(await dumpTables(app)).toEqual(before);
  },
);

it('completes a running job whose device was deleted without restoring anything', async () => {
  await app.get(DataSource).query('DELETE FROM devices WHERE id <> 1');
  const running = submit(FIRST_BUTTON);
  await commandsReach(1);

  expect((await api('DELETE', '/devices/1?confirm=true')).status).toBe(204);
  expect(await current(running)).toMatchObject({ status: 'running' });
  await esp.reply({ id: running.id, result: 'done' });
  await completes(running);

  expect(await dumpTables(app)).toMatchObject({ devices: [], buttons: [] });
});

/** One change to TV 1 or its node, and what it does to the waiting jobs. */
interface Reroute {
  change: string;
  path: string;
  body: Record<string, unknown>;
  /** The job of TV 1 afterwards. */
  tv: Record<string, unknown>;
  /** The job of device 2, on the same node, afterwards. */
  neighbour: Record<string, unknown>;
  /** What the response must contain. */
  response: Record<string, unknown>;
}

/**
 * Describes a row of the table below.
 *
 * @param change What happens, for the test name.
 * @param path Where the `PATCH` goes.
 * @param body Its body.
 * @param tv The job of TV 1 afterwards.
 * @param neighbour The job of device 2 afterwards.
 * @param response What the response must contain.
 * @returns The row.
 */
const reroute = (
  change: string,
  path: string,
  body: Record<string, unknown>,
  tv: Record<string, unknown>,
  neighbour = QUEUED as Record<string, unknown>,
  response: Record<string, unknown> = {},
): Reroute => ({ change, path, body, tv, neighbour, response });

const TV = '/devices/1';
const NODE_PATH = `/nodes/${NODE}`;

it.each([
  reroute('TV moves to another node', TV, { nodeId: SPARE }, CANCELLED),
  reroute('TV loses its node', TV, { nodeId: null }, CANCELLED),
  reroute('TV moves to another room', TV, { roomId: 2 }, CANCELLED),
  reroute('its node moves to another room', NODE_PATH, { roomId: 2 }, CANCELLED, CANCELLED),
  reroute('its node is unassigned', NODE_PATH, { roomId: null }, CANCELLED, CANCELLED),
  reroute('TV is renamed', TV, { name: 'Telly' }, QUEUED),
  reroute('TV is given its current node', TV, { nodeId: NODE }, QUEUED),
  reroute('its node is given its current room', NODE_PATH, { roomId: 1 }, QUEUED, QUEUED, {
    updatedAt: OLD,
  }),
])(
  'cancels exactly the waiting jobs that no longer have their route when $change',
  async ({ path, body, tv, neighbour, response }) => {
    await age(app, 'nodes', NODE);
    submit(); // holds the node, so that the others wait
    const tvJob = submit(FIRST_BUTTON);
    const neighbourJob = submit(['button:3', 'device:2']);
    const bystander = submit(['button:4', 'device:3']);

    const res = await api('PATCH', path, body);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject(response);
    expect(await current(tvJob)).toMatchObject(tv);
    expect(await current(neighbourJob)).toMatchObject(neighbour);
    expect(await current(bystander)).toMatchObject(QUEUED);
  },
);
