import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config.js';
import { dataSourceOptions } from '../src/db/options.js';
import type { Command } from '../src/jobs/job.js';
import { JobInvalidation } from '../src/jobs/job-invalidation.service.js';
import type { Job, SequenceJob } from '../src/jobs/jobs.dto.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import type { SequencesService } from '../src/jobs/sequences.service.js';
import { SendService } from '../src/send/send.service.js';
import { FakePresence, FakeTransport, httpError, SIGNALS, testConfig } from './helpers.js';

/** Loaded on the side, so that the single-send tests can run before the sequence service exists. */
const sequencesModule = await import('../src/jobs/sequences.service.js').catch(() => undefined);

const NODE = 'esp-a1b2c3';
/** The node of device 2, and so of button 3. */
const OTHER = 'esp-000001';
const T0 = new Date('2026-12-24T10:00:00Z');
const MAX_COMMAND_BYTES = 8160;
/** A job that only keeps a node busy; its execution deadline is 6 s. */
const SEND: Command = {
  type: 'send',
  steps: [{ ir: { kind: 'code', protocol: 'NEC', value: '0x8E700FF', bits: 32 } }],
};

/**
 * Builds a signal that tells one button apart from the others.
 *
 * @param buttonId Button ID, or any number unused by the buttons.
 * @returns The signal.
 */
const signalOf = (buttonId: number) => ({ ...SIGNALS.code, value: `0xB${buttonId}` });

/**
 * Writes the statement that stores a button, learned if it has a signal.
 *
 * @param deviceId Its device.
 * @param name Its name.
 * @param signal The stored text, or null.
 * @returns The SQL.
 */
const insert = (deviceId: number, name: string, signal: string | null) =>
  `INSERT INTO buttons(deviceId, name, signal, learnedAt) VALUES (${deviceId}, '${name}', ` +
  (signal === null ? 'NULL, NULL)' : `'${signal}', '2026-01-02 03:04:05')`);

/**
 * Room 1 with both nodes. TV (buttons 1, 4, 6) and Amp (button 2) are on `NODE`, Radio (button 3)
 * is on `OTHER`, and Fan (button 5) has no node. Button 4 is unlearned, button 6 holds no valid
 * signal, and button 7, on the Fan, has neither a node nor a signal.
 */
const FIXTURES = [
  "INSERT INTO rooms(name) VALUES ('Den')",
  `INSERT INTO nodes(id, roomId) VALUES ('${NODE}', 1), ('${OTHER}', 1)`,
  `INSERT INTO devices(roomId, nodeId, name, type) VALUES (1, '${NODE}', 'TV', 'TV'),
     (1, '${OTHER}', 'Radio', 'SPEAKER'), (1, '${NODE}', 'Amp', 'SPEAKER'),
     (1, NULL, 'Fan', 'FAN')`,
  insert(1, 'Power', JSON.stringify(signalOf(1))),
  insert(3, 'Volume', JSON.stringify(signalOf(2))),
  insert(2, 'Play', JSON.stringify(signalOf(3))),
  insert(1, 'Mute', null),
  insert(4, 'Spin', JSON.stringify(signalOf(5))),
  insert(1, 'Broken', '{"kind":"wave"}'),
  insert(4, 'Turn', null),
];

let db: DataSource;
let transport: FakeTransport;
let presence: FakePresence;
let invalidation: JobInvalidation;
let jobs: JobsService;
let sequences: SequencesService | undefined;
let send: SendService;
/** Every job event, in order. */
let jobChanges: Job[];

/**
 * (Re)creates the services on the current fakes and database.
 *
 * @param overrides Settings to replace.
 */
function createServices(overrides: Partial<AppConfig> = {}): void {
  sequences?.onModuleDestroy();
  jobs?.onModuleDestroy();
  const config = testConfig(overrides);
  invalidation = new JobInvalidation();
  jobs = new JobsService(config, transport, presence, invalidation);
  sequences = sequencesModule && new sequencesModule.SequencesService(config, jobs);
  send = new SendService(db, jobs, sequences!);
  jobChanges = [];
  jobs.changes$.subscribe((job) => jobChanges.push(job));
}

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
 * Lists the job IDs published so far.
 *
 * @returns The IDs, in publish order.
 */
