import { randomUUID } from 'node:crypto';
import { Logger, NotFoundException } from '@nestjs/common';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config.js';
import type { Command } from '../src/jobs/job.js';
import { JobInvalidation } from '../src/jobs/job-invalidation.service.js';
import type { Job, SequenceJob } from '../src/jobs/jobs.dto.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import {
  SequencesService,
  type SequenceGroupRequest,
  type SequenceRequest,
} from '../src/jobs/sequences.service.js';
import { FakePresence, FakeTransport, httpError, testConfig } from './helpers.js';

const A = 'esp-a1b2c3';
const B = 'esp-000001';
const T0 = new Date('2026-12-24T10:00:00Z');
/** One code: its execution deadline is 6 s. */
const SEND: Command = {
  type: 'send',
  steps: [{ ir: { kind: 'code', protocol: 'NEC', value: '0x8E700FF', bits: 32 } }],
};
/** The default `JOB_RETENTION_MS`. */
const RETENTION = 600_000;

let transport: FakeTransport;
let presence: FakePresence;
let invalidation: JobInvalidation;
let jobs: JobsService;
let sequences: SequencesService;
/** Every sequence event, in order. */
let events: SequenceJob[];
/** Every job event, in order. */
let jobChanges: Job[];

/**
 * (Re)creates the two services on the current fakes, collecting their events.
 *
 * @param overrides Settings to replace.
 */
function createServices(overrides: Partial<AppConfig> = {}): void {
  sequences?.onModuleDestroy();
  jobs?.onModuleDestroy();
  const config = testConfig(overrides);
  invalidation = new JobInvalidation();
  jobs = new JobsService(config, transport, presence, invalidation);
  sequences = new SequencesService(config, jobs);
  events = [];
  jobChanges = [];
  sequences.changes$.subscribe((sequence) => events.push(sequence));
  jobs.changes$.subscribe((job) => jobChanges.push(job));
}

/**
 * Writes one group by hand: a one-code send that covers one step.
 *
 * @param nodeId Its node.
 * @param step Its position in the request.
 * @param extra Parts to replace, such as `waitMs`.
 * @returns The group.
 */
function group(
  nodeId: string,
  step: number,
  extra: Partial<SequenceGroupRequest> = {},
): SequenceGroupRequest {
  return { nodeId, command: SEND, waitMs: 0, firstStep: step, lastStep: step, ...extra };
}

/**
 * Starts a sequence.
 *
 * @param groups Its groups, in order.
 * @param trailingDelayMs Delay after the last one.
 * @returns The new sequence.
 */
const start = (groups: SequenceRequest['groups'], trailingDelayMs = 0) =>
  sequences.start({ groups, trailingDelayMs });

/**
 * Reads a sequence that must exist.
 *
 * @param id Sequence ID.
 * @returns Its snapshot.
 * @throws If it is unknown.
 */
function get(id: string): SequenceJob {
  const sequence = sequences.find(id);
  if (!sequence) throw new Error(`no sequence ${id}`);
  return sequence;
}

/**
 * Writes a sequence's status and those of its groups on one line.
 *
 * @param sequence The sequence.
 * @returns Such as `running: completed, pending`.
 */
const summary = (sequence: SequenceJob) =>
  `${sequence.status}: ${sequence.groups.map(({ status }) => status).join(', ')}`;

/**
 * Reads the job of a group.
 *
 * @param id Sequence ID.
 * @param index Group index.
 * @returns The job ID.
 * @throws If the group has none yet.
 */
function child(id: string, index: number): string {
  const jobId = get(id).groups[index]?.jobId;
  if (!jobId) throw new Error(`group ${index} has no job: ${summary(get(id))}`);
  return jobId;
}

/**
 * Lists the job IDs published so far.
 *
 * @returns The IDs, in publish order.
 */
const published = () => transport.published.map((sent) => String(sent.command.id));

