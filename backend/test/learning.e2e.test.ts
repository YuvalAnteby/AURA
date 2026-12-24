import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config.js';
import type { Command } from '../src/jobs/job.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import {
  age,
  apiRequest,
  buttonBody,
  dumpTables,
  expectError,
  insertButton,
  insertDevice,
  insertNode,
  ISO,
  learnButton,
  OLD,
  openEvents,
  SIGNALS,
  startConnectedApp,
  startRemote,
  waitForJob,
  type EventStream,
  type SimulatedEsp,
  type SimulatedRemote,
} from './helpers.js';

/** The simulated node, with TV 1 and its button 1. */
const NODE = 'esp-a1b2c3';
/** A second node of room 1, never online. */
const SPARE = 'esp-000001';
const UNKNOWN_ID = '3f0e1c2a-9b7d-4e55-8a11-0c6f2d9e4b10';
const UUID = expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
/** A job that only keeps the node busy. */
const SEND: Command = {
  type: 'send',
  steps: [{ ir: { kind: 'code', protocol: 'NEC', value: '0x8E700FF', bits: 32 } }],
};

/** What `POST /buttons/:id/learn` answers. */
interface Accepted {
  sessionId: string;
  jobId: string;
}

let remote: SimulatedRemote;
let app: INestApplication;
let esp: SimulatedEsp;
/** What the running test opened, closed in reverse order afterwards. */
const cleanups: (() => unknown)[] = [];

/**
 * Starts the broker, the app and the node, with button 1 on TV 1.
 *
 * @param overrides Settings of the app to replace.
 * @returns Resolves once everything is ready.
 */
async function setUp(overrides: Partial<AppConfig> = {}): Promise<void> {
  remote = await startRemote(cleanups, overrides);
  ({ app, esp } = remote);
}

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
 * Picks the `learning-session` events of one session.
 *
 * @param stream The stream.
 * @param sessionId Session ID.
 * @returns The event bodies so far, in order.
 */
const sessionEvents = (stream: EventStream, sessionId: string) =>
  stream.events
    .filter(({ event, data }) => event === 'learning-session' && data.id === sessionId)
    .map(({ data }) => data);

/**
 * Submits a job straight to the queue, as no endpoint sends yet.
 *
 * @param command The command.
 * @returns Its ID.
 */
const submit = (command: Command = SEND) =>
  app.get(JobsService).submit({ nodeId: NODE, command }).job.id;

/**
 * Waits until the node has received the command of a job.
 *
 * @param jobId Job ID.
 * @returns The command.
 */
const commandFor = (jobId: string): Promise<Record<string, unknown>> =>
  vi.waitFor(
    () => {
      const command = esp.commands.find(({ id }) => id === jobId);
      if (!command) throw new Error(`job ${jobId} has not reached the node`);
      return command;
    },
    { timeout: 5000 },
  );

/**
 * Lists the commands published on the broker, whether or not a node got them.
 *
 * @returns The messages on the command topics.
 */
const publishedCommands = () =>
  remote.broker.published.filter(({ topic }) => topic.endsWith('/cmd'));

/**
 * Runs one more job and waits for its completion on the stream, so that whatever was announced
 * before has arrived. The node must be free.
 *
 * @param stream The stream.
 * @returns Resolves once it has.
 */
async function settle(stream: EventStream): Promise<void> {
  const jobId = submit();
  await commandFor(jobId);
  await esp.reply({ id: jobId, result: 'done' });
  await stream.waitFor((all) =>
    all.some(({ data }) => data.id === jobId && data.status === 'completed'),
  );
}

/**
 * Reads a session.
 *
 * @param sessionId Session ID.
 * @returns The body of `GET /learning-sessions/:id`.
 */
const session = async (sessionId: string) =>
  Object((await api('GET', `/learning-sessions/${sessionId}`)).body);

/**
 * Waits until `GET /learning-sessions/:id` matches.
 *
 * @param sessionId Session ID.
 * @param expected Fields the body must have.
 * @returns Resolves once it does.
 */
const sessionBecomes = (sessionId: string, expected: Record<string, unknown>) =>
  vi.waitFor(async () => expect(await session(sessionId)).toMatchObject(expected), {
    timeout: 5000,
  });

/**
 * Starts learning button 1.
 *
 * @returns The accepted session and capture job.
 * @throws If the answer is not 202.
 */
async function learn(): Promise<Accepted> {
  const res = await api('POST', '/buttons/1/learn');
  expect(res.status).toBe(202);
  return Object(res.body);
}

