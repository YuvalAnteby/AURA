import { describe, expect, it } from 'vitest';
import {
  checkCommand,
  executionTimeoutMs,
  MAX_COMMAND_BYTES,
  type CodeSignal,
  type Command,
  type RawSignal,
  type SendStep,
  type StateSignal,
} from '../src/jobs/job.js';

const CODE: CodeSignal = { kind: 'code', protocol: 'NEC', value: '0x8E700FF', bits: 32 };
const STATE: StateSignal = { kind: 'state', protocol: 'GREE', state: '0x0950204000204050' };
const RAW: RawSignal = { kind: 'raw', freq_khz: 38, timings: [9000, 4500, 560, 560] };
/** Stands in for a job ID: the backend's IDs are 36-character UUIDs. */
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * Builds a send command.
 *
 * @param steps Its steps.
 * @returns The command.
 */
const send = (...steps: SendStep[]): Command => ({ type: 'send', steps });

/**
 * Builds a learn command.
 *
 * @param timeoutMs How long the node listens.
 * @returns The command.
 */
const learn = (timeoutMs: number): Command => ({ type: 'learn', timeout_ms: timeoutMs });

/**
 * Builds a send of one AC state.
 *
 * @param state Its bytes.
 * @returns The command.
 */
const sendState = (state: string) => send({ ir: { ...STATE, state } });

/**
 * Builds a send command whose published payload, job ID included, has an exact size. It contains a
 * two-byte character, so counting characters instead of bytes gives a different result.
 *
 * @param bytes Size of the payload in bytes.
 * @returns The command.
 */
function commandOfSize(bytes: number): Command {
  const empty = Buffer.byteLength(JSON.stringify({ id: ZERO_UUID, ...sendState('') }));
  return sendState(`é${'0'.repeat(bytes - empty - 2)}`);
}

describe('executionTimeoutMs', () => {
  it.each<[string, Command, number]>([
    ['one code', send({ ir: CODE }), 6000],
    [
      'two codes around a 10 s delay',
      send({ ir: CODE }, { delay_ms: 10_000 }, { ir: CODE }),
      17_000,
    ],
    ['one AC state', send({ ir: STATE }), 7000],
    ['one raw signal of 14.62 ms', send({ ir: RAW }), 5015],
    ['a 15 s learn', learn(15_000), 20_000],
  ])('gives %s the time it can take plus 5 s', (_name, command, expected) => {
    expect(executionTimeoutMs(command)).toBe(expected);
  });
});

describe('checkCommand', () => {
  const steps = (count: number) => Array.from({ length: count }, (): SendStep => ({ ir: CODE }));

  it('caps the published command at 8160 bytes', () => {
    expect(MAX_COMMAND_BYTES).toBe(8160);
  });

  it.each<[string, Command, string]>([
    ['no steps', send(), 'steps must contain 1-32 entries, got 0'],
    ['33 steps', send(...steps(33)), 'steps must contain 1-32 entries, got 33'],
    [
      'a delay over 10 s',
      send({ ir: CODE }, { delay_ms: 10_001 }),
      'steps[1].delay_ms must be an integer 0-10000, got 10001',
    ],
    [
      'a negative delay',
      send({ delay_ms: -1 }, { ir: CODE }),
      'steps[0].delay_ms must be an integer 0-10000, got -1',
    ],
    [
      'a fractional delay',
      send({ ir: CODE }, { delay_ms: 1.5 }),
      'steps[1].delay_ms must be an integer 0-10000, got 1.5',
    ],
    ['a learn timeout of 0', learn(0), 'timeout_ms must be an integer 1-30000, got 0'],
    [
      'a learn timeout over 30 s',
      learn(30_001),
      'timeout_ms must be an integer 1-30000, got 30001',
    ],
    ['8161 bytes', commandOfSize(8161), 'command is 8161 bytes, over the 8160-byte limit'],
  ])('rejects %s', (_name, command, problem) => {
    expect(checkCommand(command)).toBe(problem);
  });

  it.each<[string, Command]>([
    ['8160 bytes', commandOfSize(8160)],
    ['32 steps', send(...steps(32))],
    ['delays of 0 and 10 s', send({ delay_ms: 0 }, { ir: CODE }, { delay_ms: 10_000 })],
    ['a learn timeout of 1 ms', learn(1)],
    ['a learn timeout of 30 s', learn(30_000)],
  ])('accepts %s', (_name, command) => {
    expect(checkCommand(command)).toBeNull();
  });
});