/**
 * Lists the nodes published to so far.
 *
 * @returns The node IDs, in publish order.
 */
const publishedTo = () => transport.published.map((sent) => sent.nodeId);

/**
 * Advances the fake clock.
 *
 * @param ms How far.
 * @returns Resolves once the due timers ran.
 */
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/**
 * Runs what is queued on the microtask queue, such as outcome handlers.
 *
 * @returns Resolves once it ran.
 */
const flush = () => advance(0);

/**
 * Delivers the reply of a job's node and lets the outcome handlers run.
 *
 * @param jobId The job it answers.
 * @param body The rest of the reply.
 * @returns Resolves once handled.
 * @throws If the job is unknown.
 */
async function reply(jobId: string, body: Record<string, unknown>): Promise<void> {
  transport.reply(jobs.get(jobId).nodeId, { id: jobId, ...body });
  await flush();
}

/**
 * Lets a node report success.
 *
 * @param jobId The job.
 * @returns Resolves once handled.
 */
const done = (jobId: string) => reply(jobId, { result: 'done' });

/**
 * Submits an unrelated send that keeps a node busy until it is answered.
 *
 * @param nodeId The node.
 * @returns Its job ID.
 */
const occupy = (nodeId: string) => jobs.submit({ nodeId, command: SEND }).job.id;

beforeAll(() => Logger.overrideLogger(false));
beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  transport = new FakeTransport();
  presence = new FakePresence();
  presence.set(A, true);
  presence.set(B, true);
  createServices();
});
afterEach(() => {
  sequences?.onModuleDestroy();
  jobs?.onModuleDestroy();
  vi.useRealTimers();
});

