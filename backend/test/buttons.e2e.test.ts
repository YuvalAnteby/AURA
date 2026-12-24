import type { INestApplication } from '@nestjs/common';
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
  LEARNED_AT,
  learnButton,
  OLD,
  SIGNAL,
  startApp,
} from './helpers.js';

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
 * Stores "Power" as button 1 of device 1 and learns it.
 *
 * @returns Resolves once stored.
 */
async function learnedPower(): Promise<void> {
  await learnButton(app, await insertButton(app, 1, 'Power'));
}

/** `learnedPower` as the API returns it. */
const LEARNED_POWER = buttonBody({ id: 1, isLearned: true, learnedAt: LEARNED_AT });

beforeEach(async () => {
  app = await startApp();
  await createRooms(app, 'Den');
  await insertDevice(app, 1, 'TV'); // device 1
  await insertDevice(app, 1, 'Radio'); // device 2
});
afterEach(() => app.close());

it.each([
  ['SPEAKER', ['Power', 'Volume up', 'Volume down', 'Mute']],
  ['TV', ['Power', 'Volume up', 'Volume down', 'Mute', 'Channel up', 'Channel down', 'Input']],
  ['FAN', ['Power', 'Speed', 'Oscillation']],
  ['AC', []],
  ['OTHER', []],
])(
  'lets a %s take a custom button, and its template buttons be renamed and deleted',
  async (type, template) => {
    const request = { roomId: 1, name: `My ${type}`, type, useTemplate: true };
    const created = await api('POST', '/devices', request);
    expect(created.status).toBe(201);
    const { id, buttons }: { id: number; buttons: { id: number }[] } = Object(created.body);
    expect(buttons).toHaveLength(template.length);

    const custom = { name: 'Custom', description: 'Mine' };
    expect((await api('POST', `/devices/${id}/buttons`, custom)).status).toBe(201);
    const [first, second] = buttons;
    const edits: [string, string, unknown, number][] = first
      ? [
          ['PATCH', `/buttons/${first.id}`, { name: 'Main power' }, 200],
          ['DELETE', `/buttons/${second?.id}`, undefined, 204],
        ]
      : [];
    for (const [method, path, body, status] of edits) {
      expect((await api(method, path, body)).status).toBe(status);
    }

    const names = first ? ['Main power', ...template.slice(2), 'Custom'] : ['Custom'];
    expect((await api('GET', `/devices/${id}`)).body).toMatchObject({
      buttons: names.map((name) => ({ name })),
    });
    expect((await api('GET', `/devices/${id}/buttons`)).body).toHaveLength(names.length);
  },
);

it('adds an unlearned button with a trimmed name and lists the buttons of a device by id', async () => {
  const sleep = buttonBody({ id: 1, name: 'Sleep' });

  expect(await api('POST', '/devices/1/buttons', { name: ' Sleep ' })).toEqual({
    status: 201,
    body: sleep,
  });
  const alpha = { name: 'Alpha', description: 'First letter' };
  expect((await api('POST', '/devices/1/buttons', alpha)).status).toBe(201);

  expect(await api('GET', '/devices/1/buttons')).toEqual({
    status: 200,
    body: [sleep, buttonBody({ id: 2, ...alpha })],
  });
  expect(await api('GET', '/devices/2/buttons')).toEqual({ status: 200, body: [] });
});

it.each([
  ['GET', undefined],
  ['POST', { name: 'Sleep' }],
])(
  '%s of the buttons of a device answers 404 DEVICE_NOT_FOUND to an unknown device',
  async (method, body) => {
    expectError(
      await api(method, '/devices/99/buttons', body),
      404,
      'Device 99 not found',
      'DEVICE_NOT_FOUND',
    );
    expect((await api(method, '/devices/abc/buttons', body)).status).toBe(400);
  },
);

it('reads, renames, describes and clears a button, keeping its signal and learnedAt', async () => {
  await learnedPower();
  await age(app, 'buttons', 1);
  const unchanged = { ...LEARNED_POWER, createdAt: OLD, updatedAt: OLD };

  expect(await api('GET', '/buttons/1')).toEqual({ status: 200, body: unchanged });
  // An empty patch is no write at all: even updatedAt stays.
  expect(await api('PATCH', '/buttons/1', {})).toEqual({ status: 200, body: unchanged });

  const changed = { ...unchanged, updatedAt: expect.not.stringMatching(OLD) };
  expect(await api('PATCH', '/buttons/1', { name: ' Standby ', description: 'Off' })).toEqual({
    status: 200,
    body: { ...changed, name: 'Standby', description: 'Off' },
  });
  expect(await api('PATCH', '/buttons/1', { name: 'Power' })).toEqual({
    status: 200,
    body: { ...changed, description: 'Off' },
  });
  expect(await api('PATCH', '/buttons/1', { description: null })).toEqual({
    status: 200,
    body: changed,
  });
  expect((await dumpTables(app)).buttons).toMatchObject([
    { signal: SIGNAL, learnedAt: '2026-01-02 03:04:05' },
  ]);
});

