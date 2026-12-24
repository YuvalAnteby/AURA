import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiRequest,
  commandsReach,
  createRooms,
  expectError,
  insertButton,
  insertDevice,
  insertNode,
  ISO,
  openEvents,
  SIGNALS,
  startBroker,
  startConnectedApp,
  startEsp,
  waitForJob,
  waitForNode,
  type EventStream,
  type SimulatedEsp,
} from './helpers.js';

/** The node of TV 1 and its button 1. */
const A = 'esp-a1b2c3';
/** The node of Radio 2 and its button 2. */
const B = 'esp-000001';
/** A node of room 1 that is never online. */
const SPARE = 'esp-000002';
const UUID = expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
/** The signals stored on buttons 1 and 2, and on any third button. */
const [CODE, STATE, RAW] = [SIGNALS.code, SIGNALS.state, SIGNALS.raw];

let broker: Awaited<ReturnType<typeof startBroker>>;
/** The running app; a test that restarts it puts the new one here, so that it gets closed. */
let app: INestApplication;
let espA: SimulatedEsp;
let espB: SimulatedEsp;
/** What the running test opened, closed in reverse order afterwards. */
const cleanups: (() => unknown)[] = [];

/**
 * Sends one request to the app under test.
 *
 * @param method HTTP method.
 * @param path Path, starting with a slash.
 * @param body JSON body, if any.
 * @returns The status and the parsed body.
 */
const api = (method: string, path: string, body?: unknown) => apiRequest(app, method, path, body);

/**
 * Stores a signal on a button by SQL, as confirming a capture would.
 *
 * @param buttonId Button ID.
 * @param signal The signal.
 * @returns Resolves once stored.
 */
const teach = (buttonId: number, signal: unknown) =>
  app
    .get(DataSource)
    .query("UPDATE buttons SET signal = ?, learnedAt = '2026-01-02 03:04:05' WHERE id = ?", [
      JSON.stringify(signal),
      buttonId,
    ]);

/**
 * Waits for both nodes, then creates room 1, TV 1 on node a with button 1 and Radio 2 on node b
 * with button 2, both learned.
 *
 * @returns Resolves once stored.
 * @throws If a request is refused.
 */
async function furnish(): Promise<void> {
  await waitForNode(app, A, true);
  await waitForNode(app, B, true);
  await createRooms(app, 'Den');
  for (const nodeId of [A, B]) {
    expect((await api('PATCH', `/nodes/${nodeId}`, { roomId: 1 })).status).toBe(200);
  }
  await insertButton(app, await insertDevice(app, 1, 'TV', A), 'Power');
  await insertButton(app, await insertDevice(app, 1, 'Radio', B), 'Play');
  await teach(1, CODE);
  await teach(2, STATE);
}

/**
 * Adds a learned button on a second device of a node.
 *
 * @param nodeId The node, or null for none.
 * @param signal What it has learned.
 * @returns The button ID.
 */
async function extraButton(nodeId: string | null, signal: unknown = RAW): Promise<number> {
  const deviceId = await insertDevice(app, 1, `Extra ${nodeId}`, nodeId);
  const buttonId = await insertButton(app, deviceId, 'Power');
  await teach(buttonId, signal);
  return buttonId;
}

/**
 * Adds the buttons that cannot be sent: 3 has no node, 4 is unlearned and the node of 5 is offline.
 *
 * @returns Resolves once stored.
 */
async function addUnsendableButtons(): Promise<void> {
  await extraButton(null);
  await insertButton(app, 1, 'Unlearned');
  await insertNode(app, SPARE, 1);
  await extraButton(SPARE);
}

/**
 * Sends one button.
 *
 * @param buttonId Button ID.
 * @returns The job ID.
 * @throws If the answer is not 202 with exactly a job ID.
 */
async function press(buttonId: number): Promise<string> {
  const res = await api('POST', `/buttons/${buttonId}/send`);
  expect(res.status).toBe(202);
  expect(res.body).toEqual({ jobId: UUID });
  return String(Object(res.body).jobId);
}

/**
 * Starts a sequence.
 *
 * @param steps Button IDs; a delay is written as `{ delayMs }`.
 * @returns The sequence ID.
 * @throws If the answer is not 202 with exactly a job ID.
 */
async function run(...steps: (number | { delayMs: number })[]): Promise<string> {
  const res = await api('POST', '/sequences/run', {
    steps: steps.map((step) => (typeof step === 'number' ? { buttonId: step } : step)),
  });
  expect(res.status).toBe(202);
  expect(res.body).toEqual({ jobId: UUID });
  return String(Object(res.body).jobId);
}