describe('running the groups', () => {
  it('announces every change of the sequence and its groups, each as a snapshot', async () => {
    const blocker = occupy(A);
    const accepted = start([
      group(A, 0, { lastStep: 2 }),
      group(B, 4, { firstStep: 4 }),
      group(A, 5),
    ]);
    const { id } = accepted;
    const second = occupy(B);
    await advance(1000);
    await done(blocker);
    await done(child(id, 0));
    await done(second);
    await done(child(id, 1));
    await done(child(id, 2));

    expect(events.map(summary)).toEqual([
      'queued: queued, pending, pending',
      'running: running, pending, pending',
      'running: completed, pending, pending',
      'running: completed, queued, pending',
      'running: completed, running, pending',
      'running: completed, completed, pending',
      'running: completed, completed, running',
      'running: completed, completed, completed',
      'completed: completed, completed, completed',
    ]);
    expect(summary(accepted)).toBe('queued: queued, pending, pending');
    expect(published()).toEqual([blocker, second, child(id, 0), child(id, 1), child(id, 2)]);
    expect(publishedTo()).toEqual([A, B, A, B, A]);
  });

  it('returns exactly the sequence job, keeping the commands out of it', async () => {
    const accepted = start([group(A, 0, { lastStep: 2 }), group(B, 4)]);
    const body = {
      id: accepted.id,
      nodeId: null,
      type: 'sequence',
      parentId: null,
      status: 'running',
      errorCode: null,
      reason: null,
      outcomeUnknown: false,
      createdAt: T0,
      startedAt: T0,
      finishedAt: null,
      groups: [
        {
          index: 0,
          nodeId: A,
          jobId: child(accepted.id, 0),
          status: 'running',
          errorCode: null,
          firstStep: 0,
          lastStep: 2,
        },
        {
          index: 1,
          nodeId: B,
          jobId: null,
          status: 'pending',
          errorCode: null,
          firstStep: 4,
          lastStep: 4,
        },
      ],
    };

    expect(accepted).toEqual(body);
    expect(get(accepted.id)).toEqual(body);
    expect(events).toEqual([body]);
    expect(jobs.get(child(accepted.id, 0))).toMatchObject({ type: 'send', parentId: accepted.id });
    await advance(100);
    await done(child(accepted.id, 0));
    await done(child(accepted.id, 1));
    expect(get(accepted.id)).toMatchObject({
      status: 'completed',
      startedAt: T0,
      finishedAt: new Date(T0.getTime() + 100),
    });
    expect(jobs.get(child(accepted.id, 1)).parentId).toBe(accepted.id);
    expect(JSON.stringify(events)).not.toContain('0x8E700FF');
    expect(JSON.stringify(events)).not.toContain('"steps"');
  });

  it('sends nothing to B until 3000 ms after A reported done', async () => {
    const { id } = start([group(A, 0), group(B, 2, { waitMs: 3000 })]);
    await advance(4000); // the delay must not count from the dispatch of the first group
    expect(publishedTo()).toEqual([A]);
    await done(child(id, 0));
    expect(summary(get(id))).toBe('running: completed, pending');

    await advance(2999);
    expect(publishedTo()).toEqual([A]);

    await advance(1);
    expect(publishedTo()).toEqual([A, B]);
    expect(summary(get(id))).toBe('running: completed, running');
  });

  it('lets a job already waiting for the node go before a later group', async () => {
    const { id } = start([group(A, 0), group(B, 1), group(A, 2)]);
    const unrelated = occupy(A);
    const first = child(id, 0);

    await done(first);
    await done(child(id, 1));

    expect(summary(get(id))).toBe('running: completed, completed, queued');
    expect(published()).toEqual([first, unrelated, child(id, 1)]);
    await done(unrelated);
    expect(published()).toEqual([first, unrelated, child(id, 1), child(id, 2)]);
    await done(child(id, 2));
    expect(get(id).status).toBe('completed');
  });

  it('runs two sequences at once that cross between the nodes, each group once', async () => {
    const one = start([group(A, 0), group(B, 1)]).id;
    const two = start([group(B, 0), group(A, 1)]).id;
    expect(publishedTo()).toEqual([A, B]);

    await done(child(one, 0));
    expect(summary(get(one))).toBe('running: completed, queued');
    await done(child(two, 0));
    await done(child(one, 1));
    await done(child(two, 1));

    expect([get(one).status, get(two).status]).toEqual(['completed', 'completed']);
    expect(published().toSorted()).toEqual(
      [child(one, 0), child(one, 1), child(two, 0), child(two, 1)].toSorted(),
    );
  });
});

describe('a leading delay', () => {
  it('keeps the sequence queued and the node free until it is over', async () => {
    const { id } = start([group(A, 1, { waitMs: 5000 })]);
    const queued = { status: 'queued', startedAt: null, groups: [{ status: 'pending' }] };
    expect(get(id)).toMatchObject(queued);
    expect(events.map(summary)).toEqual(['queued: pending']);
    expect(jobChanges).toEqual([]);
    const other = occupy(A);
    await done(other);

    await advance(4999);
    expect(published()).toEqual([other]);
    expect(get(id)).toMatchObject(queued);
    await advance(1);

    expect(published()).toEqual([other, child(id, 0)]);
    expect(get(id)).toMatchObject({
      status: 'running',
      startedAt: new Date(T0.getTime() + 5000),
    });
  });

  it('stays queued while its first group then waits for the node', async () => {
    const { id } = start([group(A, 1, { waitMs: 5000 })]);
    await advance(4000);
    const other = occupy(A);
    await advance(1000);

    expect(get(id)).toMatchObject({ status: 'queued', startedAt: null });
    expect(summary(get(id))).toBe('queued: queued');
    expect(jobs.get(child(id, 0))).toMatchObject({ status: 'queued', parentId: id });
    await advance(100);
    await done(other);
    expect(get(id)).toMatchObject({
      status: 'running',
      startedAt: new Date(T0.getTime() + 5100),
    });
    expect(summary(events.at(-1) ?? get(id))).toBe('running: running');
  });
});

