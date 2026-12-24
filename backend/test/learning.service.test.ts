import { HttpException, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config.js';
import { dataSourceOptions } from '../src/db/options.js';
import { Button } from '../src/devices/button.entity.js';
import { ButtonsService } from '../src/devices/buttons.service.js';
import { Device } from '../src/devices/device.entity.js';
import { JobInvalidation } from '../src/jobs/job-invalidation.service.js';
import type { Command } from '../src/jobs/job.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import type {
  LearnAccepted,
  LearningStatus,
  LearningSession,
} from '../src/learning/learning.dto.js';
import { LearningService } from '../src/learning/learning.service.js';
import {
  expectError,
  FakePresence,
  FakeTransport,
  httpError,
  SIGNAL,
  SIGNALS,
  testConfig,
} from './helpers.js';

const NODE = 'esp-a1b2c3';
/** The node of device 2, and so of button 3. */
const OTHER = 'esp-000001';
const T0 = new Date('2026-12-24T10:00:00Z');
/** The default `LEARNING_EXPIRY_MS`. */
const EXPIRY = 300_000;
/** A job that only keeps a node busy; its execution deadline is 6 s. */
const SEND: Command = {
  type: 'send',
  steps: [{ ir: { kind: 'code', protocol: 'NEC', value: '0x8E700FF', bits: 32 } }],
};
/** The largest command a node is sent, in bytes. */
const MAX_COMMAND_BYTES = 8160;
/** Every key of a session, sorted; the candidate is never one of them. */
const SESSION_KEYS = [
  'buttonId',
  'createdAt',
  'dispatchedAt',
  'errorCode',
  'expiresAt',
  'finishedAt',
  'id',
  'jobId',
  'lastTest',
  'nodeId',
  'status',
];
/** Room 1 with both nodes; TV (buttons 1 and 2) and Amp on `NODE`, Radio (button 3) on `OTHER`. */
const FIXTURES = [
  "INSERT INTO rooms(name) VALUES ('Den')",
  `INSERT INTO nodes(id, roomId) VALUES ('${NODE}', 1), ('${OTHER}', 1)`,
  `INSERT INTO devices(roomId, nodeId, name, type) VALUES (1, '${NODE}', 'TV', 'TV'),
     (1, '${OTHER}', 'Radio', 'SPEAKER'), (1, '${NODE}', 'Amp', 'SPEAKER')`,
  `INSERT INTO buttons(deviceId, name, updatedAt) VALUES (1, 'Power', '2020-01-01 00:00:00'),
     (1, 'Mute', '2020-01-01 00:00:00'), (2, 'Play', '2020-01-01 00:00:00')`,
  `UPDATE buttons SET signal = '${SIGNAL}', learnedAt = '2020-01-01 00:00:00.000' WHERE id = 2`,
];

let db: DataSource;
let config: AppConfig;
let transport: FakeTransport;
let presence: FakePresence;
let invalidation: JobInvalidation;
let jobs: JobsService;
let learning: LearningService;
/** Every session event, in order. */
let events: LearningSession[];

/**
 * (Re)creates the two services on the current fakes and database, collecting session events.
 *
 * @param overrides Settings to replace.
 */
function createServices(overrides: Partial<AppConfig> = {}): void {
  learning?.onModuleDestroy();
  jobs?.onModuleDestroy();
  config = testConfig(overrides);
  invalidation = new JobInvalidation();
  jobs = new JobsService(config, transport, presence, invalidation);
  const buttons = new ButtonsService(db.getRepository(Button), db.getRepository(Device));
  learning = new LearningService(config, db, jobs, buttons, invalidation);
  events = [];
  learning.changes$.subscribe((session) => events.push(session));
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
const published = () => transport.published.map((sent) => sent.command.id);

/**
 * Finds what was published for a job.
 *
 * @param jobId Job ID.
 * @returns The command, or undefined if it was never published.
 */
const commandOf = (jobId: string) =>
  transport.published.find((sent) => sent.command.id === jobId)?.command;

/**
 * Delivers a node's reply and lets the outcome handlers run.
 *
 * @param jobId The job it answers.
 * @param body The rest of the reply.
 * @param node Who sends it.
 * @returns Resolves once handled.
 */
async function reply(jobId: string, body: Record<string, unknown>, node = NODE): Promise<void> {
  transport.reply(node, { id: jobId, ...body });
  await flush();
}

/**
 * Lets a node report a capture.
 *
 * @param jobId The learn job.
 * @param signal What it captured.
 * @param node Who sends it.
 * @returns Resolves once handled.
 */
const learned = (jobId: string, signal: unknown = SIGNALS.code, node = NODE) =>
  reply(jobId, { result: 'learned', signal }, node);

/**
 * Lets a node report success.
 *
 * @param jobId The send job.
 * @returns Resolves once handled.
 */
const done = (jobId: string) => reply(jobId, { result: 'done' });

/**
 * Submits a send that keeps `NODE` busy until it is answered.
 *
 * @returns Its job ID.
 */
const occupy = () => jobs.submit({ nodeId: NODE, command: SEND }).job.id;

/**
 * Learns a button on a free node and lets the node capture.
 *
 * @param buttonId The button.
 * @param signal What the node captures.
 * @returns The accepted session and capture job.
 */
async function capture(buttonId = 1, signal: unknown = SIGNALS.code): Promise<LearnAccepted> {
  const accepted = await learning.learn(buttonId);
  await learned(accepted.jobId, signal, buttonId === 3 ? OTHER : NODE);
  return accepted;
}

/** Ways to bring a new session of button 1 into a state; each returns the session ID. */
const STATES = {
  queued: async () => {
    occupy();
    return (await learning.learn(1)).sessionId;
  },
  dispatched: async () => (await learning.learn(1)).sessionId,
  ready: async () => (await capture()).sessionId,
  testing: async () => {
    const { sessionId } = await capture();
    learning.test(sessionId);
    return sessionId;
  },
  failed: async () => {
    const { sessionId, jobId } = await learning.learn(1);
    await reply(jobId, { result: 'timeout' });
    return sessionId;
  },
  discarded: async () => {
    const { sessionId } = await capture();
    learning.discard(sessionId);
    return sessionId;
  },
  superseded: async () => {
    const { sessionId } = await capture();
    await learning.learn(1);
    return sessionId;
  },
  invalidated: async () => {
    const { sessionId } = await capture();
    invalidation.invalidate(['button:1']);
    return sessionId;
  },
  expired: async () => {
    const { sessionId } = await capture();
    await advance(config.learningExpiryMs);
    return sessionId;
  },
  confirmed: async () => {
    const { sessionId } = await capture();
    await learning.confirm(sessionId);
    return sessionId;
  },
};

/** One of the states of `STATES`. */
type State = keyof typeof STATES;

/** The states a session never leaves. */
const FINAL: State[] = ['failed', 'discarded', 'superseded', 'invalidated', 'expired', 'confirmed'];

/** The states in which a session has no candidate to test or confirm. */
const NOT_READY: State[] = ['queued', 'dispatched', ...FINAL];

/**
 * Measures the command that would test a signal, with a job ID of 36 characters.
 *
 * @param ir The signal.
 * @returns Its size in bytes.
 */
const testCommandBytes = (ir: unknown) =>
  Buffer.byteLength(JSON.stringify({ id: '0'.repeat(36), type: 'send', steps: [{ ir }] }));

/**
 * Pads a code signal with an extra field until the command that would test it has a given size. The
 * padding is mostly two-byte characters, so the command has far fewer characters than bytes.
 *
 * @param bytes Size of the whole command.
 * @returns The signal.
 */
function signalSentAs(bytes: number): Record<string, unknown> {
  const room = bytes - testCommandBytes({ ...SIGNALS.code, note: '' });
  return { ...SIGNALS.code, note: 'é'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2) };
}