const published = () => transport.published.map((sent) => String(sent.command.id));

/**
 * Lists the published commands without their job IDs.
 *
 * @returns Node and steps, in publish order.
 */
const sentSteps = () =>
  transport.published.map(({ nodeId, command }) => ({ nodeId, steps: command.steps }));

/**
 * Lets a node report success.
 *
 * @param jobId The job it answers.
 * @returns Resolves once the outcome handlers ran.
 */
async function done(jobId: string): Promise<void> {
  transport.reply(jobs.get(jobId).nodeId, { id: jobId, result: 'done' });
  await flush();
}

/**
 * Submits an unrelated send that keeps a node busy until it is answered.
 *
 * @param nodeId The node.
 * @returns Its job ID.
 */
const occupy = (nodeId = NODE) => jobs.submit({ nodeId, command: SEND }).job.id;

/**
 * Starts a sequence.
 *
 * @param steps Button IDs; a delay is written as `{ delayMs }`.
 * @returns The sequence ID.
 */
const run = async (...steps: (number | { delayMs: number })[]) =>
  (
    await send.runSequence(
      steps.map((step) => (typeof step === 'number' ? { buttonId: step } : step)),
    )
  ).jobId;

/**
 * Reads a sequence that must exist.
 *
 * @param id Sequence ID.
 * @returns Its snapshot.
 * @throws If it is unknown.
 */
function get(id: string): SequenceJob {
  const sequence = sequences?.find(id);
  if (!sequence) throw new Error(`no sequence ${id}`);
  return sequence;
}

/**
 * Reads the statuses of a sequence's groups.
 *
 * @param id Sequence ID.
 * @returns The statuses, in order.
 */
const groupStatuses = (id: string) => get(id).groups.map(({ status }) => status);

/**
 * Captures the HTTP error a promise rejects with.
 *
 * @param promise The promise.
 * @returns Its status and response body.
 * @throws If it resolves, or rejects with something else.
 */
async function rejection(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  const reason: unknown = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
  return httpError(() => {
    throw reason;
  });
}

/**
 * Builds the answer to a refused request.
 *
 * @param status HTTP status.
 * @param code Its `code`.
 * @param message Its message.
 * @param stepIndex The blamed step, if the body names one.
 * @returns What `rejection` returns for it.
 */
function refused(status: number, code: string, message: string, stepIndex?: number) {
  const error = { 400: 'Bad Request', 404: 'Not Found', 409: 'Conflict' }[status];
  return {
    status,
    body: {
      statusCode: status,
      message,
      error: error ?? 'Too Many Requests',
      code,
      ...(stepIndex !== undefined && { stepIndex }),
    },
  };
}

/**
 * Stores the text of a button's signal, as learning would.
 *
 * @param buttonId Button ID.
 * @param signal The signal.
 * @returns Resolves once stored.
 */
const relearn = (buttonId: number, signal: unknown) =>
  db.query('UPDATE buttons SET signal = ? WHERE id = ?', [JSON.stringify(signal), buttonId]);

beforeAll(() => Logger.overrideLogger(false));
beforeEach(async () => {
  db = await new DataSource(dataSourceOptions(':memory:')).initialize();
  for (const sql of FIXTURES) await db.query(sql);
  vi.useFakeTimers({ now: T0 });
  transport = new FakeTransport();
  presence = new FakePresence();
  presence.set(NODE, true);
  presence.set(OTHER, true);
  createServices();
});
afterEach(async () => {
  sequences?.onModuleDestroy();
  jobs?.onModuleDestroy();
  vi.useRealTimers();
  await db?.destroy();
});

