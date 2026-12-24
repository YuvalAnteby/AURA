import { HttpException, type INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ButtonsService } from '../src/devices/buttons.service.js';
import { DevicesService } from '../src/devices/devices.service.js';
import { sqliteConnection } from '../src/db/sqlite.js';
import { JobInvalidation } from '../src/jobs/job-invalidation.service.js';
import { NodesService } from '../src/nodes/nodes.service.js';
import {
  createRooms,
  insertButton,
  insertDevice,
  insertNode,
  learnButton,
  reportWhileRetrying,
  startApp,
  together,
} from './helpers.js';

const NODE = 'esp-a1b2c3';
/** A creation whose template has a button named `Mute`. */
const TV = { roomId: 1, name: 'TV', type: 'TV', useTemplate: true } as const;

let app: INestApplication;

beforeEach(async () => {
  app = await startApp();
  await createRooms(app, 'Den', 'Kitchen');
});
afterEach(() => app.close());

/**
 * Runs one query on the app's database.
 *
 * @param sql The query.
 * @returns Its rows.
 */
const query = (sql: string): Promise<Record<string, unknown>[]> => app.get(DataSource).query(sql);

/**
 * Makes every insert of a button named `Mute` fail, on the app's own connection.
 *
 * @returns Resolves once the trigger exists.
 */
const failMute = () =>
  query(
    "CREATE TEMP TRIGGER fail_mute BEFORE INSERT ON buttons WHEN NEW.name = 'Mute' " +
      "BEGIN SELECT RAISE(ABORT, 'forced'); END",
  );

/**
 * Finds the app's deletion service. Imported here so that the rows about creating devices do not
 * depend on the deletion module.
 *
 * @returns The service.
 */
async function deletionService() {
  const { DeletionService } = await import('../src/deletion/deletion.service.js');
  return app.get(DeletionService);
}

/**
 * Turns the reason of a rejected call into something comparable.
 *
 * @param result The settled call.
 * @returns The HTTP status, or the reason itself if it is no HTTP error; null if it succeeded.
 */
function errorStatus(result: PromiseSettledResult<unknown>): unknown {
  if (result.status === 'fulfilled') return null;
  const reason: unknown = result.reason;
  return reason instanceof HttpException ? reason.getStatus() : reason;
}

it('creates neither the device nor any button when one template button cannot be stored', async () => {
  const devices = app.get(DevicesService);
  await failMute();

  await expect(devices.create(TV)).rejects.toThrow(/forced/);

  expect(await query('SELECT * FROM devices')).toEqual([]);
  expect(await query('SELECT * FROM buttons')).toEqual([]);
  // The connection is left usable: no transaction stays open.
  await devices.create({ roomId: 1, name: 'Fan', type: 'FAN', useTemplate: true });
  expect(await query('SELECT count(*) AS stored FROM buttons')).toEqual([{ stored: 3 }]);
});

it.each([
  ['before', true],
  ['after', false],
])(
  'keeps every node status written while template creations that started %s them fail',
  async (_order, creationFirst) => {
    await failMute();

    const { attempts, writes } = await reportWhileRetrying(
      app.get(NodesService),
      creationFirst,
      () => app.get(DevicesService).create(TV),
    );

    expect(attempts.filter(({ status }) => status !== 'rejected')).toEqual([]);
    expect(writes.filter(({ status }) => status === 'rejected')).toEqual([]);
    expect(await query('SELECT count(*) AS stored FROM nodes WHERE online = 1')).toEqual([
      { stored: 30 },
    ]);
    expect(await query('SELECT * FROM devices')).toEqual([]);
  },
);

it.each([
  ['the deletion', false],
  ['the creation', true],
])(
  'lets exactly one of a room deletion and a device creation in it succeed when %s starts first',
  async (_first, creationFirst) => {
    const rooms = await deletionService();
    const [deletion, creation] = together(
      creationFirst,
      () => rooms.remove('rooms', 1, false),
      () => app.get(DevicesService).create({ roomId: 1, name: 'TV', type: 'TV' }),
    );
    const [removed, created] = await Promise.allSettled([deletion, creation]);

    const outcome = {
      removed: errorStatus(removed),
      created: errorStatus(created),
      rooms: (await query('SELECT id FROM rooms WHERE id = 1')).length,
      devices: (await query('SELECT id FROM devices')).length,
    };
    expect([
      { removed: null, created: 404, rooms: 0, devices: 0 },
      { removed: 409, created: null, rooms: 1, devices: 1 },
    ]).toContainEqual(outcome);
  },
);

it.each([
  ['the unassignment', false],
  ['the rename', true],
])(
  'keeps both an unassignment and a rename of one device sent together, when %s starts first',
  async (_first, renameFirst) => {
    await insertNode(app, NODE, 1);
    await insertDevice(app, 1, 'TV', NODE);
    const devices = app.get(DevicesService);

    await Promise.all(
      together(
        renameFirst,
        () => devices.update(1, { nodeId: null }),
        () => devices.update(1, { name: 'Telly' }),
      ),
    );

    expect(await query('SELECT name, nodeId FROM devices WHERE id = 1')).toEqual([
      { name: 'Telly', nodeId: null },
    ]);
  },
);

