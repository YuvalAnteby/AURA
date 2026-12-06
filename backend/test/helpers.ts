import { createServer } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Aedes } from 'aedes';
import { AppModule } from '../src/app.module.js';
import { AppConfig } from '../src/config.js';

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  // Port 1 refuses connections at once: no broker unless a test starts one.
  return new AppConfig({
    port: 0,
    dbPath: ':memory:',
    mqttUrl: 'mqtt://127.0.0.1:1',
    ...overrides,
  });
}

export async function startApp(config = testConfig()): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.register(config), { logger: false });
  await app.listen(0);
  return app;
}

/** An in-process MQTT broker on a free port. */
export async function startBroker() {
  const broker = await Aedes.createBroker();
  const server = createServer(broker.handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('broker has no TCP address');
  return {
    url: `mqtt://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        broker.close(() => server.close(() => resolve()));
      }),
  };
}