describe('sending one button', () => {
  it('returns the job ID and sends the saved signal to the node of its device', async () => {
    const accepted = await send.sendButton(3);

    expect(accepted).toEqual({ jobId: published()[0] });
    expect(sentSteps()).toEqual([{ nodeId: OTHER, steps: [{ ir: signalOf(3) }] }]);
    expect(jobs.get(accepted.jobId)).toMatchObject({ type: 'send', parentId: null });
  });

  it.each<[string, () => Promise<unknown>, Record<string, unknown>]>([
    [
      'it gets no reply',
      () => advance(6000),
      { status: 'timed_out', errorCode: 'NO_REPLY', outcomeUnknown: true },
    ],
    [
      'the node reports failed',
      async () => {
        transport.reply(NODE, { id: published()[0], result: 'failed', reason: 'send_failed' });
      },
      { status: 'failed', errorCode: 'COMMAND_FAILED' },
    ],
    [
      'the node reports busy',
      async () => {
        transport.reply(NODE, { id: published()[0], result: 'busy' });
      },
      { status: 'failed', errorCode: 'NODE_BUSY' },
    ],
    [
      'the node is lost and comes back',
      async () => {
        presence.set(NODE, false);
        presence.set(NODE, true);
      },
      { status: 'failed', errorCode: 'CONNECTION_LOST', outcomeUnknown: true },
    ],
  ])('never sends it again after %s', async (_what, end, ending) => {
    const { jobId } = await send.sendButton(1);

    await end();
    await flush();
    await advance(60_000);

    expect(jobs.get(jobId)).toMatchObject(ending);
    expect(published()).toEqual([jobId]);
  });

  it.each<[string, number, () => unknown, ReturnType<typeof refused>]>([
    [
      'an unknown button',
      99,
      () => undefined,
      refused(404, 'BUTTON_NOT_FOUND', 'Button 99 not found'),
    ],
    [
      'a button without a node, before it looks at its signal',
      7,
      () => undefined,
      refused(409, 'NODE_UNASSIGNED', 'Button 7 has no node: assign one to its device first'),
    ],
    [
      'an unlearned button',
      4,
      () => undefined,
      refused(409, 'BUTTON_NOT_LEARNED', 'Button 4 has no learned signal'),
    ],
    [
      'a stored value that is no signal',
      6,
      () => undefined,
      refused(409, 'BUTTON_NOT_LEARNED', 'Button 6 has no learned signal'),
    ],
    [
      'a lost broker',
      1,
      () => (transport.connected = false),
      refused(409, 'MQTT_DISCONNECTED', 'Not connected to the MQTT broker'),
    ],
    [
      'an offline node',
      1,
      () => presence.set(NODE, false),
      refused(409, 'NODE_OFFLINE', `Node ${NODE} is offline`),
    ],
    [
      'a full queue',
      1,
      () => [occupy(), occupy()],
      refused(429, 'QUEUE_FULL', `Node ${NODE} already has 1 jobs waiting`),
    ],
  ])('queues nothing when it refuses %s', async (_what, buttonId, arrange, error) => {
    createServices({ jobQueueCapacity: 1 });
    arrange();
    const announced = jobChanges.length;

    expect(await rejection(send.sendButton(buttonId))).toEqual(error);
    expect(jobChanges).toHaveLength(announced);
  });
});

/**
 * Writes a button step as a client does.
 *
 * @param buttonId Button ID.
 * @returns The step.
 */
const button = (buttonId: number) => ({ buttonId });

/** Two devices of `NODE` with a delay between them make one command. */
const PAIR = [1, { delayMs: 100 }, 2] as const;

/**
 * Pads the signals of buttons 1 and 2 until the command of `PAIR` has a given size. The padding
 * holds two-byte characters, so the command has fewer characters than bytes.
 *
 * @param bytes Size of the whole command.
 * @returns Resolves once stored.
 */
