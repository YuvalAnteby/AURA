import { Device } from '../devices/device.entity.js';
import { Button } from '../devices/button.entity.js';
import type { DataSourceOptions } from 'typeorm';
import { Node } from '../nodes/node.entity.js';
import { Room } from '../rooms/room.entity.js';
import { migrations } from './migrations/index.js';

export const entities = [Room, Node, Device, Button];

export function dataSourceOptions(dbPath: string): DataSourceOptions {
  return {
    type: 'better-sqlite3',
    database: dbPath,
    enableWAL: true, // TypeORM also turns foreign_keys on and sets a 5 s busy timeout
    entities,
    migrations,
    migrationsRun: true,
    synchronize: false,
  };
}