/**
 * Lets the node answer a learn command with a capture.
 *
 * @param jobId The learn job.
 * @param signal What it captured.
 * @returns Resolves once written.
 */
const replyLearned = (jobId: string, signal: unknown = SIGNALS.code) =>
  esp.reply({ id: jobId, result: 'learned', signal });

/**
 * Learns button 1 and waits until the candidate is ready.
 *
 * @param signal What the node captures.
 * @returns The accepted session and capture job.
 */
async function capture(signal: unknown = SIGNALS.code): Promise<Accepted> {
  const accepted = await learn();
  await commandFor(accepted.jobId);
  await replyLearned(accepted.jobId, signal);
  await sessionBecomes(accepted.sessionId, { status: 'ready' });
  return accepted;
}

/**
 * Starts a test and waits until the node has received it.
 *
 * @param sessionId Session ID.
 * @returns The job ID and the command.
 * @throws If the answer is not 202 with exactly a job ID.
 */
async function startTest(sessionId: string) {
  const res = await api('POST', `/learning-sessions/${sessionId}/test`);
  expect(res).toEqual({ status: 202, body: { jobId: UUID } });
  const jobId = String(Object(res.body).jobId);
  return { jobId, command: await commandFor(jobId) };
}

/**
 * Lets the node answer a test and waits until the session is ready again.
 *
 * @param sessionId Session ID.
 * @param jobId The test job.
 * @param answer The reply, without the ID.
 * @returns Resolves once it is.
 */
async function finishTest(
  sessionId: string,
  jobId: string,
  answer: Record<string, unknown> = { result: 'done' },
): Promise<void> {
  await esp.reply({ id: jobId, ...answer });
  await sessionBecomes(sessionId, { status: 'ready' });
}

/**
 * Confirms a session.
 *
 * @param sessionId Session ID.
 * @returns The status and body.
 */
const confirm = (sessionId: string) => api('POST', `/learning-sessions/${sessionId}/confirm`);

/**
 * Reads the columns of button 1 that learning may write.
 *
 * @returns The row as SQLite stores it.
 */
async function storedPower(): Promise<{ signal: string; learnedAt: string; updatedAt: string }> {
  const [row] = await app
    .get(DataSource)
    .query('SELECT signal, learnedAt, updatedAt FROM buttons WHERE id = 1');
  return row;
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

it('forgets a ready session on restart and leaves the button as it was', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aura-learning-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'aura.db');
  await setUp({ dbPath });
  await learnButton(app, 1);
  await age(app, 'buttons', 1);
  const { sessionId } = await capture();
  const before = (await dumpTables(app)).buttons;

  await app.close();
  app = await startConnectedApp(remote.broker.url, { dbPath });
  remote.app = app;

  expectError(
    await api('GET', `/learning-sessions/${sessionId}`),
    404,
    `Learning session ${sessionId} not found`,
    'LEARNING_SESSION_NOT_FOUND',
  );
  expect((await dumpTables(app)).buttons).toEqual(before);
});