describe('a trailing delay', () => {
  it.each<[string, () => unknown]>([
    ['nothing happens', () => undefined],
    ['its node goes offline', () => presence.set(A, false)],
    [
      'the broker drops',
      () => {
        transport.connected = false;
        presence.set(A, false);
      },
    ],
  ])('keeps the sequence running, not the node, while %s', async (_what, disturb) => {
    const { id } = start([group(A, 0)], 5000);
    await advance(100);
    await done(child(id, 0));
    expect(summary(get(id))).toBe('running: completed');
    const other = occupy(A);
    expect(jobs.get(other).status).toBe('running');
    await done(other);

    disturb();
    await advance(4999);
    expect(get(id)).toMatchObject({ status: 'running', finishedAt: null });
    await advance(1);

    expect(get(id)).toMatchObject({
      status: 'completed',
      errorCode: null,
      finishedAt: new Date(T0.getTime() + 5100),
    });
    expect(events.at(-1)).toEqual(get(id));
    expect(published()).toEqual([child(id, 0), other]);
  });
});

/** A way for the second group's job to end without completing. */
interface Failure {
  name: string;
  /** Whether the job has to wait behind another one on B. */
  waits?: boolean;
  /** Extra parts of the second group. */
  extra?: Partial<SequenceGroupRequest>;
  config?: Partial<AppConfig>;
  /** Ends the job. */
  end: (jobId: string) => unknown;
  status: string;
  errorCode: string;
  reason?: string;
  outcomeUnknown?: boolean;
}

const FAILURES: Failure[] = [
  {
    name: 'failed',
    end: (jobId) => reply(jobId, { result: 'failed', reason: 'send_failed' }),
    status: 'failed',
    errorCode: 'COMMAND_FAILED',
    reason: 'send_failed',
  },
  {
    name: 'invalid',
    end: (jobId) => reply(jobId, { result: 'invalid', reason: 'unknown_protocol' }),
    status: 'failed',
    errorCode: 'COMMAND_INVALID',
    reason: 'unknown_protocol',
  },
  {
    name: 'busy',
    end: (jobId) => reply(jobId, { result: 'busy' }),
    status: 'failed',
    errorCode: 'NODE_BUSY',
  },
  {
    name: 'left without a reply',
    end: () => advance(6000),
    status: 'timed_out',
    errorCode: 'NO_REPLY',
    outcomeUnknown: true,
  },
  {
    name: 'cut off by its node going offline',
    end: () => presence.set(B, false),
    status: 'failed',
    errorCode: 'CONNECTION_LOST',
    outcomeUnknown: true,
  },
  {
    name: 'not written to the broker',
    end: () => transport.published.at(-1)?.reject(new Error('write failed')),
    status: 'failed',
    errorCode: 'PUBLISH_FAILED',
    outcomeUnknown: true,
  },
  {
    name: 'expired in the queue',
    waits: true,
    config: { jobMaxWaitMs: 1000 },
    end: () => advance(1000),
    status: 'failed',
    errorCode: 'EXPIRED',
  },
  {
    name: 'invalidated in the queue',
    waits: true,
    extra: { resources: ['button:2'] },
    end: () => invalidation.invalidate(['button:2']),
    status: 'cancelled',
    errorCode: 'INVALIDATED',
  },
  {
    name: 'dropped with its offline node',
    waits: true,
    end: () => presence.set(B, false),
    status: 'failed',
    errorCode: 'NODE_OFFLINE',
  },
  {
    name: 'dropped with the lost broker',
    waits: true,
    end: () => {
      transport.connected = false;
      presence.set(B, false);
    },
    status: 'failed',
    errorCode: 'MQTT_DISCONNECTED',
  },
  {
    name: 'refused by its dispatch check',
    extra: { beforeDispatch: () => 'ROUTE_CHANGED' },
    end: () => undefined,
    status: 'failed',
    errorCode: 'ROUTE_CHANGED',
  },
];

