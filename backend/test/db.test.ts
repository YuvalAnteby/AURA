import { Button } from '../src/devices/button.entity.js';
import { Device } from '../src/devices/device.entity.js';
import { Init1796541570597 } from '../src/db/migrations/1796541570597-Init.js';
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
    expect(applied).toHaveLength(2);
    expect(await db.query('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }]);
    await db.destroy();
  }
});

const signal = '{"kind":"code","protocol":"NEC","value":"0xFFFFFFFFFFFFFFFF","bits":64}';

it('upgrades existing rooms and nodes and preserves the remote on restart', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'aura-upgrade-')), 'aura.db');
  const options = dataSourceOptions(file);
  const legacy = await new DataSource({ ...options, migrations: [Init1796541570597] }).initialize();
  await legacy.getRepository(Room).insert({ name: 'Den' });
  await legacy.getRepository(Node).insert({ id: 'esp-a1b2c3', roomId: 1 });
  await legacy.destroy();
  const db = await new DataSource(options).initialize();
  await db
    .getRepository(Device)
    .insert({ roomId: 1, nodeId: 'esp-a1b2c3', name: 'TV', type: 'TV' });
  await db
    .getRepository(Button)
    .insert({ deviceId: 1, name: 'Power', signal, learnedAt: new Date() });
  const history = await db.query('SELECT * FROM migrations');
  await db.destroy();
  const reopened = await new DataSource(options).initialize();
  expect(await reopened.query('SELECT * FROM migrations')).toEqual(history);
  expect(await reopened.getRepository(Room).findOneByOrFail({ id: 1 })).toMatchObject({
    name: 'Den',
  });
  expect(await reopened.getRepository(Node).findOneByOrFail({ id: 'esp-a1b2c3' })).toMatchObject({
    roomId: 1,
  });
  expect(await reopened.getRepository(Button).findOneByOrFail({ id: 1 })).toMatchObject({
    signal,
    isLearned: true,
  });
  await reopened.destroy();
});

describe('remotes', () => {
  let db: DataSource;
  beforeEach(async () => {
    db = await new DataSource(dataSourceOptions(':memory:')).initialize();
    await db.getRepository(Room).insert([{ name: 'Den' }, { name: 'Kitchen' }]);
    await db.getRepository(Node).insert({ id: 'esp-a1b2c3', roomId: 1 });
    await db.query(
      "INSERT INTO devices(roomId,nodeId,name,type) VALUES(1,'esp-a1b2c3',' TV ','TV'),(2,NULL,'tv','OTHER')",
    );
    await db.query("INSERT INTO buttons(deviceId,name) VALUES(1,' Power '),(2,'power')");
  });
  afterEach(() => db.destroy());

  it('scopes normalized names to each parent', async () => {
    await expect(
      db.query("INSERT INTO devices(roomId,name,type) VALUES(1,'tv','AC')"),
    ).rejects.toThrow(/UNIQUE/);
    await expect(db.query("INSERT INTO buttons(deviceId,name) VALUES(1,'POWER')")).rejects.toThrow(
      /UNIQUE/,
    );
    for (const [table, parent] of [
      ['devices', 'roomId'],
      ['buttons', 'deviceId'],
    ]) {
      await db.query(`UPDATE ${table} SET name='כיבוי'`);
      await expect(
        db.query(`UPDATE ${table} SET ${parent}=1,name=? WHERE id=2`, ['\tכיבוי ']),
      ).rejects.toThrow(/UNIQUE/);
      await expect(db.query(`UPDATE ${table} SET name=' ' WHERE id=1`)).rejects.toThrow(/CHECK/);
    }
  });
  it('rejects unknown types, missing parents and incompatible routing', async () => {
    await expect(db.query("UPDATE devices SET type='BAD'")).rejects.toThrow(/CHECK/);
    await expect(db.query('UPDATE buttons SET deviceId=99 WHERE id=1')).rejects.toThrow(/FOREIGN/);
    await expect(db.query('UPDATE devices SET roomId=99 WHERE id=2')).rejects.toThrow(/FOREIGN/);
    await expect(db.query("UPDATE devices SET nodeId='missing'")).rejects.toThrow(/room/);
    await expect(
      db.query("INSERT INTO devices(roomId,nodeId,name,type) VALUES(2,'esp-a1b2c3','Fan','FAN')"),
    ).rejects.toThrow(/room/);
    await expect(db.query("UPDATE devices SET roomId=2,name='Other' WHERE id=1")).rejects.toThrow(
      /room/,
    );
  });
  it('keeps complete signals paired with learning dates', async () => {
    const buttons = db.getRepository(Button);
    expect(await buttons.findOneByOrFail({ id: 1 })).toMatchObject({
      signal: null,
      learnedAt: null,
      isLearned: false,
    });
    for (const value of [
      signal,
      '{"kind":"state","protocol":"GREE","state":"0x0950204000204050"}',
      '{"kind":"raw","freq_khz":38,"timings":[9000,4500,560,560]}',
    ]) {
      const learnedAt = new Date();
      await buttons.update(1, { signal: value, learnedAt });
      expect(await buttons.findOneByOrFail({ id: 1 })).toMatchObject({
        signal: value,
        learnedAt,
        isLearned: true,
      });
    }
    for (const value of ['{', 'null', '123', '"x"', '[]', null])
      await expect(buttons.update(1, { signal: value })).rejects.toThrow(/CHECK/);
    await expect(buttons.update(1, { learnedAt: null })).rejects.toThrow(/CHECK/);
  });
  it('detaches removed nodes and cascades only within the deleted parent', async () => {
    await db.getRepository(Node).delete('esp-a1b2c3');
    expect(await db.query('SELECT nodeId FROM devices WHERE id=1')).toEqual([{ nodeId: null }]);
    expect(await db.getRepository(Button).count()).toBe(2);
    await db.getRepository(Node).insert({ id: 'replacement', roomId: 1 });
    await db.query("UPDATE devices SET nodeId='replacement' WHERE id=1");
    await db.getRepository(Room).delete(1);
    expect(await db.query('SELECT roomId FROM nodes')).toEqual([{ roomId: null }]);
    expect(await db.query('SELECT id FROM devices')).toEqual([{ id: 2 }]);
    expect(await db.query('SELECT id FROM buttons')).toEqual([{ id: 2 }]);
    await db.getRepository(Device).delete(2);
    expect(await db.getRepository(Button).count()).toBe(0);
  });
});
