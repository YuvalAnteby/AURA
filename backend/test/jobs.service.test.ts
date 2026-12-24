import { Logger, NotFoundException } from '@nestjs/common';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config.js';
import { JobsService, type SubmitRequest, type SubmittedJob } from '../src/jobs/jobs.service.js';
import { JobInvalidation } from '../src/jobs/job-invalidation.service.js';
import type { Command } from '../src/jobs/job.js';
import type { Job } from '../src/jobs/jobs.dto.js';
import { FakePresence, FakeTransport, httpError, testConfig } from './helpers.js';

const NODE = 'esp-a1b2c3';
const OTHER = 'esp-000001';
const T0 = new Date('2026-12-24T10:00:00Z');
const CODE = { kind: 'code', protocol: 'NEC', value: '0x8E700FF', bits: 32 } as const;
/** One code: its execution deadline is 6 s. */
const SEND: Command = { type: 'send', steps: [{ ir: CODE }] };
/** Its execution deadline is 20 s. */
const LEARN: Command = { type: 'learn', timeout_ms: 15_000 };

let transport: FakeTransport;
let presence: FakePresence;
let invalidation: JobInvalidation;
let service: JobsService;
let changes: Job[];

/**
 * (Re)creates the service under test on the current fakes, collecting its changes.
 *
 * @param overrides Settings to replace.
 */
function createService(overrides: Partial<AppConfig> = {}): void {
  service?.onModuleDestroy();
  invalidation = new JobInvalidation();
  changes = [];
  service = new JobsService(testConfig(overrides), transport, presence, invalidation);
  service.changes$.subscribe((job) => changes.push(job));
}

/**
 * Submits a job, by default a one-code send to `NODE`.
 *
 * @param request Parts of the request to replace.
 * @returns What `submit` returned.
 */
function submit(request: Partial<SubmitRequest> = {}): SubmittedJob {
  return service.submit({ nodeId: NODE, command: SEND, ...request });
}

/**
 * Lists the job IDs published so far.
 *
 * @returns The IDs, in publish order.
 */
const publishedIds = () => transport.published.map((sent) => sent.command.id);

/**
 * Lets the node of a job report success.
 *
 * @param job The job.
 */
const done = (job: Job) => transport.reply(job.nodeId, { id: job.id, result: 'done' });

/**
 * Makes the publish of a job fail.
 *
 * @param job The job.
 * @throws If it was never published.
 */
function rejectPublish(job: Job): void {
  const sent = transport.published.find((candidate) => candidate.command.id === job.id);
  if (!sent) throw new Error(`job ${job.id} was not published`);
  sent.reject(new Error('write failed'));
}

/**
 * Runs what is queued on the microtask queue, such as rejected publishes.
 *
 * @returns Resolves once it ran.
 */
const flush = () => vi.advanceTimersByTimeAsync(0);

/**
 * Advances the fake clock.
 *
 * @param ms How far.
 * @returns Resolves once the due timers ran.
 */
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeAll(() => Logger.overrideLogger(false));
beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  transport = new FakeTransport();
  presence = new FakePresence();
  presence.set(NODE, true);
  presence.set(OTHER, true);
  createService();
});
afterEach(() => {
  service?.onModuleDestroy();
  vi.useRealTimers();
});