/**
 * Writes one argument of a log call as text, keeping the message and stack of an error.
 *
 * @param part The argument.
 * @returns The text.
 */
const logText = (part: unknown) =>
  part instanceof Error ? `${part.message} ${part.stack}` : JSON.stringify(part);

/**
 * Reads the status of a session.
 *
 * @param sessionId Session ID.
 * @returns The status.
 */
const status = (sessionId: string) => learning.get(sessionId).status;

/**
 * Lists the statuses announced for one session.
 *
 * @param sessionId Session ID.
 * @returns The statuses, in order.
 */
const announced = (sessionId: string) =>
  events.filter((event) => event.id === sessionId).map((event) => event.status);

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
 * The error a session in a state without a candidate answers test and confirm with.
 *
 * @param sessionId Session ID.
 * @param state Its state.
 * @returns The message and code.
 */
const notCandidate = (sessionId: string, state: State): [string, string] =>
  state === 'testing'
    ? [
        `Learning session ${sessionId} is being tested; wait for the test to end`,
        'TEST_IN_PROGRESS',
      ]
    : [`Learning session ${sessionId} is ${state}, not ready`, 'SESSION_NOT_READY'];

/**
 * Reads the stored buttons.
 *
 * @returns Every row, by ID.
 */
const buttonRows = (): Promise<Record<string, unknown>[]> =>
  db.query('SELECT * FROM buttons ORDER BY id');

/**
 * Reads the columns of a button that learning may write.
 *
 * @param id Button ID.
 * @returns The row, as a list of one.
 */
const stored = (id = 1): Promise<Record<string, unknown>[]> =>
  db.query('SELECT signal, learnedAt, updatedAt FROM buttons WHERE id = ?', [id]);

/**
 * Makes every write of a signal fail, on the services' own connection.
 *
 * @returns Resolves once the trigger exists.
 */
const failSignalWrites = () =>
  db.query(
    'CREATE TEMP TRIGGER fail_signal BEFORE UPDATE OF signal ON buttons ' +
      "BEGIN SELECT RAISE(ABORT, 'forced'); END",
  );

/** A way to make the job service refuse a job for `NODE`: name, cause, status, message, code. */
type Refusal = [string, () => unknown, number, string, string];

/** Every refusal that depends on the job service; the queue one needs `jobQueueCapacity: 1`. */
const REFUSALS: Refusal[] = [
  [
    'its node is offline',
    () => presence.set(NODE, false),
    409,
    `Node ${NODE} is offline`,
    'NODE_OFFLINE',
  ],
  [
    'the broker is down',
    () => (transport.connected = false),
    409,
    'Not connected to the MQTT broker',
    'MQTT_DISCONNECTED',
  ],
  [
    'its queue is full',
    () => [occupy(), occupy()],
    429,
    `Node ${NODE} already has 1 jobs waiting`,
    'QUEUE_FULL',
  ],
];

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
  learning?.onModuleDestroy();
  jobs?.onModuleDestroy();
  vi.useRealTimers();
  await db?.destroy();
});

