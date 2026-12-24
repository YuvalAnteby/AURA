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

  it('reads the MQTT settings and validates them', () => {
    expect(
      loadConfig({
        MQTT_URL: 'mqtt://mosquitto:1883',
        MQTT_USERNAME: 'backend',
        MQTT_PASSWORD: 'pw',
      }),
    ).toMatchObject({
      mqttUrl: 'mqtt://mosquitto:1883',
      mqttUsername: 'backend',
      mqttPassword: 'pw',
    });
    expect(() => loadConfig({ MQTT_URL: 'http://x' })).toThrow(/MQTT_URL/);
    expect(() => loadConfig({ MQTT_USERNAME: 'backend' })).toThrow(/MQTT_PASSWORD/);
  });

  it('enables Swagger everywhere but production', () => {
    expect(loadConfig({}).swagger).toBe(true);
    expect(loadConfig({ NODE_ENV: 'development' }).swagger).toBe(true);
    expect(loadConfig({ NODE_ENV: 'production' }).swagger).toBe(false);
  });

  it.each(['abc', '0', '70000', '3.5'])('rejects PORT=%s', (port) => {
    expect(() => loadConfig({ PORT: port })).toThrow(/PORT must be an integer/);
  });

  it('defaults the job settings to 20 waiting jobs, 30 s of waiting and 10 min of retention', () => {
    const config = loadConfig({});
    expect(config.jobQueueCapacity).toBe(20);
    expect(config.jobMaxWaitMs).toBe(30_000);
    expect(config.jobRetentionMs).toBe(600_000);
  });

  it('reads the job settings, from 1 up to the longest timer Node supports', () => {
    expect(
      loadConfig({
        JOB_QUEUE_CAPACITY: '1',
        JOB_MAX_WAIT_MS: '1500',
        JOB_RETENTION_MS: '2147483647',
      }),
    ).toMatchObject({ jobQueueCapacity: 1, jobMaxWaitMs: 1500, jobRetentionMs: 2_147_483_647 });
  });

  it('defaults learningExpiryMs to 5 min and reads LEARNING_EXPIRY_MS', () => {
    expect(loadConfig({}).learningExpiryMs).toBe(300_000);
    expect(loadConfig({ LEARNING_EXPIRY_MS: '1000' }).learningExpiryMs).toBe(1000);
  });

  describe.each([
    'JOB_QUEUE_CAPACITY',
    'JOB_MAX_WAIT_MS',
    'JOB_RETENTION_MS',
    'LEARNING_EXPIRY_MS',
  ])('%s', (name) => {
    it.each(['0', '-1', '1.5', 'abc', '', '2147483648'])('rejects the value "%s"', (value) => {
      expect(() => loadConfig({ [name]: value })).toThrow(
        new RegExp(`${name} must be an integer 1-2147483647`),
      );
    });
  });
});