describe('a group that does not complete', () => {
  it.each(FAILURES)('stops the sequence when its job is $name', async (failure) => {
    createServices(failure.config);
    const { id } = start([group(A, 0), group(B, 1, failure.extra), group(A, 2)]);
    const first = child(id, 0);
    const blocker = failure.waits ? [occupy(B)] : [];
    await done(first);
    const second = child(id, 1);
    // A refused job and a waiting one are never published.
    const sent = failure.waits ? blocker : failure.extra ? [] : [second];

    await failure.end(second);
    await flush();

    const ending = {
      status: failure.status,
      errorCode: failure.errorCode,
      reason: failure.reason ?? null,
      outcomeUnknown: failure.outcomeUnknown ?? false,
    };
    expect(get(id)).toMatchObject({ ...ending, startedAt: T0, finishedAt: expect.any(Date) });
    expect(get(id).groups).toMatchObject([
      { jobId: first, status: 'completed', errorCode: null },
      { jobId: second, status: failure.status, errorCode: failure.errorCode },
      { jobId: null, status: 'skipped', errorCode: null },
    ]);
    expect(events.at(-1)).toEqual(get(id));
    const announced = events.length;

    transport.connected = true;
    presence.set(B, true);
    await advance(60_000);

    expect(published()).toEqual([first, ...sent]);
    expect(events).toHaveLength(announced);
  });

  it.each([0, 2])('skips exactly the groups after group %i when it fails', async (failing) => {
    const { id } = start([group(A, 0), group(B, 1), group(A, 2)]);
    for (let index = 0; index < failing; index++) await done(child(id, index));

    await reply(child(id, failing), { result: 'failed', reason: 'send_failed' });
    await advance(60_000);

    const expected = ['completed', 'completed', 'completed'].map((status, index) => {
      if (index === failing) return 'failed';
      return index < failing ? status : 'skipped';
    });
    expect(summary(get(id))).toBe(`failed: ${expected.join(', ')}`);
    expect(published()).toHaveLength(failing + 1);
  });

  it('ends the sequence when the recheck refuses its first group inside start', async () => {
    const { id } = start([group(A, 0, { beforeDispatch: () => 'ROUTE_CHANGED' }), group(B, 1)]);
    await flush();

    expect(get(id)).toMatchObject({
      status: 'failed',
      errorCode: 'ROUTE_CHANGED',
      startedAt: null,
    });
    expect(summary(get(id))).toBe('failed: failed, skipped');
    expect(events.at(-1)).toEqual(get(id));
    expect(published()).toEqual([]);
  });
});

/** A way for `submit` to refuse a job for node B. */
interface Refusal {
  code: string;
  config?: Partial<AppConfig>;
  /** Makes it refuse; returns the jobs it added to B. */
  refuse: () => string[];
}

const REFUSALS: Refusal[] = [
  {
    code: 'NODE_OFFLINE',
    refuse: () => {
      presence.set(B, false);
      return [];
    },
  },
  {
    code: 'MQTT_DISCONNECTED',
    refuse: () => {
      transport.connected = false;
      return [];
    },
  },
  {
    code: 'QUEUE_FULL',
    config: { jobQueueCapacity: 1 },
    refuse: () => [occupy(B), occupy(B)],
  },
];

