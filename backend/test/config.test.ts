import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('defaults PORT to 3000', () => {
    expect(loadConfig({}).port).toBe(3000);
  });

  it('reads PORT', () => {
    expect(loadConfig({ PORT: '8080' }).port).toBe(8080);
  });

  it('defaults DB_PATH to ./aura.db and rejects an empty one', () => {
    expect(loadConfig({}).dbPath).toBe('./aura.db');
    expect(() => loadConfig({ DB_PATH: ' ' })).toThrow(/DB_PATH/);
  });

  it.each(['abc', '0', '70000', '3.5'])('rejects PORT=%s', (port) => {
    expect(() => loadConfig({ PORT: port })).toThrow(/PORT must be an integer/);
  });
});
