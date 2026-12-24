import { HttpStatus, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { sqliteConnection, type SqliteConnection } from '../db/sqlite.js';
import { assignedRoute, buttonRoute } from '../devices/button-route.js';
import { codedError } from '../http/error-response.js';
import { buttonKey, deviceKey } from '../jobs/job-invalidation.service.js';
import { isIrSignal } from '../jobs/job.js';
import type { JobAccepted } from '../jobs/jobs.dto.js';
import { JobsService, type SubmitRequest } from '../jobs/jobs.service.js';
import type { ButtonTarget, PlannedGroup } from './plan.js';

/** Sends what buttons have learned: resolves them, builds the commands and rechecks them. */
@Injectable()
export class SendService {
  /**
   * Takes the services.
   *
   * @param dataSource The app's data source.
   * @param jobs Runs the sends.
   */
  constructor(
    private readonly dataSource: DataSource,
    private readonly jobs: JobsService,
  ) {}

  /**
   * Sends the saved signal of one button to the node of its device, once. It is never retried, and
   * callers must not repeat it on their own: a lost reply does not mean a lost command, and a second
   * power toggle undoes the first.
   *
   * @param buttonId Button ID.
   * @returns The send job.
   * @throws 404 `BUTTON_NOT_FOUND`, 409 `NODE_UNASSIGNED` or `BUTTON_NOT_LEARNED`, or as
   *   {@link JobsService.submit}; nothing is queued then.
   */
  async sendButton(buttonId: number): Promise<JobAccepted> {
    const db = await sqliteConnection(this.dataSource);
    // Synchronous from here, so the button cannot change before the job is queued.
    const target = resolveButton(db, buttonId);
    const { nodeId, signal } = target;
    const { job } = this.jobs.submit(
      sendRequest(db, { nodeId, buttons: [target], steps: [{ ir: signal }] }),
    );
    return { jobId: job.id };
  }
}

/**
 * Looks up where a button's signal goes and what it is.
 *
 * @param db The shared connection.
 * @param buttonId Button ID.
 * @param details Further fields of an error body.
 * @returns The button, ready to send.
 * @throws 404 `BUTTON_NOT_FOUND`, 409 `NODE_UNASSIGNED` or `BUTTON_NOT_LEARNED`, or if a query
 *   fails.
 */
function resolveButton(
  db: SqliteConnection,
  buttonId: number,
  details?: Record<string, unknown>,
): ButtonTarget {
  const route = assignedRoute(db, buttonId, details);
  const row = db
    .prepare<{ signal: string | null }>('SELECT signal FROM buttons WHERE id = ?')
    .get(buttonId);
  const signal: unknown = JSON.parse(row?.signal ?? 'null');
  if (!isIrSignal(signal)) {
    const message = `Button ${buttonId} has no learned signal`;
    throw codedError(HttpStatus.CONFLICT, 'BUTTON_NOT_LEARNED', message, details);
  }
  return { buttonId, ...route, signal };
}

/**
 * Builds the job of one command. The signals are those read now; before the publish only the
 * buttons and their node are checked again.
 *
 * @param db The shared connection.
 * @param group The node, its buttons and the command's steps.
 * @returns The request to submit.
 */
function sendRequest(
  db: SqliteConnection,
  { nodeId, buttons, steps }: Pick<PlannedGroup, 'nodeId' | 'buttons' | 'steps'>,
): SubmitRequest {
  return {
    nodeId,
    command: { type: 'send', steps },
    resources: buttons.flatMap(({ buttonId, deviceId }) => [
      buttonKey(buttonId),
      deviceKey(deviceId),
    ]),
    beforeDispatch: () =>
      buttons.reduce<string | null>((code, button) => code ?? staleCode(db, button), null),
  };
}

/**
 * Tells whether a button can still be sent the way it was resolved.
 *
 * @param db The shared connection.
 * @param target The button as resolved.
 * @returns `BUTTON_NOT_FOUND` if it is gone, `ROUTE_CHANGED` if it has another node or none,
 *   otherwise null.
 * @throws If the query fails.
 */
function staleCode(db: SqliteConnection, { buttonId, nodeId }: ButtonTarget): string | null {
  const route = buttonRoute(db, buttonId);
  if (!route) return 'BUTTON_NOT_FOUND';
  return route.nodeId === nodeId ? null : 'ROUTE_CHANGED';
}