describe('queue', () => {
  it('publishes three sends to one node in order, each only after the previous one is done', () => {
    const { job: a } = submit();
    const { job: b } = submit();
    const { job: c } = submit();
    expect([a.status, b.status, c.status]).toEqual(['running', 'queued', 'queued']);
    expect(transport.published.map(({ nodeId, command }) => ({ nodeId, command }))).toEqual([
      { nodeId: NODE, command: { id: a.id, ...SEND } },
    ]);

    done(a);
    expect(publishedIds()).toEqual([a.id, b.id]);
    expect(service.get(a.id).status).toBe('completed');
    expect(service.get(b.id).status).toBe('running');
    expect(service.get(c.id).status).toBe('queued');

    done(b);
    expect(publishedIds()).toEqual([a.id, b.id, c.id]);
  });

  it('publishes a job for another node at once while the first node is busy', () => {
    const { job: a } = submit();
    const { job: b } = submit({ nodeId: OTHER });

    expect(b.status).toBe('running');
    expect(transport.published.map((sent) => [sent.nodeId, sent.command.id])).toEqual([
      [NODE, a.id],
      [OTHER, b.id],
    ]);
  });

  it('rejects a job with 429 QUEUE_FULL once the waiting places are taken, keeping nothing', () => {
    createService({ jobQueueCapacity: 2 });
    const { job: a } = submit();
    const { job: b } = submit();
    const { job: c } = submit();
    const events = changes.length;

    expect(httpError(() => submit())).toEqual({
      status: 429,
      body: {
        statusCode: 429,
        message: 'Node esp-a1b2c3 already has 2 jobs waiting',
        error: 'Too Many Requests',
        code: 'QUEUE_FULL',
      },
    });
    expect(changes).toHaveLength(events);

    done(a);
    done(b);
    done(c);
    expect(publishedIds()).toEqual([a.id, b.id, c.id]);
  });

  it('expires a job that waited too long without publishing it, and keeps the order behind it', async () => {
    createService({ jobMaxWaitMs: 1000 });
    const { job: a } = submit();
    const b = submit();
    await advance(500);
    const { job: c } = submit();
    await advance(499);
    expect(service.get(b.job.id).status).toBe('queued');

    await advance(1);

    const expired = {
      status: 'failed',
      errorCode: 'EXPIRED',
      reason: null,
      outcomeUnknown: false,
      startedAt: null,
      finishedAt: new Date('2026-12-24T10:00:01.000Z'),
    };
    expect(service.get(b.job.id)).toMatchObject(expired);
    await expect(b.outcome).resolves.toMatchObject({ job: expired, signal: null });
    expect(publishedIds()).toEqual([a.id]);

    done(a);
    expect(publishedIds()).toEqual([a.id, c.id]);
  });

  it('cancels only the waiting jobs that use an invalidated resource', async () => {
    const { job: running } = submit({ resources: ['device:3'] });
    const first = submit({ resources: ['button:12', 'device:3'] });
    const { job: unrelated } = submit({ resources: ['device:4'] });
    const { job: otherRunning } = submit({ nodeId: OTHER });
    const second = submit({ nodeId: OTHER, resources: ['device:3'] });
    expect(new JobInvalidation().invalidate(['device:3'])).toBe(0);

    expect(invalidation.invalidate(['device:3'])).toBe(2);

    const invalidated = {
      status: 'cancelled',
      errorCode: 'INVALIDATED',
      reason: null,
      outcomeUnknown: false,
    };
    expect(service.get(first.job.id)).toMatchObject(invalidated);
    expect(service.get(second.job.id)).toMatchObject(invalidated);
    await expect(first.outcome).resolves.toMatchObject({ job: invalidated, signal: null });
    await expect(second.outcome).resolves.toMatchObject({ job: invalidated });
    expect(service.get(running.id).status).toBe('running');

    done(running);
    done(otherRunning);
    expect(publishedIds()).toEqual([running.id, otherRunning.id, unrelated.id]);
  });
});