describe('capturing', () => {
  it('announces a session on a free node once, as dispatched, and can return it at once', async () => {
    const { sessionId, jobId } = await learning.learn(1);

    const session = learning.get(sessionId);
    expect(session).toEqual({
      id: sessionId,
      buttonId: 1,
      nodeId: NODE,
      status: 'dispatched',
      errorCode: null,
      jobId,
      dispatchedAt: T0,
      expiresAt: null,
      lastTest: null,
      createdAt: T0,
      finishedAt: null,
    });
    expect(events).toEqual([session]);
    expect(commandOf(jobId)).toEqual({ id: jobId, type: 'learn', timeout_ms: 15_000 });
  });

  it('stays queued until the node is free, then is dispatched when the job starts', async () => {
    const busy = occupy();
    const { sessionId, jobId } = await learning.learn(1);
    expect(learning.get(sessionId)).toMatchObject({
      status: 'queued',
      jobId,
      dispatchedAt: null,
      expiresAt: null,
    });
    expect(published()).toEqual([busy]);

    await advance(1000);
    await done(busy);

    expect(published()).toEqual([busy, jobId]);
    const { startedAt } = jobs.get(jobId);
    expect(startedAt).toEqual(new Date('2026-12-24T10:00:01.000Z'));
    expect(learning.get(sessionId)).toMatchObject({
      status: 'dispatched',
      dispatchedAt: startedAt,
    });
    expect(announced(sessionId)).toEqual(['queued', 'dispatched']);
  });

  it.each(
    Object.entries(SIGNALS).flatMap(([kind, signal]) => [
      { kind, signal, when: 'after learn returned', early: false },
      { kind, signal, when: 'before learn returned to its caller', early: true },
    ]),
  )(
    'makes the session ready for 300 s when a $kind signal arrives $when',
    async ({ signal, early }) => {
      await advance(1000);
      if (early) {
        const publish = transport.publishCommand.bind(transport);
        vi.spyOn(transport, 'publishCommand').mockImplementationOnce((nodeId, payload) => {
          const sent = publish(nodeId, payload);
          const { id }: { id: string } = JSON.parse(payload);
          queueMicrotask(() => transport.reply(nodeId, { id, result: 'learned', signal }));
          return sent;
        });
      }

      const { sessionId, jobId } = await learning.learn(1);
      if (early) await flush();
      else await learned(jobId, signal);

      const session = learning.get(sessionId);
      expect(session).toMatchObject({
        status: 'ready',
        errorCode: null,
        jobId,
        expiresAt: new Date(T0.getTime() + 1000 + EXPIRY),
        lastTest: null,
        finishedAt: null,
      });
      expect(Object.keys(session).toSorted()).toEqual(SESSION_KEYS);
      expect(announced(sessionId)).toEqual(['dispatched', 'ready']);
      expect(events.at(-1)).toEqual(session);
      expect(jobs.get(jobId).status).toBe('completed');
    },
  );

  it.each<[string, Record<string, unknown>]>([
    ['an empty object', {}],
    ['an unknown kind', { kind: 'wave' }],
    ['65 bits', { ...SIGNALS.code, bits: 65 }],
    ['a signal whose send command is one byte too large', signalSentAs(MAX_COMMAND_BYTES + 1)],
  ])('fails the session as INVALID_SIGNAL when learned carries %s', async (_name, signal) => {
    const { sessionId, jobId } = await capture(1, signal);

    const failed = {
      status: 'failed',
      errorCode: 'INVALID_SIGNAL',
      expiresAt: null,
      finishedAt: T0,
    };
    expect(learning.get(sessionId)).toMatchObject(failed);
    expect(announced(sessionId)).toEqual(['dispatched', 'failed']);
    expect(jobs.get(jobId).status).toBe('completed');
  });

  it('makes a capture whose send command is exactly at the limit ready, and can test it', async () => {
    const { sessionId } = await capture(1, signalSentAs(MAX_COMMAND_BYTES));
    expect(status(sessionId)).toBe('ready');

    const { jobId } = learning.test(sessionId);

    expect(Buffer.byteLength(JSON.stringify(commandOf(jobId)))).toBe(MAX_COMMAND_BYTES);
  });

  it.each<[string, Record<string, unknown>]>([
    ['no signal', {}],
    ['a signal that is no object', { signal: 'NEC 0x8E700FF' }],
  ])(
    'drops a learned reply with %s, so the session fails as NO_REPLY after 20 s',
    async (_name, fields) => {
      const { sessionId, jobId } = await learning.learn(1);
      await reply(jobId, { result: 'learned', ...fields });

      await advance(19_999);
      expect(status(sessionId)).toBe('dispatched');
      await advance(1);

      expect(learning.get(sessionId)).toMatchObject({ status: 'failed', errorCode: 'NO_REPLY' });
    },
  );

  it.each<[string, Record<string, unknown>, string[], LearningStatus]>([
    [
      'a valid capture, tested and confirmed',
      { kind: 'code', protocol: 'SECRET_PROTOCOL', value: '0xFEEDFACE1', bits: 40 },
      ['FEEDFACE', 'SECRET_PROTOCOL'],
      'ready',
    ],
    [
      'a code of 17 digits',
      { kind: 'code', protocol: 'SECRET_PROTOCOL', value: '0xFEEDFACE1FEEDFACE', bits: 32 },
      ['FEEDFACE', 'SECRET_PROTOCOL'],
      'failed',
    ],
    [
      'a raw timing of 0',
      { kind: 'raw', freq_khz: 38, timings: [48_271, 51_973, 0] },
      ['48271', '51973'],
      'failed',
    ],
  ])('writes no part of %s to the log', async (_name, signal, secrets, expected) => {
    const lines: string[] = [];
    const record = (...line: unknown[]) => void lines.push(line.map(logText).join(' '));
    Logger.overrideLogger({
      log: record,
      error: record,
      warn: record,
      debug: record,
      verbose: record,
    });
    try {
      const { sessionId } = await capture(1, signal);
      expect(status(sessionId)).toBe(expected);
      if (expected === 'ready') {
        await done(learning.test(sessionId).jobId);
        await learning.confirm(sessionId);
      }
      expect(status(sessionId)).toBe(expected === 'ready' ? 'confirmed' : expected);
      // The job service logs this one, which shows that the recorder is live.
      await done('stray');
    } finally {
      Logger.overrideLogger(false); // as `beforeAll` leaves it
    }

    const logged = lines.join('\n');
    expect(logged).toContain('Ignored reply');
    for (const secret of secrets) expect(logged).not.toContain(secret);
  });

  it.each<[string, Partial<AppConfig>, (jobId: string) => unknown]>([
    ['CANCELLED', {}, (jobId) => jobs.cancel(jobId)],
    ['EXPIRED', { jobMaxWaitMs: 1000 }, () => advance(1000)],
    ['NODE_OFFLINE', {}, () => presence.set(NODE, false)],
    [
      'MQTT_DISCONNECTED',
      {},
      () => {
        transport.connected = false;
        presence.set(NODE, false);
      },
    ],
  ])(
    'fails a session whose waiting capture ends as %s, without sending it',
    async (errorCode, overrides, end) => {
      createServices(overrides);
      occupy();
      const { sessionId, jobId } = await learning.learn(1);

      await end(jobId);
      await flush();

      expect(jobs.get(jobId).errorCode).toBe(errorCode);
      expect(learning.get(sessionId)).toMatchObject({
        status: 'failed',
        errorCode,
        dispatchedAt: null,
        finishedAt: expect.any(Date),
      });
      expect(announced(sessionId)).toEqual(['queued', 'failed']);
      expect(published()).not.toContain(jobId);
    },
  );
});