/**
 * Reads a job or sequence.
 *
 * @param id Its ID.
 * @returns The body of `GET /jobs/:id`.
 */
const job = async (id: string) => Object((await api('GET', `/jobs/${id}`)).body);

/**
 * Waits until `GET /jobs/:id` matches.
 *
 * @param id Job or sequence ID.
 * @param expected Fields the body must have.
 * @returns Resolves once it does.
 */
const jobBecomes = (id: string, expected: Record<string, unknown>) => waitForJob(app, id, expected);

/**
 * Waits until a node has a number of commands and reads the last job ID.
 *
 * @param esp The node.
 * @param count How many.
 * @returns The ID of the last one.
 */
async function received(esp: SimulatedEsp, count: number): Promise<string> {
  await commandsReach(esp, count);
  return String(esp.commands.at(-1)?.id);
}

/**
 * Waits until a node has a number of commands, answers the last one and waits for its job to end.
 *
 * @param esp The node.
 * @param count How many.
 * @param body The reply, without the ID.
 * @returns The job ID.
 */
async function answer(
  esp: SimulatedEsp,
  count: number,
  body: Record<string, unknown> = { result: 'done' },
): Promise<string> {
  const id = await received(esp, count);
  await esp.reply({ id, ...body });
  await jobBecomes(id, { status: body.result === 'done' ? 'completed' : 'failed' });
  return id;
}

/**
 * Lists the job IDs a node received.
 *
 * @param esp The node.
 * @returns The IDs, in order.
 */
const receivedIds = (esp: SimulatedEsp) => esp.commands.map(({ id }) => String(id));

/**
 * Lists the commands published on the broker, whether or not a node got them.
 *
 * @returns Node and job ID of each, in publish order.
 */
const publishedCommands = () =>
  broker.published
    .filter(({ topic }) => topic.endsWith('/cmd'))
    .map(({ topic, payload }) => {
      const { id }: { id: string } = JSON.parse(payload);
      return [topic.split('/')[1], id];
    });

/**
 * Opens an event stream to the app.
 *
 * @returns The stream.
 */
async function events(): Promise<EventStream> {
  const stream = await openEvents(app);
  cleanups.push(() => stream.close());
  return stream;
}

/**
 * Picks the `job` events of one job or sequence.
 *
 * @param stream The stream.
 * @param id Its ID.
 * @returns The event bodies so far, in order.
 */
const eventsOf = (stream: EventStream, id: string) =>
  stream.events
    .filter(({ event, data }) => event === 'job' && data.id === id)
    .map(({ data }) => data);

/**
 * Writes the status of a sequence event and those of its groups on one line.
 *
 * @param data The event body.
 * @returns Such as `running: completed, pending`.
 */
const summary = (data: Record<string, unknown>) => {
  const groups: { status: string }[] = Object(data.groups);
  return `${String(data.status)}: ${groups.map(({ status }) => status).join(', ')}`;
};

/**
 * Waits until the stream has shown a job in a status.
 *
 * @param stream The stream.
 * @param id Job or sequence ID.
 * @param status The status.
 * @returns Resolves once it has.
 */
const announced = (stream: EventStream, id: string, status: string) =>
  stream.waitFor(() => eventsOf(stream, id).some((data) => data.status === status));

/**
 * Sends button 1 and sees that job through on the stream, so that whatever was published or
 * announced before has arrived. Node a must be free.
 *
 * @param stream The stream.
 * @returns The job ID.
 */
async function settle(stream: EventStream): Promise<string> {
  const id = await press(1);
  await vi.waitFor(() => expect(receivedIds(espA)).toContain(id), { timeout: 5000 });
  await espA.reply({ id, result: 'done' });
  await announced(stream, id, 'completed');
  return id;
}

/**
 * Asserts that the barrier of `settle` is the only job there ever was.
 *
 * @param stream The stream.
 * @returns Resolves once checked.
 */
async function nothingButTheBarrier(stream: EventStream): Promise<void> {
  const barrier = await settle(stream);
  const ids = stream.events.filter(({ event }) => event === 'job').map(({ data }) => data.id);
  expect(new Set(ids)).toEqual(new Set([barrier]));
  expect(publishedCommands()).toEqual([[A, barrier]]);
}