describe('a group that is refused when it is due', () => {
  it.each(REFUSALS)('fails the sequence with $code and resumes nothing', async (refusal) => {
    createServices(refusal.config);
    const { id } = start([group(A, 0), group(B, 2, { waitMs: 3000 }), group(A, 3)]);
    const first = child(id, 0);
    await done(first);
    const blockers = refusal.refuse();

    await advance(3000);

    const failed = {
      status: 'failed',
      errorCode: refusal.code,
      reason: null,
      outcomeUnknown: false,
    };
    expect(get(id)).toMatchObject({ ...failed, startedAt: T0 });
    expect(get(id).groups).toMatchObject([
      { status: 'completed' },
      { jobId: null, status: 'failed', errorCode: refusal.code },
      { jobId: null, status: 'skipped', errorCode: null },
    ]);
    expect(events.at(-1)).toEqual(get(id));
    presence.set(B, true);
    transport.connected = true;
    await advance(60_000);
    expect(published()).toEqual([first, ...blockers]);
  });

  it.each(REFUSALS)('fails it with $code after a leading delay, too', async (refusal) => {
    createServices(refusal.config);
    const { id } = start([group(B, 1, { waitMs: 3000 }), group(A, 2)]);
    const blockers = refusal.refuse();

    await advance(3000);

    expect(get(id)).toMatchObject({ status: 'failed', errorCode: refusal.code, startedAt: null });
    expect(get(id).groups).toMatchObject([
      { jobId: null, status: 'failed', errorCode: refusal.code },
      { jobId: null, status: 'skipped' },
    ]);
    expect(events.at(-1)).toEqual(get(id));
    presence.set(B, true);
    transport.connected = true;
    await advance(60_000);
    expect(published()).toEqual(blockers);
  });

  it.each(REFUSALS)(
    'throws $code from start without a leading delay, keeping no record, event or timer',
    (refusal) => {
      createServices(refusal.config);
      const blockers = refusal.refuse();
      const timers = vi.getTimerCount();
      const announced = jobChanges.length;

      const error = httpError(() => start([group(B, 0), group(A, 1)]));

      expect(error.body).toMatchObject({ code: refusal.code });
      expect(error.status).toBe(refusal.code === 'QUEUE_FULL' ? 429 : 409);
      expect(events).toEqual([]);
      expect(jobChanges).toHaveLength(announced);
      expect(vi.getTimerCount()).toBe(timers);
      expect(published()).toEqual(blockers.slice(0, 1));
    },
  );
});

describe('replies that come again or too late', () => {
  it.each<[string, () => Promise<{ id: string; late: string }>]>([
    [
      'a second done for a finished job',
      async () => {
        const { id } = start([group(A, 0), group(B, 1), group(A, 2)]);
        const late = child(id, 0);
        await done(late);
        return { id, late };
      },
    ],
    [
      'a done after NO_REPLY',
      async () => {
        const { id } = start([group(A, 0), group(B, 1)]);
        await advance(6000);
        return { id, late: child(id, 0) };
      },
    ],
    [
      'a done after CONNECTION_LOST',
      async () => {
        const { id } = start([group(A, 0), group(B, 1)]);
        presence.set(A, false);
        presence.set(A, true);
        await flush();
        return { id, late: child(id, 0) };
      },
    ],
  ])('publishes and announces nothing on %s', async (_what, arrange) => {
    const { id, late } = await arrange();
    const before = { published: published(), events: events.length, sequence: get(id) };

    await done(late);

    expect(published()).toEqual(before.published);
    expect(events).toHaveLength(before.events);
    expect(get(id)).toEqual(before.sequence);
  });
});

/** A sequence in some state, and how it goes on. */
interface Arranged {
  id: string;
  status: string;
  /** Lets it end. */
  finish: () => Promise<unknown>;
}

