import { describe, expect, it } from 'vitest';
import { parseSteps, planSequence, type ButtonTarget } from '../src/send/plan.js';
import { httpError } from './helpers.js';

const A_NODE = 'esp-a1b2c3';
const B_NODE = 'esp-000001';
const BUTTON = { buttonId: 1 };

/**
 * Builds a list of button steps.
 *
 * @param count How many.
 * @returns The steps.
 */
const buttons = (count: number) => Array.from({ length: count }, () => ({ ...BUTTON }));

/**
 * Builds the answer to a request whose steps are refused.
 *
 * @param message Its message.
 * @param stepIndex Position of the refused step, if one is to blame.
 * @returns What `httpError` returns for it.
 */
const invalid = (message: string, stepIndex?: number) => ({
  status: 400,
  body: {
    statusCode: 400,
    message,
    error: 'Bad Request',
    code: 'INVALID_SEQUENCE',
    ...(stepIndex !== undefined && { stepIndex }),
  },
});

/**
 * The message for a step of neither shape.
 *
 * @param index Its position.
 * @returns The message.
 */
const badStep = (index: number) =>
  `steps[${index}] must be {"buttonId": <positive integer>} or {"delayMs": <integer 0-10000>}`;

/**
 * Builds a button on a node, with a signal that tells it apart from the others.
 *
 * @param buttonId Button ID.
 * @param nodeId Its node.
 * @param deviceId Its device.
 * @returns The target.
 */
function target(buttonId: number, nodeId: string, deviceId: number): ButtonTarget {
  const value = `0x${buttonId.toString(16)}`;
  return {
    buttonId,
    deviceId,
    nodeId,
    signal: { kind: 'code', protocol: 'NEC', value, bits: 32 },
  };
}

/** Buttons of one device on node a, of a second device on node a, and of node b. */
const A = [target(1, A_NODE, 1), target(2, A_NODE, 1), target(3, A_NODE, 1)] as const;
const A2 = target(4, A_NODE, 2);
const B = target(5, B_NODE, 3);

/** A step of the planner's input: a resolved button, or a delay written as its milliseconds. */
type Input = ButtonTarget | number;

/** An expected group: node, backend wait, step range and what the firmware gets. */
type Group = [nodeId: string, waitMs: number, range: [number, number], sent: Input[]];

/**
 * Writes a group as the planner must return it.
 *
 * @param group The expected group.
 * @returns The planned group.
 */
function planned([nodeId, waitMs, [firstStep, lastStep], sent]: Group) {
  return {
    nodeId,
    waitMs,
    firstStep,
    lastStep,
    buttons: sent.filter((step) => typeof step !== 'number'),
    steps: sent.map((step) =>
      typeof step === 'number' ? { delay_ms: step } : { ir: step.signal },
    ),
  };
}

describe('parseSteps', () => {
  it.each<[string, unknown[], string]>([
    ['an empty list', [], 'steps must contain 1-32 entries, got 0'],
    ['33 steps', buttons(33), 'steps must contain 1-32 entries, got 33'],
    [
      'nothing but delays',
      [{ delayMs: 1 }, { delayMs: 2 }],
      'steps must contain at least one button',
    ],
    ['one lone delay', [{ delayMs: 0 }], 'steps must contain at least one button'],
  ])('rejects %s, blaming no single step', (_what, values, message) => {
    expect(httpError(() => parseSteps(values))).toEqual(invalid(message));
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'power'],
    ['a number', 12],
    ['an array', [{ buttonId: 1 }]],
    ['an empty array', []],
    ['an empty object', {}],
    ['both fields', { buttonId: 1, delayMs: 5 }],
    ['an ir field', { buttonId: 1, ir: { kind: 'code' } }],
    ['a signal field', { buttonId: 1, signal: {} }],
    ['a raw field', { delayMs: 5, raw: [9000, 4500] }],
    ['only raw IR', { ir: { kind: 'raw', freq_khz: 38, timings: [9000] } }],
    ['an unknown field', { delay_ms: 5 }],
    ['buttonId 0', { buttonId: 0 }],
    ['buttonId -1', { buttonId: -1 }],
    ['buttonId 1.5', { buttonId: 1.5 }],
    ['buttonId "1"', { buttonId: '1' }],
    ['buttonId null', { buttonId: null }],
    ['delayMs -1', { delayMs: -1 }],
    ['delayMs 10001', { delayMs: 10_001 }],
    ['delayMs 1.5', { delayMs: 1.5 }],
    ['delayMs "5"', { delayMs: '5' }],
    ['delayMs null', { delayMs: null }],
  ])('rejects %s as a step, naming its position', (_what, step) => {
    // The later bad step shows that the first one is reported.
    expect(httpError(() => parseSteps([BUTTON, step, null]))).toEqual(invalid(badStep(1), 1));
  });

  it.each<[string, unknown[]]>([
    ['one button', [BUTTON]],
    ['32 buttons', buttons(32)],
    [
      '32 steps with one button among delays',
      [...Array.from({ length: 31 }, () => ({ delayMs: 10_000 })), BUTTON],
    ],
    ['a delay of 0 first', [{ delayMs: 0 }, BUTTON]],
    ['a delay of 0 in the middle', [BUTTON, { delayMs: 0 }, BUTTON]],
    ['a delay of 0 last', [BUTTON, { delayMs: 0 }]],
    ['a delay of 10000 first', [{ delayMs: 10_000 }, BUTTON]],
    ['a delay of 10000 in the middle', [BUTTON, { delayMs: 10_000 }, BUTTON]],
    ['a delay of 10000 last', [BUTTON, { delayMs: 10_000 }]],
  ])('accepts %s and returns the steps in order', (_what, values) => {
    expect(parseSteps(values)).toEqual(values);
  });
});

