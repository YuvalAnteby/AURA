import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  age,
  apiRequest,
  buttonBody,
  createRooms,
  dumpTables,
  expectError,
  insertButton,
  insertDevice,
  insertNode,
  ISO,
  LEARNED_AT,
  learnButton,
  OLD,
  startApp,
} from './helpers.js';

/** In room 1. */
const NODE = 'esp-a1b2c3';
/** Also in room 1. */
const SECOND = 'esp-000001';
/** In room 2. */
const KITCHEN_NODE = 'esp-000002';
/** In no room. */
const LOOSE = 'esp-000003';

let app: INestApplication;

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
 * The details of a device as the API returns them; by default the unrouted TV 1 of room 1.
 *
 * @param fields Fields to replace.
 * @returns The expected body, for `toEqual`.
 */
function device(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    roomId: 1,
    nodeId: null,
    name: 'TV',
    description: null,
    type: 'TV',
    createdAt: ISO,
    updatedAt: ISO,
    buttons: [],
    ...fields,
  };
}

/**
 * A device as `GET /devices` lists it: its details without the buttons.
 *
 * @param id Device ID.
 * @param roomId Its room.
 * @param name Its name.
 * @returns The expected body, for `toEqual`.
 */
function listed(id: number, roomId: number, name: string): Record<string, unknown> {
  const { buttons: _buttons, ...fields } = device({ id, roomId, name });
  return fields;
}

/**
 * The message for a device name already used in its room.
 *
 * @param name The name.
 * @returns The message.
 */
const taken = (name: string) => `A device named "${name}" already exists in this room`;

/**
 * Stores TV 1 in room 1 on `NODE`, with a learned "Power" (button 1) and an unlearned "Mute" (2).
 *
 * @returns Resolves once stored.
 */
async function routedTv(): Promise<void> {
  const id = await insertDevice(app, 1, 'TV', NODE);
  await learnButton(app, await insertButton(app, id, 'Power'));
  await insertButton(app, id, 'Mute');
}

/** The buttons of `routedTv`, as the API returns them. */
const TV_BUTTONS = [
  buttonBody({ id: 1, isLearned: true, learnedAt: LEARNED_AT }),
  buttonBody({ id: 2, name: 'Mute' }),
];

beforeEach(async () => {
  app = await startApp();
  await createRooms(app, 'Den', 'Kitchen', 'Attic');
  await insertNode(app, NODE, 1);
  await insertNode(app, SECOND, 1);
  await insertNode(app, KITCHEN_NODE, 2);
  await insertNode(app, LOOSE);
});
afterEach(() => app.close());

it('creates a device with a trimmed name, no node and no buttons, and returns its details', async () => {
  expect(await api('POST', '/devices', { roomId: 1, name: '  TV ', type: 'TV' })).toEqual({
    status: 201,
    body: device(),
  });
});

it('creates a device routed to an offline node of its room', async () => {
  const res = await api('POST', '/devices', { roomId: 1, name: 'TV', type: 'TV', nodeId: NODE });

  expect(res).toEqual({ status: 201, body: device({ nodeId: NODE }) });
});

it('lists devices by name then id without their buttons, optionally of one room', async () => {
  for (const [roomId, name] of [
    [2, 'TV'],
    [1, 'TV'],
    [1, 'Fan'],
    [2, 'Amp'],
  ]) {
    const body = { roomId, name, type: 'TV', useTemplate: true };
    expect((await api('POST', '/devices', body)).status).toBe(201);
  }
  expect(await api('GET', '/devices')).toEqual({
    status: 200,
    body: [listed(4, 2, 'Amp'), listed(3, 1, 'Fan'), listed(1, 2, 'TV'), listed(2, 1, 'TV')],
  });
  expect(await api('GET', '/devices?roomId=1')).toEqual({
    status: 200,
    body: [listed(3, 1, 'Fan'), listed(2, 1, 'TV')],
  });
  expect(await api('GET', '/devices?roomId=3')).toEqual({ status: 200, body: [] });
});

it('answers 400 to a non-numeric roomId filter and 404 to an unknown room', async () => {
  expect((await api('GET', '/devices?roomId=abc')).status).toBe(400);
  expectError(await api('GET', '/devices?roomId=99'), 404, 'Room 99 not found', 'ROOM_NOT_FOUND');
});

it('returns the details of a device with its buttons in id order', async () => {
  await insertDevice(app, 1, 'TV');
  await insertButton(app, 1, 'Zoom');
  await insertButton(app, 1, 'Alpha');

  expect(await api('GET', '/devices/1')).toEqual({
    status: 200,
    body: device({
      buttons: [buttonBody({ id: 1, name: 'Zoom' }), buttonBody({ id: 2, name: 'Alpha' })],
    }),
  });
});

it.each([
  ['GET', undefined],
  ['PATCH', { name: 'X' }],
  ['DELETE', undefined],
])(
  '%s of a device answers 404 DEVICE_NOT_FOUND to an unknown id and 400 to a non-numeric one',
  async (method, body) => {
    expectError(
      await api(method, '/devices/99', body),
      404,
      'Device 99 not found',
      'DEVICE_NOT_FOUND',
    );
    expect((await api(method, '/devices/abc', body)).status).toBe(400);
  },
);