it.each([
  ['GET', undefined],
  ['PATCH', { name: 'X' }],
  ['DELETE', undefined],
])(
  '%s of a button answers 404 BUTTON_NOT_FOUND to an unknown id and 400 to a non-numeric one',
  async (method, body) => {
    expectError(
      await api(method, '/buttons/99', body),
      404,
      'Button 99 not found',
      'BUTTON_NOT_FOUND',
    );
    expect((await api(method, '/buttons/abc', body)).status).toBe(400);
  },
);

it('shows a learned button as isLearned with an ISO learnedAt wherever it appears', async () => {
  await learnedPower();
  await insertButton(app, 1, 'Mute');
  const buttons = [LEARNED_POWER, buttonBody({ id: 2, name: 'Mute' })];

  expect(await api('GET', '/buttons/1')).toEqual({ status: 200, body: LEARNED_POWER });
  expect(await api('GET', '/devices/1/buttons')).toEqual({ status: 200, body: buttons });
  expect(await api('GET', '/devices/1')).toMatchObject({ status: 200, body: { buttons } });
});

it('never returns a stored signal, not even in a confirmation warning', async () => {
  await learnedPower();
  const requests: [string, string, unknown, number][] = [
    ['GET', '/devices/1', undefined, 200],
    ['GET', '/devices', undefined, 200],
    ['PATCH', '/devices/1', { name: 'Telly' }, 200],
    ['GET', '/buttons/1', undefined, 200],
    ['PATCH', '/buttons/1', { name: 'Standby' }, 200],
    ['GET', '/devices/1/buttons', undefined, 200],
    ['DELETE', '/rooms/1', undefined, 409],
    ['DELETE', '/devices/1', undefined, 409],
    ['DELETE', '/buttons/1', undefined, 409],
  ];

  for (const [method, path, body, status] of requests) {
    const res = await api(method, path, body);

    expect(res.status, `${method} ${path}`).toBe(status);
    const text = JSON.stringify(res.body);
    expect(text, `${method} ${path}`).not.toContain('"signal"');
    expect(text, `${method} ${path}`).not.toContain('C0FFEE');
  }
});

it.each([
  { signal: SIGNAL },
  { signal: null },
  { learnedAt: LEARNED_AT },
  { isLearned: true },
  { deviceId: 2 },
])(
  'does not accept %j in a button body: 400 on create and update, nothing changes',
  async (field) => {
    await learnedPower();
    const before = await dumpTables(app);

    expect((await api('POST', '/devices/1/buttons', { name: 'New', ...field })).status).toBe(400);
    expect((await api('PATCH', '/buttons/1', field)).status).toBe(400);
    expect(await dumpTables(app)).toEqual(before);
  },
);

/** Values no button field accepts, on create or on update. */
const INVALID = [
  { name: null },
  { name: '' },
  { name: '   ' },
  { name: 'x'.repeat(51) },
  { name: 42 },
  { description: 'x'.repeat(501) },
  { extra: true },
];

it.each([...INVALID.map((bad) => ({ name: 'New', ...bad })), {}])(
  'rejects creating a button from %j with 400 and creates nothing',
  async (body) => {
    const before = await dumpTables(app);

    expect((await api('POST', '/devices/1/buttons', body)).status).toBe(400);
    expect(await dumpTables(app)).toEqual(before);
  },
);

it.each(INVALID)('rejects updating a button with %j with 400 and keeps it', async (body) => {
  await learnedPower();
  const before = await dumpTables(app);

  expect((await api('PATCH', '/buttons/1', body)).status).toBe(400);
  expect(await dumpTables(app)).toEqual(before);
});

it('refuses a second button of the same name on a device with 409, on create and rename', async () => {
  await insertButton(app, 1, 'Power');
  await insertButton(app, 1, 'Mute');
  const before = await dumpTables(app);
  const taken = 'A button named "POWER" already exists on this device';

  expectError(await api('POST', '/devices/1/buttons', { name: ' POWER ' }), 409, taken);
  expectError(await api('PATCH', '/buttons/2', { name: ' POWER ' }), 409, taken);
  expect(await dumpTables(app)).toEqual(before);

  // Another device may have the same name.
  expect(await api('POST', '/devices/2/buttons', { name: 'POWER' })).toMatchObject({
    status: 201,
    body: { deviceId: 2, name: 'POWER' },
  });
});
