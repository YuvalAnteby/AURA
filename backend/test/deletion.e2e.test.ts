import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  apiRequest,
  createRooms,
  dumpTables,
  expectError,
  insertButton,
  insertDevice,
  insertNode,
  learnButton,
  startApp,
  type Dump,
} from './helpers.js';

/** What room 1, "Den", holds. */
interface Den {
  /** Per device `[buttons, learned]`; the first is "TV", its first button "Power". */
  devices: [number, number][];
  /** Nodes in the room; the devices are routed to the first. */
  nodes: number;
}

let app: INestApplication;

/**
 * Sends a `DELETE` to the app under test.
 *
 * @param path Path, with its query.
 * @returns The status and the parsed body.
 */
const remove = (path: string) => apiRequest(app, 'DELETE', path);

/**
 * Fills "Den" (room 1) by SQL, plus room 2, "Kitchen", with a node, a device and a learned button
 * that nothing done to "Den" may touch.
 *
 * @param den What "Den" holds.
 * @returns Resolves once stored.
 */
async function build(den: Den): Promise<void> {
  await createRooms(app, 'Den', 'Kitchen');
  for (let n = 1; n <= den.nodes; n++) await insertNode(app, `esp-00000${n}`, 1);
  const route = den.nodes > 0 ? 'esp-000001' : null;
  for (const [index, [buttons, learned]] of den.devices.entries()) {
    const device = await insertDevice(app, 1, index ? `TV ${index + 1}` : 'TV', route);
    for (let n = 0; n < buttons; n++) {
      const button = await insertButton(app, device, n ? `Button ${n + 1}` : 'Power');
      if (n < learned) await learnButton(app, button);
    }
  }
  await insertNode(app, 'esp-a1b2c3', 2);
  const other = await insertDevice(app, 2, 'TV', 'esp-a1b2c3');
  await learnButton(app, await insertButton(app, other, 'Power'));
}

/**
 * Drops what a row's `updatedAt` says, which a foreign key may or may not move.
 *
 * @param nodes Node rows.
 * @returns The rows without it.
 */
const withoutUpdatedAt = (nodes: Dump['nodes']) =>
  nodes.map(({ updatedAt: _updatedAt, ...node }) => node);

beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

it.each<[string, Den, string, [number, number, number, number], string]>([
  [
    'W1 a full room',
    {
      devices: [
        [4, 2],
        [3, 1],
      ],
      nodes: 1,
    },
    '/rooms/1',
    [2, 7, 3, 1],
    'Deleting room "Den" will permanently delete 2 devices and 7 buttons, including 3 learned signals. 1 node will be unassigned.',
  ],
  [
    'W2 a room with one bare device',
    { devices: [[0, 0]], nodes: 0 },
    '/rooms/1',
    [1, 0, 0, 0],
    'Deleting room "Den" will permanently delete 1 device.',
  ],
  [
    'W3 a room with one learned button and two nodes',
    { devices: [[1, 1]], nodes: 2 },
    '/rooms/1',
    [1, 1, 1, 2],
    'Deleting room "Den" will permanently delete 1 device and 1 button, including 1 learned signal. 2 nodes will be unassigned.',
  ],
  [
    'W4 a device with unlearned buttons',
    {
      devices: [
        [4, 0],
        [2, 1],
      ],
      nodes: 1,
    },
    '/devices/1',
    [1, 4, 0, 0],
    'Deleting device "TV" will permanently delete 4 buttons.',
  ],
  [
    'W5 a device with one learned button',
    {
      devices: [
        [1, 1],
        [2, 1],
      ],
      nodes: 1,
    },
    '/devices/1',
    [1, 1, 1, 0],
    'Deleting device "TV" will permanently delete 1 button, including 1 learned signal.',
  ],
  [
    'W6 a learned button',
    { devices: [[2, 2]], nodes: 1 },
    '/buttons/1',
    [0, 1, 1, 0],
    'Deleting button "Power" will permanently delete its learned signal.',
  ],
])(
  'warns what deleting %s would lose with 409 and changes nothing',
  async (_row, den, path, [devices, buttons, learnedSignals, nodesToUnassign], message) => {
    await build(den);
    const before = await dumpTables(app);

    const res = await remove(path);

    expect(Object(res.body).code).toBe('CONFIRMATION_REQUIRED');
    expect(res).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        message,
        error: 'Conflict',
        code: 'CONFIRMATION_REQUIRED',
        counts: { devices, buttons, learnedSignals, nodesToUnassign },
      },
    });
    expect(await dumpTables(app)).toEqual(before);
  },
);