describe('a refused learn', () => {
  it.each<Refusal>([
    [
      'its device has no node',
      () => db.query('UPDATE devices SET nodeId = NULL WHERE id = 1'),
      409,
      'Button 1 has no node: assign one to its device first',
      'NODE_UNASSIGNED',
    ],
    ...REFUSALS,
  ])(
    'leaves the ready session with its expiry, and says nothing, because %s',
    async (_name, cause, code, message, errorCode) => {
      createServices({ jobQueueCapacity: 1 });
      const { sessionId } = await capture();
      await advance(1000);
      await cause();
      const before = learning.get(sessionId);
      const said = events.length;
      const sent = published();

      expectError(await rejection(learning.learn(1)), code, message, errorCode);

      expect(learning.get(sessionId)).toEqual(before);
      expect(events).toHaveLength(said);
      expect(published()).toEqual(sent);
      await advance(EXPIRY - 1001);
      expect(status(sessionId)).toBe('ready');
      await advance(1);
      expect(status(sessionId)).toBe('expired');
    },
  );

  it("keeps the button's waiting session when its own capture fills the queue", async () => {
    createServices({ jobQueueCapacity: 1 });
    const busy = occupy();
    const { sessionId, jobId } = await learning.learn(1);

    expectError(
      await rejection(learning.learn(1)),
      429,
      `Node ${NODE} already has 1 jobs waiting`,
      'QUEUE_FULL',
    );

    expect(announced(sessionId)).toEqual(['queued']);
    await done(busy);
    await learned(jobId);
    expect(status(sessionId)).toBe('ready');
  });
});

