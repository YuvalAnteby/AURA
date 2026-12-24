import { HttpStatus, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { sqliteConnection, type SqliteConnection } from '../db/sqlite.js';
import { deviceResources } from '../devices/device-resources.js';
import { codedError, notFound } from '../http/error-response.js';
import { buttonKey, JobInvalidation } from '../jobs/job-invalidation.service.js';
import type { DeletionCounts } from './deletion.dto.js';

/**
 * Per table: how the API calls a row, which count makes deleting it need confirmation, the query for
 * its name and counts (no row for an unknown ID), and the resource keys that go with it.
 */
const TARGETS = {
  rooms: {
    kind: 'Room',
    guardedBy: 'devices',
    sql: `SELECT rooms.name, count(DISTINCT devices.id) AS devices, count(buttons.id) AS buttons,
        count(buttons.signal) AS learnedSignals,
        (SELECT count(*) FROM nodes WHERE roomId = rooms.id) AS nodesToUnassign
      FROM rooms
      LEFT JOIN devices ON devices.roomId = rooms.id
      LEFT JOIN buttons ON buttons.deviceId = devices.id
      WHERE rooms.id = ? GROUP BY rooms.id`,
    resources: (db: SqliteConnection, id: number) => deviceResources(db, 'roomId', id),
  },
  devices: {
    kind: 'Device',
    guardedBy: 'buttons',
    sql: `SELECT devices.name, 1 AS devices, count(buttons.id) AS buttons,
        count(buttons.signal) AS learnedSignals, 0 AS nodesToUnassign
      FROM devices
      LEFT JOIN buttons ON buttons.deviceId = devices.id
      WHERE devices.id = ? GROUP BY devices.id`,
    resources: (db: SqliteConnection, id: number) => deviceResources(db, 'id', id),
  },
  buttons: {
    kind: 'Button',
    guardedBy: 'learnedSignals',
    sql: `SELECT name, 0 AS devices, 1 AS buttons, signal IS NOT NULL AS learnedSignals,
        0 AS nodesToUnassign
      FROM buttons WHERE id = ?`,
    resources: (_db: SqliteConnection, id: number) => [buttonKey(id)],
  },
} as const;

/** A table whose rows can be deleted through the API. */
type Table = keyof typeof TARGETS;

/**
 * Counts in words.
 *
 * @param count How many.
 * @param noun What, in the singular.
 * @returns Such as `1 node` or `2 nodes`.
 */
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * Says what would be lost besides the target itself, for the UI to show as its warning.
 *
 * @param table The target's table.
 * @param name The target's name.
 * @param counts What the deletion removes or changes.
 * @returns The message.
 */
function warning(table: Table, name: string, counts: DeletionCounts): string {
  const start = `Deleting ${TARGETS[table].kind.toLowerCase()} "${name}" will permanently delete`;
  if (table === 'buttons') return `${start} its learned signal.`;
  const { devices, buttons, learnedSignals, nodesToUnassign } = counts;
  const lost = [
    table === 'rooms' ? plural(devices, 'device') : '',
    buttons ? plural(buttons, 'button') : '',
  ]
    .filter(Boolean)
    .join(' and ');
  const learned = learnedSignals ? `, including ${plural(learnedSignals, 'learned signal')}` : '';
  const nodes = nodesToUnassign ? ` ${plural(nodesToUnassign, 'node')} will be unassigned.` : '';
  return `${start} ${lost}${learned}.${nodes}`;
}

/** Deletes rooms, devices and buttons, asking for confirmation before data is lost. */
@Injectable()
export class DeletionService {
  /**
   * Takes the database and the hook.
   *
   * @param dataSource The app's data source.
   * @param invalidation Told what each deletion removed.
   */
  constructor(
    private readonly dataSource: DataSource,
    private readonly invalidation: JobInvalidation,
  ) {}

  /**
   * Deletes a row and, through the foreign keys, everything that belongs to it. A room's nodes stay
   * and become unassigned. Jobs waiting to use what was deleted are cancelled.
   *
   * @param table The row's table.
   * @param id Its ID.
   * @param confirmed Whether the caller accepts losing what belongs to it.
   * @returns Resolves once deleted.
   * @throws 404 `ROOM_NOT_FOUND`, `DEVICE_NOT_FOUND` or `BUTTON_NOT_FOUND` for an unknown ID.
   * @throws 409 `CONFIRMATION_REQUIRED` with the counts, if data would be lost and `confirmed` is
   *   false.
   */
  async remove(table: Table, id: number, confirmed: boolean): Promise<void> {
    const db = await sqliteConnection(this.dataSource);
    // No await below, so nothing changes between counting, deciding, deleting and invalidating.
    const { kind, guardedBy, sql, resources } = TARGETS[table];
    const row = db.prepare<DeletionCounts & { name: string }>(sql).get(id);
    if (!row) throw notFound(kind, id);
    const { name, ...counts } = row;
    if (!confirmed && counts[guardedBy] > 0) {
      const message = warning(table, name, counts);
      throw codedError(HttpStatus.CONFLICT, 'CONFIRMATION_REQUIRED', message, { counts });
    }
    const keys = resources(db, id); // before the cascade removes the rows
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    this.invalidation.invalidate(keys);
  }
}
