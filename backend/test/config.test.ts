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
});