/** A "Den" in which room 1, device 1 and button 1 each need confirmation. */
const GUARDED: Den = { devices: [[2, 1]], nodes: 1 };
const TARGETS = ['/rooms/1', '/devices/1', '/buttons/1'];

it.each(TARGETS)('deletes %s with confirm=true and answers 204 without a body', async (path) => {
  await build(GUARDED);

  expect(await remove(`${path}?confirm=true`)).toEqual({ status: 204, body: undefined });
});

it.each(TARGETS.flatMap((path) => ['1', 'TRUE', 'yes', '', 'false'].map((value) => [path, value])))(
  'does not take %s?confirm=%s as a confirmation',
  async (path, value) => {
    await build(GUARDED);
    const before = await dumpTables(app);

    const res = await remove(`${path}?confirm=${value}`);

    expect(Object(res.body).code).toBe('CONFIRMATION_REQUIRED');
    expect(res.status).toBe(409);
    expect(await dumpTables(app)).toEqual(before);
  },
);

it('removes the devices and buttons of a confirmed room deletion and only unassigns its nodes', async () => {
  await build({
    devices: [
      [2, 1],
      [1, 0],
    ],
    nodes: 2,
  });
  const before = await dumpTables(app);
  const [kitchenDevice] = before.devices.filter(({ roomId }) => roomId === 2);

  expect((await remove('/rooms/1?confirm=true')).status).toBe(204);

  const after = await dumpTables(app);
  expect(after.rooms).toEqual(before.rooms.filter(({ id }) => id !== 1));
  expect(after.devices).toEqual([kitchenDevice]);
  expect(after.buttons).toEqual(
    before.buttons.filter(({ deviceId }) => deviceId === kitchenDevice?.id),
  );
  expect(withoutUpdatedAt(after.nodes)).toEqual(
    withoutUpdatedAt(before.nodes).map((node) =>
      node.roomId === 1 ? { ...node, roomId: null } : node,
    ),
  );
});

it.each<[string, (dump: Dump) => Dump]>([
  [
    '/devices/1',
    (dump) => ({
      ...dump,
      devices: dump.devices.filter(({ id }) => id !== 1),
      buttons: dump.buttons.filter(({ deviceId }) => deviceId !== 1),
    }),
  ],
  ['/buttons/1', (dump) => ({ ...dump, buttons: dump.buttons.filter(({ id }) => id !== 1) })],
])(
  'removes only the subtree of a confirmed deletion of %s, keeping node and siblings',
  async (path, expected) => {
    await build({
      devices: [
        [2, 1],
        [2, 1],
      ],
      nodes: 1,
    });
    const before = await dumpTables(app);

    expect((await remove(`${path}?confirm=true`)).status).toBe(204);

    expect(await dumpTables(app)).toEqual(expected(before));
  },
);

it.each<[string, Den, string, keyof Dump, number]>([
  // Regression guard: passes before #25.
  ['a room with nodes but no devices', { devices: [], nodes: 2 }, '/rooms/1', 'rooms', 1],
  [
    'a device without buttons',
    {
      devices: [
        [0, 0],
        [1, 1],
      ],
      nodes: 1,
    },
    '/devices/1',
    'devices',
    1,
  ],
  ['an unlearned button', { devices: [[2, 1]], nodes: 1 }, '/buttons/2', 'buttons', 2],
])('deletes %s with 204 without asking', async (_what, den, path, table, id) => {
  await build(den);
  const before = await dumpTables(app);

  expect((await remove(path)).status).toBe(204);

  const after = await dumpTables(app);
  expect(after[table].map((row) => row.id)).toEqual(
    before[table].map((row) => row.id).filter((other) => other !== id),
  );
});

it.each(
  [
    ['/rooms/99', 'Room 99 not found', 'ROOM_NOT_FOUND'],
    ['/devices/99', 'Device 99 not found', 'DEVICE_NOT_FOUND'],
    ['/buttons/99', 'Button 99 not found', 'BUTTON_NOT_FOUND'],
  ].flatMap((target) => ['', '?confirm=true'].map((query) => [query, ...target])),
)('answers 404 to a deletion with query "%s" of %s', async (query, path, message, code) => {
  const res = await remove(`${path}${query}`);

  expect(res.status).toBe(404);
  expectError(res, 404, message ?? '', code);
});