describe('planSequence', () => {
  it.each<[string, Input[], Group[], number]>([
    [
      'A, 3000, A as one job with the delay inside',
      [A[0], 3000, A[1]],
      [[A_NODE, 0, [0, 2], [A[0], 3000, A[1]]]],
      0,
    ],
    [
      'A, 3000, A, B, A as three jobs, without merging the recurring node',
      [A[0], 3000, A[1], B, A[2]],
      [
        [A_NODE, 0, [0, 2], [A[0], 3000, A[1]]],
        [B_NODE, 0, [3, 3], [B]],
        [A_NODE, 0, [4, 4], [A[2]]],
      ],
      0,
    ],
    [
      'A, B, A as three jobs in that order',
      [A[0], B, A[1]],
      [
        [A_NODE, 0, [0, 0], [A[0]]],
        [B_NODE, 0, [1, 1], [B]],
        [A_NODE, 0, [2, 2], [A[1]]],
      ],
      0,
    ],
    [
      'A, 3000, B with the delay in the backend',
      [A[0], 3000, B],
      [
        [A_NODE, 0, [0, 0], [A[0]]],
        [B_NODE, 3000, [2, 2], [B]],
      ],
      0,
    ],
    [
      'A, 100, 0, 200, A with every delay as its own firmware step',
      [A[0], 100, 0, 200, A[1]],
      [[A_NODE, 0, [0, 4], [A[0], 100, 0, 200, A[1]]]],
      0,
    ],
    [
      'A, 10000, 10000, B with the delays added up',
      [A[0], 10_000, 10_000, B],
      [
        [A_NODE, 0, [0, 0], [A[0]]],
        [B_NODE, 20_000, [3, 3], [B]],
      ],
      0,
    ],
    [
      'two devices of one node, then another node: grouped by node, not by device',
      [A[0], A2, B],
      [
        [A_NODE, 0, [0, 1], [A[0], A2]],
        [B_NODE, 0, [2, 2], [B]],
      ],
      0,
    ],
    ['10000, A with a leading delay', [10_000, A[0]], [[A_NODE, 10_000, [1, 1], [A[0]]]], 0],
    [
      'A, 50, A, 500 with a trailing delay',
      [A[0], 50, A[1], 500],
      [[A_NODE, 0, [0, 2], [A[0], 50, A[1]]]],
      500,
    ],
    [
      'delays at the start, between nodes and at the end',
      [1000, 2000, A[0], 50, A[1], 400, B, 5, 6],
      [
        [A_NODE, 3000, [2, 4], [A[0], 50, A[1]]],
        [B_NODE, 400, [6, 6], [B]],
      ],
      11,
    ],
  ])('plans %s', (_what, input, groups, trailingDelayMs) => {
    const steps = input.map((step) => (typeof step === 'number' ? { delayMs: step } : step));

    expect(planSequence(steps)).toEqual({ groups: groups.map(planned), trailingDelayMs });
  });
});