async function padPair(bytes: number): Promise<void> {
  const signals = [1, 2].map((id) => ({ ...signalOf(id), note: '' }));
  const command = {
    id: '0'.repeat(36),
    type: 'send',
    steps: [{ ir: signals[0] }, { delay_ms: 100 }, { ir: signals[1] }],
  };
  const room = bytes - Buffer.byteLength(JSON.stringify(command));
  const half = Math.floor(room / 2);
  await relearn(1, { ...signals[0], note: 'é'.repeat(Math.floor(half / 2)) });
  await relearn(2, { ...signals[1], note: 'x'.repeat(room - 2 * Math.floor(half / 2)) });
}

describe('running a sequence', () => {
  it('runs leading, cross-node and trailing delays itself and gives a node only its own', async () => {
    const id = await run({ delayMs: 1000 }, 1, { delayMs: 50 }, 2, { delayMs: 2000 }, 3, {
      delayMs: 500,
    });
    expect(published()).toEqual([]);
    expect(get(id).status).toBe('queued');

    await advance(999);
    expect(published()).toEqual([]);
    await advance(1);
    const first = {
      nodeId: NODE,
      steps: [{ ir: signalOf(1) }, { delay_ms: 50 }, { ir: signalOf(2) }],
    };
    expect(sentSteps()).toEqual([first]);
    await done(published()[0]!);
    await advance(1999);
    expect(published()).toHaveLength(1);
    await advance(1);
    expect(sentSteps()).toEqual([first, { nodeId: OTHER, steps: [{ ir: signalOf(3) }] }]);
    await done(published()[1]!);
    await advance(499);
    expect(get(id).status).toBe('running');
    await advance(1);

    expect(get(id).status).toBe('completed');
    expect(get(id).groups).toMatchObject([
      { nodeId: NODE, firstStep: 1, lastStep: 3 },
      { nodeId: OTHER, firstStep: 5, lastStep: 5 },
    ]);
  });

  it.each<[string, unknown[], () => unknown, ReturnType<typeof refused>]>([
    [
      'an unknown button',
      [button(1), button(3), button(99)],
      () => undefined,
      refused(404, 'BUTTON_NOT_FOUND', 'Button 99 not found', 2),
    ],
    [
      'the first of two buttons that cannot run',
      [button(1), button(4), button(99)],
      () => undefined,
      refused(409, 'BUTTON_NOT_LEARNED', 'Button 4 has no learned signal', 1),
    ],
    [
      'a button without a node',
      [button(1), { delayMs: 5 }, button(5)],
      () => undefined,
      refused(409, 'NODE_UNASSIGNED', 'Button 5 has no node: assign one to its device first', 2),
    ],
    [
      'a stored value that is no signal',
      [button(1), button(6)],
      () => undefined,
      refused(409, 'BUTTON_NOT_LEARNED', 'Button 6 has no learned signal', 1),
    ],
    [
      'a step of no shape, before it looks up any button',
      [button(99), {}],
      () => undefined,
      refused(
        400,
        'INVALID_SEQUENCE',
        'steps[1] must be {"buttonId": <positive integer>} or {"delayMs": <integer 0-10000>}',
        1,
      ),
    ],
    [
      'an unknown button, before it checks any node',
      [button(1), button(99)],
      () => presence.set(NODE, false),
      refused(404, 'BUTTON_NOT_FOUND', 'Button 99 not found', 1),
    ],
    [
      'a lost broker',
      [{ delayMs: 5 }, button(1), button(3)],
      () => (transport.connected = false),
      refused(409, 'MQTT_DISCONNECTED', 'Not connected to the MQTT broker', 1),
    ],
    [
      'an offline later node, at the first step of its group',
      [button(3), button(1), { delayMs: 5 }, button(2)],
      () => presence.set(NODE, false),
      refused(409, 'NODE_OFFLINE', `Node ${NODE} is offline`, 1),
    ],
    [
      'a full queue of the first node, naming no step',
      [button(1), button(3)],
      () => [occupy(), occupy()],
      refused(429, 'QUEUE_FULL', `Node ${NODE} already has 1 jobs waiting`),
    ],
  ])('queues nothing when it refuses %s', async (_what, steps, arrange, error) => {
    createServices({ jobQueueCapacity: 1 });
    arrange();
    const announced = jobChanges.length;
    const timers = vi.getTimerCount();

    expect(await rejection(send.runSequence(steps))).toEqual(error);
    expect(jobChanges).toHaveLength(announced);
    expect(vi.getTimerCount()).toBe(timers);
  });

  it.each<[string, (number | { delayMs: number })[], string]>([
    ['the first group after a leading delay', [{ delayMs: 100 }, 1], NODE],
    ['a later group', [3, 1], NODE],
  ])('accepts a request although the queue for %s is full now', async (_what, steps, full) => {
    createServices({ jobQueueCapacity: 1 });
    occupy(full);
    occupy(full);

    const id = await run(...steps);

    expect(['queued', 'running']).toContain(get(id).status);
  });

  it.each<[string, number[], string, number]>([
    ['the only group', [], 'steps 0-2', 0],
    ['the second group', [3], 'steps 1-3', 1],
  ])(
    'refuses a command of 8161 bytes in %s and queues nothing',
    async (_what, before, range, stepIndex) => {
      await padPair(MAX_COMMAND_BYTES + 1);
      const message = `${range}: command is 8161 bytes, over the 8160-byte limit`;

      expect(await rejection(run(...before, ...PAIR))).toEqual(
        refused(400, 'INVALID_COMMAND', message, stepIndex),
      );
      expect(jobChanges).toEqual([]);
      expect(published()).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('reports a command that is too large before an offline node', async () => {
    await padPair(MAX_COMMAND_BYTES + 1);
    presence.set(OTHER, false);

    expect(await rejection(run(3, ...PAIR))).toMatchObject({
      body: { code: 'INVALID_COMMAND', stepIndex: 1 },
    });
  });

  it('publishes a command of exactly 8160 bytes', async () => {
    await padPair(MAX_COMMAND_BYTES);

    await run(...PAIR);

    expect(Buffer.byteLength(JSON.stringify(transport.published[0]?.command))).toBe(
      MAX_COMMAND_BYTES,
    );
  });
});

/** A change to a button behind the back of the invalidation hook. */
interface Change {
  what: string;
  sql: (buttonId: number) => string;
  code: string;
}

/**
 * Writes the statement that moves a button's device to another node, or to none.
 *
 * @param nodeId The new node, as SQL.
 * @returns The statement for a button.
 */
const reroute = (nodeId: string) => (buttonId: number) =>
  `UPDATE devices SET nodeId = ${nodeId}
   WHERE id = (SELECT deviceId FROM buttons WHERE id = ${buttonId})`;

const CHANGES: Change[] = [
  {
    what: 'deleted',
    sql: (buttonId) => `DELETE FROM buttons WHERE id = ${buttonId}`,
    code: 'BUTTON_NOT_FOUND',
  },
  { what: 'left without a node', sql: reroute('NULL'), code: 'ROUTE_CHANGED' },
  { what: 'moved to another node', sql: reroute(`'${OTHER}'`), code: 'ROUTE_CHANGED' },
];

/** A sequence whose group of buttons 1 and 2 is still waiting. */
interface Waiting {
  id: string;
  /** Position of that group. */
  index: number;
  /** Jobs published before the group's turn, which stay the only ones. */
  sent: string[];
  /** Lets the group's turn come. */
  proceed: () => Promise<unknown>;
}

const WAITS: { when: string; arrange: () => Promise<Waiting> }[] = [
  {
    when: 'its first group waits in the queue',
    arrange: async () => {
      const blocker = occupy();
      const id = await run(1, 2);
      return { id, index: 0, sent: [blocker], proceed: () => done(blocker) };
    },
  },
  {
    when: 'a later group waits in the queue',
    arrange: async () => {
      const blocker = occupy();
      const id = await run(3, 1, 2);
      const [, first] = published();
      await done(first!);
      expect(groupStatuses(id)).toEqual(['completed', 'queued']);
      return { id, index: 1, sent: [blocker, first!], proceed: () => done(blocker) };
    },
  },
  {
    when: 'a backend delay runs before its group',
    arrange: async () => {
      const id = await run(3, { delayMs: 3000 }, 1, 2);
      const [first] = published();
      await done(first!);
      return { id, index: 1, sent: [first!], proceed: () => advance(3000) };
    },
  },
];

describe('a change that the invalidation hook does not see', () => {
  it.each(
    CHANGES.flatMap((change) =>
      WAITS.flatMap((wait) => [1, 2].map((buttonId) => ({ ...change, ...wait, buttonId }))),
    ),
  )(
    'fails the group when button $buttonId is $what while $when',
    async ({ sql, code, arrange, buttonId }) => {
      const { id, index, sent, proceed } = await arrange();

      await db.query(sql(buttonId));
      await proceed();
      await flush();

      expect(get(id)).toMatchObject({ status: 'failed', errorCode: code, outcomeUnknown: false });
      expect(get(id).groups[index]).toMatchObject({ status: 'failed', errorCode: code });
      await advance(60_000);
      expect(published()).toEqual(sent);
    },
  );

  it.each(CHANGES)('fails a waiting single send when its button is $what', async (change) => {
    const blocker = occupy();
    const { jobId } = await send.sendButton(1);

    await db.query(change.sql(1));
    await done(blocker);

    expect(jobs.get(jobId)).toMatchObject({ status: 'failed', errorCode: change.code });
    expect(published()).toEqual([blocker]);
  });
});

describe('the invalidation hook', () => {
  it.each(['button:1', 'device:1', 'button:2', 'device:3'])(
    'cancels a waiting group when told of %s',
    async (key) => {
      const blocker = occupy();
      const id = await run(1, 2, 3);

      invalidation.invalidate([key]);
      await done(blocker);
      await advance(60_000);

      expect(get(id)).toMatchObject({ status: 'cancelled', errorCode: 'INVALIDATED' });
      expect(groupStatuses(id)).toEqual(['cancelled', 'skipped']);
      expect(published()).toEqual([blocker]);
    },
  );

  it.each(['button:1', 'device:1'])(
    'cancels a waiting single send when told of %s',
    async (key) => {
      const blocker = occupy();
      const { jobId } = await send.sendButton(1);

      invalidation.invalidate([key]);
      await done(blocker);

      expect(jobs.get(jobId)).toMatchObject({ status: 'cancelled', errorCode: 'INVALIDATED' });
      expect(published()).toEqual([blocker]);
    },
  );

  it('leaves a sequence alone when told of a button it does not use', async () => {
    const blocker = occupy();
    const id = await run(1);

    invalidation.invalidate(['button:2', 'device:3']);
    await done(blocker);

    expect(groupStatuses(id)).toEqual(['running']);
  });
});

describe('a button relearned before it is sent', () => {
  /** What a relearn would store. */
  const NEWER = signalOf(900);

  it.each<[string, () => Promise<() => Promise<unknown>>]>([
    [
      'a queued single send',
      async () => {
        const blocker = occupy();
        await send.sendButton(1);
        return () => done(blocker);
      },
    ],
    [
      'a later group relearned during the one before',
      async () => {
        await run(3, 1);
        return () => done(published()[0]!);
      },
    ],
    [
      'a later group relearned during the delay before it',
      async () => {
        await run(3, { delayMs: 3000 }, 1);
        await done(published()[0]!);
        return () => advance(3000);
      },
    ],
    [
      'a later group relearned while it waits in the queue',
      async () => {
        const blocker = occupy();
        await run(3, 1);
        await done(published()[1]!);
        return () => done(blocker);
      },
    ],
  ])('keeps the signal saved at submission for %s', async (_what, arrange) => {
    const proceed = await arrange();

    await relearn(1, NEWER);
    await proceed();

    expect(sentSteps().at(-1)).toEqual({ nodeId: NODE, steps: [{ ir: signalOf(1) }] });
  });
});
