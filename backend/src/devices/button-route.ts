import type { SqliteConnection } from '../db/sqlite.js';

/** Where a button's commands go. */
export interface ButtonRoute {
  deviceId: number;
  /** Null while the device has no node. */
  nodeId: string | null;
}

/**
 * Looks up the device and node of a button. Run it in the same synchronous block as whatever
 * depends on the answer, so that neither can change in between.
 *
 * @param db The shared connection.
 * @param buttonId Button ID.
 * @returns The route, or undefined for an unknown button.
 * @throws If the query fails.
 */
export function buttonRoute(db: SqliteConnection, buttonId: number): ButtonRoute | undefined {
  return db
    .prepare<ButtonRoute>(
      `SELECT devices.id AS deviceId, devices.nodeId
       FROM buttons JOIN devices ON devices.id = buttons.deviceId
       WHERE buttons.id = ?`,
    )
    .get(buttonId);
}