it('renames, retypes and describes a device without touching its node or buttons', async () => {
  await routedTv();
  await age(app, 'devices', 1);
  const buttons = (await dumpTables(app)).buttons;
  const unchanged = device({
    nodeId: NODE,
    createdAt: OLD,
    updatedAt: OLD,
    buttons: TV_BUTTONS,
  });

  expect(await api('GET', '/devices/1')).toEqual({ status: 200, body: unchanged });
  // An empty patch is no write at all: even updatedAt stays.
  expect(await api('PATCH', '/devices/1', {})).toEqual({ status: 200, body: unchanged });

  const changed = { ...unchanged, updatedAt: expect.not.stringMatching(OLD) };
  expect(await api('PATCH', '/devices/1', { name: '  Telly ', description: ' Big one ' })).toEqual({
    status: 200,
    body: { ...changed, name: 'Telly', description: 'Big one' },
  });
  expect(await api('PATCH', '/devices/1', { name: 'Screen' })).toEqual({
    status: 200,
    body: { ...changed, name: 'Screen', description: 'Big one' },
  });
  expect(await api('PATCH', '/devices/1', { description: null })).toEqual({
    status: 200,
    body: { ...changed, name: 'Screen', description: null },
  });
  expect(await api('PATCH', '/devices/1', { type: 'OTHER' })).toEqual({
    status: 200,
    body: { ...changed, name: 'Screen', type: 'OTHER' },
  });
  expect((await dumpTables(app)).buttons).toEqual(buttons);
});

it('clears the node of a device moved to another room and keeps its buttons and signals', async () => {
  await routedTv();
  const buttons = (await dumpTables(app)).buttons;

  expect(await api('PATCH', '/devices/1', { roomId: 2 })).toEqual({
    status: 200,
    body: device({ roomId: 2, nodeId: null, buttons: TV_BUTTONS }),
  });
  expect((await dumpTables(app)).buttons).toEqual(buttons);
});

it('moves a device to another room and onto a node of that room in one request', async () => {
  await routedTv();

  expect(await api('PATCH', '/devices/1', { roomId: 2, nodeId: KITCHEN_NODE })).toEqual({
    status: 200,
    body: device({ roomId: 2, nodeId: KITCHEN_NODE, buttons: TV_BUTTONS }),
  });
});

it('keeps the node when the room stays the same, and unassigns and reassigns it on request', async () => {
  await routedTv();

  for (const [patch, nodeId] of [
    [{ roomId: 1 }, NODE],
    [{ nodeId: null }, null],
    [{ nodeId: SECOND }, SECOND],
  ] as const) {
    expect(await api('PATCH', '/devices/1', patch)).toMatchObject({
      status: 200,
      body: { roomId: 1, nodeId },
    });
  }
  expect((await api('GET', '/devices/1')).body).toMatchObject({ roomId: 1, nodeId: SECOND });
});

const VOLUME = [
  ['Volume up', 'Raises the volume one step'],
  ['Volume down', 'Lowers the volume one step'],
  ['Mute', 'Mutes or unmutes the sound'],
];

it.each([
  ['SPEAKER', [['Power', 'Turns the speaker on or off'], ...VOLUME]],
  [
    'TV',
    [
      ['Power', 'Turns the TV on or off'],
      ...VOLUME,
      ['Channel up', 'Goes to the next channel'],
      ['Channel down', 'Goes to the previous channel'],
      ['Input', 'Changes the input source, such as HDMI 1'],
    ],
  ],
  [
    'FAN',
    [
      ['Power', 'Turns the fan on or off'],
      ['Speed', 'Changes the fan speed'],
      ['Oscillation', 'Starts or stops the side-to-side swing'],
    ],
  ],
  ['AC', []],
  ['OTHER', []],
])(
  'seeds a %s created with useTemplate with its unlearned buttons, in order',
  async (type, template) => {
    const body = device({
      name: 'Remote',
      type,
      buttons: template.map(([name, description], i) =>
        buttonBody({ id: i + 1, name, description }),
      ),
    });

    const request = { roomId: 1, name: 'Remote', type, useTemplate: true };
    expect(await api('POST', '/devices', request)).toEqual({ status: 201, body });
    expect(await api('GET', '/devices/1')).toEqual({ status: 200, body });
  },
);

it.each([[{}], [{ useTemplate: false }]])('seeds no buttons when created with %j', async (flag) => {
  const res = await api('POST', '/devices', { roomId: 1, name: 'TV', type: 'TV', ...flag });

  expect(res).toEqual({ status: 201, body: device() });
});

it.each([['true'], [1], [null]])(
  'rejects useTemplate %j with 400 and creates nothing',
  async (useTemplate) => {
    const res = await api('POST', '/devices', { roomId: 1, name: 'TV', type: 'TV', useTemplate });

    expect(res.status).toBe(400);
    expect(await dumpTables(app)).toMatchObject({ devices: [], buttons: [] });
  },
);