describe('cancelling', () => {
  it('cancels during a leading delay: every group skipped, nothing ever sent', async () => {
    const { id } = start([group(A, 1, { waitMs: 5000 }), group(B, 2)]);
    await advance(1000);

    expect(sequences.cancel(id)).toBe(true);

    expect(get(id)).toMatchObject({
      status: 'cancelled',
      errorCode: 'CANCELLED',
      reason: null,
      outcomeUnknown: false,
      startedAt: null,
      finishedAt: new Date(T0.getTime() + 1000),
    });
    expect(summary(get(id))).toBe('cancelled: skipped, skipped');
    expect(events.map(summary)).toEqual([
      'queued: pending, pending',
      'cancelled: skipped, skipped',
    ]);
    await advance(60_000);
    expect(published()).toEqual([]);
    expect(jobChanges).toEqual([]);
  });

  it('cancels the waiting first group with it and keeps the queue in order', async () => {
    const running = occupy(A);
    const { id } = start([group(A, 0), group(B, 1)]);
    const behind = occupy(A);
    const waiting = child(id, 0);

    expect(sequences.cancel(id)).toBe(true);
    await flush();

    expect(get(id)).toMatchObject({
      status: 'cancelled',
      errorCode: 'CANCELLED',
      startedAt: null,
    });
    expect(summary(get(id))).toBe('cancelled: skipped, skipped');
    expect(jobs.get(waiting)).toMatchObject({ status: 'cancelled', errorCode: 'CANCELLED' });
    expect(events.map(summary)).toEqual(['queued: queued, pending', 'cancelled: skipped, skipped']);
    await done(running);
    await done(behind);
    await advance(60_000);
    expect(published()).toEqual([running, behind]);
  });

  it('refuses when its waiting job ended in the same tick, and reports how that job ended', async () => {
    occupy(A);
    const { id } = start([group(A, 0), group(B, 1)]);
    const waiting = child(id, 0);
    presence.set(A, false); // the job is over; its outcome is still on the way

    const error = httpError(() => sequences.cancel(id));

    expect(error).toMatchObject({
      status: 409,
      body: {
        code: 'JOB_NOT_CANCELLABLE',
        message: `Job ${waiting} is failed; only queued jobs can be cancelled`,
      },
    });
    await flush();
    expect(get(id)).toMatchObject({ status: 'failed', errorCode: 'NODE_OFFLINE' });
    expect(summary(get(id))).toBe('failed: failed, skipped');
  });

  it.each<[string, () => Promise<Arranged>]>([
    [
      'its first group runs',
      async () => {
        const { id } = start([group(A, 0), group(B, 1)]);
        return {
          id,
          status: 'running',
          finish: async () => {
            await done(child(id, 0));
            await done(child(id, 1));
          },
        };
      },
    ],
    [
      'a delay between nodes runs',
      async () => {
        const { id } = start([group(A, 0), group(B, 2, { waitMs: 3000 })]);
        await done(child(id, 0));
        return {
          id,
          status: 'running',
          finish: async () => {
            await advance(3000);
            await done(child(id, 1));
          },
        };
      },
    ],
    [
      'a later group waits for its node',
      async () => {
        const { id } = start([group(A, 0), group(B, 1)]);
        const blocker = occupy(B);
        await done(child(id, 0));
        expect(summary(get(id))).toBe('running: completed, queued');
        return {
          id,
          status: 'running',
          finish: async () => {
            await done(blocker);
            await done(child(id, 1));
          },
        };
      },
    ],
    [
      'a trailing delay runs',
      async () => {
        const { id } = start([group(A, 0)], 3000);
        await done(child(id, 0));
        return { id, status: 'running', finish: () => advance(3000) };
      },
    ],
    [
      'it has completed',
      async () => {
        const { id } = start([group(A, 0)]);
        await done(child(id, 0));
        return { id, status: 'completed', finish: flush };
      },
    ],
    [
      'it has failed',
      async () => {
        const { id } = start([group(A, 0)]);
        await reply(child(id, 0), { result: 'failed', reason: 'send_failed' });
        return { id, status: 'failed', finish: flush };
      },
    ],
    [
      'it was cancelled already',
      async () => {
        const { id } = start([group(A, 1, { waitMs: 100 })]);
        sequences.cancel(id);
        return { id, status: 'cancelled', finish: flush };
      },
    ],
  ])('answers 409 and changes nothing while %s', async (_state, arrange) => {
    const { id, status, finish } = await arrange();
    const before = { sequence: get(id), events: events.length, published: published() };

    expect(httpError(() => sequences.cancel(id))).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        message: `Job ${id} is ${status}; only queued jobs can be cancelled`,
        error: 'Conflict',
        code: 'JOB_NOT_CANCELLABLE',
      },
    });

    expect(get(id)).toEqual(before.sequence);
    expect(events).toHaveLength(before.events);
    expect(published()).toEqual(before.published);
    await finish();
    expect(get(id).status).toBe(status === 'running' ? 'completed' : status);
  });

  it('answers false for an id that is no sequence, leaving that job alone', () => {
    const { id } = start([group(A, 0)]);
    const other = occupy(A);

    for (const unknown of [other, child(id, 0), randomUUID()]) {
      expect(sequences.cancel(unknown)).toBe(false);
    }
    expect(sequences.find(other)).toBeUndefined();
    expect(jobs.get(other).status).toBe('queued');
  });
});