describe('deadlines', () => {
  it('times a silent job out at its deadline, publishes it once and dispatches the next', async () => {
    const a = submit();
    const { job: b } = submit();
    await advance(5999);
    expect(service.get(a.job.id).status).toBe('running');
    expect(publishedIds()).toEqual([a.job.id]);

    await advance(1);

    const timedOut = {
      status: 'timed_out',
      errorCode: 'NO_REPLY',
      reason: null,
      outcomeUnknown: true,
      finishedAt: new Date('2026-12-24T10:00:06.000Z'),
    };
    expect(service.get(a.job.id)).toMatchObject(timedOut);
    await expect(a.outcome).resolves.toMatchObject({ job: timedOut, signal: null });
    expect(publishedIds()).toEqual([a.job.id, b.id]);
    expect(service.get(b.id).startedAt).toEqual(new Date('2026-12-24T10:00:06.000Z'));

    await advance(60_000);
    expect(publishedIds()).toEqual([a.job.id, b.id]);
  });

  it('keeps a send with a 10 s delay running until the delay and airtime are over', async () => {
    const { job } = submit({
      command: { type: 'send', steps: [{ ir: CODE }, { delay_ms: 10_000 }, { ir: CODE }] },
    });

    await advance(16_999);
    expect(service.get(job.id).status).toBe('running');
    await advance(1);
    expect(service.get(job.id).status).toBe('timed_out');
  });

  it('leaves only retention timers after every kind of ending', async () => {
    createService({ jobMaxWaitMs: 1000 });
    const { job: completed } = submit();
    done(completed);
    const { job: refused } = submit();
    transport.reply(NODE, { id: refused.id, result: 'failed', reason: 'send_failed' });
    const { job: silent } = submit();
    const { job: expired } = submit();
    await advance(6000);
    const { job: unsent } = submit();
    const { job: cancelled } = submit();
    service.cancel(cancelled.id);
    rejectPublish(unsent);
    await flush();
    const { job: last } = submit();
    const { job: invalidated } = submit({ resources: ['device:3'] });
    invalidation.invalidate(['device:3']);
    done(last);

    const ended = [completed, refused, silent, expired, unsent, cancelled, last, invalidated];
    expect(ended.map(({ id }) => service.get(id).errorCode)).toEqual([
      null,
      'COMMAND_FAILED',
      'NO_REPLY',
      'EXPIRED',
      'PUBLISH_FAILED',
      'CANCELLED',
      null,
      'INVALIDATED',
    ]);
    expect(vi.getTimerCount()).toBe(ended.length);
  });

  it('returns a finished job until its retention ends, then 404', async () => {
    createService({ jobRetentionMs: 60_000 });
    const { job } = submit();
    await advance(1000);
    done(job);

    await advance(59_999);
    expect(service.get(job.id).status).toBe('completed');

    await advance(1);
    expect(() => service.get(job.id)).toThrow(NotFoundException);
    expect(() => service.get(job.id)).toThrow(`Job ${job.id} not found`);
  });
});

describe('submitting', () => {
  it.each(['esp-ffffff', NODE])('rejects a job for the offline or unknown node %s', (nodeId) => {
    presence.set(NODE, false);

    expect(httpError(() => submit({ nodeId }))).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        message: `Node ${nodeId} is offline`,
        error: 'Conflict',
        code: 'NODE_OFFLINE',
      },
    });
    expect(changes).toEqual([]);
    expect(transport.published).toEqual([]);
  });

  it('rejects a job while the broker is unreachable', () => {
    transport.connected = false;

    expect(httpError(() => submit())).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        message: 'Not connected to the MQTT broker',
        error: 'Conflict',
        code: 'MQTT_DISCONNECTED',
      },
    });
    expect(changes).toEqual([]);
    expect(transport.published).toEqual([]);
  });

  it.each<[string, Command]>([
    ['no steps', { type: 'send', steps: [] }],
    ['a learn timeout of 0', { type: 'learn', timeout_ms: 0 }],
  ])('rejects a command with %s with 400 INVALID_COMMAND', (_name, command) => {
    expect(httpError(() => submit({ command }))).toEqual({
      status: 400,
      body: {
        statusCode: 400,
        message: expect.any(String),
        error: 'Bad Request',
        code: 'INVALID_COMMAND',
      },
    });
    expect(changes).toEqual([]);
    expect(transport.published).toEqual([]);
  });
});