describe('testing a candidate', () => {
  /** How a test ends: name, whether it waits, what ends it, and its job afterwards. */
  type Ending = [string, boolean, (jobId: string) => unknown, string, string | null];

  it.each<Ending>([
    ['completed', false, (jobId) => done(jobId), 'completed', null],
    [
      'failed',
      false,
      (jobId) => reply(jobId, { result: 'failed', reason: 'send_failed' }),
      'failed',
      'COMMAND_FAILED',
    ],
    ['refused as busy', false, (jobId) => reply(jobId, { result: 'busy' }), 'failed', 'NODE_BUSY'],
    ['not answered', false, () => advance(6000), 'timed_out', 'NO_REPLY'],
    ['cancelled while waiting', true, (jobId) => jobs.cancel(jobId), 'cancelled', 'CANCELLED'],
    ['lost with its node', false, () => presence.set(NODE, false), 'failed', 'CONNECTION_LOST'],
    [
      'not published',
      false,
      (jobId) =>
        transport.published
          .find((sent) => sent.command.id === jobId)
          ?.reject(new Error('write failed')),
      'failed',
      'PUBLISH_FAILED',
    ],
  ])(
    'returns to ready after a test that was %s, sends nothing again and can test once more',
    async (_name, waits, end, jobStatus, errorCode) => {
      const { sessionId } = await capture();
      const busy = waits ? occupy() : null;
      const { jobId } = learning.test(sessionId);
      expect(learning.get(sessionId)).toMatchObject({ status: 'testing', jobId, expiresAt: null });
      await advance(1000);

      await end(jobId);
      await flush();

      const job = jobs.get(jobId);
      expect(job).toMatchObject({ status: jobStatus, errorCode });
      const session = learning.get(sessionId);
      expect(session).toMatchObject({
        status: 'ready',
        errorCode: null,
        jobId,
        expiresAt: new Date(Number(job.finishedAt) + EXPIRY),
      });
      expect(session.lastTest).toEqual(job);

      if (busy) await done(busy);
      const sent = published();
      expect(sent.filter((id) => id === jobId)).toHaveLength(waits ? 0 : 1);
      presence.set(NODE, true);
      await advance(10_000);
      expect(published()).toEqual(sent);

      const second = learning.test(sessionId);
      expect(commandOf(second.jobId)).toEqual({
        id: second.jobId,
        type: 'send',
        steps: [{ ir: SIGNALS.code }],
      });
      await done(second.jobId);
      expect(learning.get(sessionId)).toMatchObject({
        status: 'ready',
        lastTest: { id: second.jobId, status: 'completed' },
      });
      expect(announced(sessionId)).toEqual([
        'dispatched',
        'ready',
        'testing',
        'ready',
        'testing',
        'ready',
      ]);
    },
  );

  it.each(REFUSALS)(
    'keeps the session ready with its expiry when a test is refused because %s',
    async (_name, cause, code, message, errorCode) => {
      createServices({ jobQueueCapacity: 1 });
      const { sessionId } = await capture();
      await advance(1000);
      await cause();
      const before = learning.get(sessionId);
      const said = events.length;
      const sent = published();

      expectError(
        httpError(() => learning.test(sessionId)),
        code,
        message,
        errorCode,
      );

      expect(learning.get(sessionId)).toEqual(before);
      expect(events).toHaveLength(said);
      expect(published()).toEqual(sent);
      await advance(EXPIRY - 1000);
      expect(status(sessionId)).toBe('expired');
    },
  );

  it.each<State>([...NOT_READY, 'testing'])(
    'refuses to test a session that is %s, and sends nothing',
    async (state) => {
      const sessionId = await STATES[state]();
      const before = learning.get(sessionId);
      const sent = published();

      expectError(
        httpError(() => learning.test(sessionId)),
        409,
        ...notCandidate(sessionId, state),
      );

      expect(learning.get(sessionId)).toEqual(before);
      expect(published()).toEqual(sent);
    },
  );
});

describe('confirming', () => {
  it.each<State>([...NOT_READY, 'testing'])(
    'refuses to confirm a session that is %s, and writes nothing',
    async (state) => {
      const sessionId = await STATES[state]();
      const before = await buttonRows();

      expectError(
        await rejection(learning.confirm(sessionId)),
        409,
        ...notCandidate(sessionId, state),
      );

      expect(await buttonRows()).toEqual(before);
      expect(status(sessionId)).toBe(state);
    },
  );

  it('writes once when two confirmations arrive in the same tick', async () => {
    const { sessionId } = await capture();
    await db.query('CREATE TEMP TABLE writes(buttonId integer)');
    await db.query(
      'CREATE TEMP TRIGGER count_writes AFTER UPDATE OF signal, learnedAt ON buttons ' +
        'BEGIN INSERT INTO writes VALUES (NEW.id); END',
    );

    const results = await Promise.allSettled([
      learning.confirm(sessionId),
      learning.confirm(sessionId),
    ]);

    const failures = results.filter((result) => result.status === 'rejected');
    expect(failures).toHaveLength(1);
    expectError(
      await rejection(Promise.reject(failures[0]?.reason)),
      409,
      ...notCandidate(sessionId, 'confirmed'),
    );
    expect(await db.query('SELECT buttonId FROM writes')).toEqual([{ buttonId: 1 }]);
    expect(announced(sessionId)).toEqual(['dispatched', 'ready', 'confirmed']);
  });

  it.each<[string, string, number, string, string]>([
    [
      'was deleted',
      'DELETE FROM buttons WHERE id = 1',
      404,
      'Button 1 not found',
      'BUTTON_NOT_FOUND',
    ],
    [
      'lost its node',
      'UPDATE devices SET nodeId = NULL WHERE id = 1',
      409,
      `Button 1 no longer uses node ${NODE}; learn it again`,
      'ROUTE_CHANGED',
    ],
    [
      'got another node',
      `UPDATE devices SET nodeId = '${OTHER}' WHERE id = 1`,
      409,
      `Button 1 no longer uses node ${NODE}; learn it again`,
      'ROUTE_CHANGED',
    ],
    [
      'moved to another device of the same node',
      'UPDATE buttons SET deviceId = 3 WHERE id = 1',
      409,
      `Button 1 no longer uses node ${NODE}; learn it again`,
      'ROUTE_CHANGED',
    ],
  ])(
    'invalidates the session instead of writing when the button %s without the hook knowing',
    async (_change, sql, code, message, errorCode) => {
      const { sessionId } = await capture();
      await db.query(sql);
      const before = await buttonRows();

      expectError(await rejection(learning.confirm(sessionId)), code, message, errorCode);

      expect(await buttonRows()).toEqual(before);
      expect(learning.get(sessionId)).toMatchObject({
        status: 'invalidated',
        expiresAt: null,
        finishedAt: T0,
      });
      expect(announced(sessionId)).toEqual(['dispatched', 'ready', 'invalidated']);
      await advance(EXPIRY);
      expect(status(sessionId)).toBe('invalidated');
    },
  );

  it.each([
    ['an unlearned', 1],
    ['a learned', 2],
  ])(
    'keeps %s button and the ready candidate when the write fails, so confirm can be retried',
    async (_kind, buttonId) => {
      const { sessionId } = await capture(buttonId);
      await failSignalWrites();
      const rows = await buttonRows();
      const before = learning.get(sessionId);
      const said = events.length;

      const reason: unknown = await learning.confirm(sessionId).then(
        () => null,
        (e: unknown) => e,
      );

      expect(String(reason)).toContain('forced');
      expect(reason).not.toBeInstanceOf(HttpException);
      expect(await buttonRows()).toEqual(rows);
      expect(learning.get(sessionId)).toEqual(before);
      expect(events).toHaveLength(said);

      await db.query('DROP TRIGGER fail_signal');
      await expect(learning.confirm(sessionId)).resolves.toMatchObject({
        id: buttonId,
        isLearned: true,
      });
      expect(await stored(buttonId)).toMatchObject([{ signal: JSON.stringify(SIGNALS.code) }]);
      expect(status(sessionId)).toBe('confirmed');
    },
  );

  it('still expires a candidate on time after its write failed', async () => {
    const { sessionId } = await capture();
    await advance(1000);
    await failSignalWrites();
    await expect(learning.confirm(sessionId)).rejects.toThrow(/forced/);

    await advance(EXPIRY - 1001);
    expect(status(sessionId)).toBe('ready');
    await advance(1);

    expect(status(sessionId)).toBe('expired');
  });

  it('confirms while the node is offline, returning the button without its signal', async () => {
    const { sessionId } = await capture();
    presence.set(NODE, false);

    const button = await learning.confirm(sessionId);

    expect(button).toMatchObject({ id: 1, isLearned: true, learnedAt: expect.any(Date) });
    expect(button).not.toHaveProperty('signal');
    expect(await stored()).toMatchObject([{ signal: JSON.stringify(SIGNALS.code) }]);
    expect(status(sessionId)).toBe('confirmed');
  });
});

