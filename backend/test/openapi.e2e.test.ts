import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Node } from '../src/nodes/node.entity.js';
import { startApp, testConfig } from './helpers.js';

interface Schema {
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
}
interface OpenApi {
  paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
  components: { schemas: Record<string, Schema> };
}

let app: INestApplication;
let spec: OpenApi;
let url: string;

beforeAll(async () => {
  app = await startApp();
  url = await app.getUrl();
  spec = JSON.parse(await (await fetch(`${url}/docs/openapi.json`)).text());
});
afterAll(() => app.close());

const schema = (name: string) => spec.components.schemas[name];
const keys = (o: object) => Object.keys(o).toSorted();
const json = async (res: Response): Promise<object> => JSON.parse(await res.text());

it('serves Swagger UI at /docs', async () => {
  const res = await fetch(`${url}/docs`);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('swagger-ui');
});

it('documents every route with its status codes', () => {
  const documented = Object.fromEntries(
    Object.entries(spec.paths).map(([path, ops]) => [
      path,
      Object.fromEntries(Object.entries(ops).map(([method, op]) => [method, keys(op.responses)])),
    ]),
  );
  expect(documented).toEqual({
    '/health': { get: ['200'] },
    '/rooms': { get: ['200'], post: ['201', '400', '409'] },
    '/rooms/{id}': { patch: ['200', '400', '404', '409'], delete: ['204', '400', '404', '409'] },
    '/nodes': { get: ['200'] },
    '/nodes/{id}': { patch: ['200', '400', '404'] },
  });
});

describe('request schemas', () => {
  it('CreateRoomDto requires a name', () => {
    expect(schema('CreateRoomDto')?.required).toEqual(['name']);
    expect(schema('CreateRoomDto')?.properties.description).toMatchObject({
      nullable: true,
      maxLength: 500,
    });
  });

  it('UpdateRoomDto requires nothing', () => {
    expect(schema('UpdateRoomDto')?.required ?? []).toEqual([]);
    expect(keys(schema('UpdateRoomDto')?.properties ?? {})).toEqual(['description', 'name']);
  });

  it('AssignRoomDto requires roomId, which may be null', () => {
    expect(schema('AssignRoomDto')?.required).toEqual(['roomId']);
    expect(schema('AssignRoomDto')?.properties.roomId).toMatchObject({
      type: 'integer',
      nullable: true,
    });
  });
});

describe('response schemas match what the API returns', () => {
  it('Room', async () => {
    const res = await fetch(`${url}/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Living room' }),
    });
    const room = await json(res);
    expect(keys(room)).toEqual(keys(schema('Room')?.properties ?? {}));
    expect(keys(room)).toEqual((schema('Room')?.required ?? []).toSorted());
  });

  it('Node', async () => {
    await app.get(DataSource).getRepository(Node).insert({ id: 'esp-a1b2c3' });
    const nodes: object[] = JSON.parse(await (await fetch(`${url}/nodes`)).text());
    expect(keys(nodes[0] ?? {})).toEqual(keys(schema('Node')?.properties ?? {}));
    expect(schema('Node')?.properties.room).toMatchObject({ nullable: true });
  });
});

it('serves no docs in production', async () => {
  const prod = await startApp(testConfig({ swagger: false }));
  const prodUrl = await prod.getUrl();
  expect((await fetch(`${prodUrl}/docs`)).status).toBe(404);
  expect((await fetch(`${prodUrl}/docs/openapi.json`)).status).toBe(404);
  await prod.close();
});