describe('a node going offline', () => {
  it('fails its waiting and running jobs and leaves other nodes alone', async () => {
    const running = submit();
    const first = submit();
    const second = submit();
    const { job: other } = submit({ nodeId: OTHER });
    const { job: otherWaiting } = submit({ nodeId: OTHER });

    presence.set(NODE, false);

    const lost = { status: 'failed', errorCode: 'CONNECTION_LOST', outcomeUnknown: true };
    const never = { status: 'failed', errorCode: 'NODE_OFFLINE', outcomeUnknown: false };
    expect(service.get(running.job.id)).toMatchObject(lost);
    expect(service.get(first.job.id)).toMatchObject(never);
    expect(service.get(second.job.id)).toMatchObject(never);
    await expect(running.outcome).resolves.toMatchObject({ job: lost });
    await expect(first.outcome).resolves.toMatchObject({ job: never });
    await expect(second.outcome).resolves.toMatchObject({ job: never });
    expect(service.get(other.id).status).toBe('running');
    expect(service.get(otherWaiting.id).status).toBe('queued');
    expect(publishedIds()).toEqual([running.job.id, other.id]);
  });

  it('holds its next job until the old deadline, since the node may still be executing', async () => {
    const { job: a } = submit();
    await advance(1000);
    presence.set(NODE, false);
    await advance(1000);
    presence.set(NODE, true);
    const { job: b } = submit();
    expect(b.status).toBe('queued');

    await advance(3999);
    expect(publishedIds()).toEqual([a.id]);
    await advance(1);
    expect(publishedIds()).toEqual([a.id, b.id]);
  });

  it('releases the hold at once when the late reply to the lost job arrives', async () => {
    const { job: a } = submit();
    await advance(1000);
    presence.set(NODE, false);
    await advance(1000);
    presence.set(NODE, true);
    const { job: b } = submit();
    await advance(1000);

    done(a);

    expect(publishedIds()).toEqual([a.id, b.id]);
    expect(service.get(a.id)).toMatchObject({ status: 'failed', errorCode: 'CONNECTION_LOST' });
  });
});

describe('replies', () => {
  it('completes a send on done, without a signal', async () => {
    const { job, outcome } = submit();

    done(job);

    await expect(outcome).resolves.toMatchObject({
      job: {
        id: job.id,
        status: 'completed',
        errorCode: null,
        reason: null,
        outcomeUnknown: false,
        finishedAt: T0,
      },
      signal: null,
    });
  });

  it('completes a learn on learned and hands the signal only to the caller', async () => {
    const { job, outcome } = submit({ command: LEARN });

    transport.reply(NODE, { id: job.id, result: 'learned', signal: CODE });

    const result = await outcome;
    expect(result.job.status).toBe('completed');
    expect(result.signal).toEqual(CODE);
    expect(result.job).not.toHaveProperty('signal');
    expect(service.get(job.id)).not.toHaveProperty('signal');
    expect(changes.at(-1)).not.toHaveProperty('signal');
  });

  it.each<[Command, Record<string, string>, string, string | null]>([
    [SEND, { result: 'failed', reason: 'send_failed' }, 'COMMAND_FAILED', 'send_failed'],
    [SEND, { result: 'invalid', reason: 'bad_delay' }, 'COMMAND_INVALID', 'bad_delay'],
    [SEND, { result: 'busy' }, 'NODE_BUSY', null],
    [LEARN, { result: 'timeout' }, 'LEARN_TIMEOUT', null],
    [
      LEARN,
      { result: 'failed', reason: 'capture_too_large' },
      'COMMAND_FAILED',
      'capture_too_large',
    ],
  ])('fails the job %j answered with %j as %s', async (command, reply, errorCode, reason) => {
    const { job, outcome } = submit({ command });

    transport.reply(NODE, { id: job.id, ...reply });

    await expect(outcome).resolves.toMatchObject({
      job: { status: 'failed', errorCode, reason, outcomeUnknown: false },
      signal: null,
    });
  });

  it.each<[string, Command, string, (id: string) => Record<string, unknown> | string]>([
    ['from the wrong node', SEND, OTHER, (id) => ({ id, result: 'done' })],
    ['with an unknown ID', SEND, NODE, () => ({ id: 'nope', result: 'done' })],
    ['that is malformed JSON', SEND, NODE, (id) => `{"id":"${id}","result":"done"`],
    ['without an ID', SEND, NODE, () => ({ result: 'done' })],
    ['with an unknown result', SEND, NODE, (id) => ({ id, result: 'ok' })],
    ['learned, to a send', SEND, NODE, (id) => ({ id, result: 'learned', signal: CODE })],
    ['timeout, to a send', SEND, NODE, (id) => ({ id, result: 'timeout' })],
    ['done, to a learn', LEARN, NODE, (id) => ({ id, result: 'done' })],
  ])('ignores a reply %s', async (_name, command, from, reply) => {
    const { job, outcome } = submit({ command });
    const settled = vi.fn<() => void>();
    void outcome.then(settled);
    const events = changes.length;

    transport.reply(from, reply(job.id));
    await flush();

    expect(service.get(job.id).status).toBe('running');
    expect(changes).toHaveLength(events);
    expect(settled).not.toHaveBeenCalled();
  });

  it('ignores a duplicate done', () => {
    const { job: a } = submit();
    const { job: b } = submit();
    done(a);
    const events = changes.length;

    done(a);

    expect(changes).toHaveLength(events);
    expect(service.get(a.id).status).toBe('completed');
    expect(service.get(b.id).status).toBe('running');
    expect(publishedIds()).toEqual([a.id, b.id]);
  });

  it('ignores a done that arrives after the job timed out', async () => {
    const { job } = submit();
    await advance(6000);
    const events = changes.length;

    done(job);

    expect(changes).toHaveLength(events);
    expect(service.get(job.id)).toMatchObject({ status: 'timed_out', errorCode: 'NO_REPLY' });
  });

  it('pauses the node for 2 s after busy before publishing the next job', async () => {
    const { job: a } = submit();
    const { job: b } = submit();
    transport.reply(NODE, { id: a.id, result: 'busy' });
    expect(publishedIds()).toEqual([a.id]);

    await advance(1999);
    expect(publishedIds()).toEqual([a.id]);
    await advance(1);
    expect(publishedIds()).toEqual([a.id, b.id]);
  });
});