describe('learning with a simulated node', () => {
  beforeEach(() => setUp());

  it('answers a learn with 202 and sends the node exactly one learn command', async () => {
    const res = await api('POST', '/buttons/1/learn');

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ sessionId: UUID, jobId: UUID });
    const { sessionId, jobId }: Accepted = Object(res.body);
    await commandFor(jobId);
    await replyLearned(jobId);
    await sessionBecomes(sessionId, { status: 'ready' });
    expect(esp.commands).toEqual([{ id: jobId, type: 'learn', timeout_ms: 15_000 }]);
    expect(publishedCommands()).toHaveLength(1);
  });

  it.each<[string, string, number, string, string | null]>([
    ['button 99', '/buttons/99/learn', 404, 'Button 99 not found', 'BUTTON_NOT_FOUND'],
    [
      'a device without a node',
      '/buttons/2/learn',
      409,
      'Button 2 has no node: assign one to its device first',
      'NODE_UNASSIGNED',
    ],
    ['an offline node', '/buttons/3/learn', 409, `Node ${SPARE} is offline`, 'NODE_OFFLINE'],
    ['a button id that is no number', '/buttons/abc/learn', 400, '', null],
  ])(
    'refuses to learn %s, sending and announcing nothing',
    async (_what, path, status, message, code) => {
      await insertButton(app, await insertDevice(app, 1, 'Radio'), 'Power'); // button 2
      await insertNode(app, SPARE, 1);
      await insertButton(app, await insertDevice(app, 1, 'Amp', SPARE), 'Power'); // button 3
      const stream = await events();

      const res = await api('POST', path);

      expect(res.status).toBe(status);
      if (code) expectError(res, status, message, code);
      await settle(stream);
      expect(stream.events.filter(({ event }) => event === 'learning-session')).toEqual([]);
      expect(publishedCommands()).toHaveLength(1); // the one of `settle`
    },
  );

  it('shows queued while another job runs, then dispatched when the learn command goes out', async () => {
    const blocker = submit();
    await commandFor(blocker);

    const { sessionId, jobId } = await learn();

    expect(await session(sessionId)).toEqual({
      id: sessionId,
      buttonId: 1,
      nodeId: NODE,
      status: 'queued',
      errorCode: null,
      jobId,
      dispatchedAt: null,
      expiresAt: null,
      lastTest: null,
      createdAt: ISO,
      finishedAt: null,
    });
    expect(publishedCommands()).toHaveLength(1);
    await esp.reply({ id: blocker, result: 'done' });
    expect(await commandFor(jobId)).toMatchObject({ type: 'learn' });
    const job = Object((await api('GET', `/jobs/${jobId}`)).body);
    expect(job.startedAt).toEqual(ISO);
    expect(await session(sessionId)).toMatchObject({
      status: 'dispatched',
      dispatchedAt: job.startedAt,
    });
  });

  it('runs another job on the node while a candidate is ready', async () => {
    const { sessionId } = await capture();
    const before = await session(sessionId);

    const jobId = submit();
    await commandFor(jobId);
    await esp.reply({ id: jobId, result: 'done' });

    await waitForJob(app, jobId, { status: 'completed' });
    expect(await session(sessionId)).toEqual(before);
    expect(before).toMatchObject({ status: 'ready', expiresAt: ISO });
  });

  it.each<[string, unknown, string[]]>([
    ['code', SIGNALS.code, ['0xE0E040BF', 'SAMSUNG']],
    ['state', SIGNALS.state, ['0x23CB2601000058', 'MITSUBISHI_AC']],
    ['raw', SIGNALS.raw, ['48271', '51973', '62819', '39157']],
  ])(
    'never shows a %s signal over REST or SSE, through learn, test and confirm',
    async (_kind, signal, secrets) => {
      const stream = await events();
      const texts: string[] = [];
      const read = async (method: string, path: string, status = 200) => {
        const res = await api(method, path);
        expect(res.status).toBe(status);
        texts.push(JSON.stringify(res.body));
        return Object(res.body);
      };

      const { sessionId, jobId } = await read('POST', '/buttons/1/learn', 202);
      const path = `/learning-sessions/${sessionId}`;
      await commandFor(jobId);
      await read('GET', path);
      await replyLearned(jobId, signal);
      await sessionBecomes(sessionId, { status: 'ready' });
      await read('GET', path);
      await read('GET', `/jobs/${jobId}`);
      const test = await read('POST', `${path}/test`, 202);
      await commandFor(test.jobId);
      await read('GET', path);
      await finishTest(sessionId, test.jobId);
      await read('GET', path);
      await read('GET', `/jobs/${test.jobId}`);
      await read('POST', `${path}/confirm`);
      await read('GET', path);
      await read('GET', '/buttons/1');
      await stream.waitFor(() => sessionEvents(stream, sessionId).at(-1)?.status === 'confirmed');
      texts.push(stream.text());

      for (const hidden of [...secrets, '"signal"', '"protocol"', '"timings"']) {
        for (const text of texts) expect(text).not.toContain(hidden);
      }
    },
  );

  it.each([
    ['GET', ''],
    ['POST', '/test'],
    ['POST', '/confirm'],
    ['DELETE', ''],
  ])('answers %s /learning-sessions/:id%s of an unknown id with 404', async (method, suffix) => {
    const res = await api(method, `/learning-sessions/${UNKNOWN_ID}${suffix}`);

    expect(res.status).toBe(404);
    expectError(res, 404, `Learning session ${UNKNOWN_ID} not found`, 'LEARNING_SESSION_NOT_FOUND');
  });

  it('streams each transition once, from queued to confirmed, as GET returns it', async () => {
    const stream = await events();
    const blocker = submit();
    await commandFor(blocker);
    const { sessionId, jobId } = await learn();
    await esp.reply({ id: blocker, result: 'done' });
    await commandFor(jobId);
    await replyLearned(jobId);
    await sessionBecomes(sessionId, { status: 'ready' });
    const test = await startTest(sessionId);
    await finishTest(sessionId, test.jobId);
    expect((await confirm(sessionId)).status).toBe(200);
    await settle(stream);

    const seen = sessionEvents(stream, sessionId);
    expect(seen.map(({ status }) => status)).toEqual([
      'queued',
      'dispatched',
      'ready',
      'testing',
      'ready',
      'confirmed',
    ]);
    expect(stream.events.filter(({ event }) => event === 'learning-session')).toHaveLength(6);
    expect(seen[3]).toMatchObject({ jobId: test.jobId, expiresAt: null });
    expect(seen[4]).toMatchObject({
      expiresAt: ISO,
      lastTest: (await api('GET', `/jobs/${test.jobId}`)).body,
    });
    expect(seen.at(-1)).toEqual(await session(sessionId));
  });

  it('tests the candidate, not the stored signal, and changes nothing', async () => {
    await learnButton(app, 1);
    await age(app, 'buttons', 1);
    const before = (await dumpTables(app)).buttons;
    const { sessionId } = await capture();

    const { jobId, command } = await startTest(sessionId);

    expect(command).toEqual({ id: jobId, type: 'send', steps: [{ ir: SIGNALS.code }] });
    await finishTest(sessionId, jobId);
    expect((await dumpTables(app)).buttons).toEqual(before);
  });

  it.each([
    ['a first learn', false, false],
    ['a first learn after a test', false, true],
    ['a replacement', true, false],
    ['a replacement after a test', true, true],
  ])('stores the candidate on confirming %s', async (_what, replaces, tested) => {
    if (replaces) await learnButton(app, 1);
    await age(app, 'buttons', 1);
    const { sessionId } = await capture();
    if (tested) await finishTest(sessionId, (await startTest(sessionId)).jobId);

    const before = Date.now();
    const res = await confirm(sessionId);
    const after = Date.now();

    const row = await storedPower();
    expect(row.signal).toBe(JSON.stringify(SIGNALS.code));
    expect(row.learnedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/);
    expect(row.updatedAt).not.toBe('2020-01-01 00:00:00');
    const learnedAt = `${row.learnedAt.replace(' ', 'T')}Z`;
    expect(res).toEqual({
      status: 200,
      body: buttonBody({ id: 1, isLearned: true, learnedAt, createdAt: OLD }),
    });
    expect(Date.parse(learnedAt)).toBeGreaterThanOrEqual(before - 1);
    expect(Date.parse(learnedAt)).toBeLessThanOrEqual(after + 1);
    expect((await api('GET', '/buttons/1')).body).toEqual(res.body);
    expect(await session(sessionId)).toMatchObject({
      status: 'confirmed',
      expiresAt: null,
      finishedAt: ISO,
    });
  });

  it.each<[string, string]>([
    ['a 64-bit value', '{"kind":"code","protocol":"NEC","value":"0xFFFFFFFFFFFFFFFF","bits":64}'],
    [
      'a state with leading zeros',
      '{"kind":"state","protocol":"GREE","state":"0x0000204000204050"}',
    ],
    [
      'an unusual field order and an extra field',
      '{"bits":12,"repeats":2,"value":"0x00e7","protocol":"NEC","kind":"code"}',
    ],
    [
      '1024 timings of 65535',
      `{"kind":"raw","freq_khz":38,"timings":[${Array<number>(1024).fill(65_535).join(',')}]}`,
    ],
  ])(
    'stores %s byte for byte as the node sent it, and can send it back unchanged',
    async (_what, text) => {
      const { sessionId, jobId } = await learn();
      await commandFor(jobId);
      await esp.reply(`{"id":"${jobId}","result":"learned","signal":${text}}`);
      await sessionBecomes(sessionId, { status: 'ready' });

      expect((await confirm(sessionId)).status).toBe(200);

      const { signal } = await storedPower();
      expect(signal).toBe(text);
      const sent = submit({ type: 'send', steps: [{ ir: JSON.parse(signal) }] });
      expect(await commandFor(sent)).toEqual({
        id: sent,
        type: 'send',
        steps: [{ ir: JSON.parse(text) }],
      });
    },
  );

  it('keeps the node busy after discarding a sent capture, and drops the late signal', async () => {
    const stream = await events();
    const { sessionId, jobId } = await learn();
    await commandFor(jobId);
    const path = `/learning-sessions/${sessionId}`;

    expect(await api('DELETE', path)).toEqual({ status: 204, body: undefined });

    const next = submit();
    expect((await api('GET', `/jobs/${next}`)).body).toMatchObject({ status: 'queued' });
    expect(publishedCommands()).toHaveLength(1);
    await replyLearned(jobId);
    await commandFor(next);
    expect(esp.commands.map(({ id }) => id)).toEqual([jobId, next]);
    await waitForJob(app, jobId, { status: 'completed' });
    await esp.reply({ id: next, result: 'done' });
    await waitForJob(app, next, { status: 'completed' });
    await settle(stream);
    expect(await session(sessionId)).toMatchObject({ status: 'discarded' });
    expect(sessionEvents(stream, sessionId).map(({ status }) => status)).toEqual([
      'dispatched',
      'discarded',
    ]);
    expectError(
      await api('DELETE', path),
      409,
      `Learning session ${sessionId} is already discarded`,
      'SESSION_FINISHED',
    );
    expect((await api('GET', '/buttons/1')).body).toMatchObject({ isLearned: false });
  });

  it.each<[string, string, string, unknown, number]>([
    ['its button is deleted', 'DELETE', '/buttons/1?confirm=true', undefined, 204],
    ['its device is deleted', 'DELETE', '/devices/1?confirm=true', undefined, 204],
    ['its room is deleted', 'DELETE', '/rooms/1?confirm=true', undefined, 204],
    ['its device loses its node', 'PATCH', '/devices/1', { nodeId: null }, 200],
    ['its node is unassigned', 'PATCH', `/nodes/${NODE}`, { roomId: null }, 200],
  ])('invalidates a ready session when %s', async (_change, method, path, body, changed) => {
    await learnButton(app, 1);
    await age(app, 'buttons', 1);
    const stream = await events();
    const { sessionId } = await capture();
    const before = (await dumpTables(app)).buttons;

    expect((await api(method, path, body)).status).toBe(changed);

    expect(await session(sessionId)).toMatchObject({
      status: 'invalidated',
      errorCode: null,
      expiresAt: null,
      finishedAt: ISO,
    });
    await stream.waitFor(() => sessionEvents(stream, sessionId).at(-1)?.status === 'invalidated');
    expectError(
      await confirm(sessionId),
      409,
      `Learning session ${sessionId} is invalidated, not ready`,
      'SESSION_NOT_READY',
    );
    expect((await dumpTables(app)).buttons).toEqual(method === 'DELETE' ? [] : before);
  });

  it.each(['/buttons/1', '/devices/1', '/rooms/1'])(
    'recreates nothing when %s is deleted during a capture and the node answers late',
    async (path) => {
      const stream = await events();
      const { sessionId, jobId } = await learn();
      await commandFor(jobId);

      expect((await api('DELETE', `${path}?confirm=true`)).status).toBe(204);
      await replyLearned(jobId);
      await waitForJob(app, jobId, { status: 'completed' });

      expect(await session(sessionId)).toMatchObject({ status: 'invalidated' });
      expect((await dumpTables(app)).buttons).toEqual([]);
      await settle(stream);
      expect(sessionEvents(stream, sessionId).map(({ status }) => status)).toEqual([
        'dispatched',
        'invalidated',
      ]);
    },
  );

  /** The one code the simulated appliance obeys. */
  const OWN = SIGNALS.code;

  it.each<[string, unknown, boolean, Record<string, unknown>, Record<string, unknown>]>([
    ['its own code', OWN, true, { result: 'done' }, { status: 'completed', errorCode: null }],
    [
      'another valid code',
      { ...OWN, value: '0xE0E019E6' },
      false,
      { result: 'done' },
      { status: 'completed', errorCode: null },
    ],
    [
      'a protocol the node does not know',
      { ...OWN, protocol: 'NOT_IN_THE_LIBRARY' },
      false,
      { result: 'invalid', reason: 'unknown_protocol' },
      { status: 'failed', errorCode: 'COMMAND_INVALID', reason: 'unknown_protocol' },
    ],
  ])(
    'reports what the node says when testing %s, which is not whether the appliance reacted',
    async (_what, captured, reacts, answer, lastTest) => {
      const { sessionId } = await capture(captured);
      const { jobId, command } = await startTest(sessionId);
      const steps: { ir: { protocol: string; value: string } }[] = Object(command.steps);
      const reacted = steps.some(
        ({ ir }) => ir.protocol === OWN.protocol && ir.value === OWN.value,
      );

      await finishTest(sessionId, jobId, answer);

      expect(reacted).toBe(reacts);
      expect(await session(sessionId)).toMatchObject({ lastTest: { id: jobId, ...lastTest } });
    },
  );
});
