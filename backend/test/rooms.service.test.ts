import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { NodesService } from '../src/nodes/nodes.service.js';
import { RoomsService } from '../src/rooms/rooms.service.js';
import { reportWhileRetrying, startApp } from './helpers.js';

let app: INestApplication;

beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

it.each([
  ['before', true],
  ['after', false],
])(
  'keeps every node status written while room creations that started %s them fail on the name',
  async (_order, creationFirst) => {
    const rooms = app.get(RoomsService);
    await rooms.create({ name: 'Den' });

    const { attempts, writes } = await reportWhileRetrying(
      app.get(NodesService),
      creationFirst,
      () => rooms.create({ name: 'Den' }),
    );

    for (const attempt of attempts) {
      expect(attempt).toMatchObject({ status: 'rejected', reason: { status: 409 } });
    }
    expect(writes.filter(({ status }) => status === 'rejected')).toEqual([]);
    expect(
      await app.get(DataSource).query('SELECT count(*) AS stored FROM nodes WHERE online = 1'),
    ).toEqual([{ stored: 30 }]);
  },
);
