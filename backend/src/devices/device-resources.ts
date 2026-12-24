import type { SqliteConnection } from '../db/sqlite.js';
import { buttonKey, deviceKey } from '../jobs/job-invalidation.service.js';

/**
 * Lists the resource keys of some devices and their buttons. Call it before a change that removes
 * the rows or what they are found by.
 *
 * @param db The shared connection.
 * @param column The device column to select by.
 * @param value The value it must have.
 * @returns Each matching device's key and those of its buttons, without duplicates.
 */
export function deviceResources(
  db: SqliteConnection,
  column: 'id' | 'roomId' | 'nodeId',
  value: number | string,
): string[] {
  const rows = db
    .prepare<{ deviceId: number; buttonId: number | null }>(
      `SELECT devices.id AS deviceId, buttons.id AS buttonId
       FROM devices LEFT JOIN buttons ON buttons.deviceId = devices.id
       WHERE devices.${column} = ?`,
    )
    .all(value);
  const keys = rows.flatMap(({ deviceId, buttonId }) =>
    buttonId === null ? [deviceKey(deviceId)] : [deviceKey(deviceId), buttonKey(buttonId)],
  );
  return [...new Set(keys)];
}
