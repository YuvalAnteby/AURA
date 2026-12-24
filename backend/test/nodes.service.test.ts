import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { dataSourceOptions } from '../src/db/options.js';
import { JobInvalidation } from '../src/jobs/job-invalidation.service.js';
import { Node } from '../src/nodes/node.entity.js';
import { NodesService } from '../src/nodes/nodes.service.js';
import { Room } from '../src/rooms/room.entity.js';

let db: DataSource;
let service: NodesService;

beforeEach(async () => {
  db = await new DataSource(dataSourceOptions(':memory:')).initialize();
  service = new NodesService(db.getRepository(Node), db.getRepository(Room), new JobInvalidation());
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

it('keeps the online state in memory and announces only changes', async () => {
  const first = new Date('2026-12-06T10:00:00Z');
  const second = new Date('2026-12-06T10:01:00Z');
  const seen: unknown[] = [];
  service.status$.subscribe((status) => seen.push(status));
  expect(service.isOnline('esp-a1b2c3')).toBe(false);

  const write = service.setStatus('esp-a1b2c3', true, first);
  expect(service.isOnline('esp-a1b2c3')).toBe(true); // before the database write finished
  await write;
  await service.setStatus('esp-a1b2c3', true, first);
  await service.setStatus('esp-ffffff', false, first);
  expect(seen).toEqual([{ id: 'esp-a1b2c3', online: true, lastSeenAt: first }]);
  expect(service.isOnline('esp-ffffff')).toBe(false);

  await service.setStatus('esp-a1b2c3', false, second);
  expect(service.isOnline('esp-a1b2c3')).toBe(false);
  expect(seen.slice(1)).toEqual([{ id: 'esp-a1b2c3', online: false, lastSeenAt: second }]);
});

it('announces every online node as offline, with its last seen time, when all are marked offline', async () => {
  const first = new Date('2026-12-06T10:00:00Z');
  const second = new Date('2026-12-06T10:01:00Z');
  await service.setStatus('esp-000001', true, first);
  await service.setStatus('esp-000002', true, first);
  await service.setStatus('esp-000002', true, second); // refreshes the time without an event
  await service.setStatus('esp-000003', false, first);
  const seen: unknown[] = [];
  service.status$.subscribe((status) => seen.push(status));

  await service.markAllOffline();

  expect(seen).toHaveLength(2);
  expect(seen).toEqual(
    expect.arrayContaining([
      { id: 'esp-000001', online: false, lastSeenAt: first },
      { id: 'esp-000002', online: false, lastSeenAt: second },
    ]),
  );
  expect(service.isOnline('esp-000001')).toBe(false);
  expect(service.isOnline('esp-000002')).toBe(false);
});

it('leaves a node offline when online and then offline are written without waiting', async () => {
  await Promise.all([
    service.setStatus('esp-a1b2c3', true),
    service.setStatus('esp-a1b2c3', false),
  ]);
  expect(await db.getRepository(Node).findOneByOrFail({ id: 'esp-a1b2c3' })).toMatchObject({
    online: false,
  });
});

it('keeps a node online when it reports in while all nodes are being marked offline', async () => {
  await service.setStatus('esp-a1b2c3', true);
  await Promise.all([service.markAllOffline(), service.setStatus('esp-a1b2c3', true)]);
  expect(await db.getRepository(Node).findOneByOrFail({ id: 'esp-a1b2c3' })).toMatchObject({
    online: true,
  });
});