beforeEach(async () => {
  broker = await startBroker();
  cleanups.push(() => broker.close());
  app = await startConnectedApp(broker.url);
  cleanups.push(() => app.close());
  const first = await startEsp(broker.url, A);
  cleanups.push(() => first.end());
  const second = await startEsp(broker.url, B);
  cleanups.push(() => second.end());
  [espA, espB] = [first, second];
  await furnish();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

describe('sending one button', { timeout: 20_000 }, () => {
  it('answers 202 and sends the node exactly one command with the saved signal', async () => {
    const res = await api('POST', '/buttons/1/send');

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ jobId: UUID });
    const { jobId }: { jobId: string } = Object(res.body);
    await answer(espA, 1);
    expect(await api('GET', `/jobs/${jobId}`)).toEqual({
      status: 200,
      body: {
        id: jobId,
        nodeId: A,
        type: 'send',
        parentId: null,
        status: 'completed',
        errorCode: null,
        reason: null,
        outcomeUnknown: false,
        createdAt: ISO,
        startedAt: ISO,
        finishedAt: ISO,
      },
    });
    expect(espA.commands).toEqual([{ id: jobId, type: 'send', steps: [{ ir: CODE }] }]);
    expect(publishedCommands()).toEqual([[A, jobId]]);
  });

  it.each<[string, string, number, string, string | undefined]>([
    ['button 99', '99', 404, 'Button 99 not found', 'BUTTON_NOT_FOUND'],
    [
      'a button of a device without a node',
      '3',
      409,
      'Button 3 has no node: assign one to its device first',
      'NODE_UNASSIGNED',
    ],
    ['an unlearned button', '4', 409, 'Button 4 has no learned signal', 'BUTTON_NOT_LEARNED'],
    ['a button of an offline node', '5', 409, `Node ${SPARE} is offline`, 'NODE_OFFLINE'],
    [
      'a button id that is no number',
      'abc',
      400,
      'Validation failed (numeric string is expected)',
      undefined,
    ],
  ])(
    'refuses to send %s, publishing and announcing nothing',
    async (_what, buttonId, status, message, code) => {
      await addUnsendableButtons();
      const stream = await events();

      const res = await api('POST', `/buttons/${buttonId}/send`);

      // The code first: an unknown route answers 404 too, but without one.
      expect(Object(res.body).code).toBe(code);
      expect(res.status).toBe(status);
      expectError(res, status, message, code);
      await nothingButTheBarrier(stream);
    },
  );

  it('sends the saved signal while a candidate is ready, and leaves the session as it was', async () => {
    const learn = await api('POST', '/buttons/1/learn');
    expect(learn.status).toBe(202);
    const { sessionId, jobId }: { sessionId: string; jobId: string } = Object(learn.body);
    await received(espA, 1);
    const candidate = { kind: 'code', protocol: 'RC5', value: '0xC', bits: 12 };
    await espA.reply({ id: jobId, result: 'learned', signal: candidate });
    /**
     * Reads the session.
     *
     * @returns The body of `GET /learning-sessions/:id`.
     */
    const session = async () => Object((await api('GET', `/learning-sessions/${sessionId}`)).body);
    await vi.waitFor(async () => expect(await session()).toMatchObject({ status: 'ready' }), {
      timeout: 5000,
    });
    const before = await session();
    expect(before.expiresAt).toEqual(ISO);

    const sent = await press(1);
    await answer(espA, 2);

    expect(espA.commands[1]).toEqual({ id: sent, type: 'send', steps: [{ ir: CODE }] });
    expect(await session()).toEqual(before);
  });
});

/** The message for a step of neither shape, at position 1. */
const BAD_STEP =
  'steps[1] must be {"buttonId": <positive integer>} or {"delayMs": <integer 0-10000>}';

