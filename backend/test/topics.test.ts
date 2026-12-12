import { describe, expect, it } from 'vitest';
import { parseStatus } from '../src/mqtt/topics.js';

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
