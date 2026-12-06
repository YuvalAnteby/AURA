import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AppConfig } from '../src/config.js';

let app: INestApplication;
let baseUrl: string;

beforeAll(async () => {
  app = await NestFactory.create(
    AppModule.register(new AppConfig({ port: 0, dbPath: ':memory:' })),
    {
      logger: false,
    },
  );
  await app.listen(0);
  baseUrl = await app.getUrl();
});

afterAll(() => app.close());

it('GET /health returns ok', async () => {
  const res = await fetch(`${baseUrl}/health`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: 'ok' });
});
