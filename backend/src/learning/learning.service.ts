import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Subject } from 'rxjs';
import { DataSource } from 'typeorm';
import { AppConfig } from '../config.js';
import { sqliteConnection } from '../db/sqlite.js';
import { buttonRoute } from '../devices/button-route.js';
import { ButtonsService } from '../devices/buttons.service.js';
import type { ButtonResponse } from '../devices/devices.dto.js';
import { codedError, notFound } from '../http/error-response.js';
import { buttonKey, deviceKey, JobInvalidation } from '../jobs/job-invalidation.service.js';
import { checkCommand, isIrSignal, type IrSignal, type SendCommand } from '../jobs/job.js';
import { JobsService, type JobOutcome } from '../jobs/jobs.service.js';
import {
  LearningSession,
  type LearnAccepted,
  type LearningStatus,
  type TestAccepted,
} from './learning.dto.js';

/** How long a node waits for the button to be pressed. */
const LEARN_TIMEOUT_MS = 15_000;

/** The states a session can still leave. */
const OPEN_STATUSES: readonly LearningStatus[] = ['queued', 'dispatched', 'ready', 'testing'];

/** A session with what REST and SSE must not see or do not need. */
interface SessionRecord {
  readonly session: LearningSession;
  readonly deviceId: number;
  /** The captured signal, while the session is ready or testing. */
  signal: IrSignal | null;
  /** The expiry while ready, the retention once final. */
  timer?: NodeJS.Timeout;
}

/**
 * Captures signals from real remotes. A capture is held in memory and can be tested until it is
 * confirmed, discarded, superseded, invalidated or expired; only confirming stores it. A button has
 * at most one open session.
 */
@Injectable()
export class LearningService implements OnModuleDestroy {
  private readonly logger = new Logger(LearningService.name);
  /** Open sessions, and final ones until their retention ends. */
  private readonly records = new Map<string, SessionRecord>();
  private readonly changes = new Subject<LearningSession>();
  /** A snapshot of a session on every change of its status. */
  readonly changes$ = this.changes.asObservable();

  /**
   * Takes the services and registers for invalidations.
   *
   * @param config Expiry and retention.
   * @param dataSource The app's data source.
   * @param jobs Runs the captures and tests.
   * @param buttons Reads buttons.
   * @param invalidation Tells of deleted and rerouted buttons, and cancels a session's waiting job.
   */
  constructor(
    private readonly config: AppConfig,
    private readonly dataSource: DataSource,
    private readonly jobs: JobsService,
    @Inject(ButtonsService) private readonly buttons: Pick<ButtonsService, 'get'>,
    private readonly invalidation: JobInvalidation,
  ) {
    invalidation.register((keys) => this.invalidate(keys));
  }

  /**
   * Has the node of a button capture its signal. Once the job is accepted, any open session of the
   * button is superseded.
   *
   * @param buttonId Button ID.
   * @returns The new session and its capture job.
   * @throws 404 `BUTTON_NOT_FOUND`, 409 `NODE_UNASSIGNED`, or as {@link JobsService.submit}; no
   *   session changes then.
   */
  async learn(buttonId: number): Promise<LearnAccepted> {
    const db = await sqliteConnection(this.dataSource);
    // Synchronous from here, so the route cannot change before the job is queued.
    const route = buttonRoute(db, buttonId);
    if (!route) throw notFound('Button', buttonId);
    const { deviceId, nodeId } = route;
    if (nodeId === null) {
      const message = `Button ${buttonId} has no node: assign one to its device first`;
      throw codedError(HttpStatus.CONFLICT, 'NODE_UNASSIGNED', message);
    }
    const session: LearningSession = {
      id: randomUUID(),
      buttonId,
      nodeId,
      status: 'queued',
      errorCode: null,
      jobId: '',
      dispatchedAt: null,
      expiresAt: null,
      lastTest: null,
      createdAt: new Date(),
      finishedAt: null,
    };
    const record: SessionRecord = { session, deviceId, signal: null };
    const { job, outcome } = this.jobs.submit({
      nodeId,
      command: { type: 'learn', timeout_ms: LEARN_TIMEOUT_MS },
      resources: resourcesOf(record),
      onDispatch: ({ startedAt }) => {
        session.status = 'dispatched';
        session.dispatchedAt = startedAt;
        // On a free node this runs inside `submit`, before the session is announced.
        if (this.records.has(session.id)) this.emit(record);
      },
    });
    session.jobId = job.id;
    for (const old of this.openRecords((other) => other === buttonId)) {
      this.abandon(old, 'superseded');
    }
    this.records.set(session.id, record);
    this.emit(record);
    void outcome.then((result) => this.captured(record, result));
    return { sessionId: session.id, jobId: job.id };
  }

