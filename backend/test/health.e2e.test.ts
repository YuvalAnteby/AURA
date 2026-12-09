import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startApp } from './helpers.js';

let app: INestApplication;

beforeAll(async () => {
  app = await startApp();
});

afterAll(() => app.close());

it('GET /health returns ok, and reports the broker as disconnected when it is unreachable', async () => {
  const res = await fetch(`${await app.getUrl()}/health`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    status: 'ok',
    mqtt: 'disconnected',
    version: JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version,
  });
});
