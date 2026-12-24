import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Subject } from 'rxjs';
import { AppConfig } from '../config.js';
import { CodedError } from '../http/error-response.js';
import type { JobStatus } from './job.js';
import { SequenceGroup, SequenceJob, type Job } from './jobs.dto.js';
import {
  JobsService,
  notCancellable,
  type SubmitRequest,
  type SubmittedJob,
} from './jobs.service.js';

/** One job of a sequence, ready to submit. */
export interface SequenceGroupRequest extends Omit<SubmitRequest, 'parentId' | 'onDispatch'> {
  /** How long to wait before submitting it, from the end of the group before it. */
  waitMs: number;
  /** Position in the request of its first button. */
  firstStep: number;
  /** Position in the request of its last button. */
  lastStep: number;
}

/** The jobs of a sequence, in the order to run them. */
export interface SequenceRequest {
  groups: readonly SequenceGroupRequest[];
  /** How long the sequence stays unfinished after its last group. */
  trailingDelayMs: number;
}

/** A sequence with what is needed to run it. */
interface SequenceRecord {
  readonly sequence: SequenceJob;
  /** Dropped when the sequence ends, as the commands hold signals. */
  request: SequenceRequest | null;
  /** The running delay while unfinished, then the retention. */
  timer?: NodeJS.Timeout;
}

/**
 * Runs sequences of jobs, in memory: each group is submitted once the one before it completed, and
 * the first one that does not complete ends the sequence. No group is submitted twice.
 */
@Injectable()
export class SequencesService implements OnModuleDestroy {
  /** Unfinished sequences, and finished ones until their retention ends. */
  private readonly records = new Map<string, SequenceRecord>();
  private readonly changes = new Subject<SequenceJob>();
  /** A snapshot of a sequence on every change of it or of one of its groups. */
  readonly changes$ = this.changes.asObservable();

  /**
   * Takes the services.
   *
   * @param config Retention.
   * @param jobs Runs the groups.
   */
  constructor(
    private readonly config: AppConfig,
    private readonly jobs: JobsService,
  ) {}

  /**
   * Accepts a sequence and submits its first group, after its delay if it has one.
   *
   * @param request The groups, at least one.
   * @returns The new sequence.
   * @throws As {@link JobsService.submit} for a first group without a delay; there is no sequence
   *   then.
   */
  start(request: SequenceRequest): SequenceJob {
    const sequence: SequenceJob = {
      id: randomUUID(),
      nodeId: null,
      type: 'sequence',
      parentId: null,
      status: 'queued',
      errorCode: null,
      reason: null,
      outcomeUnknown: false,
      createdAt: new Date(),
      startedAt: null,
      finishedAt: null,
      groups: request.groups.map(({ nodeId, firstStep, lastStep }, index) => ({
        index,
        nodeId,
        jobId: null,
        status: 'pending',
        errorCode: null,
        firstStep,
        lastStep,
      })),
    };
    const record: SequenceRecord = { sequence, request };
    this.proceed(record, 0);
    this.records.set(sequence.id, record);
    this.emit(record);
    return snapshot(sequence);
  }

  /**
   * Looks a sequence up.
   *
   * @param id Sequence ID.
   * @returns A snapshot, or undefined for an unknown ID or a sequence past its retention.
   */
  find(id: string): SequenceJob | undefined {
    const record = this.records.get(id);
    return record && snapshot(record.sequence);
  }

  /**
   * Cancels a sequence none of which has been sent yet, along with its waiting job.
   *
   * @param id Sequence ID.
   * @returns False if there is no sequence with this ID.
   * @throws 409 `JOB_NOT_CANCELLABLE` if it is running or finished, or if its job has just ended.
   */
  cancel(id: string): boolean {
    const record = this.records.get(id);
    if (!record) return false;
    const { status, groups } = record.sequence;
    if (status !== 'queued') throw notCancellable(id, status);
    const waiting = groups[0]?.jobId;
    if (waiting) this.jobs.cancel(waiting, id);
    this.finish(record, 'cancelled', { errorCode: 'CANCELLED' });
    return true;
  }

  /** Forgets every sequence, clears all timers and completes `changes$`. */
  onModuleDestroy(): void {
    for (const record of this.records.values()) clearTimeout(record.timer);
    this.records.clear();
    this.changes.complete();
  }