it.each([
  ['the rename', false],
  ['the description', true],
])(
  'keeps both a rename and a description of one button sent together, when %s starts first',
  async (_first, descriptionFirst) => {
    await insertButton(app, await insertDevice(app, 1, 'TV'), 'Power');
    const buttons = app.get(ButtonsService);

    await Promise.all(
      together(
        descriptionFirst,
        () => buttons.update(1, { name: 'Standby' }),
        () => buttons.update(1, { description: 'Off' }),
      ),
    );

    expect(await query('SELECT name, description FROM buttons WHERE id = 1')).toEqual([
      { name: 'Standby', description: 'Off' },
    ]);
  },
);

describe('cleanup hook', () => {
  /** What the registered handler saw, one entry per call. */
  let calls: { keys: string[]; rows: unknown[] }[];
  /** What the handler reads while it runs. */
  let probe: string;
  let deletion: Awaited<ReturnType<typeof deletionService>>;

  beforeEach(async () => {
    await insertNode(app, NODE, 1);
    const tv = await insertDevice(app, 1, 'TV', NODE);
    await learnButton(app, await insertButton(app, tv, 'Power'));
    await insertButton(app, tv, 'Mute');
    await insertButton(app, await insertDevice(app, 1, 'Radio', NODE), 'Power');
    await insertDevice(app, 1, 'Amp');
    await insertButton(app, await insertDevice(app, 2, 'Beamer'), 'Power');

    deletion = await deletionService();
    const db = await sqliteConnection(app.get(DataSource));
    calls = [];
    probe = 'SELECT 1 AS value';
    app.get(JobInvalidation).register((keys) => {
      calls.push({ keys: keys.toSorted(), rows: db.prepare(probe).all() });
      return 0;
    });
  });

  const DEVICE_1 = ['button:1', 'button:2', 'device:1'];

  it.each<[string, () => Promise<unknown>, string, unknown, string[]]>([
    [
      'deleting a room',
      () => deletion.remove('rooms', 1, true),
      'SELECT count(*) AS value FROM rooms WHERE id = 1',
      0,
      ['button:1', 'button:2', 'button:3', 'device:1', 'device:2', 'device:3'],
    ],
    [
      'deleting a device',
      () => deletion.remove('devices', 1, true),
      'SELECT count(*) AS value FROM devices WHERE id = 1',
      0,
      DEVICE_1,
    ],
    [
      'deleting a button',
      () => deletion.remove('buttons', 1, true),
      'SELECT count(*) AS value FROM buttons WHERE id = 1',
      0,
      ['button:1'],
    ],
    [
      'unassigning the node of a device',
      () => app.get(DevicesService).update(1, { nodeId: null }),
      'SELECT nodeId AS value FROM devices WHERE id = 1',
      null,
      DEVICE_1,
    ],
    [
      'moving a routed device to another room',
      () => app.get(DevicesService).update(1, { roomId: 2 }),
      'SELECT roomId AS value FROM devices WHERE id = 1',
      2,
      DEVICE_1,
    ],
    [
      'moving a node to another room',
      () => app.get(NodesService).assignRoom(NODE, 2),
      `SELECT roomId AS value FROM nodes WHERE id = '${NODE}'`,
      2,
      ['button:1', 'button:2', 'button:3', 'device:1', 'device:2'],
    ],
  ])(
    'is called once, after the commit, with the affected keys on %s',
    async (_change, change, read, value, keys) => {
      probe = read;

      await change();

      expect(calls).toEqual([{ keys, rows: [{ value }] }]);
    },
  );

  it.each<[string, () => Promise<unknown>, PromiseSettledResult<unknown>['status']]>([
    ['a refused room deletion', () => deletion.remove('rooms', 1, false), 'rejected'],
    ['a refused device deletion', () => deletion.remove('devices', 1, false), 'rejected'],
    ['a refused button deletion', () => deletion.remove('buttons', 1, false), 'rejected'],
    ['renaming a device', () => app.get(DevicesService).update(1, { name: 'Telly' }), 'fulfilled'],
    [
      'giving a device its current node',
      () => app.get(DevicesService).update(1, { nodeId: NODE }),
      'fulfilled',
    ],
    [
      'giving a node its current room',
      () => app.get(NodesService).assignRoom(NODE, 1),
      'fulfilled',
    ],
  ])('is not called for %s', async (_change, change, status) => {
    const [result] = await Promise.allSettled([change()]);

    expect(result?.status).toBe(status);
    expect(calls).toEqual([]);
  });

  it('is called only once when the same node move is sent twice together', async () => {
    const nodes = app.get(NodesService);

    await Promise.all([nodes.assignRoom(NODE, 2), nodes.assignRoom(NODE, 2)]);

    expect(calls).toHaveLength(1);
  });
});