  /**
   * Looks a session up.
   *
   * @param id Session ID.
   * @returns A snapshot of the session.
   * @throws 404 `LEARNING_SESSION_NOT_FOUND` for an unknown ID, or a session past its retention.
   */
  get(id: string): LearningSession {
    return snapshot(this.find(id).session);
  }

  /**
   * Sends the captured signal to the node, storing nothing. The expiry is suspended until the send
   * ends, however it ends.
   *
   * @param id Session ID.
   * @returns The send job.
   * @throws 404 `LEARNING_SESSION_NOT_FOUND`, 409 `TEST_IN_PROGRESS` or `SESSION_NOT_READY`, or as
   *   {@link JobsService.submit}; the session does not change then.
   */
  test(id: string): TestAccepted {
    const { record, signal } = this.candidate(id);
    const { session } = record;
    const { job, outcome } = this.jobs.submit({
      nodeId: session.nodeId,
      command: testCommand(signal),
      resources: resourcesOf(record),
    });
    clearTimeout(record.timer);
    session.status = 'testing';
    session.jobId = job.id;
    session.expiresAt = null;
    this.emit(record);
    void outcome.then((result) => {
      if (!this.awaitsOutcome(record, 'testing')) return;
      session.lastTest = result.job;
      this.becomeReady(record);
    });
    return { jobId: job.id };
  }

  /**
   * Stores the captured signal on the button, replacing any earlier one for good. The node need not
   * be online. A button that was deleted or rerouted since the capture invalidates the session.
   *
   * @param id Session ID.
   * @returns The button as stored.
   * @throws 404 `LEARNING_SESSION_NOT_FOUND` or `BUTTON_NOT_FOUND`, or 409 `TEST_IN_PROGRESS`,
   *   `SESSION_NOT_READY` or `ROUTE_CHANGED`.
   * @throws If the database write fails; the session stays ready then.
   */
  async confirm(id: string): Promise<ButtonResponse> {
    const db = await sqliteConnection(this.dataSource);
    // Synchronous to the end of the write, so no other request can come in between.
    const { record, signal } = this.candidate(id);
    const { buttonId, nodeId } = record.session;
    const route = buttonRoute(db, buttonId);
    if (route?.deviceId !== record.deviceId || route.nodeId !== nodeId) {
      this.end(record, 'invalidated');
      if (!route) throw notFound('Button', buttonId);
      const message = `Button ${buttonId} no longer uses node ${nodeId}; learn it again`;
      throw codedError(HttpStatus.CONFLICT, 'ROUTE_CHANGED', message);
    }
    // `learnedAt` keeps milliseconds, in the format TypeORM reads and writes.
    db.prepare(
      `UPDATE buttons SET signal = ?, learnedAt = strftime('%Y-%m-%d %H:%M:%f', 'now'),
         updatedAt = datetime('now')
       WHERE id = ?`,
    ).run(JSON.stringify(signal), buttonId);
    this.end(record, 'confirmed');
    return this.buttons.get(buttonId);
  }

  /**
   * Drops an open session and its signal, and cancels its job if that is still waiting.
   *
   * @param id Session ID.
   * @throws 404 `LEARNING_SESSION_NOT_FOUND`, or 409 `SESSION_FINISHED` for a final session.
   */
  discard(id: string): void {
    const record = this.find(id);
    const { status } = record.session;
    if (!OPEN_STATUSES.includes(status)) {
      const message = `Learning session ${id} is already ${status}`;
      throw codedError(HttpStatus.CONFLICT, 'SESSION_FINISHED', message);
    }
    this.abandon(record, 'discarded');
  }

  /** Forgets every session, clears all timers and completes `changes$`. */
  onModuleDestroy(): void {
    for (const record of this.records.values()) clearTimeout(record.timer);
    this.records.clear();
    this.changes.complete();
  }

  /**
   * Finds a session's record.
   *
   * @param id Session ID.
   * @returns The record.
   * @throws 404 `LEARNING_SESSION_NOT_FOUND` if there is none.
   */
  private find(id: string): SessionRecord {
    const record = this.records.get(id);
    if (!record) {
      const message = `Learning session ${id} not found`;
      throw codedError(HttpStatus.NOT_FOUND, 'LEARNING_SESSION_NOT_FOUND', message);
    }
    return record;
  }

  /**
   * Finds a session that has a signal to use.
   *
   * @param id Session ID.
   * @returns The record and its signal.
   * @throws 404 `LEARNING_SESSION_NOT_FOUND`, or 409 `TEST_IN_PROGRESS` or `SESSION_NOT_READY`.
   */
  private candidate(id: string): { record: SessionRecord; signal: IrSignal } {
    const record = this.find(id);
    const { status } = record.session;
    if (status === 'testing') {
      const message = `Learning session ${id} is being tested; wait for the test to end`;
      throw codedError(HttpStatus.CONFLICT, 'TEST_IN_PROGRESS', message);
    }
    const { signal } = record;
    if (status !== 'ready' || !signal) {
      const message = `Learning session ${id} is ${status}, not ready`;
      throw codedError(HttpStatus.CONFLICT, 'SESSION_NOT_READY', message);
    }
    return { record, signal };
  }

