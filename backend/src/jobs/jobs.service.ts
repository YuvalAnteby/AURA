import { randomUUID } from 'node:crypto';
import {
  HttpStatus,
  type HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Subject, type Subscription } from 'rxjs';
import { AppConfig } from '../config.js';
import { errorMessage } from '../error-message.js';
import { codedError } from '../http/error-response.js';
import { MqttService } from '../mqtt/mqtt.service.js';
import type { NodeReply, ReplyResult } from '../mqtt/topics.js';
import type { NodeStatus } from '../nodes/nodes.dto.js';
import { NodesService } from '../nodes/nodes.service.js';
import { JobInvalidation } from './job-invalidation.service.js';
import {
  checkCommand,
  executionTimeoutMs,
  serializeCommand,
  type Command,
  type JobStatus,
  type JobType,
} from './job.js';
import { Job } from './jobs.dto.js';

/** How long a node is left alone after it answered `busy`. */
const BUSY_PAUSE_MS = 2000;

/** The results that fit each job type; a reply with another one is ignored. */
const ACCEPTED_RESULTS: Record<JobType, readonly ReplyResult[]> = {
  send: ['done', 'failed', 'invalid', 'busy'],
  learn: ['learned', 'timeout', 'failed', 'invalid', 'busy'],
};

/** The error code each result ends a job with; null means it completed. */
const REPLY_ERRORS: Record<ReplyResult, string | null> = {
  done: null,
  learned: null,
  failed: 'COMMAND_FAILED',
  invalid: 'COMMAND_INVALID',
  busy: 'NODE_BUSY',
  timeout: 'LEARN_TIMEOUT',
};

/** What the job service needs from MQTT. */
export type CommandTransport = Pick<MqttService, 'connected' | 'publishCommand' | 'replies$'>;

/** What the job service needs to know about nodes. */
export type NodePresence = Pick<NodesService, 'isOnline' | 'status$'>;

/** A command to queue for a node. */
export interface SubmitRequest {
  nodeId: string;
  command: Command;
  /** The sequence the job is part of. */
  parentId?: string;
  /** Opaque keys of what the command was built from: `button:12`, `device:3`, `session:<id>`. */
  resources?: readonly string[];
  /**
   * Last check, run synchronously just before publishing. It must not call back into the job
   * service or `JobInvalidation`. If the node is free, it runs inside `submit`, before the caller
   * has the job.
   *
   * @returns An error code to fail the job with instead of publishing, or null to go ahead.
   * @throws Anything; the job then fails as `DISPATCH_CHECK_FAILED`.
   */
  beforeDispatch?: () => string | null;
  /**
   * Called synchronously, once, right after the publish starts. It must not call back into the job
   * service or `JobInvalidation`. If the node is free, it runs before `submit` returns, so take
   * the job ID from its argument.
   *
   * @param job The running job.
   * @throws Anything; it is logged and the job carries on.
   */
  onDispatch?: (job: Job) => void;
}

/** How a job ended. */
export interface JobOutcome {
  job: Job;
  /** The captured signal of a completed learn, otherwise null. */
  signal: Record<string, unknown> | null;
}

/** A queued job, as handed to the submitter. */
export interface SubmittedJob {
  /** The job as it is now: `queued`, or already further. */
  job: Job;
  /** Resolves when the job ends, however it ends. */
  outcome: Promise<JobOutcome>;
}

/** A job with what is needed to run it. */
interface JobRecord {
  readonly job: Job;
  /** Dropped when the job ends. */
  request: SubmitRequest | null;
  /** When a job still waiting is too old to send. */
  readonly expiresAt: number;
  /** When a running job is given up on. */
  deadlineAt: number;
  /** The wait limit while queued, the deadline while running, then the retention. */
  timer?: NodeJS.Timeout;
  /** Resolves the outcome promise. */
  readonly resolve: (outcome: JobOutcome) => void;
}

/** The jobs of one node. */
interface Lane {
  waiting: JobRecord[];
  running: JobRecord | null;
  /**
   * Set while nothing may be sent although nothing is running. `wireId` names the lost job whose
   * late reply ends the hold early.
   */
  hold: { wireId: string | null; timer: NodeJS.Timeout } | null;
}

/** The details of how a job ended, beyond its status and error code. */
interface Ending {
  reason?: string | null;
  outcomeUnknown?: boolean;
  signal?: Record<string, unknown> | null;
}

/**
 * Runs commands on the nodes, in memory: one FIFO per node and one job per node at a time. A
 * command is published once at most and never resent.
 */