describe('refusing a sequence', { timeout: 20_000 }, () => {
  it.each<[string, unknown, Record<string, unknown>]>([
    ['no body', undefined, {}],
    ['an array as the body', [], {}],
    ['no steps', {}, { message: ['steps must be an array'] }],
    ['steps that are no array', { steps: {} }, { message: ['steps must be an array'] }],
    [
      'a top-level ir',
      { steps: [{ buttonId: 1 }], ir: CODE },
      { message: ['property ir should not exist'] },
    ],
    [
      'one bad step',
      { steps: [{ buttonId: 1 }, { buttonId: 1, ir: CODE }] },
      { message: BAD_STEP, code: 'INVALID_SEQUENCE', stepIndex: 1 },
    ],
  ])('answers 400 to %s and publishes nothing', async (_what, body, expected) => {
    const stream = await events();

    const res = await api('POST', '/sequences/run', body);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ statusCode: 400, error: 'Bad Request', ...expected });
    await nothingButTheBarrier(stream);
  });

  it.each<[string, (number | { delayMs: number })[], number, string, string, number]>([
    ['an unknown', [1, 2, 99], 404, 'BUTTON_NOT_FOUND', 'Button 99 not found', 2],
    [
      'an unassigned',
      [1, 2, 3],
      409,
      'NODE_UNASSIGNED',
      'Button 3 has no node: assign one to its device first',
      2,
    ],
    ['an unlearned', [1, 2, 4], 409, 'BUTTON_NOT_LEARNED', 'Button 4 has no learned signal', 2],
    ['an offline', [1, 2, 5], 409, 'NODE_OFFLINE', `Node ${SPARE} is offline`, 2],
    [
      'an offline (after a leading delay)',
      [{ delayMs: 20 }, 1, 2, 5],
      409,
      'NODE_OFFLINE',
      `Node ${SPARE} is offline`,
      3,
    ],
  ])(
    'publishes nothing when the last button is %s one, and names its step',
    async (_what, steps, status, code, message, stepIndex) => {
      await addUnsendableButtons();
      const stream = await events();

      const res = await api('POST', '/sequences/run', {
        steps: steps.map((step) => (typeof step === 'number' ? { buttonId: step } : step)),
      });

      expect(Object(res.body).code).toBe(code);
      const error = { 404: 'Not Found', 409: 'Conflict' }[status];
      expect(res).toEqual({
        status,
        body: { statusCode: status, message, error, code, stepIndex },
      });
      await nothingButTheBarrier(stream);
    },
  );
});