/** Something that happens to a fresh capture job: name, what, and the session afterwards. */
type Outcome = [string, (accepted: LearnAccepted) => unknown, LearningStatus, string | null];

describe.each([
  ['an unlearned', 1],
  ['a learned', 2],
])('%s button without a confirmation', (_kind, buttonId) => {
  it.each<Outcome>([
    ['a capture', ({ jobId }) => learned(jobId), 'ready', null],
    [
      'a test',
      async ({ sessionId, jobId }) => {
        await learned(jobId);
        await done(learning.test(sessionId).jobId);
      },
      'ready',
      null,
    ],
    [
      'a discard',
      async ({ sessionId, jobId }) => {
        await learned(jobId);
        learning.discard(sessionId);
      },
      'discarded',
      null,
    ],
    [
      'an invalid capture',
      ({ jobId }) => learned(jobId, { kind: 'wave' }),
      'failed',
      'INVALID_SIGNAL',
    ],
    ['a timeout', ({ jobId }) => reply(jobId, { result: 'timeout' }), 'failed', 'LEARN_TIMEOUT'],
    [
      'a failure',
      ({ jobId }) => reply(jobId, { result: 'failed', reason: 'capture_too_large' }),
      'failed',
      'COMMAND_FAILED',
    ],
    ['a busy node', ({ jobId }) => reply(jobId, { result: 'busy' }), 'failed', 'NODE_BUSY'],
    ['a disconnect', () => presence.set(NODE, false), 'failed', 'CONNECTION_LOST'],
    [
      'an expiry',
      async ({ jobId }) => {
        await learned(jobId);
        await advance(EXPIRY);
      },
      'expired',
      null,
    ],
  ])('keeps its row through %s', async (_name, happen, expected, errorCode) => {
    const before = await stored(buttonId);
    const accepted = await learning.learn(buttonId);

    await happen(accepted);
    await flush();

    expect(learning.get(accepted.sessionId)).toMatchObject({ status: expected, errorCode });
    expect(await stored(buttonId)).toEqual(before);
  });
});

describe('expiry and retention', () => {
  it('expires a ready session after LEARNING_EXPIRY_MS', async () => {
    createServices({ learningExpiryMs: 1000 });
    const { sessionId } = await capture();
    expect(learning.get(sessionId).expiresAt).toEqual(new Date('2026-12-24T10:00:01.000Z'));

    await advance(999);
    expect(status(sessionId)).toBe('ready');
    await advance(1);

    expect(learning.get(sessionId)).toMatchObject({
      status: 'expired',
      errorCode: null,
      expiresAt: null,
      finishedAt: new Date('2026-12-24T10:00:01.000Z'),
    });
    expect(announced(sessionId)).toEqual(['dispatched', 'ready', 'expired']);
  });

  it('suspends the expiry during a test and restarts it in full afterwards', async () => {
    createServices({ learningExpiryMs: 1000 });
    const { sessionId } = await capture();
    await advance(500);
    const { jobId } = learning.test(sessionId);
    await advance(5000);
    expect(status(sessionId)).toBe('testing');

    await done(jobId);

    expect(learning.get(sessionId).expiresAt).toEqual(new Date('2026-12-24T10:00:06.500Z'));
    await advance(999);
    expect(status(sessionId)).toBe('ready');
    await advance(1);
    expect(status(sessionId)).toBe('expired');
  });

  it.each(FINAL)(
    'keeps a session that is %s readable for JOB_RETENTION_MS, then answers 404',
    async (state) => {
      createServices({ jobRetentionMs: 60_000 });
      const sessionId = await STATES[state]();

      await advance(59_999);
      expect(status(sessionId)).toBe(state);
      await advance(1);

      expectError(
        httpError(() => learning.get(sessionId)),
        404,
        `Learning session ${sessionId} not found`,
        'LEARNING_SESSION_NOT_FOUND',
      );
    },
  );

  it('keeps an open session well past JOB_RETENTION_MS', async () => {
    createServices({ jobRetentionMs: 1000 });
    const { sessionId } = await capture();

    await advance(60_000);

    expect(status(sessionId)).toBe('ready');
  });
});

