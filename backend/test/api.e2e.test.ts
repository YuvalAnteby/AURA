import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Node } from '../src/nodes/node.entity.js';
import { startApp } from './helpers.js';

let app: INestApplication;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(`${await app.getUrl()}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : undefined };
}

beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

describe('rooms', () => {
  it('creates, lists, renames and deletes a room', async () => {
    const created = await api('POST', '/rooms', {
      name: '  Living room ',
      description: 'TV and AC',
    });
    expect(created).toMatchObject({
      status: 201,
      body: { id: 1, name: 'Living room', description: 'TV and AC' },
    });

    await api('POST', '/rooms', { name: 'Bedroom' });
    expect((await api('GET', '/rooms')).body).toMatchObject([
      { name: 'Bedroom', description: null },
      { name: 'Living room' },
    ]);

    expect(await api('PATCH', '/rooms/1', { name: 'Lounge' })).toMatchObject({
      status: 200,
      body: { id: 1, name: 'Lounge', description: 'TV and AC' },
    });
    expect(await api('PATCH', '/rooms/1', { description: null })).toMatchObject({
      status: 200,
      body: { description: null },
    });

    expect((await api('DELETE', '/rooms/1')).status).toBe(204);
    expect((await api('GET', '/rooms')).body).toHaveLength(1);
  });

  it.each([
    [{}],
    [{ name: '' }],
    [{ name: '   ' }],
    [{ name: 'x'.repeat(51) }],
    [{ name: 42 }],
    [{ name: 'Kitchen', description: 'x'.repeat(501) }],
    [{ name: 'Kitchen', extra: true }],
  ])('rejects an invalid room %j with 400', async (body) => {
    expect((await api('POST', '/rooms', body)).status).toBe(400);
  });

  it('returns 409 for a duplicate name, on create and on rename', async () => {
    await api('POST', '/rooms', { name: 'Kitchen' });
    await api('POST', '/rooms', { name: 'Office' });
    expect((await api('POST', '/rooms', { name: 'Kitchen' })).status).toBe(409);
    expect((await api('PATCH', '/rooms/2', { name: 'Kitchen' })).status).toBe(409);
  });

  it.each([
    [{ name: null }],
    [{ name: '' }],
    [{ name: '   ' }],
    [{ name: 42 }],
    [{ name: 'x'.repeat(51) }],
    [{ description: 'x'.repeat(501) }],
  ])('rejects an invalid room update %j with 400 and keeps the room', async (body) => {
    await api('POST', '/rooms', { name: 'Kitchen' });
    expect((await api('PATCH', '/rooms/1', body)).status).toBe(400);
    expect((await api('GET', '/rooms')).body).toMatchObject([{ id: 1, name: 'Kitchen' }]);
  });

  it('returns 404 for an unknown room and 400 for a non-numeric id', async () => {
    expect((await api('PATCH', '/rooms/99', { name: 'X' })).status).toBe(404);
    expect((await api('DELETE', '/rooms/99')).status).toBe(404);
    expect((await api('DELETE', '/rooms/abc')).status).toBe(400);
  });
});

describe('nodes', () => {
  beforeEach(async () => {
    await app
      .get(DataSource)
      .getRepository(Node)
      .insert([{ id: 'esp-a1b2c3', online: true }, { id: 'esp-000001' }]);
  });

  it('lists nodes with their room', async () => {
    expect((await api('GET', '/nodes')).body).toMatchObject([
      { id: 'esp-000001', online: false, room: null },
      { id: 'esp-a1b2c3', online: true, room: null },
    ]);
  });

  it('assigns a node to a room, and unassigns it', async () => {
    await api('POST', '/rooms', { name: 'Living room' });
    expect(await api('PATCH', '/nodes/esp-a1b2c3', { roomId: 1 })).toMatchObject({
      status: 200,
      body: { id: 'esp-a1b2c3', roomId: 1, room: { id: 1, name: 'Living room' } },
    });
    expect(await api('PATCH', '/nodes/esp-a1b2c3', { roomId: null })).toMatchObject({
      status: 200,
      body: { roomId: null, room: null },
    });
  });

  it('unassigns nodes when their room is deleted', async () => {
    await api('POST', '/rooms', { name: 'Living room' });
    await api('PATCH', '/nodes/esp-a1b2c3', { roomId: 1 });
    await api('DELETE', '/rooms/1');
    expect((await api('GET', '/nodes')).body).toMatchObject([{}, { id: 'esp-a1b2c3', room: null }]);
  });

  it('returns 404 for an unknown node and 400 for an unknown or invalid room', async () => {
    expect((await api('PATCH', '/nodes/esp-ffffff', { roomId: null })).status).toBe(404);
    expect((await api('PATCH', '/nodes/esp-a1b2c3', { roomId: 99 })).status).toBe(400);
    expect((await api('PATCH', '/nodes/esp-a1b2c3', {})).status).toBe(400);
    expect((await api('PATCH', '/nodes/esp-a1b2c3', { roomId: '1' })).status).toBe(400);
    expect((await api('PATCH', '/nodes/esp-a1b2c3', { roomId: -1 })).status).toBe(400);
  });
});

it.each([2, null])('preserves learned actions when a node moves to room %s', async (roomId) => {
  const db = app.get(DataSource);
  await api('POST', '/rooms', { name: 'Den' });
  await api('POST', '/rooms', { name: 'Kitchen' });
  await db.getRepository(Node).save({ id: 'esp-a1b2c3', roomId: 1 });
  await db.query("INSERT INTO devices(roomId,nodeId,name,type) VALUES(1,'esp-a1b2c3','TV','TV')");
  const signal = '{"kind":"raw","freq_khz":38,"timings":[9000,4500]}';
  await db.query(
    "INSERT INTO buttons(deviceId,name,signal,learnedAt) VALUES(1,'Power',?,CURRENT_TIMESTAMP)",
    [signal],
  );
  expect((await api('PATCH', '/nodes/esp-a1b2c3', { roomId })).status).toBe(200);
  expect(await db.query('SELECT roomId,nodeId FROM devices')).toEqual([
    { roomId: 1, nodeId: null },
  ]);
  expect(await db.query('SELECT signal FROM buttons')).toEqual([{ signal }]);
});

it('refuses to delete a room containing devices', async () => {
  const db = app.get(DataSource);
  await api('POST', '/rooms', { name: 'Den' });
  await db.query("INSERT INTO devices(roomId,name,type) VALUES(1,'TV','TV')");
  expect((await api('DELETE', '/rooms/1')).status).toBe(409);
  expect(await db.query('SELECT roomId FROM devices')).toEqual([{ roomId: 1 }]);
});