describe('publish failures', () => {
  it('fails the job as PUBLISH_FAILED, clears its deadline and publishes the next one', async () => {
    const a = submit();
    const { job: b } = submit();

    rejectPublish(a.job);
    await flush();

    const failed = {
      status: 'failed',
      errorCode: 'PUBLISH_FAILED',
      reason: null,
      outcomeUnknown: true,
    };
    expect(service.get(a.job.id)).toMatchObject(failed);
    await expect(a.outcome).resolves.toMatchObject({ job: failed });
    expect(publishedIds()).toEqual([a.job.id, b.id]);
    // The retention of the first job and the deadline of the second.
    expect(vi.getTimerCount()).toBe(2);
  });

  it('ignores a publish error that arrives after the job is done', async () => {
    const { job } = submit();
    done(job);
    const events = changes.length;

    rejectPublish(job);
    await flush();

    expect(service.get(job.id).status).toBe('completed');
    expect(changes).toHaveLength(events);
  });

  it('keeps CONNECTION_LOST when the publish fails after the node went offline', async () => {
    const { job } = submit();
    presence.set(NODE, false);
    const events = changes.length;

    rejectPublish(job);
    await flush();

    expect(service.get(job.id).errorCode).toBe('CONNECTION_LOST');
    expect(changes).toHaveLength(events);
  });
});

describe('cancelling', () => {
  it('never publishes a job cancelled just before its turn came', async () => {
    const { job: a } = submit();
    const b = submit();

    service.cancel(b.job.id);
    done(a);

    const cancelled = { status: 'cancelled', errorCode: 'CANCELLED', outcomeUnknown: false };
    expect(service.get(b.job.id)).toMatchObject(cancelled);
    await expect(b.outcome).resolves.toMatchObject({ job: cancelled, signal: null });
    expect(publishedIds()).toEqual([a.id]);
  });

  it('refuses to cancel a job whose turn just came, which is published exactly once', () => {
    const { job: a } = submit();
    const { job: b } = submit();

    done(a);

    expect(httpError(() => service.cancel(b.id))).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        message: `Job ${b.id} is running; only queued jobs can be cancelled`,
        error: 'Conflict',
        code: 'JOB_NOT_CANCELLABLE',
      },
    });
    expect(publishedIds()).toEqual([a.id, b.id]);
  });
});