describe('discarding', () => {
  it('cancels a waiting capture, which is never sent', async () => {
    const busy = occupy();
    const { sessionId, jobId } = await learning.learn(1);

    learning.discard(sessionId);

    expect(status(sessionId)).toBe('discarded');
    expect(jobs.get(jobId)).toMatchObject({ status: 'cancelled', errorCode: 'INVALIDATED' });
    await done(busy);
    expect(published()).toEqual([busy]);
    expect(announced(sessionId)).toEqual(['queued', 'discarded']);
  });

  it('leaves a sent capture running, so the next job waits, and drops the late signal', async () => {
    const { sessionId, jobId } = await learning.learn(1);

    learning.discard(sessionId);
    const next = occupy();

    expect(jobs.get(next).status).toBe('queued');
    expect(published()).toEqual([jobId]);
    await learned(jobId);
    expect(published()).toEqual([jobId, next]);
    expect(jobs.get(jobId).status).toBe('completed');
    expect(status(sessionId)).toBe('discarded');
    expect(announced(sessionId)).toEqual(['dispatched', 'discarded']);
  });

  it('drops a ready candidate for good', async () => {
    const { sessionId } = await capture();

    learning.discard(sessionId);

    const discarded = { status: 'discarded', expiresAt: null, finishedAt: T0 };
    expect(learning.get(sessionId)).toMatchObject(discarded);
    await advance(EXPIRY);
    expect(learning.get(sessionId)).toMatchObject(discarded);
    expect(announced(sessionId)).toEqual(['dispatched', 'ready', 'discarded']);
  });

  it('cancels a waiting test, which is never sent', async () => {
    const { sessionId, jobId: captureId } = await capture();
    const busy = occupy();
    const { jobId } = learning.test(sessionId);

    learning.discard(sessionId);

    expect(jobs.get(jobId)).toMatchObject({ status: 'cancelled', errorCode: 'INVALIDATED' });
    await done(busy);
    expect(published()).toEqual([captureId, busy]);
    expect(announced(sessionId)).toEqual(['dispatched', 'ready', 'testing', 'discarded']);
  });

  it('lets a running test end normally without reviving the session', async () => {
    const { sessionId } = await capture();
    const { jobId } = learning.test(sessionId);

    learning.discard(sessionId);

    expect(jobs.get(jobId).status).toBe('running');
    await done(jobId);
    expect(jobs.get(jobId).status).toBe('completed');
    expect(learning.get(sessionId)).toMatchObject({ status: 'discarded', lastTest: null });
    expect(announced(sessionId)).toEqual(['dispatched', 'ready', 'testing', 'discarded']);
  });

  it.each(FINAL)('refuses to discard a session that is %s', async (state) => {
    const sessionId = await STATES[state]();
    const before = learning.get(sessionId);
    const said = events.length;

    expectError(
      httpError(() => learning.discard(sessionId)),
      409,
      `Learning session ${sessionId} is already ${state}`,
      'SESSION_FINISHED',
    );

    expect(learning.get(sessionId)).toEqual(before);
    expect(events).toHaveLength(said);
  });
});

// The hook in the states that the HTTP tests do not reach.
describe('invalidating a button', () => {
  /** A session with a job waiting behind the one that keeps the node busy. */
  interface Waiting {
    sessionId: string;
    jobId: string;
    busy: string;
  }

  it.each<[string, () => Promise<Waiting>]>([
    [
      'capture',
      async () => {
        const busy = occupy();
        const { sessionId, jobId } = await learning.learn(1);
        return { sessionId, jobId, busy };
      },
    ],
    [
      'test',
      async () => {
        const { sessionId } = await capture();
        const busy = occupy();
        return { sessionId, jobId: learning.test(sessionId).jobId, busy };
      },
    ],
  ])('ends a session whose %s is waiting, and never sends it', async (_kind, start) => {
    const { sessionId, jobId, busy } = await start();

    invalidation.invalidate(['button:1']);
    await flush();
    await done(busy);

    expect(jobs.get(jobId)).toMatchObject({ status: 'cancelled', errorCode: 'INVALIDATED' });
    expect(published()).not.toContain(jobId);
    expect(learning.get(sessionId)).toMatchObject({ status: 'invalidated', errorCode: null });
    expect(announced(sessionId).at(-1)).toBe('invalidated');
  });

  it('ends a session whose test is running, and the outcome does not revive it', async () => {
    const { sessionId } = await capture();
    const { jobId } = learning.test(sessionId);

    invalidation.invalidate(['button:1']);
    await done(jobId);

    expect(jobs.get(jobId).status).toBe('completed');
    expect(learning.get(sessionId)).toMatchObject({ status: 'invalidated', lastTest: null });
  });
});

