import { describe, expect, it } from 'vitest';
import { commandTopic, parseReply, parseStatus } from '../src/mqtt/topics.js';

describe('parseStatus', () => {
  it('parses online and offline', () => {
    expect(parseStatus('aura/esp-a1b2c3/status', 'online')).toEqual({
      nodeId: 'esp-a1b2c3',
      online: true,
    });
    expect(parseStatus('aura/esp-a1b2c3/status', 'offline')).toEqual({
      nodeId: 'esp-a1b2c3',
      online: false,
    });
  });

  it.each([
    'aura/esp-A1B2C3/status',
    'aura/esp-a1b2c/status',
    'aura/room1/status',
    'aura/esp-a1b2c3/evt',
    'aura/esp-a1b2c3/status/x',
    'other/esp-a1b2c3/status',
  ])('rejects topic %s', (topic) => {
    expect(parseStatus(topic, 'online')).toBeNull();
  });

  it.each(['', 'Online', 'online\n', '{"online":true}'])('rejects payload %j', (payload) => {
    expect(parseStatus('aura/esp-a1b2c3/status', payload)).toBeNull();
  });
});

describe('parseReply', () => {
  const topic = 'aura/esp-a1b2c3/evt';
  const signal = { kind: 'code', protocol: 'NEC', value: '0x8E700FF', bits: 32 };

  it.each([
    ['{"id":"a1","result":"done"}', { id: 'a1', result: 'done', reason: null, signal: null }],
    [
      '{"id":"a1","result":"invalid","reason":"bad_delay"}',
      { id: 'a1', result: 'invalid', reason: 'bad_delay', signal: null },
    ],
    [
      JSON.stringify({ id: 'b7', result: 'learned', signal }),
      { id: 'b7', result: 'learned', reason: null, signal },
    ],
    ['{"id":"b7","result":"timeout"}', { id: 'b7', result: 'timeout', reason: null, signal: null }],
    ['{"id":"a1","result":"busy"}', { id: 'a1', result: 'busy', reason: null, signal: null }],
    [
      '{"id":"a1","result":"failed","reason":"send_failed"}',
      { id: 'a1', result: 'failed', reason: 'send_failed', signal: null },
    ],
    [
      '{"id":"a1","result":"done","reason":7,"signal":[1]}',
      { id: 'a1', result: 'done', reason: null, signal: null },
    ],
    [
      JSON.stringify({ id: 'x'.repeat(64), result: 'done' }),
      { id: 'x'.repeat(64), result: 'done', reason: null, signal: null },
    ],
  ])('parses the reply %s', (payload, expected) => {
    expect(parseReply(topic, payload)).toEqual({ nodeId: 'esp-a1b2c3', ...expected });
  });

  it.each(['aura/esp-a1b2c3/status', 'aura/room1/evt', 'aura/esp-A1B2C3/evt'])(
    'ignores a reply on topic %s',
    (other) => {
      expect(parseReply(other, '{"id":"a1","result":"done"}')).toBeNull();
    },
  );

  it.each([
    '',
    'done',
    '{"id":"a1",',
    'null',
    '[{"id":"a1","result":"done"}]',
    '{"result":"done"}',
    '{"id":"","result":"done"}',
    JSON.stringify({ id: 'x'.repeat(65), result: 'done' }),
    '{"id":1,"result":"done"}',
    '{"id":"a1"}',
    '{"id":"a1","result":"ok"}',
    '{"id":"b7","result":"learned"}',
    '{"id":"b7","result":"learned","signal":null}',
    '{"id":"b7","result":"learned","signal":"NEC"}',
    '{"id":"b7","result":"learned","signal":[]}',
  ])('ignores the malformed reply %j', (payload) => {
    expect(parseReply(topic, payload)).toBeNull();
  });

  it('addresses commands to the node command topic', () => {
    expect(commandTopic('esp-a1b2c3')).toBe('aura/esp-a1b2c3/cmd');
  });
});
