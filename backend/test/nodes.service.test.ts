import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { dataSourceOptions } from '../src/db/options.js';
import { Node } from '../src/nodes/node.entity.js';
import { NodesService } from '../src/nodes/nodes.service.js';
import { Room } from '../src/rooms/room.entity.js';

let db: DataSource;
let service: NodesService;

beforeEach(async () => {
  db = await new DataSource(dataSourceOptions(':memory:')).initialize();
  service = new NodesService(db.getRepository(Node), db.getRepository(Room));
});
afterEach(() => db.destroy());

it('creates an unknown node with its status', async () => {
  const at = new Date('2026-12-06T10:00:00Z');
  await service.setStatus('esp-a1b2c3', true, at);
  expect(await db.getRepository(Node).findOneByOrFail({ id: 'esp-a1b2c3' })).toMatchObject({
    online: true,
    lastSeenAt: at,
    roomId: null,
  });
});

it('updates a known node and keeps its room', async () => {
  const room = await db.getRepository(Room).save({ name: 'Living room' });
  await db.getRepository(Node).insert({ id: 'esp-a1b2c3', roomId: room.id, online: true });
  await service.setStatus('esp-a1b2c3', false);
  expect(await db.getRepository(Node).findOneByOrFail({ id: 'esp-a1b2c3' })).toMatchObject({
    online: false,
    roomId: room.id,
  });
});

it('marks every node offline', async () => {
  await db.getRepository(Node).insert([{ id: 'esp-000001', online: true }, { id: 'esp-000002' }]);
  await service.markAllOffline();
  expect(await db.getRepository(Node).countBy({ online: true })).toBe(0);
});