  /**
   * Takes the next step of a sequence once its delay is over: submits a group, or completes the
   * sequence if there is none left.
   *
   * @param record The sequence.
   * @param index The next group.
   * @throws The refusal of an immediate first group, as {@link SequencesService.start} does.
   */
  private proceed(record: SequenceRecord, index: number): void {
    const { request } = record;
    if (!request) return;
    const due = request.groups[index];
    const group = record.sequence.groups[index];
    const next =
      due && group ? () => this.submit(record, group, due) : () => this.finish(record, 'completed');
    const delayMs = due ? due.waitMs : request.trailingDelayMs;
    if (delayMs === 0) next();
    else record.timer = setTimeout(next, delayMs);
  }

  /**
   * Submits one group and follows its job. A refusal fails the sequence.
   *
   * @param record The sequence.
   * @param group The group, as the sequence shows it.
   * @param request What to submit.
   * @throws The refusal, if the sequence has not been accepted yet.
   */
  private submit(
    record: SequenceRecord,
    group: SequenceGroup,
    request: SequenceGroupRequest,
  ): void {
    const { sequence } = record;
    let submitted: SubmittedJob;
    try {
      submitted = this.jobs.submit({
        ...request,
        parentId: sequence.id,
        onDispatch: ({ id, startedAt }) => {
          group.jobId = id;
          group.status = 'running';
          sequence.status = 'running';
          sequence.startedAt ??= startedAt;
          this.emit(record);
        },
      });
    } catch (e) {
      if (!(e instanceof CodedError) || !this.records.has(sequence.id)) throw e;
      group.status = 'failed';
      group.errorCode = e.code;
      this.finish(record, 'failed', { errorCode: e.code });
      return;
    }
    const { job, outcome } = submitted;
    if (group.status === 'pending') {
      group.jobId = job.id;
      group.status = 'queued';
      this.emit(record);
    }
    void outcome.then((result) => this.groupEnded(record, group, result.job));
  }

  /**
   * Goes on after a completed job, and ends the sequence the way any other job ended.
   *
   * @param record The sequence.
   * @param group The job's group.
   * @param job The ended job.
   */
  private groupEnded(record: SequenceRecord, group: SequenceGroup, job: Job): void {
    // Cancelled or shut down meanwhile.
    if (!record.request || !this.records.has(record.sequence.id)) return;
    group.status = job.status;
    group.errorCode = job.errorCode;
    if (job.status !== 'completed') {
      this.finish(record, job.status, job);
      return;
    }
    this.emit(record);
    this.proceed(record, group.index + 1);
  }

  /**
   * Ends a sequence: skips what was not sent, starts its retention and announces it.
   *
   * @param record The sequence.
   * @param status Its final status.
   * @param ending Why it did not complete, as on a job.
   */
  private finish(
    record: SequenceRecord,
    status: JobStatus,
    {
      errorCode = null,
      reason = null,
      outcomeUnknown = false,
    }: Partial<Pick<Job, 'errorCode' | 'reason' | 'outcomeUnknown'>> = {},
  ): void {
    const { sequence } = record;
    clearTimeout(record.timer);
    for (const group of sequence.groups) {
      if (group.status === 'pending' || group.status === 'queued') group.status = 'skipped';
    }
    sequence.status = status;
    sequence.errorCode = errorCode;
    sequence.reason = reason;
    sequence.outcomeUnknown = outcomeUnknown;
    sequence.finishedAt = new Date();
    record.request = null;
    record.timer = setTimeout(() => this.records.delete(sequence.id), this.config.jobRetentionMs);
    this.emit(record);
  }

  /**
   * Announces a sequence's current state on `changes$`, unless it is not accepted yet.
   *
   * @param record The sequence.
   */
  private emit(record: SequenceRecord): void {
    if (this.records.has(record.sequence.id)) this.changes.next(snapshot(record.sequence));
  }
}

/**
 * Copies a sequence and its groups, so that what was handed out does not change later.
 *
 * @param sequence The live sequence.
 * @returns The copy.
 */
function snapshot(sequence: SequenceJob): SequenceJob {
  const groups = sequence.groups.map((group) => Object.assign(new SequenceGroup(), group));
  return Object.assign(new SequenceJob(), sequence, { groups });
}