describe('jobs of a sequence', () => {
  it('report their sequence as parentId, and other jobs report null', () => {
    const { job: alone } = submit();
    const { job: child } = submit({ parentId: 'sequence-1' });

    expect(alone.parentId).toBeNull();
    expect(child.parentId).toBe('sequence-1');
    expect(service.get(child.id).parentId).toBe('sequence-1');
  });

  it('can only be cancelled through their sequence', () => {
    submit();
    const { job: child } = submit({ parentId: 'sequence-1' });
    const refusal = {
      status: 409,
      body: {
        statusCode: 409,
        message: `Job ${child.id} is part of sequence sequence-1 and cannot be cancelled on its own`,
        error: 'Conflict',
        code: 'JOB_NOT_CANCELLABLE',
      },
    };

    expect(httpError(() => service.cancel(child.id))).toEqual(refusal);
    expect(httpError(() => service.cancel(child.id, 'sequence-2'))).toEqual(refusal);
    expect(service.get(child.id).status).toBe('queued');

    service.cancel(child.id, 'sequence-1');
    expect(service.get(child.id)).toMatchObject({ status: 'cancelled', errorCode: 'CANCELLED' });
    const { job: sent } = submit({ nodeId: OTHER, parentId: 'sequence-1' });
    expect(httpError(() => service.cancel(sent.id, 'sequence-1'))).toMatchObject({
      status: 409,
      body: { message: `Job ${sent.id} is running; only queued jobs can be cancelled` },
    });
  });
});

describe('dispatch hooks', () => {
  it('fails the job with the code beforeDispatch returns, without publishing', async () => {
    const { job, outcome } = submit({ beforeDispatch: () => 'ROUTE_CHANGED' });

    const failed = { status: 'failed', errorCode: 'ROUTE_CHANGED', outcomeUnknown: false };
    expect(service.get(job.id)).toMatchObject(failed);
    await expect(outcome).resolves.toMatchObject({ job: failed, signal: null });
    expect(transport.published).toEqual([]);
  });

  it('runs beforeDispatch when the job reaches the node, then moves on to the next job', () => {
    const beforeDispatch = vi.fn<() => string>(() => 'ROUTE_CHANGED');
    const { job: a } = submit();
    const { job: b } = submit({ beforeDispatch });
    const { job: c } = submit();
    expect(beforeDispatch).not.toHaveBeenCalled();

    done(a);

    expect(beforeDispatch).toHaveBeenCalledOnce();
    expect(service.get(b.id).errorCode).toBe('ROUTE_CHANGED');
    expect(publishedIds()).toEqual([a.id, c.id]);
  });

  it('fails the job as DISPATCH_CHECK_FAILED when beforeDispatch throws', () => {
    const { job } = submit({
      beforeDispatch: () => {
        throw new Error('database gone');
      },
    });

    expect(service.get(job.id)).toMatchObject({
      status: 'failed',
      errorCode: 'DISPATCH_CHECK_FAILED',
      outcomeUnknown: false,
    });
    expect(transport.published).toEqual([]);
  });

  it('calls onDispatch once with the running job, right after the publish', () => {
    const seen: { job: Job; published: number }[] = [];
    const { job: a } = submit();
    const { job: b } = submit({
      beforeDispatch: () => null,
      onDispatch: (job) => seen.push({ job, published: transport.published.length }),
    });
    expect(seen).toEqual([]);

    done(a);
    done(b);

    expect(seen).toMatchObject([{ job: { id: b.id, status: 'running' }, published: 2 }]);
  });
});