describe('retention', () => {
  it.each<[string, (id: string) => Promise<unknown>]>([
    ['completed', async (id) => done(child(id, 1))],
    ['failed', async (id) => reply(child(id, 1), { result: 'failed', reason: 'send_failed' })],
  ])(
    'still lists a forgotten job in a %s sequence, until the sequence is forgotten too',
    async (status, end) => {
      const { id } = start([group(A, 0), group(B, 2, { waitMs: 5000 })]);
      const first = child(id, 0);
      await done(first);
      await advance(5000);
      await end(id);
      expect(get(id).status).toBe(status);

      await advance(RETENTION - 5000);

      expect(() => jobs.get(first)).toThrow(NotFoundException);
      expect(get(id).groups[0]).toMatchObject({ jobId: first, status: 'completed' });
      await advance(4999);
      expect(sequences.find(id)).toBeDefined();
      await advance(1);
      expect(sequences.find(id)).toBeUndefined();
    },
  );

  it('forgets a cancelled sequence after the retention, leaving no timer', async () => {
    const { id } = start([group(A, 1, { waitMs: 5000 })]);
    sequences.cancel(id);

    await advance(RETENTION - 1);
    expect(sequences.find(id)).toBeDefined();
    await advance(1);

    expect(sequences.find(id)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps an unfinished sequence past the retention time', async () => {
    createServices({ jobRetentionMs: 1000 });
    const { id } = start([group(A, 1, { waitMs: 5000 })]);

    await advance(4000);

    expect(get(id).status).toBe('queued');
  });
});

describe('shutdown', () => {
  it.each<[string, () => unknown]>([
    [
      'the sequence service first',
      () => {
        sequences.onModuleDestroy();
        jobs.onModuleDestroy();
      },
    ],
    [
      'the job service first',
      () => {
        jobs.onModuleDestroy();
        sequences.onModuleDestroy();
      },
    ],
    [
      'the job service first, its outcomes delivered in between',
      async () => {
        jobs.onModuleDestroy();
        await flush();
        sequences.onModuleDestroy();
      },
    ],
  ])('leaves no timer, completes changes$ and sends nothing: %s', async (_order, destroy) => {
    const completed = vi.fn<() => void>();
    sequences.changes$.subscribe({ complete: completed });
    const finished = start([group(A, 0)]).id;
    await done(child(finished, 0)); // a retention timer
    const trailing = start([group(A, 0)], 3000).id;
    await done(child(trailing, 0));
    const between = start([group(A, 0), group(B, 1, { waitMs: 3000 })]).id;
    await done(child(between, 0));
    start([group(B, 1, { waitMs: 3000 })]); // a leading delay
    start([group(A, 0), group(B, 1)]); // running
    start([group(A, 0), group(B, 1)]); // waiting for the node
    const sent = published();

    await destroy();
    await flush();

    expect(vi.getTimerCount()).toBe(0);
    expect(completed).toHaveBeenCalledOnce();
    await advance(60_000);
    expect(published()).toEqual(sent);
  });
});
