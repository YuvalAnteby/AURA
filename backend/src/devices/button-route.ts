import { HttpStatus } from '@nestjs/common';
import type { SqliteConnection } from '../db/sqlite.js';
import { codedError, notFound } from '../http/error-response.js';

/** Where a button's commands go. */
interface ButtonRoute {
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

/**
 * Like {@link buttonRoute}, for a command that needs a node to go to.
 *
 * @param db The shared connection.
 * @param buttonId Button ID.
 * @param details Further fields of the error body.
 * @returns The device and node of the button.
 * @throws 404 `BUTTON_NOT_FOUND`, 409 `NODE_UNASSIGNED`, or if the query fails.
 */
export function assignedRoute(
  db: SqliteConnection,
  buttonId: number,
  details?: Record<string, unknown>,
): { deviceId: number; nodeId: string } {
  const route = buttonRoute(db, buttonId);
  if (!route) throw notFound('Button', buttonId, details);
  const { deviceId, nodeId } = route;
  if (nodeId === null) {
    const message = `Button ${buttonId} has no node: assign one to its device first`;
    throw codedError(HttpStatus.CONFLICT, 'NODE_UNASSIGNED', message, details);
  }
  return { deviceId, nodeId };
}