  /**
   * Lists the open sessions of some buttons.
   *
   * @param matches Picks the buttons by ID.
   * @returns Their records.
   */
  private openRecords(matches: (buttonId: number) => boolean): SessionRecord[] {
    return [...this.records.values()].filter(
      ({ session }) => OPEN_STATUSES.includes(session.status) && matches(session.buttonId),
    );
  }

  /**
   * Tells whether a job's outcome still matters to its session.
   *
   * @param record The session.
   * @param statuses The states that wait for the job.
   * @returns True if the session is still kept and in one of them.
   */
  private awaitsOutcome(record: SessionRecord, ...statuses: LearningStatus[]): boolean {
    const { id, status } = record.session;
    return this.records.get(id) === record && statuses.includes(status);
  }

  /**
   * Makes a session ready with the captured signal, or fails it.
   *
   * @param record The session.
   * @param outcome How its capture job ended.
   */
  private captured(record: SessionRecord, { job, signal }: JobOutcome): void {
    if (!this.awaitsOutcome(record, 'queued', 'dispatched')) return;
    if (job.status !== 'completed') {
      this.end(record, 'failed', job.errorCode);
    } else if (!isIrSignal(signal) || checkCommand(testCommand(signal)) !== null) {
      const { id, nodeId } = record.session;
      this.logger.warn(`Node ${nodeId} sent an invalid signal for learning session ${id}`);
      this.end(record, 'failed', 'INVALID_SIGNAL');
    } else {
      record.signal = signal;
      this.becomeReady(record);
    }
  }

  /**
   * Makes a session ready and starts its expiry in full.
   *
   * @param record The session.
   */
  private becomeReady(record: SessionRecord): void {
    const { session } = record;
    session.status = 'ready';
    session.expiresAt = new Date(Date.now() + this.config.learningExpiryMs);
    record.timer = setTimeout(() => this.end(record, 'expired'), this.config.learningExpiryMs);
    this.emit(record);
  }

  /**
   * Puts a session in a final state: drops its signal, starts its retention and announces it.
   *
   * @param record The session.
   * @param status The final state.
   * @param errorCode Why it failed, or null.
   */
  private end(
    record: SessionRecord,
    status: LearningStatus,
    errorCode: string | null = null,
  ): void {
    const { session } = record;
    clearTimeout(record.timer);
    session.status = status;
    session.errorCode = errorCode;
    session.expiresAt = null;
    session.finishedAt = new Date();
    record.signal = null;
    record.timer = setTimeout(() => this.records.delete(session.id), this.config.jobRetentionMs);
    this.emit(record);
  }

  /**
   * Ends a session that was given up on, and cancels its job if that is still waiting.
   *
   * @param record The session.
   * @param status Why it was given up.
   */
  private abandon(record: SessionRecord, status: 'discarded' | 'superseded'): void {
    this.end(record, status);
    // Not `jobs.cancel`: that throws if the job has just ended and its outcome is still on the way.
    this.invalidation.invalidate([sessionKey(record.session.id)]);
  }

  /**
   * Ends the open sessions of deleted or rerouted buttons. The job service cancels their waiting
   * jobs from the same keys.
   *
   * @param keys Resource keys.
   * @returns How many sessions ended.
   */
  private invalidate(keys: readonly string[]): number {
    const stale = this.openRecords((buttonId) => keys.includes(buttonKey(buttonId)));
    for (const record of stale) this.end(record, 'invalidated');
    return stale.length;
  }

  /**
   * Announces a session's current state on `changes$`.
   *
   * @param record The session.
   */
  private emit(record: SessionRecord): void {
    this.changes.next(snapshot(record.session));
  }
}

/**
 * Names a session among the resources of its jobs.
 *
 * @param id Session ID.
 * @returns Such as `session:<id>`.
 */
function sessionKey(id: string): string {
  return `session:${id}`;
}

/**
 * Lists what the jobs of a session are built from.
 *
 * @param record The session.
 * @returns The keys of its button, its device and itself.
 */
function resourcesOf({ session, deviceId }: SessionRecord): string[] {
  return [buttonKey(session.buttonId), deviceKey(deviceId), sessionKey(session.id)];
}

/**
 * Builds the command that tests a signal.
 *
 * @param ir The signal.
 * @returns A send of it alone.
 */
function testCommand(ir: IrSignal): SendCommand {
  return { type: 'send', steps: [{ ir }] };
}

/**
 * Copies a session, so that what was handed out does not change later.
 *
 * @param session The live session.
 * @returns The copy.
 */
function snapshot(session: LearningSession): LearningSession {
  return Object.assign(new LearningSession(), session);
}
