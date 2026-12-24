import { isObject } from '../mqtt/topics.js';

/** Largest published command: the firmware's 8192-byte buffer also holds the header and topic. */
export const MAX_COMMAND_BYTES = 8160;

/** Most steps of one send command, and of one requested sequence. */
export const MAX_STEPS = 32;
/** Longest single delay step. */
export const MAX_DELAY_MS = 10_000;
const MAX_LEARN_MS = 30_000;
/** The forms and limits of a signal's fields, as the firmware's `parseSignal` takes them. */
const PROTOCOL = /^\w{1,32}$/;
const CODE_VALUE = /^0[xX][0-9a-fA-F]{1,16}$/;
const STATE_BYTES = /^0[xX](?:[0-9a-fA-F]{2}){1,64}$/;
const MAX_BITS = 64;
const MIN_FREQ_KHZ = 30;
const MAX_FREQ_KHZ = 60;
const MAX_TIMINGS = 1024;
const MAX_TIMING_US = 65_535;
/** Generous upper bounds on the time one signal takes to send. */
const CODE_AIRTIME_MS = 1000;
const STATE_AIRTIME_MS = 2000;
/** Added to the time a command can take, for the network and the node's own handling. */
const DEADLINE_MARGIN_MS = 5000;
/** As long as a real job ID, for measuring a command before it has one. */
const PLACEHOLDER_ID = '00000000-0000-0000-0000-000000000000';

/** What a job does: emit IR, or capture it. */
export const JOB_TYPES = ['send', 'learn'] as const;

/** One of {@link JOB_TYPES}. */
export type JobType = (typeof JOB_TYPES)[number];

/** Where a job is in its life; all but `queued` and `running` are final. */
export const JOB_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'timed_out',
  'cancelled',
] as const;

/** One of {@link JOB_STATUSES}. */
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Where one group of a sequence is: not yet submitted, as its job is, or never to be sent. */
export const GROUP_STATUSES = ['pending', ...JOB_STATUSES, 'skipped'] as const;

/** One of {@link GROUP_STATUSES}. */
export type GroupStatus = (typeof GROUP_STATUSES)[number];

/** A signal of a decoded protocol. */
export interface CodeSignal {
  kind: 'code';
  protocol: string;
  value: string;
  bits: number;
}

/** A full appliance state, as air conditioners send it. */
export interface StateSignal {
  kind: 'state';
  protocol: string;
  state: string;
}

/** A signal of an unknown protocol, as captured. */
export interface RawSignal {
  kind: 'raw';
  freq_khz: number;
  /** Alternating mark and space durations in microseconds. */
  timings: number[];
}

/** Any signal a node can send. */
export type IrSignal = CodeSignal | StateSignal | RawSignal;

/** One step of a send: a signal, or a pause. */
export type SendStep = { ir: IrSignal } | { delay_ms: number };

/** Has a node emit signals in order. */
export interface SendCommand {
  type: 'send';
  steps: SendStep[];
}

/** Has a node capture the next signal it sees. */
export interface LearnCommand {
  type: 'learn';
  timeout_ms: number;
}

/** A command for a node, without its job ID. */
export type Command = SendCommand | LearnCommand;

/**
 * Checks that a value has the form of a signal a node accepts. It says nothing about whether the
 * node knows the protocol or an appliance reacts to it.
 *
 * @param value A parsed JSON value.
 * @returns True if it can be sent as it is; extra fields are allowed.
 */
export function isIrSignal(value: unknown): value is IrSignal {
  if (!isObject(value)) return false;
  switch (value.kind) {
    case 'code':
      return (
        matches(value.protocol, PROTOCOL) &&
        matches(value.value, CODE_VALUE) &&
        isIntegerIn(value.bits, 1, MAX_BITS)
      );
    case 'state':
      return matches(value.protocol, PROTOCOL) && matches(value.state, STATE_BYTES);
    case 'raw': {
      const { freq_khz, timings } = value;
      return (
        isIntegerIn(freq_khz, MIN_FREQ_KHZ, MAX_FREQ_KHZ) &&
        Array.isArray(timings) &&
        isIntegerIn(timings.length, 1, MAX_TIMINGS) &&
        timings.every((micros) => isIntegerIn(micros, 1, MAX_TIMING_US))
      );
    }
    default:
      return false;
  }
}

/**
 * Builds the payload published for a command.
 *
 * @param id Job ID the node answers with.
 * @param command The command.
 * @returns The JSON payload.
 */
export function serializeCommand(id: string, command: Command): string {
  return JSON.stringify({ id, ...command });
}

/**
 * Checks a command against the node's limits. Signal contents are not checked.
 *
 * @param command The command.
 * @returns The first problem, or null if the node can take it.
 */
export function checkCommand(command: Command): string | null {
  const problem =
    command.type === 'send'
      ? checkSteps(command.steps)
      : checkInteger('timeout_ms', command.timeout_ms, 1, MAX_LEARN_MS);
  if (problem) return problem;
  const bytes = Buffer.byteLength(serializeCommand(PLACEHOLDER_ID, command));
  if (bytes <= MAX_COMMAND_BYTES) return null;
  return `command is ${bytes} bytes, over the ${MAX_COMMAND_BYTES}-byte limit`;
}

/**
 * Computes how long a node may take to answer a command.
 *
 * @param command The command.
 * @returns The longest it can run plus a margin, in milliseconds.
 */
export function executionTimeoutMs(command: Command): number {
  if (command.type === 'learn') return command.timeout_ms + DEADLINE_MARGIN_MS;
  return command.steps.reduce((total, step) => total + stepMs(step), DEADLINE_MARGIN_MS);
}

/**
 * Checks the number of steps and their delays.
 *
 * @param steps Steps of a send.
 * @returns The first problem, or null.
 */
function checkSteps(steps: SendStep[]): string | null {
  if (steps.length < 1 || steps.length > MAX_STEPS) {
    return `steps must contain 1-${MAX_STEPS} entries, got ${steps.length}`;
  }
  for (const [index, step] of steps.entries()) {
    if (!('delay_ms' in step)) continue;
    const problem = checkInteger(`steps[${index}].delay_ms`, step.delay_ms, 0, MAX_DELAY_MS);
    if (problem) return problem;
  }
  return null;
}

/**
 * Checks that a value is an integer in a range.
 *
 * @param field Name used in the problem.
 * @param value The value.
 * @param min Smallest allowed.
 * @param max Largest allowed.
 * @returns The problem, or null.
 */
function checkInteger(field: string, value: number, min: number, max: number): string | null {
  if (isIntegerIn(value, min, max)) return null;
  return `${field} must be an integer ${min}-${max}, got ${value}`;
}

/**
 * Tells whether a value is an integer in a range.
 *
 * @param value The value.
 * @param min Smallest allowed.
 * @param max Largest allowed.
 * @returns True if it is.
 */
export function isIntegerIn(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Tells whether a value is a string of a given form.
 *
 * @param value The value.
 * @param form The pattern, anchored at both ends.
 * @returns True if it is.
 */
function matches(value: unknown, form: RegExp): boolean {
  return typeof value === 'string' && form.test(value);
}

/**
 * Computes how long one step of a send can take.
 *
 * @param step The step.
 * @returns Milliseconds.
 */
function stepMs(step: SendStep): number {
  if ('delay_ms' in step) return step.delay_ms;
  const { ir } = step;
  if (ir.kind === 'raw') {
    return Math.ceil(ir.timings.reduce((sum, micros) => sum + micros, 0) / 1000);
  }
  return ir.kind === 'code' ? CODE_AIRTIME_MS : STATE_AIRTIME_MS;
}