@Injectable()
export class JobsService implements OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  /** Unfinished jobs, and finished ones until their retention ends. */
  private readonly jobs = new Map<string, JobRecord>();
  private readonly lanes = new Map<string, Lane>();
  private readonly changes = new Subject<Job>();
  /** A snapshot of a job on every change of its status. */
  readonly changes$ = this.changes.asObservable();
  private readonly subscriptions: Subscription;
  private closing = false;

  /**
   * Starts listening to node replies and presence, and registers for invalidations.
   *
   * @param config Queue capacity, wait limit and retention.
   * @param mqtt Publishes commands and delivers replies.
   * @param nodes Tells which nodes are online.
   * @param invalidation Where cancellations of stale jobs come from.
   */
  constructor(
    private readonly config: AppConfig,
    @Inject(MqttService) private readonly mqtt: CommandTransport,
    @Inject(NodesService) private readonly nodes: NodePresence,
    invalidation: JobInvalidation,
  ) {
    this.subscriptions = mqtt.replies$.subscribe((reply) => this.onReply(reply));
    this.subscriptions.add(nodes.status$.subscribe((status) => this.onStatus(status)));
    invalidation.register((keys) => this.invalidate(keys));
  }

  /**
   * Queues a command for a node and sends it at once if the node is free.
   *
   * @param request The command and its hooks.
   * @returns The job and the promise of its outcome.
   * @throws 400 `INVALID_COMMAND`, 409 `MQTT_DISCONNECTED`, 409 `NODE_OFFLINE` or 429
   *   `QUEUE_FULL`; no job is created then. Shutting down counts as `MQTT_DISCONNECTED`.
   */
  submit(request: SubmitRequest): SubmittedJob {
    const { nodeId, command } = request;
    const problem = checkCommand(command);
    if (problem) throw codedError(HttpStatus.BAD_REQUEST, 'INVALID_COMMAND', problem);
    const unavailable = this.unavailable(nodeId);
    if (unavailable) {
      throw codedError(HttpStatus.CONFLICT, unavailable.code, unavailable.message);
    }
    const lane = this.lane(nodeId);
    if (lane.waiting.length >= this.config.jobQueueCapacity) {
      throw codedError(
        HttpStatus.TOO_MANY_REQUESTS,
        'QUEUE_FULL',
        `Node ${nodeId} already has ${lane.waiting.length} jobs waiting`,
      );
    }

    const createdAt = new Date();
    const { promise, resolve } = Promise.withResolvers<JobOutcome>();
    const record: JobRecord = {
      job: {
        id: randomUUID(),
        nodeId,
        type: command.type,
        parentId: request.parentId ?? null,
        status: 'queued',
        errorCode: null,
        reason: null,
        outcomeUnknown: false,
        createdAt,
        startedAt: null,
        finishedAt: null,
      },
      request,
      expiresAt: createdAt.getTime() + this.config.jobMaxWaitMs,
      deadlineAt: 0,
      resolve,
    };
    record.timer = setTimeout(
      () => this.finish(record, 'failed', 'EXPIRED'),
      this.config.jobMaxWaitMs,
    );
    this.jobs.set(record.job.id, record);
    lane.waiting.push(record);
    this.emit(record);
    this.drain(lane);
    return { job: snapshot(record.job), outcome: promise };
  }

  /**
   * Tells why a node cannot be given a job now. A full queue is not considered.
   *
   * @param nodeId Node ID.
   * @returns The error to refuse with, or null. Shutting down counts as `MQTT_DISCONNECTED`.
   */
  unavailable(
    nodeId: string,
  ): { code: 'MQTT_DISCONNECTED' | 'NODE_OFFLINE'; message: string } | null {
    // HTTP is still served while the app closes, but nothing queued then would ever be sent.
    if (this.closing || !this.mqtt.connected) {
      return { code: 'MQTT_DISCONNECTED', message: 'Not connected to the MQTT broker' };
    }
    if (this.nodes.isOnline(nodeId)) return null;
    return { code: 'NODE_OFFLINE', message: `Node ${nodeId} is offline` };
  }

  /**
   * Looks a job up.
   *
   * @param id Job ID.
   * @returns A snapshot of the job.
   * @throws {NotFoundException} For an unknown ID, or a job past its retention.
   */
  get(id: string): Job {
    return snapshot(this.find(id).job);
  }

  /**
   * Cancels a job that has not been sent yet.
   *
   * @param id Job ID.
   * @param parentId The sequence that cancels its own job, otherwise null.
   * @throws {NotFoundException} As `get`.
   * @throws 409 `JOB_NOT_CANCELLABLE` if it is running or finished, or part of another sequence
   *   than the one named.
   */
  cancel(id: string, parentId: string | null = null): void {
    const record = this.find(id);
    const { job } = record;
    if (job.parentId !== parentId) {
      const message = `Job ${id} is part of sequence ${job.parentId} and cannot be cancelled on its own`;
      throw codedError(HttpStatus.CONFLICT, 'JOB_NOT_CANCELLABLE', message);
    }
    if (job.status !== 'queued') throw notCancellable(id, job.status);
    this.finish(record, 'cancelled', 'CANCELLED');
  }

  /** Fails every unfinished job as `SHUTDOWN`, clears all timers and completes `changes$`. */
  onModuleDestroy(): void {
    this.closing = true;
    this.subscriptions.unsubscribe();
    for (const lane of this.lanes.values()) clearTimeout(lane.hold?.timer);
    for (const record of this.jobs.values()) {
      const { status } = record.job;
      if (status === 'queued' || status === 'running') {
        this.finish(record, 'failed', 'SHUTDOWN', { outcomeUnknown: status === 'running' });
      }
    }
    for (const record of this.jobs.values()) clearTimeout(record.timer);
    this.jobs.clear();
    this.lanes.clear();
    this.changes.complete();
  }

  /**
   * Finds a job's record.
   *
   * @param id Job ID.
   * @returns The record.
   * @throws {NotFoundException} If there is none.
   */
  private find(id: string): JobRecord {
    const record = this.jobs.get(id);
    if (!record) throw new NotFoundException(`Job ${id} not found`);
    return record;
  }

  /**
   * Finds a node's lane, creating it on first use.
   *
   * @param nodeId Node ID.
   * @returns The lane.
   */
  private lane(nodeId: string): Lane {
    let lane = this.lanes.get(nodeId);
    if (!lane) {
      lane = { waiting: [], running: null, hold: null };
      this.lanes.set(nodeId, lane);
    }
    return lane;
  }

  /**
   * Sends the next waiting job if the node is free, failing those that may no longer be sent. It is
   * synchronous, so nothing can change between the last check and the publish.
   *
   * @param lane The node's lane.
   */
  private drain(lane: Lane): void {
    while (!this.closing && !lane.running && !lane.hold && this.mqtt.connected) {
      const record = lane.waiting.shift();
      const request = record?.request;
      if (!record || !request) return;
      clearTimeout(record.timer);
      const refusal = this.refusal(record, request);
      // The check itself may have ended the job.
      if (record.job.status !== 'queued') continue;
      if (refusal !== null) this.finish(record, 'failed', refusal);
      else this.dispatch(lane, record, request);
    }
  }

  /**
   * Decides whether a job whose turn has come may still be sent.
   *
   * @param record The job.
   * @param request What was submitted.
   * @returns The error code to fail it with, or null to send it.
   */
  private refusal(record: JobRecord, request: SubmitRequest): string | null {
    if (Date.now() >= record.expiresAt) return 'EXPIRED';
    try {
      return request.beforeDispatch?.() ?? null;
    } catch (e) {
      this.logger.error(`Dispatch check of job ${record.job.id} failed: ${errorMessage(e)}`);
      return 'DISPATCH_CHECK_FAILED';
    }
  }

  /**
   * Publishes a job and starts its deadline.
   *
   * @param lane The node's lane.
   * @param record The job.
   * @param request What was submitted.
   */
  private dispatch(lane: Lane, record: JobRecord, request: SubmitRequest): void {
    const { job } = record;
    const timeoutMs = executionTimeoutMs(request.command);
    lane.running = record;
    job.status = 'running';
    job.startedAt = new Date();
    record.deadlineAt = Date.now() + timeoutMs;
    record.timer = setTimeout(() => {
      this.finish(record, 'timed_out', 'NO_REPLY', { outcomeUnknown: true });
      this.drain(lane);
    }, timeoutMs);
    this.emit(record);
    void this.mqtt
      .publishCommand(job.nodeId, serializeCommand(job.id, request.command))
      .catch((e: unknown) => this.publishFailed(lane, record, e));
    try {
      request.onDispatch?.(snapshot(job));
    } catch (e) {
      this.logger.error(`onDispatch of job ${job.id} failed: ${errorMessage(e)}`);
    }
  }

  /**
   * Fails a job whose publish did not go through, unless it has ended meanwhile.
   *
   * @param lane The node's lane.
   * @param record The job.
   * @param error Why the publish failed.
   */
  private publishFailed(lane: Lane, record: JobRecord, error: unknown): void {
    if (record.job.status !== 'running') return;
    this.logger.warn(`Publishing job ${record.job.id} failed: ${errorMessage(error)}`);
    // Part of it may have reached the node all the same.
    this.finish(record, 'failed', 'PUBLISH_FAILED', { outcomeUnknown: true });
    this.drain(lane);
  }

  /**
   * Ends the running job its node answers, or the hold left by a lost one. Other replies are
   * logged and ignored.
   *
   * @param reply The node's reply.
   */
  private onReply(reply: NodeReply): void {
    const lane = this.lanes.get(reply.nodeId);
    if (lane?.hold?.wireId === reply.id) {
      // The lost job is over on the node; it stays failed here.
      clearTimeout(lane.hold.timer);
      lane.hold = null;
      this.drain(lane);
      return;
    }
    const record = lane?.running;
    if (!lane || record?.job.id !== reply.id) {
      this.logger.warn(`Ignored reply from ${reply.nodeId} to a job it is not running`);
      return;
    }
    if (!ACCEPTED_RESULTS[record.job.type].includes(reply.result)) {
      this.logger.warn(`Ignored "${reply.result}" reply to ${record.job.type} job ${reply.id}`);
      return;
    }
    // Before `finish`, so that nothing it sets off can reach the node during the pause.
    if (reply.result === 'busy') this.hold(lane, null, BUSY_PAUSE_MS);
    const errorCode = REPLY_ERRORS[reply.result];
    this.finish(record, errorCode === null ? 'completed' : 'failed', errorCode, {
      reason: reply.result === 'failed' || reply.result === 'invalid' ? reply.reason : null,
      signal: reply.result === 'learned' ? reply.signal : null,
    });
    this.drain(lane);
  }

  /**
   * Fails the jobs of a node that went offline. A running one may still be executing, so the node
   * gets nothing else until that job's deadline or its late reply.
   *
   * @param status The node's new state.
   */
  private onStatus({ id, online }: NodeStatus): void {
    const lane = this.lanes.get(id);
    if (online || !lane) return;
    const code = this.mqtt.connected ? 'NODE_OFFLINE' : 'MQTT_DISCONNECTED';
    // `finish` replaces the array instead of changing it, so none is skipped.
    for (const record of lane.waiting) this.finish(record, 'failed', code);
    const { running } = lane;
    if (!running) return;
    this.hold(lane, running.job.id, Math.max(0, running.deadlineAt - Date.now()));
    this.finish(running, 'failed', 'CONNECTION_LOST', { outcomeUnknown: true });
  }

  /**
   * Keeps a node's next job back for a while, replacing any earlier hold.
   *
   * @param lane The node's lane.
   * @param wireId Job whose late reply ends the hold early, or null.
   * @param ms How long.
   */
  private hold(lane: Lane, wireId: string | null, ms: number): void {
    clearTimeout(lane.hold?.timer);
    const timer = setTimeout(() => {
      lane.hold = null;
      this.drain(lane);
    }, ms);
    lane.hold = { wireId, timer };
  }

  /**
   * Cancels the waiting jobs that use any of the resources.
   *
   * @param keys Resource keys.
   * @returns How many were cancelled.
   */
  private invalidate(keys: readonly string[]): number {
    const stale = [...this.jobs.values()].filter(
      ({ job, request }) =>
        job.status === 'queued' && request?.resources?.some((key) => keys.includes(key)),
    );
    for (const record of stale) this.finish(record, 'cancelled', 'INVALIDATED');
    return stale.length;
  }

  /**
   * Ends a job: takes it off its lane, starts its retention, announces it and resolves its
   * outcome. It never sends the next one; the caller does.
   *
   * @param record The job.
   * @param status Its final status.
   * @param errorCode Why it did not complete, or null.
   * @param ending Further details.
   */
  private finish(
    record: JobRecord,
    status: JobStatus,
    errorCode: string | null,
    { reason = null, outcomeUnknown = false, signal = null }: Ending = {},
  ): void {
    const { job } = record;
    clearTimeout(record.timer);
    const lane = this.lane(job.nodeId);
    if (lane.running === record) lane.running = null;
    else lane.waiting = lane.waiting.filter((other) => other !== record);
    job.status = status;
    job.errorCode = errorCode;
    job.reason = reason;
    job.outcomeUnknown = outcomeUnknown;
    job.finishedAt = new Date();
    record.request = null;
    if (!this.closing) {
      record.timer = setTimeout(() => this.jobs.delete(job.id), this.config.jobRetentionMs);
    }
    this.emit(record);
    record.resolve({ job: snapshot(job), signal });
  }

  /**
   * Announces a job's current state on `changes$`.
   *
   * @param record The job.
   */
  private emit(record: JobRecord): void {
    this.changes.next(snapshot(record.job));
  }
}

/**
 * Builds the refusal to cancel a job or sequence that is past waiting.
 *
 * @param id Its ID.
 * @param status Its status.
 * @returns The exception to throw: 409 `JOB_NOT_CANCELLABLE`.
 */
export function notCancellable(id: string, status: JobStatus): HttpException {
  const message = `Job ${id} is ${status}; only queued jobs can be cancelled`;
  return codedError(HttpStatus.CONFLICT, 'JOB_NOT_CANCELLABLE', message);
}

/**
 * Copies a job, so that what was handed out does not change later.
 *
 * @param job The live job.
 * @returns The copy.
 */
function snapshot(job: Job): Job {
  return Object.assign(new Job(), job);
}
