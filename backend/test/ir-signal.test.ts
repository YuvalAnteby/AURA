import { describe, expect, it } from 'vitest';
import { isIrSignal } from '../src/jobs/job.js';
import { SIGNALS } from './helpers.js';

/**
 * A valid `code` signal with some fields replaced.
 *
 * @param fields Fields to replace; `undefined` stands for a missing one.
 * @returns The object, as the reply parser would hand it over.
 */
const code = (fields: Record<string, unknown> = {}) => parsed({ ...SIGNALS.code, ...fields });

/**
 * A valid `state` signal with some fields replaced.
 *
 * @param fields Fields to replace; `undefined` stands for a missing one.
 * @returns The object.
 */
const state = (fields: Record<string, unknown> = {}) => parsed({ ...SIGNALS.state, ...fields });

/**
 * A valid `raw` signal with some fields replaced.
 *
 * @param fields Fields to replace; `undefined` stands for a missing one.
 * @returns The object.
 */
const raw = (fields: Record<string, unknown> = {}) => parsed({ ...SIGNALS.raw, ...fields });

/**
 * Sends a value through JSON, as every signal arrives; this drops `undefined` fields.
 *
 * @param value The value.
 * @returns The parsed copy.
 */
function parsed(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

describe('isIrSignal', () => {
  it.each<[string, unknown]>([
    ['a code signal', code()],
    ['a state signal', state()],
    ['a raw signal', raw()],
    ['a protocol of 1 character', code({ protocol: 'N' })],
    ['a protocol of 32 characters with _', code({ protocol: `A_${'b'.repeat(29)}9` })],
    ['a state protocol of 32 characters', state({ protocol: '_'.repeat(32) })],
    ['a value of 1 digit', code({ value: '0x1' })],
    ['a value of 16 digits', code({ value: '0xFFFFFFFFFFFFFFFF' })],
    ['a value with 0X', code({ value: '0X8E700FF' })],
    ['a lowercase value', code({ value: '0x8e700ff' })],
    ['1 bit', code({ bits: 1 })],
    ['64 bits', code({ bits: 64 })],
    ['a state of 2 digits', state({ state: '0x09' })],
    ['a state of 128 digits', state({ state: `0x${'aB'.repeat(64)}` })],
    ['a state with 0X', state({ state: '0X0009' })],
    ['a carrier of 30 kHz', raw({ freq_khz: 30 })],
    ['a carrier of 60 kHz', raw({ freq_khz: 60 })],
    ['1 timing of 1', raw({ timings: [1] })],
    ['1 timing of 65535', raw({ timings: [65_535] })],
    ['1024 timings', raw({ timings: Array<number>(1024).fill(65_535) })],
    ['extra fields', code({ repeats: 2, note: 'kept' })],
  ])('accepts %s', (_name, signal) => {
    expect(isIrSignal(signal)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['an array', [SIGNALS.code]],
    ['a string', JSON.stringify(SIGNALS.code)],
    ['an empty object', {}],
    ['a missing kind', code({ kind: undefined })],
    ['an unknown kind', code({ kind: 'wave' })],
    ['a missing protocol', code({ protocol: undefined })],
    ['a missing state protocol', state({ protocol: undefined })],
    ['an empty protocol', code({ protocol: '' })],
    ['a protocol of 33 characters', code({ protocol: 'a'.repeat(33) })],
    ['a protocol with a dash', code({ protocol: 'A-B' })],
    ['a protocol with a newline', code({ protocol: 'NEC\n' })],
    ['a protocol that is a number', code({ protocol: 32 })],
    ['a missing value', code({ value: undefined })],
    ['a value that is a number', code({ value: 255 })],
    ['a value that is a list', code({ value: ['0xFF'] })],
    ['a value of 0x alone', code({ value: '0x' })],
    ['a value without prefix', code({ value: 'FF' })],
    ['a value of 17 digits', code({ value: `0x${'F'.repeat(17)}` })],
    ['a value that is not hex', code({ value: '0xG' })],
    ['missing bits', code({ bits: undefined })],
    ['0 bits', code({ bits: 0 })],
    ['65 bits', code({ bits: 65 })],
    ['1.5 bits', code({ bits: 1.5 })],
    ['bits as a string', code({ bits: '32' })],
    ['a missing state', state({ state: undefined })],
    ['a state of 1 digit', state({ state: '0x9' })],
    ['a state of 3 digits', state({ state: '0x095' })],
    ['a state of 130 digits', state({ state: `0x${'00'.repeat(65)}` })],
    ['a state without prefix', state({ state: '0950' })],
    ['a state that is not hex', state({ state: '0x0G' })],
    ['a missing carrier', raw({ freq_khz: undefined })],
    ['a carrier of 29 kHz', raw({ freq_khz: 29 })],
    ['a carrier of 61 kHz', raw({ freq_khz: 61 })],
    ['a carrier of 38.5 kHz', raw({ freq_khz: 38.5 })],
    ['missing timings', raw({ timings: undefined })],
    ['no timings', raw({ timings: [] })],
    ['timings that are no list', raw({ timings: 9000 })],
    ['1025 timings', raw({ timings: Array<number>(1025).fill(500) })],
    ['a timing of 0', raw({ timings: [9000, 0] })],
    ['a timing of 65536', raw({ timings: [9000, 65_536] })],
    ['a timing of 1.5', raw({ timings: [9000, 1.5] })],
    ['a timing that is a string', raw({ timings: [9000, '1'] })],
  ])('rejects %s', (_name, signal) => {
    expect(isIrSignal(signal)).toBe(false);
  });

  it('accepts a protocol the firmware library does not know, as only the node has the list', () => {
    expect(isIrSignal(code({ protocol: 'NOT_IN_THE_LIBRARY' }))).toBe(true);
  });
});
