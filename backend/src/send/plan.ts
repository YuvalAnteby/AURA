import { HttpException, HttpStatus } from '@nestjs/common';
import { codedError } from '../http/error-response.js';
import { isIntegerIn, MAX_DELAY_MS, MAX_STEPS, type IrSignal, type SendStep } from '../jobs/job.js';
import { isObject } from '../mqtt/topics.js';

/** One entry of a requested sequence: a button to press, or a pause. */
export type SequenceStep = { buttonId: number } | { delayMs: number };

/** A button with all that is needed to send it. */
export interface ButtonTarget {
  buttonId: number;
  deviceId: number;
  nodeId: string;
  signal: IrSignal;
}

/** Consecutive buttons of one node, sent as one command. */
export interface PlannedGroup {
  nodeId: string;
  /** How long the backend waits before submitting it. */
  waitMs: number;
  /** Position in the request of its first button. */
  firstStep: number;
  /** Position in the request of its last button. */
  lastStep: number;
  buttons: ButtonTarget[];
  /** What the firmware gets, the delays between its buttons included. */
  steps: SendStep[];
}

/** How a sequence is to be run. */
export interface SequencePlan {
  groups: PlannedGroup[];
  /** How long the backend waits after the last group. */
  trailingDelayMs: number;
}

/**
 * Checks the shape of a requested sequence. Whether its buttons can be sent is not checked.
 *
 * @param values The entries, as parsed from JSON.
 * @returns The steps.
 * @throws 400 `INVALID_SEQUENCE` for a wrong number of entries, an entry of neither shape (with its
 *   `stepIndex`) or no button at all.
 */
export function parseSteps(values: readonly unknown[]): SequenceStep[] {
  if (values.length < 1 || values.length > MAX_STEPS) {
    throw invalidSequence(`steps must contain 1-${MAX_STEPS} entries, got ${values.length}`);
  }
  const steps = values.map((value, stepIndex) => parseStep(value, stepIndex));
  if (!steps.some((step) => 'buttonId' in step)) {
    throw invalidSequence('steps must contain at least one button');
  }
  return steps;
}

/**
 * Splits a sequence into one group per run of buttons on the same node, keeping their order. Delays
 * inside a group become firmware steps; those before, between and after groups are the backend's.
 *
 * @param steps Buttons and delays, in order.
 * @returns The groups and the delay after the last one.
 */
export function planSequence(steps: readonly (ButtonTarget | { delayMs: number })[]): SequencePlan {
  const groups: PlannedGroup[] = [];
  // Delays wait here until the next button shows who runs them.
  let pauses: number[] = [];
  for (const [index, step] of steps.entries()) {
    if ('delayMs' in step) {
      pauses.push(step.delayMs);
      continue;
    }
    let group = groups.at(-1);
    if (group?.nodeId === step.nodeId) {
      group.steps.push(...pauses.map((delay_ms) => ({ delay_ms })));
    } else {
      group = {
        nodeId: step.nodeId,
        waitMs: sum(pauses),
        firstStep: index,
        lastStep: index,
        buttons: [],
        steps: [],
      };
      groups.push(group);
    }
    group.lastStep = index;
    group.buttons.push(step);
    group.steps.push({ ir: step.signal });
    pauses = [];
  }
  return { groups, trailingDelayMs: sum(pauses) };
}

/**
 * Checks that an entry is exactly one button or one delay.
 *
 * @param value The entry.
 * @param stepIndex Its position.
 * @returns The step.
 * @throws 400 `INVALID_SEQUENCE` with `stepIndex`.
 */
function parseStep(value: unknown, stepIndex: number): SequenceStep {
  if (isObject(value) && Object.keys(value).length === 1) {
    const { buttonId, delayMs } = value;
    if (typeof buttonId === 'number' && isIntegerIn(buttonId, 1, Number.MAX_SAFE_INTEGER)) {
      return { buttonId };
    }
    if (typeof delayMs === 'number' && isIntegerIn(delayMs, 0, MAX_DELAY_MS)) return { delayMs };
  }
  const message =
    `steps[${stepIndex}] must be {"buttonId": <positive integer>} ` +
    `or {"delayMs": <integer 0-${MAX_DELAY_MS}>}`;
  throw invalidSequence(message, { stepIndex });
}

/**
 * Builds the error for a sequence of the wrong shape.
 *
 * @param message What is wrong.
 * @param details Further fields of the body.
 * @returns The exception to throw.
 */
function invalidSequence(message: string, details?: Record<string, unknown>): HttpException {
  return codedError(HttpStatus.BAD_REQUEST, 'INVALID_SEQUENCE', message, details);
}

/**
 * Adds up delays.
 *
 * @param delays Milliseconds each.
 * @returns Their total.
 */
function sum(delays: number[]): number {
  return delays.reduce((total, ms) => total + ms, 0);
}