describe('running a sequence', { timeout: 20_000 }, () => {
  it('sends A, B, A as three commands, each only after the previous done', async () => {
    const id = await run(1, { delayMs: 20 }, 1, 2, 1);
    const first = await received(espA, 1);
    // Had the second group been sent already, node b would have it ahead of this job.
    const onB = await press(2);
    expect(await answer(espB, 1)).toBe(onB);

    await espA.reply({ id: first, result: 'done' });
    const second = await received(espB, 2);
    const onA = await press(1);
    expect(await answer(espA, 2)).toBe(onA);
    await espB.reply({ id: second, result: 'done' });
    const third = await answer(espA, 3);
    await jobBecomes(id, { status: 'completed' });

    expect(publishedCommands()).toEqual([
      [A, first],
      [B, onB],
      [B, second],
      [A, onA],
      [A, third],
    ]);
    const pause = { delay_ms: 20 };
    expect(espA.commands[0]).toEqual({
      id: first,
      type: 'send',
      steps: [{ ir: CODE }, pause, { ir: CODE }],
    });
    expect(await job(id)).toMatchObject({
      groups: [
        { nodeId: A, jobId: first, status: 'completed', firstStep: 0, lastStep: 2 },
        { nodeId: B, jobId: second, status: 'completed', firstStep: 3, lastStep: 3 },
        { nodeId: A, jobId: third, status: 'completed', firstStep: 4, lastStep: 4 },
      ],
    });
  });

  it('returns the sequence and its jobs over GET, running and completed', async () => {
    const id = await run({ delayMs: 20 }, 1, { delayMs: 20 }, 2, { delayMs: 20 });
    const first = await received(espA, 1);
    const groups = [
      {
        index: 0,
        nodeId: A,
        jobId: first,
        status: 'running',
        errorCode: null,
        firstStep: 1,
        lastStep: 1,
      },
      {
        index: 1,
        nodeId: B,
        jobId: null,
        status: 'pending',
        errorCode: null,
        firstStep: 3,
        lastStep: 3,
      },
    ];
    const body = {
      id,
      nodeId: null,
      type: 'sequence',
      parentId: null,
      status: 'running',
      errorCode: null,
      reason: null,
      outcomeUnknown: false,
      createdAt: ISO,
      startedAt: ISO,
      finishedAt: null,
      groups,
    };
    expect(await api('GET', `/jobs/${id}`)).toEqual({ status: 200, body });
    expect(await job(first)).toMatchObject({
      id: first,
      nodeId: A,
      type: 'send',
      parentId: id,
      status: 'running',
    });

    await espA.reply({ id: first, result: 'done' });
    const second = await answer(espB, 1);
    await jobBecomes(id, { status: 'completed' });

    expect(await api('GET', `/jobs/${id}`)).toEqual({
      status: 200,
      body: {
        ...body,
        status: 'completed',
        finishedAt: ISO,
        groups: [
          { ...groups[0], status: 'completed' },
          { ...groups[1], jobId: second, status: 'completed' },
        ],
      },
    });
    expect(await job(second)).toMatchObject({ nodeId: B, parentId: id, status: 'completed' });
    // Only delays between buttons of one node are the firmware's: here there are none.
    expect(espA.commands).toEqual([{ id: first, type: 'send', steps: [{ ir: CODE }] }]);
    expect(espB.commands).toEqual([{ id: second, type: 'send', steps: [{ ir: STATE }] }]);
  });

  it('streams each change of the sequence once, the last as GET returns it', async () => {
    const stream = await events();
    const id = await run(1, 2);
    await answer(espA, 1);
    await answer(espB, 1);
    await announced(stream, id, 'completed');
    await settle(stream);

    expect(eventsOf(stream, id).map(summary)).toEqual([
      'running: running, pending',
      'running: completed, pending',
      'running: completed, running',
      'running: completed, completed',
      'completed: completed, completed',
    ]);
    expect(eventsOf(stream, id).at(-1)).toEqual(await job(id));
  });

  it('can be followed after a client left its stream mid-sequence', async () => {
    const leaving = await events();
    const id = await run(1, 2);
    await announced(leaving, id, 'running');
    leaving.close();
    await leaving.ended;
    const later = await events();

    await answer(espA, 1);
    await answer(espB, 1);
    await jobBecomes(id, { status: 'completed' });
    await announced(later, id, 'completed');

    expect(eventsOf(later, id).map(summary)).toEqual([
      'running: completed, pending',
      'running: completed, running',
      'running: completed, completed',
      'completed: completed, completed',
    ]);
    expect(eventsOf(later, id).at(-1)).toEqual(await job(id));
  });

  it('never shows a signal, steps or protocol over REST or SSE', async () => {
    const raw = await extraButton(A);
    const stream = await events();
    const texts: string[] = [];
    /**
     * Sends a request and keeps its response body for the checks below.
     *
     * @param method HTTP method.
     * @param path Path.
     * @param status Expected status.
     * @param body JSON body, if any.
     * @returns The parsed body.
     */
    const read = async (method: string, path: string, status: number, body?: unknown) => {
      const res = await api(method, path, body);
      expect(res.status).toBe(status);
      texts.push(JSON.stringify(res.body));
      return Object(res.body);
    };
    const steps = [{ buttonId: 1 }, { buttonId: raw }, { buttonId: 2 }];

    const success = await read('POST', '/sequences/run', 202, { steps });
    await read('GET', `/jobs/${success.jobId}`, 200);
    const first = await answer(espA, 1);
    const second = await answer(espB, 1);
    await jobBecomes(success.jobId, { status: 'completed' });
    const failure = await read('POST', '/sequences/run', 202, { steps });
    const failed = await answer(espA, 2, { result: 'failed', reason: 'send_failed' });
    await jobBecomes(failure.jobId, { status: 'failed' });
    for (const id of [success.jobId, first, second, failure.jobId, failed]) {
      await read('GET', `/jobs/${id}`, 200);
    }
    await read('POST', '/sequences/run', 400, { steps: [{ buttonId: 1, ir: RAW }] });
    await read('POST', '/sequences/run', 400, { steps, ir: RAW });
    await read('POST', '/buttons/99/send', 404);
    await announced(stream, failure.jobId, 'failed');
    texts.push(stream.text());

    const secrets = [
      CODE.value,
      CODE.protocol,
      STATE.state,
      STATE.protocol,
      ...RAW.timings.map(String),
      '"signal"',
      '"steps"',
      '"protocol"',
    ];
    for (const hidden of secrets) {
      for (const text of texts) expect(text).not.toContain(hidden);
    }
  });

  it.each<[string, string, string, unknown, number]>([
    ['its second button is deleted', 'DELETE', '/buttons/3?confirm=true', undefined, 204],
    ['the device of that button is deleted', 'DELETE', '/devices/3?confirm=true', undefined, 204],
    ['that device loses its node', 'PATCH', '/devices/3', { nodeId: null }, 200],
    ['that device moves to another node', 'PATCH', '/devices/3', { nodeId: B }, 200],
  ])(
    'ends as cancelled and INVALIDATED when, while its job waits, %s',
    async (_change, method, path, body, changed) => {
      expect(await extraButton(A)).toBe(3);
      const blocker = await press(1);
      await received(espA, 1);
      const id = await run(1, 3, 2);
      expect(await job(id)).toMatchObject({ status: 'queued', groups: [{ status: 'queued' }, {}] });

      expect((await api(method, path, body)).status).toBe(changed);

      await jobBecomes(id, {
        status: 'cancelled',
        errorCode: 'INVALIDATED',
        groups: [{ status: 'cancelled' }, { status: 'skipped', jobId: null }],
      });
      await espA.reply({ id: blocker, result: 'done' });
      await jobBecomes(blocker, { status: 'completed' });
      const barrier = await press(1);
      await answer(espA, 2);
      expect(publishedCommands()).toEqual([
        [A, blocker],
        [A, barrier],
      ]);
    },
  );

  it('is forgotten by a restart during its leading delay, and never sent', async () => {
    const id = await run({ delayMs: 300 }, 1);

    await app.close();
    app = await startConnectedApp(broker.url);
    await furnish();

    expect(await api('GET', `/jobs/${id}`)).toEqual({
      status: 404,
      body: { statusCode: 404, message: `Job ${id} not found`, error: 'Not Found' },
    });
    // This one waits as long, so the forgotten one would have been sent by now.
    const later = await run({ delayMs: 300 }, 1);
    const sent = await answer(espA, 1);
    await jobBecomes(later, { status: 'completed' });
    expect(publishedCommands()).toEqual([[A, sent]]);
  });
});