it.each([
  ['POST', '/devices', { roomId: 1, name: 'Radio', type: 'OTHER', buttons: [] }],
  ['POST', '/devices', { roomId: 1, name: 'Radio', type: 'OTHER', buttons: [{ name: 'X' }] }],
  ['PATCH', '/devices/1', { buttons: [] }],
  ['PATCH', '/devices/1', { buttons: [{ name: 'X' }] }],
])(
  '%s %s does not accept buttons in the body: 400 for %j, nothing changes',
  async (method, path, body) => {
    await routedTv();
    const before = await dumpTables(app);

    expect((await api(method, path, body)).status).toBe(400);
    expect(await dumpTables(app)).toEqual(before);
  },
);

/** Values no device field accepts, on create or on update. */
const INVALID = [
  { name: null },
  { name: '' },
  { name: '   ' },
  { name: 'x'.repeat(51) },
  { name: 42 },
  { description: 'x'.repeat(501) },
  { type: 'RADIO' },
  { type: null },
  { roomId: null },
  { roomId: 1.5 },
  { roomId: 0 },
  { roomId: '1' },
  { nodeId: 5 },
  { extra: true },
];
const RADIO = { roomId: 1, name: 'Radio', type: 'OTHER' };

it.each([
  ...INVALID.map((bad) => ({ ...RADIO, ...bad })),
  { name: 'Radio', type: 'OTHER' },
  { roomId: 1, type: 'OTHER' },
  { roomId: 1, name: 'Radio' },
])('rejects creating a device from %j with 400 and creates nothing', async (body) => {
  const before = await dumpTables(app);

  expect((await api('POST', '/devices', body)).status).toBe(400);
  expect(await dumpTables(app)).toEqual(before);
});

it.each([...INVALID, { useTemplate: true }])(
  'rejects updating a device with %j with 400 and keeps it',
  async (body) => {
    await routedTv();
    const before = await dumpTables(app);

    expect((await api('PATCH', '/devices/1', body)).status).toBe(400);
    expect(await dumpTables(app)).toEqual(before);
  },
);

it.each([
  ['POST', '/devices', { ...RADIO, roomId: 99 }, 'Room 99 not found', 'ROOM_NOT_FOUND'],
  [
    'POST',
    '/devices',
    { ...RADIO, nodeId: 'esp-ffffff' },
    'Node esp-ffffff not found',
    'NODE_NOT_FOUND',
  ],
  ['PATCH', '/devices/1', { roomId: 99 }, 'Room 99 not found', 'ROOM_NOT_FOUND'],
  ['PATCH', '/devices/1', { nodeId: 'esp-ffffff' }, 'Node esp-ffffff not found', 'NODE_NOT_FOUND'],
])(
  '%s %s with an unknown reference %j answers 404 and changes nothing',
  async (method, path, body, message, code) => {
    await routedTv();
    const before = await dumpTables(app);

    expectError(await api(method, path, body), 404, message, code);
    expect(await dumpTables(app)).toEqual(before);
  },
);

it.each([
  ['POST', '/devices', { ...RADIO, nodeId: KITCHEN_NODE }, KITCHEN_NODE, 1],
  ['POST', '/devices', { ...RADIO, nodeId: LOOSE }, LOOSE, 1],
  ['PATCH', '/devices/1', { nodeId: KITCHEN_NODE }, KITCHEN_NODE, 1],
  ['PATCH', '/devices/1', { nodeId: LOOSE }, LOOSE, 1],
  ['PATCH', '/devices/1', { roomId: 2, nodeId: NODE }, NODE, 2],
])(
  '%s %s with a node outside the room %j answers 400 NODE_NOT_IN_ROOM and changes nothing',
  async (method, path, body, nodeId, roomId) => {
    await routedTv();
    const before = await dumpTables(app);

    const res = await api(method, path, body);

    expect(res.status).toBe(400);
    expectError(res, 400, `Node ${nodeId} is not in room ${roomId}`, 'NODE_NOT_IN_ROOM');
    expect(await dumpTables(app)).toEqual(before);
  },
);

it('refuses a second device of the same name in a room with 409, on create, rename and move', async () => {
  await routedTv(); // device 1: "TV" in room 1
  await insertDevice(app, 1, 'Radio'); // device 2
  await insertDevice(app, 2, 'TV'); // device 3
  const before = await dumpTables(app);

  const duplicate = { roomId: 1, name: ' tv ', type: 'TV', useTemplate: true };
  expectError(await api('POST', '/devices', duplicate), 409, taken('tv'));
  expectError(await api('PATCH', '/devices/2', { name: ' tv ' }), 409, taken('tv'));
  expectError(await api('PATCH', '/devices/1', { roomId: 2 }), 409, taken('TV'));
  expect(await dumpTables(app)).toEqual(before);

  // Another room may have the same name.
  expect((await api('POST', '/devices', { ...duplicate, roomId: 3 })).status).toBe(201);
  expect(await app.get(DataSource).query('SELECT name FROM devices WHERE roomId = 3')).toEqual([
    { name: 'tv' },
  ]);
});