describe('a second learn of the same button', () => {
  /** An open session of button 1, and how to free its node afterwards. */
  interface Open {
    sessionId: string;
    /** Ends what holds the node, if anything does. */
    free: () => unknown;
    /** Its jobs that were still waiting. */
    waiting: string[];
  }

  it.each<[string, () => Promise<Open>]>([
    [
      'queued',
      async () => {
        const busy = occupy();
        const { sessionId, jobId } = await learning.learn(1);
        return { sessionId, free: () => done(busy), waiting: [jobId] };
      },
    ],
    [
      'dispatched',
      async () => {
        const { sessionId, jobId } = await learning.learn(1);
        // The late capture of the old session.
        return { sessionId, free: () => learned(jobId), waiting: [] };
      },
    ],
    [
      'ready',
      async () => {
        const { sessionId } = await capture();
        return { sessionId, free: () => undefined, waiting: [] };
      },
    ],
    [
      'waiting for its test',
      async () => {
        const { sessionId } = await capture();
        const busy = occupy();
        const { jobId } = learning.test(sessionId);
        return { sessionId, free: () => done(busy), waiting: [jobId] };
      },
    ],
    [
      'being tested',
      async () => {
        const { sessionId } = await capture();
        const { jobId } = learning.test(sessionId);
        return { sessionId, free: () => done(jobId), waiting: [] };
      },
    ],
  ])(
    'supersedes a session that is %s, captures for the new one and leaves other buttons alone',
    async (_state, open) => {
      const bystander = await capture(2);
      const { sessionId, free, waiting } = await open();
      const untouched = learning.get(bystander.sessionId);
      await advance(1000);

      const fresh = await learning.learn(1);

      const superseded = {
        status: 'superseded',
        errorCode: null,
        expiresAt: null,
        finishedAt: new Date(),
      };
      expect(learning.get(sessionId)).toMatchObject(superseded);
      expect(waiting.map((id) => jobs.get(id).errorCode)).toEqual(waiting.map(() => 'INVALIDATED'));
      await free();
      expect(published().filter((id) => waiting.includes(String(id)))).toEqual([]);
      expect(status(fresh.sessionId)).toBe('dispatched');
      await learned(fresh.jobId, SIGNALS.state);
      expect(status(fresh.sessionId)).toBe('ready');
      expect(learning.get(sessionId)).toMatchObject(superseded);
      expect(announced(sessionId).at(-1)).toBe('superseded');
      expect(learning.get(bystander.sessionId)).toEqual(untouched);
    },
  );
});

describe('races in one tick', () => {
  it.each<[string, (sessionId: string) => unknown, LearningStatus, State]>([
    ['test', (sessionId) => learning.test(sessionId), 'testing', 'testing'],
    ['discard', (sessionId) => learning.discard(sessionId), 'discarded', 'discarded'],
  ])(
    'lets a %s that follows a confirm in the same tick win, writing nothing',
    async (_name, act, expected, state) => {
      const { sessionId } = await capture();
      const before = await buttonRows();

      const confirming = learning.confirm(sessionId);
      act(sessionId);

      expectError(await rejection(confirming), 409, ...notCandidate(sessionId, state));
      expect(await buttonRows()).toEqual(before);
      expect(status(sessionId)).toBe(expected);
    },
  );

  // No await may sit between the check and the write: whenever the other request arrives, exactly
  // one of the two takes effect.
  describe.each<[string, (sessionId: string) => unknown, LearningStatus]>([
    ['test', (sessionId) => learning.test(sessionId), 'testing'],
    ['discard', (sessionId) => learning.discard(sessionId), 'discarded'],
  ])('a %s during a confirm', (_name, act, expected) => {
    it.each(Array.from({ length: 12 }, (_, ticks) => ticks))(
      'is refused exactly when the confirm writes, arriving at microtask %i',
      async (ticks) => {
        const { sessionId } = await capture();
        const confirming = learning.confirm(sessionId).then(
          () => true,
          () => false,
        );
        for (let tick = 0; tick < ticks; tick++) await Promise.resolve();

        let accepted = true;
        try {
          act(sessionId);
        } catch {
          accepted = false;
        }
        const confirmed = await confirming;

        expect(accepted).toBe(!confirmed);
        expect(status(sessionId)).toBe(confirmed ? 'confirmed' : expected);
        const signal = confirmed ? JSON.stringify(SIGNALS.code) : null;
        expect(await stored()).toMatchObject([{ signal }]);
      },
    );
  });

  it('discards a session whose capture was cancelled a moment before', async () => {
    occupy();
    const { sessionId, jobId } = await learning.learn(1);

    jobs.cancel(jobId);
    expect(() => learning.discard(sessionId)).not.toThrow();
    await flush();

    expect(status(sessionId)).toBe('discarded');
    expect(announced(sessionId)).toEqual(['queued', 'discarded']);
  });
});

describe('shutdown', () => {
  it.each<[string, () => unknown, number]>([
    [
      'the learning service first',
      () => {
        learning.onModuleDestroy();
        jobs.onModuleDestroy();
      },
      0,
    ],
    [
      'the job service first',
      () => {
        jobs.onModuleDestroy();
        learning.onModuleDestroy();
      },
      0,
    ],
    [
      'the job service first, its outcomes delivered in between',
      async () => {
        jobs.onModuleDestroy();
        await flush();
        learning.onModuleDestroy();
      },
      2,
    ],
  ])(
    'leaves no timer and completes changes$ when destroying %s',
    async (_order, destroy, interrupted) => {
      const completed = vi.fn<() => void>();
      learning.changes$.subscribe({ complete: completed });
      await capture(2); // ready: an expiry timer
      await learning.learn(3);
      await learning.learn(3); // a superseded session with a retention timer, and a queued one
      await learning.learn(1); // dispatched

      await destroy();
      await flush();

      expect(vi.getTimerCount()).toBe(0);
      expect(completed).toHaveBeenCalledOnce();
      expect(events.filter((event) => event.errorCode === 'SHUTDOWN')).toHaveLength(interrupted);
    },
  );
});