describe('cancelling', { timeout: 20_000 }, () => {
  /** The job of a first group that already waited in the queue, after the cancellation. */
  const cancelledChild = expect.objectContaining({
    status: 'cancelled',
    errorCode: 'CANCELLED',
    parentId: UUID,
  });

  it.each<[string, (number | { delayMs: number })[], unknown]>([
    ['its leading delay runs', [{ delayMs: 300 }, 1, 2], null],
    ['its first group waits behind another job', [1, 2], cancelledChild],
  ])(
    'answers 204 while %s, never sends it and keeps the queue in order',
    async (_what, steps, child) => {
      const running = await press(1);
      await received(espA, 1);
      const before = await press(1);
      const id = await run(...steps);
      const after = await press(1);

      expect(await api('DELETE', `/jobs/${id}`)).toEqual({ status: 204, body: undefined });

      const cancelled = await job(id);
      expect(cancelled).toMatchObject({
        status: 'cancelled',
        errorCode: 'CANCELLED',
        startedAt: null,
        finishedAt: ISO,
        groups: [{ status: 'skipped' }, { status: 'skipped', jobId: null }],
      });
      const { jobId } = cancelled.groups[0];
      expect(jobId === null ? null : await job(jobId)).toEqual(child);
      await answer(espA, 1);
      await answer(espA, 2);
      await answer(espA, 3);
      // This one waits as long, so the cancelled one would have been sent by now.
      await run({ delayMs: 300 }, 1);
      const barrier = await answer(espA, 4);
      expect(publishedCommands()).toEqual(
        [running, before, after, barrier].map((sent) => [A, sent]),
      );
    },
  );

  it('answers 409 while the first group runs, and the sequence goes on', async () => {
    const id = await run(1, 2);
    await received(espA, 1);

    expectError(
      await api('DELETE', `/jobs/${id}`),
      409,
      `Job ${id} is running; only queued jobs can be cancelled`,
      'JOB_NOT_CANCELLABLE',
    );

    expect(await job(id)).toMatchObject({ status: 'running', errorCode: null });
    await answer(espA, 1);
    await answer(espB, 1);
    await jobBecomes(id, { status: 'completed' });
  });

  it('answers 409 for a waiting job of a sequence, which is sent later all the same', async () => {
    const blocker = await press(1);
    await received(espA, 1);
    const id = await run(1);
    const child = String((await job(id)).groups[0].jobId);

    expectError(
      await api('DELETE', `/jobs/${child}`),
      409,
      `Job ${child} is part of sequence ${id} and cannot be cancelled on its own`,
      'JOB_NOT_CANCELLABLE',
    );

    expect(await job(child)).toMatchObject({ status: 'queued', parentId: id });
    expect(await job(id)).toMatchObject({ status: 'queued' });
    await espA.reply({ id: blocker, result: 'done' });
    expect(await answer(espA, 2)).toBe(child);
    await jobBecomes(id, { status: 'completed' });
  });
});
