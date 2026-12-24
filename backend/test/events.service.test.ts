import { Subject } from 'rxjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EventsService } from '../src/events/events.service.js';
import type { Job } from '../src/jobs/jobs.dto.js';
import type { NodeStatus } from '../src/nodes/nodes.dto.js';

let jobs: Subject<Job>;
let nodes: Subject<NodeStatus>;
/** Typed loosely: a session is only passed through, and this file does not depend on its class. */
let learning: Subject<any>;
/** Typed loosely, like `learning`. */
let sequences: Subject<any>;
let service: EventsService;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-24T10:00:00Z') });
  jobs = new Subject<Job>();
  nodes = new Subject<NodeStatus>();
  learning = new Subject<any>();
  sequences = new Subject<any>();
  service = new EventsService(
    { changes$: jobs },
    { status$: nodes },
    { changes$: learning },
    { changes$: sequences },
  );
});
afterEach(() => {
  service?.onModuleDestroy();
  vi.useRealTimers();
});

it('streams job, sequence, node and learning-session events, keeps idle connections alive and completes on shutdown', async () => {
  const job: Job = {
    id: '3f0e1c2a-9b7d-4e55-8a11-0c6f2d9e4b10',
    nodeId: 'esp-a1b2c3',
    type: 'send',
    parentId: null,
    status: 'queued',
    errorCode: null,
    reason: null,
    outcomeUnknown: false,
    createdAt: new Date(),
    startedAt: null,
    finishedAt: null,
  };
  const node: NodeStatus = { id: 'esp-a1b2c3', online: false, lastSeenAt: new Date() };
  const session = {
    id: '0b6c1f0e-9b7d-4e55-8a11-0c6f2d9e4b10',
    buttonId: 12,
    nodeId: 'esp-a1b2c3',
    status: 'ready',
    errorCode: null,
    jobId: job.id,
    dispatchedAt: new Date(),
    expiresAt: new Date(),
    lastTest: null,
    createdAt: new Date(),
    finishedAt: null,
  };
  const sequence = {
    id: '7c1d2e3f-9b7d-4e55-8a11-0c6f2d9e4b10',
    nodeId: null,
    type: 'sequence',
    parentId: null,
    status: 'running',
    errorCode: null,
    reason: null,
    outcomeUnknown: false,
    createdAt: new Date(),
    startedAt: new Date(),
    finishedAt: null,
    groups: [
      {
        index: 0,
        nodeId: 'esp-a1b2c3',
        jobId: job.id,
        status: 'running',
        errorCode: null,
        firstStep: 0,
        lastStep: 0,
      },
    ],
  };
  const messages: unknown[] = [];
  const completed = vi.fn<() => void>();
  service.stream().subscribe({ next: (message) => messages.push(message), complete: completed });

  jobs.next(job);
  nodes.next(node);
  learning.next(session);
  sequences.next(sequence);
  expect(messages).toEqual([
    { type: 'job', data: job },
    { type: 'node', data: node },
    { type: 'learning-session', data: session },
    { type: 'job', data: sequence },
  ]);

  await vi.advanceTimersByTimeAsync(24_999);
  expect(messages).toHaveLength(4);
  await vi.advanceTimersByTimeAsync(1);
  expect(messages.slice(4)).toEqual([{ comment: 'keep-alive' }]);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(messages.slice(4)).toEqual([{ comment: 'keep-alive' }, { comment: 'keep-alive' }]);
  expect(completed).not.toHaveBeenCalled();

  service.onModuleDestroy();
  expect(completed).toHaveBeenCalledOnce();
  jobs.next(job);
  learning.next(session);
  sequences.next(sequence);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(messages).toHaveLength(6);
  expect(vi.getTimerCount()).toBe(0);
});