describe('shutdown', () => {
  it('resolves every open outcome as SHUTDOWN, clears all timers and completes changes$', async () => {
    const lostNode = 'esp-000002';
    presence.set(lostNode, true);
    const completed = vi.fn<() => void>();
    service.changes$.subscribe({ complete: completed });
    done(submit().job); // leaves a retention timer
    submit({ nodeId: lostNode });
    presence.set(lostNode, false); // leaves a hold timer
    const running = submit();
    const waiting = submit();
    const other = submit({ nodeId: OTHER });

    service.onModuleDestroy();

    const interrupted = { status: 'failed', errorCode: 'SHUTDOWN', outcomeUnknown: true };
    await expect(running.outcome).resolves.toMatchObject({ job: interrupted, signal: null });
    await expect(other.outcome).resolves.toMatchObject({ job: interrupted });
    await expect(waiting.outcome).resolves.toMatchObject({
      job: { status: 'failed', errorCode: 'SHUTDOWN', outcomeUnknown: false },
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(completed).toHaveBeenCalledOnce();
    expect(publishedIds()).not.toContain(waiting.job.id);
  });
});

describe('guards', () => {
  it('carries on when onDispatch throws, since the command is already sent', () => {
    let submitted: SubmittedJob | undefined;
    expect(() => {
      submitted = submit({
        onDispatch: () => {
          throw new Error('x');
        },
      });
    }).not.toThrow();
    const id = submitted?.job.id ?? '';
    const { job: next } = submit();
    expect(publishedIds()).toEqual([id]);
    expect(service.get(id).status).toBe('running');

    transport.reply(NODE, { id, result: 'done' });

    expect(service.get(id).status).toBe('completed');
    expect(publishedIds()).toEqual([id, next.id]);
  });

  it('rejects a job submitted during shutdown as MQTT_DISCONNECTED, arming no timer', () => {
    service.onModuleDestroy();

    expect(httpError(() => submit())).toEqual({
      status: 409,
      body: {
        statusCode: 409,
        message: 'Not connected to the MQTT broker',
        error: 'Conflict',
        code: 'MQTT_DISCONNECTED',
      },
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(transport.published).toEqual([]);
  });

  it('publishes nothing waiting while the broker connection is down', () => {
    const { job: a } = submit();
    const { job: b } = submit();
    transport.connected = false;

    done(a);

    expect(publishedIds()).toEqual([a.id]);
    expect(service.get(b.id).status).toBe('queued');
  });

  it('clears the hold timer when the late reply releases the hold', async () => {
    const { job: a } = submit();
    presence.set(NODE, false);
    presence.set(NODE, true);
    submit();

    done(a);
    await flush();

    // The retention of the lost job and the deadline of the next one.
    expect(vi.getTimerCount()).toBe(2);
  });

  it('does not let the released hold cut a later pause short', async () => {
    const { job: a } = submit(); // its deadline, and so the hold, would end at 6 s
    presence.set(NODE, false);
    presence.set(NODE, true);
    const { job: b } = submit();
    const { job: c } = submit();
    await advance(3000);
    done(a);
    await advance(2000);
    transport.reply(NODE, { id: b.id, result: 'busy' }); // pauses the node until 7 s

    await advance(1999);
    expect(publishedIds()).toEqual([a.id, b.id]);
    await advance(1);
    expect(publishedIds()).toEqual([a.id, b.id, c.id]);
  });

  it('ends a job once when its beforeDispatch cancels it and then returns a code', async () => {
    const { job: a } = submit();
    const b = submit({
      beforeDispatch: () => {
        service.cancel(b.job.id);
        return 'ROUTE_CHANGED';
      },
    });
    const { job: c } = submit();

    done(a);

    expect(changes.filter((job) => job.id === b.job.id).map((job) => job.status)).toEqual([
      'queued',
      'cancelled',
    ]);
    const cancelled = { status: 'cancelled', errorCode: 'CANCELLED' };
    expect(service.get(b.job.id)).toMatchObject(cancelled);
    await expect(b.outcome).resolves.toMatchObject({ job: cancelled });
    expect(publishedIds()).toEqual([a.id, c.id]);
  });
});
