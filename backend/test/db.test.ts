import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dataSourceOptions } from '../src/db/options.js';
import { Node } from '../src/nodes/node.entity.js';
import { Room } from '../src/rooms/room.entity.js';

describe('database', () => {
  let db: DataSource;

  beforeEach(async () => {
    db = await new DataSource(dataSourceOptions(':memory:')).initialize();
  });
  afterEach(() => db.destroy());

  it('rejects a duplicate room name', async () => {
    await db.getRepository(Room).insert({ name: 'Living room' });
    await expect(db.getRepository(Room).insert({ name: 'Living room' })).rejects.toThrow(/UNIQUE/);
  });

  it('unassigns nodes when their room is deleted', async () => {
    const { id } = await db.getRepository(Room).save({ name: 'Bedroom' });
    await db.getRepository(Node).insert({ id: 'esp-a1b2c3', roomId: id });
    await db.getRepository(Room).delete(id);
    const node = await db.getRepository(Node).findOneByOrFail({ id: 'esp-a1b2c3' });
    expect(node.roomId).toBeNull();
  });

  it('uses the node ID as primary key', async () => {
    await db.getRepository(Node).insert({ id: 'esp-a1b2c3' });
    await expect(db.getRepository(Node).insert({ id: 'esp-a1b2c3' })).rejects.toThrow(/UNIQUE/);
  });

  it('defaults a new node to offline, no room, never seen', async () => {
    await db.getRepository(Node).insert({ id: 'esp-a1b2c3' });
    expect(await db.getRepository(Node).findOneByOrFail({ id: 'esp-a1b2c3' })).toMatchObject({
      online: false,
      roomId: null,
      lastSeenAt: null,
    });
  });
});

it('migrates a fresh DB file once and not again on restart', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'aura-db-')), 'aura.db');
  for (let start = 0; start < 2; start++) {
    const db = await new DataSource(dataSourceOptions(file)).initialize();
    const applied: unknown[] = await db.query('SELECT name FROM migrations');
    expect(applied).toHaveLength(1);
    expect(await db.query('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }]);
    await db.destroy();
  }
});
